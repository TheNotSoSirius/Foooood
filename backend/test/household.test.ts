// Households (Phase 5, step 1): invite-only households, devices added with a code and approval, the sync key handed
// over sealed (the server only passes the box), removal, leaving, deleting, and fixed daily caps per household.
import Database from "better-sqlite3";
import { useNewestPrices } from "./newest";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { HOUSEHOLD_CAPS } from "../src/household";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"]) {
  raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
}
// Products here count as already checked for meat (unchecked packaged food is hidden; see items.test.ts).
raw.function("norm", (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
raw.exec("CREATE TRIGGER checked AFTER INSERT ON products BEGIN INSERT OR IGNORE INTO item_names (name_norm, item, grp, organic, decided_at, source, meat_checked) VALUES (norm(NEW.name), norm(NEW.name), NULL, 0, '2000-01-01', 'fallback', 1); END");
const args = (sql: string, p: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(p.map((v, i) => [i + 1, v]))] : p);
const stmt = (sql: string, params: unknown[] = []): any => ({
  bind: (...p: unknown[]) => stmt(sql, p),
  run: async () => ({ meta: { changes: raw.prepare(sql).run(...args(sql, params)).changes } }),
  all: async () => ({ results: raw.prepare(sql).all(...args(sql, params)) }),
  first: async () => raw.prepare(sql).get(...args(sql, params)) ?? null,
  _run: () => {
    const s = raw.prepare(sql);
    return s.reader ? { results: s.all(...args(sql, params)), meta: {} } : { meta: { changes: s.run(...args(sql, params)).changes } };
  },
});
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };

