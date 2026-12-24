// Households step 2 (H3): each household has its own channel list. Tonight, Top picks, search flags, the channel
// list, suggestions and Subscribe use it; channels two households share are fetched once; limits hold; the owner's
// household keeps today's channels; a deleted household's channels stop being fetched unless someone else has them.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { sha256 } from "../src/household";
import { ALL_CHANNELS_LIMIT, HOUSEHOLD_CHANNEL_LIMIT } from "../src/scope";
import { UNITS_GUARD } from "../src/feed";
import { ptDay } from "../src/quota";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const MIGRATIONS = ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"];
const raw = new Database(":memory:");
// Like production: the owner's household exists and has channels before 0024 runs.
const id = (n: number) => `UC${String(n).padStart(22, "0")}`;
const A = id(1), B = id(2), C = id(3), D = id(4); // A, B: owner's; C: a suggestion; D: found by search
for (const m of MIGRATIONS) {
  if (m === "0024_household_channels.sql") {
    raw.exec(`INSERT INTO households (id, name, address_hash, is_admin, created_at) VALUES ('owner', 'Thakkar Home', 'h1', 1, '2026-12-01')`);
    raw.exec(`INSERT INTO channels (id, name, approved, enabled, uploads_playlist_id) VALUES
      ('${A}', 'Your Food Lab', 1, 1, 'UUa'), ('${B}', 'Ranveer Brar', 1, 1, 'UUb'), ('${id(9)}', 'Old wrong match', 0, 0, 'UUz')`);
  }
  raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
}
raw.exec(`INSERT INTO channels (id, name, approved, enabled, suggested, uploads_playlist_id, subscriber_count) VALUES
  ('${C}', 'Hebbars Kitchen', 0, 0, 1, 'UUc', 9000000), ('${D}', 'Found Channel', 0, 0, 1, 'UUd', 100)`);
raw.exec(`INSERT INTO channel_suggestions (name, region, channel_id, checked_at) VALUES ('Hebbars Kitchen', 'indian', '${C}', datetime('now'))`);
// Everything was read a moment ago, so Tonight doesn't go to YouTube unless asked to.
raw.exec(`UPDATE channels SET uploads_checked_at = datetime('now'), logo_checked_at = datetime('now')`);
const now = Date.now();
const vid = (v: string, ch: string, hoursAgo: number) =>
  raw
    .prepare(
      `INSERT INTO videos (id, channel_id, channel_title, title, duration_seconds, view_count, published_at, expires_at)
       VALUES (?, ?, 'x', ?, 900, 1000, ?, ?)`
    )
    .run(v, ch, `Paneer dish ${v}`, new Date(now - hoursAgo * 3600_000).toISOString(), new Date(now + 20 * 86400_000).toISOString());
vid("va1", A, 2); vid("va2", A, 5); vid("vb1", B, 3); vid("vc1", C, 4); vid("vd1", D, 6);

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
const env: any = { DB, YOUTUBE_API_KEY: "k", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };

const playlistReads: string[] = [];
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  if (u.pathname.endsWith("/playlistItems")) playlistReads.push(u.searchParams.get("playlistId") ?? "");
  return new Response(JSON.stringify({ items: [] }));
}) as typeof fetch;

const key = (n: number) => n.toString(16).padStart(64, "c");
const OWNER_MAC = key(1), FRIEND = key(2);
const addDevice = async (household: string, k: string) =>
  raw
    .prepare("INSERT INTO devices (id, household_id, name, key_hash, created_at) VALUES (?, ?, 'd', ?, '2026-12-01')")
    .run(crypto.randomUUID(), household, await sha256(k));
raw.exec(`INSERT INTO households (id, name, address_hash, is_admin, invited_by, created_at) VALUES ('friend', 'Patels', 'h2', 0, 'owner', '2026-12-20')`);

