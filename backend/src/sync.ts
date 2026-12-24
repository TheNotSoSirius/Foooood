// Sync between the owner's devices (iPhone + Mac), without iCloud.
//   POST /v1/sync/push  { changes: [{ kind, id, updated_at, deleted, payload }] }  → { seq, accepted }
//   GET  /v1/sync/pull?since=N                                                     → { records, seq, more }
// Authorization: Bearer <64-hex token derived on the device from its sync key>. The server stores only
// SHA-256(token) and the device-encrypted payloads: it can't read anything. The newest change (updated_at) wins.
// X-Foooood-Device says which device is asking: a household's space is only for devices still in it.

import { FlyerError } from "./flyer";
import { DeviceAuth, HouseholdError } from "./household";

const KINDS = ["shopping", "inventory", "kept", "setting"];
const ID_RE = /^[a-f0-9]{16,64}$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const MAX_CHANGES = 500;
const MAX_PAYLOAD = 600_000; // base64 chars (a year of spending log fits easily)
const MAX_RECORDS = 25_000;
const PULL_LIMIT = 500;

export async function spaceOf(request: Request): Promise<string> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!TOKEN_RE.test(token)) throw new FlyerError(401, "sync token missing or malformed");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface Change {
  kind: string;
  id: string;
  updated_at: number;
  deleted: boolean;
  payload: string | null;
}

function validChange(raw: Record<string, unknown>, i: number): Change {
  const kind = String(raw?.kind ?? "");
  const id = String(raw?.id ?? "");
  const updated = Number(raw?.updated_at);
  const deleted = raw?.deleted === true;
  const payload = typeof raw?.payload === "string" ? raw.payload : null;
  if (!KINDS.includes(kind)) throw new FlyerError(400, `change ${i}: unknown kind`);
  if (!ID_RE.test(id)) throw new FlyerError(400, `change ${i}: id must be 16-64 hex characters`);
  if (!Number.isSafeInteger(updated) || updated < 1_600_000_000_000 || updated > Date.now() + 86_400_000) {
    throw new FlyerError(400, `change ${i}: updated_at must be a recent time in ms`);
  }
  if (!deleted && (!payload || payload.length > MAX_PAYLOAD || !/^[A-Za-z0-9+/=]+$/.test(payload))) {
    throw new FlyerError(400, `change ${i}: payload must be base64, at most ${MAX_PAYLOAD} characters`);
  }
  return { kind, id, updated_at: updated, deleted, payload: deleted ? null : payload };
}

export async function push(db: D1Database, space: string, body: { changes?: unknown }) {
  const raw = Array.isArray(body.changes) ? (body.changes as Record<string, unknown>[]) : null;
  if (!raw || raw.length > MAX_CHANGES) throw new FlyerError(400, `changes must be a list of at most ${MAX_CHANGES}`);
  const changes = raw.map(validChange);
  if (!changes.length) return { seq: await currentSeq(db, space), accepted: 0 };
  const now = new Date().toISOString();

  // How many of these are new records (one row read per change, instead of counting the whole space every time).
  const keys = [...new Set(changes.map((c) => JSON.stringify([c.kind, c.id])))];
  const known = await db
    .prepare(
      `SELECT COUNT(*) AS n, (SELECT records FROM sync_spaces WHERE space = ?1) AS records FROM json_each(?2) j
        WHERE EXISTS (SELECT 1 FROM sync_records r WHERE r.space = ?1 AND r.kind = json_extract(j.value, '$[0]') AND r.id = json_extract(j.value, '$[1]'))`
    )
    .bind(space, `[${keys.join(",")}]`)
    .first<{ n: number; records: number | null }>();
  const added = keys.length - (known?.n ?? 0);
  if (added > 0 && (known?.records ?? 0) + added > MAX_RECORDS) throw new FlyerError(413, "too many synced records");

  // One batch (a transaction) takes the change numbers AND stores the records. Taken separately, another device could
  // store later numbers first, and a device pulling in between would move past this one's records for good.
  const n = changes.length;
  const [reserved, ...results] = await db.batch<{ seq: number }>([
    db
      .prepare(
        `INSERT INTO sync_spaces (space, seq, records, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(space) DO UPDATE SET seq = seq + excluded.seq, records = records + excluded.records, last_seen = excluded.last_seen
         RETURNING seq`
      )
      .bind(space, n, added, now),
    ...changes.map((c, i) =>
      db
        .prepare(
          `INSERT INTO sync_records (space, kind, id, updated_at, deleted, payload, seq)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT seq FROM sync_spaces WHERE space = ?1) - ?7)
           ON CONFLICT(space, kind, id) DO UPDATE SET
             updated_at = excluded.updated_at, deleted = excluded.deleted, payload = excluded.payload, seq = excluded.seq
           WHERE excluded.updated_at > sync_records.updated_at`
        )
        .bind(space, c.kind, c.id, c.updated_at, c.deleted ? 1 : 0, c.payload, n - 1 - i)
    ),
  ]);
  const accepted = results.reduce((sum, r) => sum + (r.meta?.changes ? 1 : 0), 0);
  return { seq: reserved.results[0].seq, accepted };
}

/**
 * Who may use a space. A household's space: only a device that's still in that household (deviceOf has already refused
 * removed devices and paused households), because a removed device keeps the household's sync key. Any other space:
 * any device in a household, so strangers can't store things here (when REQUIRE_DEVICE is on).
 */
export async function checkAccess(db: D1Database, space: string, device: DeviceAuth | null, requireDevice: boolean) {
  const owner = await db.prepare("SELECT id FROM households WHERE sync_space = ?1").bind(space).first<{ id: string }>();
  if (owner ? device?.household_id === owner.id : device || !requireDevice) return;
  if (!device) throw new HouseholdError(401, "Update Foooood on this device to keep syncing.", "device_required");
  throw new HouseholdError(403, "this sync key belongs to another household", "wrong_household");
}

async function currentSeq(db: D1Database, space: string) {
  return (await db.prepare("SELECT seq FROM sync_spaces WHERE space = ?1").bind(space).first<{ seq: number }>())?.seq ?? 0;
}

export async function pull(db: D1Database, space: string, sinceRaw: string | null) {
  const since = Math.max(0, Math.floor(Number(sinceRaw ?? 0)) || 0);
  const rows = await db
    .prepare(
      `SELECT kind, id, updated_at, deleted, payload, seq FROM sync_records
        WHERE space = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3`
    )
    .bind(space, since, PULL_LIMIT + 1)
    .all<{ kind: string; id: string; updated_at: number; deleted: number; payload: string | null; seq: number }>();
  const more = rows.results.length > PULL_LIMIT;
  const records = rows.results.slice(0, PULL_LIMIT).map((r) => ({ ...r, deleted: r.deleted === 1 }));
  const seq = records.length ? records[records.length - 1].seq : since;
  if (records.length) {
    // Once a day is enough to know a space is in use.
    const now = new Date().toISOString();
    await db.prepare("UPDATE sync_spaces SET last_seen = ?2 WHERE space = ?1 AND last_seen < ?3").bind(space, now, now.slice(0, 10)).run();
  }
  return { records, seq, more };
}