// Fake US Census geocoder: knows two homes; "DOWN" makes it fail.
let censusDown = false;
const censusCalls: string[] = [];
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  if (u.hostname === "geocoding.geo.census.gov") {
    const a = u.searchParams.get("address") ?? "";
    censusCalls.push(a);
    if (censusDown) return new Response("busy", { status: 503 });
    const homes: Record<string, any> = {
      "smith": { matchedAddress: "100 MAIN ST, BLOOMINGDALE, IL, 60108", coordinates: { x: -88.0812345, y: 41.9512345 }, addressComponents: { zip: "60108" } },
      "patel": { matchedAddress: "5 OAK AVE, EDISON, NJ, 08817", coordinates: { x: -74.4123, y: 40.5187 }, addressComponents: { zip: "08817" } },
    };
    const key = Object.keys(homes).find((k) => a.toLowerCase().includes(k === "smith" ? "100 main" : "5 oak"));
    return new Response(JSON.stringify({ result: { addressMatches: key ? [homes[key]] : [] } }));
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const key = (n: number) => n.toString(16).padStart(64, "a");
const call = async (method: string, path: string, opts: { device?: string; admin?: boolean; body?: unknown } = {}) => {
  const headers: Record<string, string> = {};
  if (opts.device) headers["x-foooood-device"] = opts.device;
  if (opts.admin) headers.authorization = "Bearer tok";
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  // ---- bootstrap: the owner's household from an admin invite
  ok((await call("POST", "/admin/households/invite", { body: { admin: true } })).status === 401, "admin invite needs the admin token");
  let r = await call("POST", "/admin/households/invite", { admin: true, body: { admin: true } });
  const ownerCode = r.body.code as string;
  ok(r.status === 200 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(ownerCode) && r.body.admin === true, `admin invite code (${ownerCode})`);
  ok(!JSON.stringify(raw.prepare("SELECT * FROM invites").all()).includes(ownerCode), "codes are stored hashed");

  const MAC = key(1), PHONE = key(2), NEWBIE = key(3), NEWBIE2 = key(4);
  const space = "b".repeat(64);
  r = await call("POST", "/v1/household/join", { body: { code: ownerCode.toLowerCase().replace("-", " "), household_name: "Thakkar Home", address: "100 Main St, Bloomingdale, IL 60108", device_name: "Mac", device_key: MAC, sync_space: space } });
  ok(r.status === 200 && r.body.household.is_admin === true && r.body.household.zip === "60108", `owner's household created, admin, ZIP from the Census match (${JSON.stringify(r.body).slice(0, 140)})`);
  const owner = r.body.household.id;
  const hrow = raw.prepare("SELECT * FROM households WHERE id = ?").get(owner) as any;
  ok(hrow.lat === 41.95 && hrow.lng === -88.08 && hrow.sync_space === space, "rough location (2 decimals) and the sync space kept");
  ok(!JSON.stringify(hrow).includes("MAIN ST"), "the address itself isn't stored, only a keyed fingerprint");
  ok((await call("POST", "/v1/household/join", { body: { code: ownerCode, household_name: "x", address: "100 Main St", device_key: key(9) } })).status === 410, "an invite works once");

  // ---- adding the owner's iPhone: code → request → approve (sealed key) → status hands it over once
  r = await call("POST", "/v1/household/device-code", { device: MAC });
  const six = r.body.code as string;
  ok(/^\d{6}$/.test(six), `6-digit device code (${six})`);
  ok((await call("POST", "/v1/household/device-code")).status === 401, "device codes need a device in the household");
  r = await call("POST", "/v1/household/device-request", { body: { code: six, device_name: "iPhone", device_key: PHONE, public_key: "Q".repeat(44) } });
  const reqId = r.body.request_id;
  ok(r.status === 200 && reqId, "iPhone asks to join with the code");
  r = await call("POST", "/v1/household/device-request/status", { body: { request_id: reqId, device_key: PHONE } });
  ok(r.body.status === "pending", "waits for approval");
  ok((await call("POST", "/v1/household/device-request/status", { body: { request_id: reqId, device_key: key(77) } })).status === 404, "only the asking device can see its request");
  r = await call("GET", "/v1/household", { device: MAC });
  ok(r.body.pending.length === 1 && r.body.pending[0].public_key === "Q".repeat(44) && r.body.pending[0].device_name === "iPhone", "Mac sees the request with the iPhone's public key");
  ok((await call("POST", "/v1/household/device-request", { body: { code: six, device_name: "Other", device_key: key(55), public_key: "R".repeat(44) } })).status === 410, "the code is taken once a device asked");
  r = await call("POST", "/v1/household/approve", { device: MAC, body: { request_id: reqId, sealed_key: "S".repeat(80), ephemeral_key: "E".repeat(44) } });
  ok(r.status === 200, "Mac approves, leaving the sync key sealed for the iPhone");
  r = await call("POST", "/v1/household/device-request/status", { body: { request_id: reqId, device_key: PHONE } });
  ok(r.body.status === "approved" && r.body.sealed_key === "S".repeat(80) && r.body.ephemeral_key === "E".repeat(44) && r.body.household.id === owner, "iPhone gets the sealed key and its household");
  r = await call("POST", "/v1/household/device-request/status", { body: { request_id: reqId, device_key: PHONE } });
  ok(r.body.status === "approved" && !r.body.sealed_key, "the sealed key is handed over once");
  r = await call("GET", "/v1/household", { device: PHONE });
  ok(r.status === 200 && r.body.devices.length === 2 && r.body.devices.find((d: any) => d.this_device).name === "iPhone", "iPhone is in: two devices");

  // ---- invite another household (owner only), join, the same home can't join twice
  ok((await call("POST", "/v1/household/invite")).status === 401, "inviting needs a device");
  // Only the main device (the owner's MacBook, the household's first device) adds devices and invites households.
  r = await call("GET", "/v1/household", { device: PHONE });
  ok(r.body.can_add_devices === false && r.body.can_invite_households === false && r.body.primary_device === "Mac" && r.body.pending.length === 0,
     "the iPhone sees who the main device is and can't add devices or invite households");
  r = await call("GET", "/v1/household", { device: MAC });
  ok(r.body.can_add_devices === true && r.body.can_invite_households === true && r.body.devices.find((d: any) => d.this_device).is_primary === true, "the Mac is the main device");
  ok((await call("POST", "/v1/household/invite", { device: PHONE })).status === 403, "the owner's iPhone can't invite households");
  ok((await call("POST", "/v1/household/device-code", { device: PHONE })).status === 403, "…or make device codes");
  ok((await call("POST", "/v1/household/devices/remove", { device: PHONE, body: { device_id: "x" } })).status === 403, "…or remove devices");
  ok((await call("POST", "/v1/household/invited/pause", { device: PHONE, body: { household_id: "x", paused: true } })).status === 403, "…or pause households");
  r = await call("POST", "/v1/household/invite", { device: MAC });
  const friendCode = r.body.code;
  ok(r.status === 200 && friendCode, "owner's household invites another");
  censusDown = true;
  r = await call("POST", "/v1/household/join", { body: { code: friendCode, household_name: "Patels", address: "5 Oak Ave, Edison NJ", device_name: "iPhone", device_key: NEWBIE } });
  ok(r.status === 503 && r.body.error === "address_unavailable", "address service down: a clear error, invite not used");
  censusDown = false;
  r = await call("POST", "/v1/household/join", { body: { code: friendCode, household_name: "Patels", address: "1 Nowhere Rd", device_name: "iPhone", device_key: NEWBIE } });
  ok(r.status === 422 && r.body.error === "address_not_found", "unknown address refused");
  r = await call("POST", "/v1/household/join", { body: { code: friendCode, household_name: "Patels", address: "5 Oak Ave, Edison NJ", device_name: "iPhone", device_key: NEWBIE } });
  ok(r.status === 200 && r.body.household.is_admin === false && r.body.household.zip === "08817", "friend's household joins (not admin)");
  const friend = r.body.household.id;
  r = await call("POST", "/admin/households/invite", { admin: true, body: {} });
  r = await call("POST", "/v1/household/join", { body: { code: r.body.code, household_name: "Again", address: "100 MAIN STREET Bloomingdale", device_key: NEWBIE2 } });
  ok(r.status === 409 && r.body.error === "home_taken", "the same home can't start a second household");
  ok((await call("POST", "/v1/household/invite", { device: NEWBIE })).status === 403, "an invited household can't invite others");
  r = await call("GET", "/v1/household", { device: NEWBIE });
  ok(r.body.can_add_devices === true && r.body.can_invite_households === false, "the new household's first device is its main device: adds devices, can't invite households");
  r = await call("POST", "/v1/household/device-code", { device: NEWBIE });
  ok(r.status === 200 && Date.parse(r.body.expires_at) - Date.now() > 23 * 3600_000, "device codes last a day (they're sent by message)");

  r = await call("GET", "/v1/household", { device: MAC });
  ok(r.body.invited.length === 1 && r.body.invited[0].name === "Patels" && r.body.invited[0].devices === 1, "owner sees the households they invited");
  r = await call("GET", "/v1/household", { device: NEWBIE });
  ok(r.body.invited.length === 0 && r.body.household.name === "Patels", "others only see their own household");

  // ---- caps per household
  const caps = HOUSEHOLD_CAPS.channel_search;
  for (let i = 0; i < caps; i++) raw.prepare(
    "INSERT INTO household_quota (day, household_id, kind, count) VALUES (?, ?, 'channel_search', 1) ON CONFLICT(day, household_id, kind) DO UPDATE SET count = count + 1"
  ).run(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()), friend);
  r = await call("GET", "/v1/channels/find?q=hebbars", { device: NEWBIE });
  ok(r.status === 429 && r.body.error === "household_limit", "a household past its daily cap is refused");
  r = await call("GET", "/v1/channels/find?q=a", { device: MAC });
  ok(r.status !== 429, "another household's cap is untouched");

  // ---- match / shelf caps count Claude calls, not lookups: known prices keep showing past the cap
  const ptToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  const setUsed = (kind: string, n: number) => raw.prepare(
    "INSERT INTO household_quota (day, household_id, kind, count) VALUES (?, ?, ?, ?) ON CONFLICT(day, household_id, kind) DO UPDATE SET count = excluded.count"
  ).run(ptToday, friend, kind, n);
  const usedNow = (kind: string) => (raw.prepare("SELECT count FROM household_quota WHERE day = ? AND household_id = ? AND kind = ?").get(ptToday, friend, kind) as any)?.count ?? 0;
  const seen = new Date().toISOString();
  for (const [id, name] of [[901, "Avocado"], [902, "Hass Avocado"]] as const) {
    raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, size_text, updated_at) VALUES (?, 'aldi', ?, ?, '1 ct', ?)").run(id, `s${id}`, name, seen);
    raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, unit_price, unit_basis, source, observed_at) VALUES (?, 'aldi', 'x', 0.79, 0.79, 'each', 'collector', ?)").run(id, seen);
  }
  useNewestPrices(raw);
  raw.prepare("INSERT INTO match_verdicts (item_key, cand_key, verdict, source, decided_at) VALUES ('avocado', 'aldi|avocado|1 ct', 'yes', 'claude', ?)").run(seen);
  raw.prepare("INSERT INTO shelf_life (item_key, days, storage, tip, section, decided_at) VALUES ('avocado', 4, 'counter', NULL, 'produce', ?)").run(seen);
  env.ANTHROPIC_API_KEY = "sk-test"; // the fake fetch answers 404: a call that's allowed is counted, then fails softly
  const wanted = { items: [{ key: "avocado", name: "Avocado" }] };
  setUsed("match", HOUSEHOLD_CAPS.match);
  r = await call("POST", "/v1/match", { device: NEWBIE, body: wanted });
  ok(r.status === 200 && r.body.items[0].matches.length === 1 && r.body.items[0].maybe.length === 1 && r.body.capped === true,
     "past the match cap: known prices still come back, new products wait as maybe");
  r = await call("POST", "/v1/plan", { device: NEWBIE, body: { items: [{ key: "avocado", name: "Avocado", amounts: [] }], threshold: 5 } });
  ok(r.status === 200 && r.body.stores.length === 1, "…and Where to Buy still works");
  ok(usedNow("match") === HOUSEHOLD_CAPS.match, "a refused Claude call isn't counted");
  setUsed("match", 0);
  await call("POST", "/v1/match", { device: NEWBIE, body: wanted });
  ok(usedNow("match") === 1, "a Claude call counts once");
  raw.prepare("INSERT INTO match_verdicts (item_key, cand_key, verdict, source, decided_at) VALUES ('avocado', 'aldi|hass avocado|1 ct', 'yes', 'claude', ?)").run(seen);
  for (let i = 0; i < 3; i++) await call("POST", "/v1/match", { device: NEWBIE, body: wanted });
  ok(usedNow("match") === 1, "looking up known prices is free");
  setUsed("shelf", HOUSEHOLD_CAPS.shelf);
  r = await call("POST", "/v1/shelf-life", { device: NEWBIE, body: { items: [{ key: "avocado", name: "Avocado" }, { key: "sourdough", name: "Sourdough" }] } });
  ok(r.status === 200 && r.body.items.length === 1 && r.body.items[0].section === "produce" && r.body.capped === true, "past the shelf cap: known items still come back");
  env.ANTHROPIC_API_KEY = "";

  // ---- pause and remove (owner), device removal, require device
  r = await call("POST", "/v1/household/invited/pause", { device: MAC, body: { household_id: friend, paused: true } });
  ok(r.status === 200 && (await call("GET", "/v1/household", { device: NEWBIE })).status === 403, "paused household is refused");
  await call("POST", "/v1/household/invited/pause", { device: MAC, body: { household_id: friend, paused: false } });
  ok((await call("GET", "/v1/household", { device: NEWBIE })).status === 200, "and back");
  ok((await call("POST", "/v1/household/invited/remove", { device: NEWBIE, body: { household_id: owner } })).status === 403, "only the owner removes households");

  const phoneId = (await call("GET", "/v1/household", { device: MAC })).body.devices.find((d: any) => d.name === "iPhone").id;
  // ---- renaming: yourself from any device, everyone from the main one
  const names = async () => (await call("GET", "/v1/household", { device: MAC })).body.devices.map((d: any) => d.name).join(", ");
  const rename = (device: string | undefined, device_id: string, name: unknown) => call("POST", "/v1/household/devices/rename", { device, body: { device_id, name } });
  const macId = (await call("GET", "/v1/household", { device: MAC })).body.devices.find((d: any) => d.this_device).id;
  ok((await rename(PHONE, phoneId, "  Kitchen\n iPhone ")).status === 200 && (await names()) === "Mac, Kitchen iPhone", "the iPhone renames itself (spaces tidied)");
  ok((await rename(PHONE, macId, "Hacked")).status === 403, "…but not another device");
  ok((await rename(MAC, phoneId, "Ravi’s phone 📱")).status === 200 && (await names()) === "Mac, Ravi’s phone 📱", "the main device renames any device");
  ok((await rename(MAC, macId, "Office")).status === 200 && (await call("GET", "/v1/household", { device: PHONE })).body.primary_device === "Office", "the main device's new name shows on the others");
  ok((await rename(MAC, phoneId, "   ")).status === 400 && (await rename(MAC, phoneId, 7)).status === 400, "an empty name is refused");
  ok((await rename(MAC, phoneId, "x".repeat(99))).body.name.length === 60, "long names are cut at 60");
  ok((await rename(NEWBIE, phoneId, "Theirs")).status === 404, "another household's device can't be renamed");
  ok((await rename(undefined, phoneId, "x")).status === 401, "renaming needs a device");
  r = await call("POST", "/v1/household/devices/remove", { device: MAC, body: { device_id: phoneId } });
  ok(r.status === 200 && (await call("GET", "/v1/household", { device: PHONE })).status === 401, "a removed device loses access right away");

  // ---- sync: only devices still in the household, though a removed one keeps the household's sync key
  const token = "e".repeat(64);
  const spaceId = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const mine = (raw.prepare("SELECT household_id AS h FROM devices WHERE revoked_at IS NULL AND is_primary = 1 ORDER BY created_at, rowid LIMIT 1").get() as any).h;
  const before = (raw.prepare("SELECT sync_space AS s FROM households WHERE id = ?").get(mine) as any).s;
  raw.prepare("UPDATE households SET sync_space = ? WHERE id = ?").run(spaceId, mine);
  const sync = async (device?: string, method = "GET") => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(device ? { "x-foooood-device": device } : {}) };
    const body = method === "POST" ? JSON.stringify({ changes: [{ kind: "shopping", id: "f".repeat(32), updated_at: Date.now(), deleted: true }] }) : undefined;
    const res = await worker.fetch(new Request(`https://w.test/v1/sync/${method === "POST" ? "push" : "pull?since=0"}`, { method, headers, body }), env);
    return res.status;
  };
  ok((await sync(MAC)) === 200 && (await sync(MAC, "POST")) === 200, "sync: a member device reads and writes");
  ok((await sync(PHONE)) === 401 && (await sync(PHONE, "POST")) === 401, "sync: a removed device can't, even with the sync key");
  ok((await sync()) === 401, "sync: the key alone isn't enough for a household's lists");
  ok((await sync(NEWBIE)) === 403, "sync: another household's device can't");
  raw.prepare("UPDATE households SET status = 'paused' WHERE id = ?").run(mine);
  ok((await sync(MAC)) === 403, "sync: a paused household stops");
  raw.prepare("UPDATE households SET status = 'active' WHERE id = ?").run(mine);
  raw.prepare("UPDATE households SET sync_space = ? WHERE id = ?").run(before, mine);
  ok((await sync()) === 200, "sync: a space without a household is open while REQUIRE_DEVICE is off");

  env.REQUIRE_DEVICE = "1";
  ok((await sync()) === 401 && (await sync(MAC)) === 200, "REQUIRE_DEVICE: no device, no sync space");
  ok((await call("GET", "/v1/stores")).status === 401, "REQUIRE_DEVICE: no device, no app calls");
  ok((await call("GET", "/v1/stores", { device: MAC })).status === 200, "REQUIRE_DEVICE: a member device is fine");
  ok((await call("GET", "/health")).status === 200, "health stays open");
  env.REQUIRE_DEVICE = undefined;

  // ---- leave and delete
  raw.prepare("INSERT INTO sync_spaces (space, seq, records, created_at, last_seen) VALUES (?, 1, 1, 'x', 'x')").run("c".repeat(64));
  raw.prepare("UPDATE households SET sync_space = ? WHERE id = ?").run("c".repeat(64), friend);
  raw.prepare("INSERT INTO sync_records (space, kind, id, updated_at, deleted, payload, seq) VALUES (?, 'shopping', ?, 1, 0, 'AA==', 1)").run("c".repeat(64), "d".repeat(16));
  r = await call("POST", "/v1/household/leave", { device: NEWBIE });
  ok(r.status === 200 && r.body.household_deleted === true, "the last device leaving deletes the household");
  ok(!raw.prepare("SELECT 1 FROM households WHERE id = ?").get(friend) && !raw.prepare("SELECT 1 FROM sync_records WHERE space = ?").get("c".repeat(64)),
     "…with its synced data");
  r = await call("POST", "/v1/household/delete", { device: MAC });
  ok(r.status === 200 && !raw.prepare("SELECT 1 FROM households").get() && !raw.prepare("SELECT 1 FROM devices").get(), "delete household: everything goes");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