const call = async (method: string, path: string, opts: { device?: string; body?: unknown } = {}) => {
  const headers: Record<string, string> = {};
  if (opts.device) headers["x-foooood-device"] = opts.device;
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const ids = (r: any) => [...r.body.picks, ...r.body.results].map((v: any) => v.id).sort().join(",");
const approved = (c: string) => (raw.prepare("SELECT approved FROM channels WHERE id = ?").get(c) as any).approved;

const main = async () => {
  await addDevice("owner", OWNER_MAC);
  await addDevice("friend", FRIEND);

  // ---- the owner's household keeps today's channels (copied by the migration)
  const ownerList = raw.prepare("SELECT channel_id FROM household_channels WHERE household_id = 'owner' ORDER BY channel_id").all().map((r: any) => r.channel_id);
  ok(ownerList.join() === [A, B].join(), "migration copies the owner's channels (not disabled ones) to the owner's household");

  let r = await call("GET", "/v1/tonight?limit=20", { device: OWNER_MAC });
  ok(r.status === 200 && ids(r) === "va1,va2,vb1", `owner's Tonight unchanged (${ids(r)})`);
  r = await call("GET", "/v1/tonight?limit=20");
  ok(ids(r) === "va1,va2,vb1", "no device yet: the owner's household list");

  // ---- an invited household starts empty
  r = await call("GET", "/v1/tonight?limit=20", { device: FRIEND });
  ok(r.status === 200 && ids(r) === "" && r.body.channels_total === 0, "invited household starts with no channels");
  r = await call("GET", "/v1/channels", { device: FRIEND });
  ok(r.body.channels.length === 0, "its channel list is empty (others' channels aren't shown)");
  r = await call("GET", "/v1/channels/suggested", { device: FRIEND });
  ok(r.body.channels.map((c: any) => c.id).join() === C, "suggestions show to the new household");

  // ---- subscribing: only that household; a new channel is read now, a shared one isn't read again
  r = await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: C } });
  ok(r.status === 200 && approved(C) === 1, "friend subscribes to a suggestion: now fetched for everyone who has it");
  ok((raw.prepare("SELECT uploads_checked_at FROM channels WHERE id = ?").get(C) as any).uploads_checked_at === null, "a channel nobody had is read on the next load");
  r = await call("GET", "/v1/tonight?limit=20", { device: FRIEND });
  ok(ids(r) === "vc1" && playlistReads.join() === "UUc", `friend sees only its channel; only that channel was read (${ids(r)}; ${playlistReads})`);
  r = await call("GET", "/v1/tonight?limit=20", { device: OWNER_MAC });
  ok(ids(r) === "va1,va2,vb1", "owner doesn't see the friend's channel");
  r = await call("GET", "/v1/channels/suggested", { device: FRIEND });
  ok(r.body.channels.length === 0, "a channel on your list isn't suggested any more");
  r = await call("GET", "/v1/channels/suggested", { device: OWNER_MAC });
  ok(r.body.channels.map((c: any) => c.id).join() === C, "…but still is for the owner, who doesn't follow it");

  const before = (raw.prepare("SELECT uploads_checked_at FROM channels WHERE id = ?").get(A) as any).uploads_checked_at;
  r = await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: A } });
  ok(r.status === 200 && (raw.prepare("SELECT uploads_checked_at FROM channels WHERE id = ?").get(A) as any).uploads_checked_at === before, "a channel someone already follows isn't read again (shared)");
  r = await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: D } });
  ok(r.status === 200, "any channel found by search can be added, not only suggestions");
  r = await call("GET", "/v1/channels", { device: FRIEND });
  ok(r.body.channels.map((c: any) => c.id).sort().join() === [A, C, D].join() && r.body.channels.every((c: any) => c.approved === 1 && c.enabled === 1), "friend's channel list: its three, all marked subscribed");
  r = await call("GET", "/v1/tonight?limit=20&picks=10", { device: FRIEND });
  ok(ids(r) === "va1,va2,vc1,vd1", `friend's Tonight: its three channels (${ids(r)})`);

  // ---- unsubscribing: off the list; nobody left → no longer fetched; shared → still fetched
  r = await call("POST", "/v1/channels/unsubscribe", { device: FRIEND, body: { id: A } });
  ok(r.status === 200 && approved(A) === 1, "friend drops a shared channel: still fetched for the owner");
  r = await call("POST", "/v1/channels/unsubscribe", { device: FRIEND, body: { id: D } });
  ok(r.status === 200 && approved(D) === 0, "friend drops a channel nobody else has: no longer fetched");
  ok((await call("POST", "/v1/channels/unsubscribe", { device: FRIEND, body: { id: B } })).status === 404, "can't remove a channel that isn't on your list");
  r = await call("POST", "/v1/channels/unsubscribe", { device: OWNER_MAC, body: { id: B } });
  ok(r.status === 200 && approved(B) === 0, "the owner can now drop any channel, not only suggestions");
  await call("POST", "/v1/channels/subscribe", { device: OWNER_MAC, body: { id: B } });
  ok(approved(B) === 1, "…and add it back");

  // ---- limits
  for (let n = 100; n < 100 + HOUSEHOLD_CHANNEL_LIMIT; n++) {
    raw.prepare("INSERT INTO channels (id, name, approved, enabled, suggested, uploads_playlist_id) VALUES (?, 'c', 0, 0, 1, 'UUq')").run(id(n));
  }
  let added = 1; // C
  for (let n = 100; n < 100 + HOUSEHOLD_CHANNEL_LIMIT - 1; n++) {
    if ((await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: id(n) } })).status === 200) added++;
    raw.exec(`DELETE FROM household_quota`); // the daily subscribe cap isn't what's being tested here
  }
  r = await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: id(100 + HOUSEHOLD_CHANNEL_LIMIT - 1) } });
  ok(added === HOUSEHOLD_CHANNEL_LIMIT && r.status === 409 && r.body.error === "limit", `an invited household stops at ${HOUSEHOLD_CHANNEL_LIMIT} channels (${added}; ${r.body.message})`);
  ok((await call("POST", "/v1/channels/subscribe", { device: FRIEND, body: { id: C } })).status === 200, "re-subscribing to one you have is fine at the limit");
  r = await call("POST", "/v1/channels/subscribe", { device: OWNER_MAC, body: { id: id(100 + HOUSEHOLD_CHANNEL_LIMIT - 1) } });
  ok(r.status === 200, "the owner's household has no channel limit");
  raw.exec(`DELETE FROM household_quota`); // the daily subscribe cap (20) isn't what's being tested here

  const live = (raw.prepare("SELECT COUNT(*) AS n FROM channels WHERE approved = 1 AND enabled = 1").get() as any).n;
  for (let n = 0; n < ALL_CHANNELS_LIMIT - live; n++) {
    raw.prepare("INSERT INTO channels (id, name, approved, enabled, uploads_playlist_id) VALUES (?, 'f', 1, 1, 'UUf')").run(id(1000 + n));
  }
  raw.prepare("INSERT INTO channels (id, name, approved, enabled, suggested, uploads_playlist_id) VALUES (?, 'new', 0, 0, 1, 'UUn')").run(id(5000));
  r = await call("POST", "/v1/channels/subscribe", { device: OWNER_MAC, body: { id: id(5000) } });
  ok(r.status === 409 && r.body.error === "limit", `at most ${ALL_CHANNELS_LIMIT} different channels across everyone`);
  ok((await call("POST", "/v1/channels/subscribe", { device: OWNER_MAC, body: { id: id(101) } })).status === 200, "…but a channel someone already follows can still be added");
  raw.exec(`DELETE FROM channels WHERE name = 'f'`);

  // ---- Refresh: any household, any time; otherwise channels are re-read after 30 minutes
  playlistReads.length = 0;
  r = await call("GET", "/v1/tonight?limit=20&fresh=1", { device: FRIEND });
  const firstReads = playlistReads.length;
  ok(r.status === 200 && firstReads === HOUSEHOLD_CHANNEL_LIMIT, `friend's Refresh reads its ${HOUSEHOLD_CHANNEL_LIMIT} channels (${firstReads})`);
  r = await call("GET", "/v1/tonight?limit=20&fresh=1", { device: FRIEND });
  ok(playlistReads.length === firstReads * 2, "a second Refresh right away reads again (no limit)");
  r = await call("GET", "/v1/tonight?limit=20", { device: FRIEND });
  ok(playlistReads.length === firstReads * 2, "a plain load reuses what was read in the last 30 minutes");
  raw.exec(`UPDATE channels SET uploads_checked_at = datetime('now', '-31 minutes')`);
  r = await call("GET", "/v1/tonight?limit=20", { device: FRIEND });
  ok(playlistReads.length === firstReads * 3, "after 30 minutes a plain load reads them again");
  raw.exec(`INSERT INTO quota_log (day, kind, count) VALUES ('${ptDay()}', 'units', ${UNITS_GUARD})
            ON CONFLICT(day, kind) DO UPDATE SET count = ${UNITS_GUARD}`);
  raw.exec(`UPDATE channels SET uploads_checked_at = datetime('now', '-60 minutes')`);
  r = await call("GET", "/v1/tonight?limit=20&fresh=1", { device: FRIEND });
  ok(playlistReads.length === firstReads * 3 && r.body.saving_quota === true, "near YouTube's daily limit: Refresh and hour-old channels reuse what was read");
  raw.exec(`DELETE FROM quota_log`);

  // ---- search flags: "your channel" means your household's
  raw.exec(`INSERT INTO search_cache (query, video_ids, expires_at) VALUES ('paneer dish', '["va1","vc1"]', '2099-01-01')`);
  r = await call("GET", "/v1/search?q=paneer%20dish", { device: FRIEND });
  const groups = Object.fromEntries(r.body.results.map((v: any) => [v.id, v.group]));
  ok(groups.vc1 === "channel" && groups.va1 === "other", `search: the friend's channel counts as its own, the owner's doesn't (${JSON.stringify(groups)})`);
  r = await call("GET", "/v1/search?q=paneer%20dish", { device: OWNER_MAC });
  const g2 = Object.fromEntries(r.body.results.map((v: any) => [v.id, v.group]));
  ok(g2.va1 === "channel" && g2.vc1 === "other", "…and the other way round for the owner");

  // ---- deleting a household: its channels stop being fetched, unless someone else follows them
  r = await call("POST", "/v1/household/delete", { device: FRIEND });
  ok(r.status === 200 && approved(C) === 0 && approved(id(101)) === 1 && approved(A) === 1, "deleted household: its own channels stop, shared ones stay");
  ok((raw.prepare("SELECT COUNT(*) AS n FROM household_channels WHERE household_id = 'friend'").get() as any).n === 0, "its channel list is gone");

  console.log(failures ? `${failures} FAILED` : "all passed");
  if (failures) process.exit(1);
};
main();
