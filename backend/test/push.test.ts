// Fewer YouTube reads (2026-12-22): new uploads come from the channel's free feed and from push notifications;
// the paid uploads list only for a channel's first read or when its feed fails; view counts from the feed.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import worker from "../src/index";
import { pushMaintenance } from "../src/push";
import { parseFeed } from "../src/ytfeed";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const MIGRATIONS = ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"];
const raw = new Database(":memory:");
for (const m of MIGRATIONS) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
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

const id = (n: number) => `UC${String(n).padStart(22, "0")}`;
const A = id(1), B = id(2), X = id(3);
raw.exec(`INSERT INTO channels (id, name, approved, enabled, uploads_playlist_id, uploads_checked_at, logo_checked_at) VALUES
  ('${A}', 'Your Food Lab', 1, 1, 'UUa', datetime('now', '-2 hours'), datetime('now')),
  ('${B}', 'New Channel', 1, 1, 'UUb', NULL, datetime('now')),
  ('${X}', 'Not followed', 0, 0, 'UUx', NULL, datetime('now'))`);
const iso = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const in20d = new Date(Date.now() + 20 * 86400_000).toISOString();
raw.prepare(`INSERT INTO videos (id, channel_id, channel_title, title, duration_seconds, view_count, published_at, fetched_at, expires_at)
             VALUES ('va1', ?, 'YFL', 'Paneer tikka', 900, 100, ?, ?, ?)`).run(A, iso(30), iso(48), in20d);

const feedXml = (ch: string, entries: { v: string; views: number; h: number }[]) =>
  `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">` +
  entries.map((e) => `<entry><id>yt:video:${e.v}</id><yt:videoId>${e.v}</yt:videoId><yt:channelId>${ch}</yt:channelId>` +
    `<published>${iso(e.h)}</published><media:group><media:community><media:statistics views="${e.views}"/></media:community></media:group></entry>`).join("") +
  `</feed>`;

const calls: string[] = [];
const hub: URLSearchParams[] = [];
let feedDown = false;
const FEEDS: Record<string, string> = { [A]: feedXml(A, [{ v: "va1", views: 500, h: 30 }, { v: "va9", views: 40, h: 1 }]) };
const video = (v: string, ch: string) => ({
  id: v, snippet: { channelId: ch, channelTitle: "c", title: `Dal ${v}`, publishedAt: iso(1), thumbnails: {} },
  contentDetails: { duration: "PT12M" }, statistics: { viewCount: "40" },
});
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const u = new URL(input);
  if (u.hostname === "pubsubhubbub.appspot.com") {
    hub.push(new URLSearchParams(String(init?.body)));
    return new Response(null, { status: 202 });
  }
  if (u.pathname === "/feeds/videos.xml") {
    const ch = u.searchParams.get("channel_id")!;
    calls.push(`feed:${ch === A ? "A" : ch === B ? "B" : ch}`);
    if (feedDown) return new Response("busy", { status: 500 });
    return new Response(FEEDS[ch] ?? feedXml(ch, []));
  }
  const path = u.pathname.split("/").pop()!;
  if (path === "playlistItems") {
    calls.push(`playlist:${u.searchParams.get("playlistId")}`);
    const pl = u.searchParams.get("playlistId");
    return new Response(JSON.stringify({ items: pl === "UUb" ? [{ contentDetails: { videoId: "vb1", videoPublishedAt: iso(5) } }] : [] }));
  }
  if (path === "videos") {
    const ids = u.searchParams.get("id")!.split(",");
    calls.push(`videos:${ids.join("+")}`);
    return new Response(JSON.stringify({ items: ids.map((v) => video(v, v.startsWith("vb") ? B : A)) }));
  }
  if (path === "channels") return new Response(JSON.stringify({ items: [] }));
  calls.push(`other:${u.hostname}${u.pathname}`);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const env: any = { DB, YOUTUBE_API_KEY: "k", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "t" };
const call = async (method: string, path: string, opts: { body?: string; headers?: Record<string, string> } = {}) =>
  worker.fetch(new Request(`https://w.test${path}`, { method, body: opts.body, headers: opts.headers }), env);
