// Phase 5 / step 1 (2026-12-22): households and devices, invite-only.
//
//   POST /admin/households/invite            (admin token) {admin?: true} → a household invite code (bootstrap)
//   POST /v1/household/join                  {code, household_name, address, device_name, device_key, sync_space?}
//   GET  /v1/household                       (device) household, its devices, pending device requests, invited ones
//   POST /v1/household/invite                (device, admin household) → a household invite code, 7 days
//   POST /v1/household/device-code           (device) → a 6-digit code to add another device, 10 minutes
//   POST /v1/household/device-request        {code, device_name, device_key, public_key} → {request_id}
//   POST /v1/household/device-request/status {request_id, device_key} → status; once approved, the sealed sync key
//   POST /v1/household/approve               (device) {request_id, sealed_key, ephemeral_key}
//   POST /v1/household/deny                  (device) {request_id}
//   POST /v1/household/devices/remove        (device) {device_id}
//   POST /v1/household/devices/rename        (device) {device_id, name}: its own name, or any device's from the main one
//   POST /v1/household/leave                 (device) this device leaves (the last one deletes the household)
//   POST /v1/household/delete                (device) the household, its devices and its synced data
//   POST /v1/household/invited/pause         (device, admin) {household_id, paused}
//   POST /v1/household/invited/remove        (device, admin) {household_id}
//
// Devices send X-Foooood-Device: <64-hex key>; the server keeps only SHA-256 of it. The household's sync key moves
// between devices sealed end to end (X25519 + AES-GCM on the devices): the server only passes the box along.

import { isWriteLimit, WRITE_LIMIT_MESSAGE } from "./writes";
import { ptDay } from "./quota";
import { releaseHouseholdChannels } from "./scope";

export const DEVICE_HEADER = "x-foooood-device";
const KEY_RE = /^[a-f0-9]{64}$/;
const B64_RE = /^[A-Za-z0-9+/=]{20,400}$/;
const HOUSEHOLD_INVITE_DAYS = 7;
const DEVICE_CODE_MINUTES = 24 * 60; // sent by message now (owner, 2026-12-22); approval on the primary device still needed
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L

/** Fixed daily caps per household (owner's decision, 2026-12-22). Kinds are counted per request,
 *  except match and shelf: those count only real Claude calls (askClaudeFor), because looking up answers that are already
 *  known costs nothing. Counted per request, opening the list a lot used up the day and hid every price (2026-12-22). */
export const HOUSEHOLD_CAPS: Record<string, number> = {
  match: 60, // list prices and Where to Buy: Claude judging new products
  shelf: 40, // At Home: how long things stay good
  receipt: 10, // receipt scans
  search: 40, // recipe searches
  channel_search: 10, // channel searches by name
  subscribe: 40, // subscribe / unsubscribe (a new household starts empty and builds its list of up to 30)
};

export class HouseholdError extends Error {
  constructor(public status: number, message: string, public code = "bad_request") {
    super(message);
  }
}

export interface DeviceAuth {
  device_id: string;
  household_id: string;
  is_admin: boolean;
  /** The household's first device: adds devices; in the owner's household, also invites households. */
  is_primary?: boolean;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

async function hmac(secret: string, s: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s)));
}

function randomCode(kind: "household" | "device"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  if (kind === "device") return String(((bytes[0] << 16) | (bytes[1] << 8) | bytes[2]) % 1_000_000).padStart(6, "0");
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

const normCode = (code: unknown) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const iso = (ms: number) => new Date(ms).toISOString();

// ---------------------------------------------------------------- device auth + caps

/** The calling device, or null when the header is missing. A wrong, revoked or paused one is an error. */
export async function deviceOf(db: D1Database, request: Request): Promise<DeviceAuth | null> {
  const key = (request.headers.get(DEVICE_HEADER) ?? "").trim().toLowerCase();
  if (!key) return null;
  if (!KEY_RE.test(key)) throw new HouseholdError(401, "device key malformed", "device_unknown");
  const row = await db
    .prepare(
      `SELECT d.id, d.household_id, d.revoked_at, d.last_seen_at, d.is_primary, h.is_admin, h.status
         FROM devices d JOIN households h ON h.id = d.household_id WHERE d.key_hash = ?1`
    )
    .bind(await sha256(key))
    .first<{ id: string; household_id: string; revoked_at: string | null; last_seen_at: string | null; is_primary: number; is_admin: number; status: string }>();
  if (!row || row.revoked_at) throw new HouseholdError(401, "this device isn't part of a household any more", "device_unknown");
  if (row.status === "paused") throw new HouseholdError(403, "this household is paused", "household_paused");
  const hourAgo = iso(Date.now() - 3_600_000);
  if (!row.last_seen_at || row.last_seen_at < hourAgo) {
    await db.prepare("UPDATE devices SET last_seen_at = ?2 WHERE id = ?1").bind(row.id, iso(Date.now())).run();
  }
  return { device_id: row.id, household_id: row.household_id, is_admin: row.is_admin === 1, is_primary: row.is_primary === 1 };
}

/** Count one use of `kind` for the household; refuse past its fixed daily cap. */
export async function useHouseholdCap(db: D1Database, householdId: string, kind: string, now = new Date()): Promise<void> {
  const cap = HOUSEHOLD_CAPS[kind];
  if (!cap) return;
  const day = ptDay(now);
  const row = await db
    .prepare("SELECT count FROM household_quota WHERE day = ?1 AND household_id = ?2 AND kind = ?3")
    .bind(day, householdId, kind)
    .first<{ count: number }>();
  if ((row?.count ?? 0) >= cap) throw new HouseholdError(429, `Your household's daily limit for this is used up (${cap} a day). It resets at midnight Pacific time.`, "household_limit");
  try {
    await db
      .prepare(
        `INSERT INTO household_quota (day, household_id, kind, count) VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(day, household_id, kind) DO UPDATE SET count = count + 1`
      )
      .bind(day, householdId, kind)
      .run();
  } catch (e) {
    if (!isWriteLimit(e)) throw e;
    throw new HouseholdError(503, WRITE_LIMIT_MESSAGE(), "write_limit");
  }
}

/** Asked right before a Claude call: counts it against the household's cap, or says no when the day is used up. */
export const askClaudeFor = (db: D1Database, auth: DeviceAuth | null, kind: "match" | "shelf") => async (): Promise<boolean> => {
  if (!auth) return true;
  try {
    await useHouseholdCap(db, auth.household_id, kind);
    return true;
  } catch (e) {
    if (e instanceof HouseholdError) return false;
    throw e;
  }
};

function need(auth: DeviceAuth | null): DeviceAuth {
  if (!auth) throw new HouseholdError(401, "this needs a device in a household", "device_required");
  return auth;
}

// ---------------------------------------------------------------- address check (US Census geocoder)

export interface CheckedAddress {
  matched: string;
  zip: string | null;
  lat: number | null;
  lng: number | null;
}

/** The US Census Bureau's free geocoder: one line in, the official matched address, ZIP and location out. */
export async function checkAddress(address: string): Promise<CheckedAddress> {
  const url = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
  url.searchParams.set("address", address);
  url.searchParams.set("benchmark", "Public_AR_Current");
  url.searchParams.set("format", "json");
  let body: any;
  try {
    const r = await fetch(url.toString(), { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(String(r.status));
    body = await r.json();
  } catch {
    throw new HouseholdError(503, "Couldn't check the address right now. Try again in a minute.", "address_unavailable");
  }
  const m = body?.result?.addressMatches?.[0];
  if (!m?.matchedAddress) {
    throw new HouseholdError(422, "That address wasn't found. Check the street, city, state and ZIP.", "address_not_found");
  }
  const round = (n: unknown) => (typeof n === "number" ? Math.round(n * 100) / 100 : null);
  return {
    matched: String(m.matchedAddress).toUpperCase(),
    zip: typeof m.addressComponents?.zip === "string" ? m.addressComponents.zip : (String(m.matchedAddress).match(/\b(\d{5})\b/)?.[1] ?? null),
    lat: round(m.coordinates?.y),
    lng: round(m.coordinates?.x),
  };
}

// ---------------------------------------------------------------- invites

async function newInvite(db: D1Database, kind: "household" | "device", householdId: string, admin = false) {
  const code = randomCode(kind);
  const ttl = kind === "household" ? HOUSEHOLD_INVITE_DAYS * 86_400_000 : DEVICE_CODE_MINUTES * 60_000;
  const expires = iso(Date.now() + ttl);
  await db
    .prepare(
      `INSERT INTO invites (id, code_hash, kind, household_id, admin, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
    )
    .bind(crypto.randomUUID(), await sha256(normCode(code)), kind, householdId, admin ? 1 : 0, iso(Date.now()), expires)
    .run();
  return { code, expires_at: expires };
}

/** Bootstrap (admin token): an invite that creates an admin household, or a plain one. */
export async function adminInvite(db: D1Database, body: Record<string, unknown>) {
  return { ...(await newInvite(db, "household", "admin", body.admin === true)), admin: body.admin === true };
}

async function findInvite(db: D1Database, code: unknown, kind: "household" | "device") {
  const c = normCode(code);
  if (c.length < 6) throw new HouseholdError(400, "enter the code you were sent");
  const row = await db
    .prepare("SELECT * FROM invites WHERE code_hash = ?1 AND kind = ?2")
    .bind(await sha256(c), kind)
    .first<Record<string, any>>();
  if (!row) throw new HouseholdError(404, "That code isn't valid. Check it, or ask for a new one.", "code_unknown");
  if (row.expires_at < iso(Date.now()) || row.status === "expired") {
    throw new HouseholdError(410, "That code has expired. Ask for a new one.", "code_expired");
  }
  return row;
}

// ---------------------------------------------------------------- join as a new household

export async function joinHousehold(db: D1Database, body: Record<string, unknown>, secret: string) {
  const invite = await findInvite(db, body.code, "household");
  if (invite.status !== "open") throw new HouseholdError(410, "That invite was already used. Ask for a new one.", "code_used");
  const name = str(body.household_name, 60);
  const address = str(body.address, 200);
  const deviceName = str(body.device_name, 60) ?? "Device";
  const deviceKey = String(body.device_key ?? "").toLowerCase();
  const syncSpace = body.sync_space == null ? null : String(body.sync_space).toLowerCase();
  if (!name) throw new HouseholdError(400, "give your household a name");
  if (!address) throw new HouseholdError(400, "enter your home address");
  if (!KEY_RE.test(deviceKey)) throw new HouseholdError(400, "device key must be 64 hex characters");
  if (syncSpace !== null && !KEY_RE.test(syncSpace)) throw new HouseholdError(400, "sync space must be 64 hex characters");

  const checked = await checkAddress(address);
  const addressHash = await hmac(secret || "foooood", checked.matched);
  const taken = await db.prepare("SELECT id FROM households WHERE address_hash = ?1").bind(addressHash).first();
  if (taken) {
    throw new HouseholdError(409, "This home already has a household on Foooood. Ask someone in it to add your device.", "home_taken");
  }
  const keyHash = await sha256(deviceKey);
  if (await db.prepare("SELECT 1 FROM devices WHERE key_hash = ?1").bind(keyHash).first()) {
    throw new HouseholdError(409, "this device is already in a household", "device_taken");
  }

  const householdId = crypto.randomUUID();
  const deviceId = crypto.randomUUID();
  const now = iso(Date.now());
  const isAdmin = invite.admin === 1;
  await db.batch([
    db
      .prepare(
        `INSERT INTO households (id, name, zip, lat, lng, address_hash, sync_space, is_admin, invited_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
      )
      .bind(householdId, name, checked.zip, checked.lat, checked.lng, addressHash, syncSpace, isAdmin ? 1 : 0,
            invite.household_id === "admin" ? null : invite.household_id, now),
    db
      .prepare("INSERT INTO devices (id, household_id, name, key_hash, created_at, last_seen_at, is_primary) VALUES (?1, ?2, ?3, ?4, ?5, ?5, 1)")
      .bind(deviceId, householdId, deviceName, keyHash, now),
    db.prepare("UPDATE invites SET status = 'used', used_by = ?2 WHERE id = ?1").bind(invite.id, householdId),
    // The owner's household starts with today's channels; an invited household starts empty (owner, 2026-12-22).
    ...(isAdmin
      ? [
          db
            .prepare(
              `INSERT OR IGNORE INTO household_channels (household_id, channel_id, added_at)
               SELECT ?1, id, ?2 FROM channels WHERE approved = 1 AND enabled = 1`
            )
            .bind(householdId, now),
        ]
      : []),
  ]);
  return {
    household: { id: householdId, name, zip: checked.zip, is_admin: isAdmin },
    device_id: deviceId,
    matched_address: checked.matched,
  };
}

// ---------------------------------------------------------------- the household screen

export async function householdInfo(db: D1Database, auth: DeviceAuth | null) {
  const me = need(auth);
  const h = await db
    .prepare("SELECT id, name, zip, is_admin, status, created_at FROM households WHERE id = ?1")
    .bind(me.household_id)
    .first<Record<string, any>>();
  const devices = (
    await db
      .prepare("SELECT id, name, created_at, last_seen_at, is_primary FROM devices WHERE household_id = ?1 AND revoked_at IS NULL ORDER BY created_at")
      .bind(me.household_id)
      .all<Record<string, any>>()
  ).results.map((d) => ({ ...d, is_primary: d.is_primary === 1, this_device: d.id === me.device_id }));
  const pending = (
    await db
      .prepare(
        `SELECT id, req_device_name AS device_name, req_public_key AS public_key, created_at FROM invites
          WHERE household_id = ?1 AND kind = 'device' AND status = 'pending' AND expires_at > ?2 ORDER BY created_at`
      )
      .bind(me.household_id, iso(Date.now()))
      .all<Record<string, any>>()
  ).results;
  let invited: Record<string, any>[] = [];
  if (me.is_admin && me.is_primary) {
    invited = (
      await db
        .prepare(
          `SELECT h.id, h.name, h.zip, h.status, h.created_at,
                  (SELECT COUNT(*) FROM devices d WHERE d.household_id = h.id AND d.revoked_at IS NULL) AS devices
             FROM households h WHERE h.id != ?1 ORDER BY h.created_at`
        )
        .bind(me.household_id)
        .all<Record<string, any>>()
    ).results;
  }
  return {
    household: { ...h, is_admin: h?.is_admin === 1 },
    devices,
    pending: me.is_primary ? pending : [],
    invited,
    caps: HOUSEHOLD_CAPS,
    // What this device may do (owner, 2026-12-22): the primary device adds devices; the owner's primary device
    // (the MacBook) also invites households.
    can_add_devices: Boolean(me.is_primary),
    can_invite_households: Boolean(me.is_admin && me.is_primary),
    primary_device: (devices.find((d) => d.is_primary) as Record<string, any> | undefined)?.name ?? null,
  };
}

export async function inviteHousehold(db: D1Database, auth: DeviceAuth | null) {
  const me = need(auth);
  if (!me.is_admin || !me.is_primary) {
    throw new HouseholdError(403, "only the owner's main device can invite new households", "not_admin");
  }
  return newInvite(db, "household", me.household_id);
}

function needPrimary(me: DeviceAuth) {
  if (!me.is_primary) throw new HouseholdError(403, "only your household's main device can add or remove devices", "not_primary");
}

export async function deviceCode(db: D1Database, auth: DeviceAuth | null) {
  const me = need(auth);
  needPrimary(me);
  // One live code per household: older open ones stop working.
  await db
    .prepare("UPDATE invites SET status = 'expired' WHERE household_id = ?1 AND kind = 'device' AND status = 'open'")
    .bind(me.household_id)
    .run();
  return newInvite(db, "device", me.household_id);
}

// ---------------------------------------------------------------- adding a device

export async function deviceRequest(db: D1Database, body: Record<string, unknown>) {
  const invite = await findInvite(db, body.code, "device");
  if (invite.status !== "open") throw new HouseholdError(410, "That code was already used. Ask for a new one.", "code_used");
  const deviceKey = String(body.device_key ?? "").toLowerCase();
  const publicKey = String(body.public_key ?? "");
  if (!KEY_RE.test(deviceKey)) throw new HouseholdError(400, "device key must be 64 hex characters");
  if (!B64_RE.test(publicKey)) throw new HouseholdError(400, "public key must be base64");
  const keyHash = await sha256(deviceKey);
  if (await db.prepare("SELECT 1 FROM devices WHERE key_hash = ?1").bind(keyHash).first()) {
    throw new HouseholdError(409, "this device is already in a household", "device_taken");
  }
  await db
    .prepare(
      `UPDATE invites SET status = 'pending', req_device_name = ?2, req_key_hash = ?3, req_public_key = ?4
        WHERE id = ?1 AND status = 'open'`
    )
    .bind(invite.id, str(body.device_name, 60) ?? "Device", keyHash, publicKey)
    .run();
  return { request_id: invite.id, expires_at: invite.expires_at };
}

/** The new device waits here; once approved it gets the sealed sync key, once. */
export async function deviceRequestStatus(db: D1Database, body: Record<string, unknown>) {
  const id = String(body.request_id ?? "");
  const keyHash = await sha256(String(body.device_key ?? "").toLowerCase());
  const row = await db
    .prepare("SELECT * FROM invites WHERE id = ?1 AND kind = 'device' AND req_key_hash = ?2")
    .bind(id, keyHash)
    .first<Record<string, any>>();
  if (!row) throw new HouseholdError(404, "no such request", "request_unknown");
  if (row.status === "pending" && row.expires_at < iso(Date.now())) return { status: "expired" };
  if (row.status !== "approved" && row.status !== "used") return { status: row.status };
  const h = await db.prepare("SELECT id, name, zip, is_admin FROM households WHERE id = ?1").bind(row.household_id).first<Record<string, any>>();
  const out = {
    status: "approved",
    sealed_key: row.sealed_key,
    ephemeral_key: row.ephemeral_key,
    device_id: row.used_by,
    household: h ? { ...h, is_admin: h.is_admin === 1 } : null,
  };
  // Handed over once: the box is cleared.
  if (row.status === "approved") {
    await db.prepare("UPDATE invites SET status = 'used', sealed_key = NULL, ephemeral_key = NULL WHERE id = ?1").bind(id).run();
  }
  return out;
}

async function pendingRequest(db: D1Database, me: DeviceAuth, id: unknown) {
  const row = await db
    .prepare("SELECT * FROM invites WHERE id = ?1 AND kind = 'device' AND household_id = ?2")
    .bind(String(id ?? ""), me.household_id)
    .first<Record<string, any>>();
  if (!row || row.status !== "pending") throw new HouseholdError(404, "that request isn't waiting any more", "request_unknown");
  if (row.expires_at < iso(Date.now())) throw new HouseholdError(410, "that request expired", "code_expired");
  return row;
}

export async function approveDevice(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  needPrimary(me);
  const row = await pendingRequest(db, me, body.request_id);
  const sealed = String(body.sealed_key ?? "");
  const ephemeral = String(body.ephemeral_key ?? "");
  if (!B64_RE.test(sealed) || !B64_RE.test(ephemeral)) throw new HouseholdError(400, "sealed key and ephemeral key must be base64");
  const deviceId = crypto.randomUUID();
  const now = iso(Date.now());
  await db.batch([
    db
      .prepare("INSERT INTO devices (id, household_id, name, key_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(deviceId, me.household_id, row.req_device_name ?? "Device", row.req_key_hash, now),
    db
      .prepare("UPDATE invites SET status = 'approved', used_by = ?2, sealed_key = ?3, ephemeral_key = ?4 WHERE id = ?1")
      .bind(row.id, deviceId, sealed, ephemeral),
  ]);
  return { ok: true, device_id: deviceId };
}

export async function denyDevice(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  needPrimary(me);
  const row = await pendingRequest(db, me, body.request_id);
  await db.prepare("UPDATE invites SET status = 'denied' WHERE id = ?1").bind(row.id).run();
  return { ok: true };
}

// ---------------------------------------------------------------- removing, leaving, deleting

export async function removeDevice(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  needPrimary(me);
  const r = await db
    .prepare("UPDATE devices SET revoked_at = ?3 WHERE id = ?1 AND household_id = ?2 AND revoked_at IS NULL")
    .bind(String(body.device_id ?? ""), me.household_id, iso(Date.now()))
    .run();
  if (!r.meta.changes) throw new HouseholdError(404, "no such device in your household");
  return { ok: true };
}

/** Every device can rename itself; the main device can rename them all. */
export async function renameDevice(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  const id = String(body.device_id ?? "");
  if (id !== me.device_id && !me.is_primary) {
    throw new HouseholdError(403, "only your household's main device can rename other devices", "not_primary");
  }
  const name = [...(typeof body.name === "string" ? body.name : "").replace(/[\p{Cc}\s]+/gu, " ").trim()].slice(0, 60).join("").trim();
  if (!name) throw new HouseholdError(400, "give the device a name");
  const r = await db
    .prepare("UPDATE devices SET name = ?3 WHERE id = ?1 AND household_id = ?2 AND revoked_at IS NULL")
    .bind(id, me.household_id, name)
    .run();
  if (!r.meta.changes) throw new HouseholdError(404, "no such device in your household");
  return { ok: true, name };
}

async function deleteHouseholdData(db: D1Database, householdId: string) {
  const h = await db.prepare("SELECT sync_space FROM households WHERE id = ?1").bind(householdId).first<{ sync_space: string | null }>();
  const statements = [
    db.prepare("DELETE FROM devices WHERE household_id = ?1").bind(householdId),
    db.prepare("DELETE FROM invites WHERE household_id = ?1").bind(householdId),
    db.prepare("DELETE FROM household_quota WHERE household_id = ?1").bind(householdId),
    ...releaseHouseholdChannels(db, householdId),
    db.prepare("DELETE FROM households WHERE id = ?1").bind(householdId),
  ];
  if (h?.sync_space) {
    statements.unshift(
      db.prepare("DELETE FROM sync_records WHERE space = ?1").bind(h.sync_space),
      db.prepare("DELETE FROM sync_spaces WHERE space = ?1").bind(h.sync_space)
    );
  }
  await db.batch(statements);
}

export async function leaveHousehold(db: D1Database, auth: DeviceAuth | null) {
  const me = need(auth);
  const left = await db
    .prepare("SELECT COUNT(*) AS n FROM devices WHERE household_id = ?1 AND revoked_at IS NULL AND id != ?2")
    .bind(me.household_id, me.device_id)
    .first<{ n: number }>();
  if (!left?.n) {
    await deleteHouseholdData(db, me.household_id);
    return { ok: true, household_deleted: true };
  }
  await db.prepare("UPDATE devices SET revoked_at = ?2, is_primary = 0 WHERE id = ?1").bind(me.device_id, iso(Date.now())).run();
  if (me.is_primary) {
    // The main device left: the household's oldest other device takes over adding devices.
    await db
      .prepare(
        `UPDATE devices SET is_primary = 1 WHERE id = (SELECT id FROM devices WHERE household_id = ?1 AND revoked_at IS NULL
                                                        ORDER BY created_at, rowid LIMIT 1)`
      )
      .bind(me.household_id)
      .run();
  }
  return { ok: true, household_deleted: false };
}

export async function deleteHousehold(db: D1Database, auth: DeviceAuth | null) {
  const me = need(auth);
  await deleteHouseholdData(db, me.household_id);
  return { ok: true };
}

async function invitedHousehold(db: D1Database, me: DeviceAuth, id: unknown) {
  if (!me.is_admin || !me.is_primary) throw new HouseholdError(403, "only the owner's main device can do this", "not_admin");
  const householdId = String(id ?? "");
  if (householdId === me.household_id) throw new HouseholdError(400, "that's your own household");
  const row = await db.prepare("SELECT id FROM households WHERE id = ?1").bind(householdId).first();
  if (!row) throw new HouseholdError(404, "no such household");
  return householdId;
}

export async function pauseInvited(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  const id = await invitedHousehold(db, me, body.household_id);
  await db.prepare("UPDATE households SET status = ?2 WHERE id = ?1").bind(id, body.paused === false ? "active" : "paused").run();
  return { ok: true };
}

export async function removeInvited(db: D1Database, auth: DeviceAuth | null, body: Record<string, unknown>) {
  const me = need(auth);
  await deleteHouseholdData(db, await invitedHousehold(db, me, body.household_id));
  return { ok: true };
}

/** Which household cap a request counts against (null = none; match and shelf are counted per Claude call instead). */
export function capKindOf(method: string, path: string): string | null {
  if (method === "POST" && path === "/v1/receipt") return "receipt";
  if (method === "GET" && path === "/v1/search") return "search";
  if (method === "GET" && path === "/v1/channels/find") return "channel_search";
  if (method === "POST" && (path === "/v1/channels/subscribe" || path === "/v1/channels/unsubscribe")) return "subscribe";
  return null;
}

/** Endpoints that need a device once REQUIRE_DEVICE is on (everything for the app except sync and health). */
export function needsDevice(path: string): boolean {
  if (!path.startsWith("/v1/")) return false;
  if (path.startsWith("/v1/sync/") || path.startsWith("/v1/household")) return false;
  return true;
}