const units = () => (raw.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM quota_log WHERE kind = 'units'").get() as any).n;
const views = (v: string) => (raw.prepare("SELECT view_count FROM videos WHERE id = ?").get(v) as any)?.view_count;

const main = async () => {
  ok(parseFeed(FEEDS[A]).map((e) => `${e.videoId}:${e.views}`).join() === "va1:500,va9:40", "feed parsed: video ids and view counts");

  // ---- Tonight: the known channel from its free feed, the new one from the uploads list
  let r = await call("GET", "/v1/tonight?limit=20");
  let body: any = await r.json();
  ok(calls.includes("feed:A") && !calls.includes("playlist:UUa"), `known channel read from its free feed, not the paid list (${calls})`);
  ok(calls.includes("playlist:UUb") && !calls.includes("feed:B"), "a channel's first read uses the uploads list (up to 50 videos)");
  ok(calls.filter((c) => c.startsWith("videos:")).every((c) => !c.includes("va1")) && calls.some((c) => c.includes("va9")), `details only for the new video, not the known one (${calls.filter((c) => c.startsWith("videos"))})`);
  ok(views("va1") === 500, "known video's views updated from the feed, free");
  ok(units() === 3 && body.youtube_units === 3, `YouTube units: 1 uploads list + 2 details calls (${units()})`);
  ok(body.results.map((v: any) => v.id).sort().join() === "va1,va9,vb1", "Tonight shows all three");

  // ---- Refresh: feeds only, free
  calls.length = 0;
  const before = units();
  r = await call("GET", "/v1/tonight?limit=20&fresh=1");
  ok(calls.filter((c) => c.startsWith("feed:")).length === 2 && units() === before, `Refresh reads both feeds and costs no units (${calls})`);

  // ---- feed down: the paid list as a fallback; past the safety line, not even that
  feedDown = true;
  calls.length = 0;
  await call("GET", "/v1/tonight?limit=20&fresh=1");
  ok(calls.includes("playlist:UUa") && units() === before + 2, "feed down: falls back to the uploads list (1 unit each)");
  raw.exec(`INSERT INTO quota_log (day, kind, count) VALUES ('2000-01-01', 'x', 0)`);
  const day = (raw.prepare("SELECT day FROM quota_log WHERE kind = 'units'").get() as any).day;
  raw.prepare("UPDATE quota_log SET count = 8600 WHERE kind = 'units' AND day = ?").run(day);
  calls.length = 0;
  r = await call("GET", "/v1/tonight?limit=20&fresh=1");
  body = await r.json();
  ok(!calls.some((c) => c.startsWith("playlist:")) && body.saving_quota === true && r.status === 200, "near the daily limit: no paid reads, Tonight still works");
  raw.prepare("UPDATE quota_log SET count = 5 WHERE kind = 'units'").run();
  feedDown = false;

  // ---- push off (no secret): the cron only does backup feed reads
  raw.exec(`UPDATE channels SET uploads_checked_at = datetime('now', '-40 minutes')`);
  calls.length = 0;
  let m = await pushMaintenance(env);
  ok(hub.length === 0 && (m.feeds as any).checked === 2, `no secret: no push requests; backup feed reads (${JSON.stringify(m)})`);

  // ---- push on: subscribe, the hub checks back, notifications arrive
  env.PUSH_SECRET = "s3cret";
  m = await pushMaintenance(env);
  const topics = hub.map((h) => h.get("hub.topic")).sort();
  ok(hub.length === 2 && topics.join() === [A, B].map((c) => `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${c}`).join(), "asks the hub to push both followed channels (not the unfollowed one)");
  ok(hub[0].get("hub.callback") === "https://foooood-api.smitthakkar.workers.dev/push/youtube" && hub[0].get("hub.secret") === "s3cret" && hub[0].get("hub.mode") === "subscribe", "callback, secret and mode sent");
  await pushMaintenance(env);
  ok(hub.length === 2, "not asked again while waiting for the hub to confirm");

  const verify = (mode: string, ch: string, lease = 432000) =>
    call("GET", `/push/youtube?hub.mode=${mode}&hub.topic=${encodeURIComponent(`https://www.youtube.com/xml/feeds/videos.xml?channel_id=${ch}`)}&hub.challenge=abc123&hub.lease_seconds=${lease}`);
  r = await verify("subscribe", A);
  ok(r.status === 200 && (await r.text()) === "abc123", "hub's check answered with its challenge");
  const exp = (raw.prepare("SELECT push_expires_at FROM channels WHERE id = ?").get(A) as any).push_expires_at;
  ok(exp && Math.abs(Date.parse(exp) - Date.now() - 432000_000) < 60_000, "push marked on until the lease ends");
  ok((await verify("subscribe", X)).status === 404, "a channel nobody follows is refused");
  raw.exec(`UPDATE channels SET push_requested_at = NULL WHERE id = '${B}'`);
  ok((await verify("subscribe", B)).status === 404, "a subscription we didn't ask for is refused");

  // with push on, the feed is only checked every 3 hours
  raw.exec(`UPDATE channels SET uploads_checked_at = datetime('now', '-60 minutes')`);
  calls.length = 0;
  await call("GET", "/v1/tonight?limit=20");
  ok(!calls.includes("feed:A") && calls.includes("feed:B"), `push on: an hour-old channel isn't re-read; without push it is (${calls})`);

  const note = feedXml(A, [{ v: "vnew", views: 0, h: 0 }]);
  const sig = "sha1=" + createHmac("sha1", "s3cret").update(note).digest("hex");
  calls.length = 0;
  r = await call("POST", "/push/youtube", { body: note, headers: { "x-hub-signature": sig, "content-type": "application/atom+xml" } });
  ok(r.status === 204 && calls.includes("videos:vnew") && raw.prepare("SELECT 1 FROM videos WHERE id = 'vnew'").get(), "a signed notification stores the new video (1 details call)");
  calls.length = 0;
  const fake = feedXml(A, [{ v: "vfake", views: 0, h: 0 }]);
  r = await call("POST", "/push/youtube", { body: fake, headers: { "x-hub-signature": sig } });
  ok(r.status === 204 && calls.length === 0 && !raw.prepare("SELECT 1 FROM videos WHERE id = 'vfake'").get(), "a notification with a wrong signature is ignored");
  const other = feedXml(X, [{ v: "vx", views: 0, h: 0 }]);
  r = await call("POST", "/push/youtube", { body: other, headers: { "x-hub-signature": "sha1=" + createHmac("sha1", "s3cret").update(other).digest("hex") } });
  ok(r.status === 204 && calls.length === 0, "a notification for a channel nobody follows is ignored");
  r = await call("GET", "/v1/tonight?limit=20");
  body = await r.json();
  ok(body.results.some((v: any) => v.id === "vnew"), "the pushed video is on Tonight");

  // ---- renewals and stopping
  raw.exec(`UPDATE channels SET push_expires_at = datetime('now', '+1 day'), push_requested_at = datetime('now', '-7 hours') WHERE id = '${A}'`);
  hub.length = 0;
  await pushMaintenance(env);
  ok(hub.some((h) => h.get("hub.topic")!.endsWith(A) && h.get("hub.mode") === "subscribe"), "a subscription ending within 2 days is renewed");
  raw.exec(`UPDATE channels SET approved = 0, enabled = 0, push_expires_at = datetime('now', '+5 days') WHERE id = '${A}'`);
  hub.length = 0;
  await pushMaintenance(env);
  ok(hub.some((h) => h.get("hub.topic")!.endsWith(A) && h.get("hub.mode") === "unsubscribe"), "a channel nobody follows any more: asks the hub to stop");
  r = await verify("unsubscribe", A);
  ok(r.status === 200 && (raw.prepare("SELECT push_expires_at FROM channels WHERE id = ?").get(A) as any).push_expires_at === null, "the hub's stop check is answered and push marked off");

  console.log(failures ? `${failures} FAILED` : "all passed");
  if (failures) process.exit(1);
};
main();
