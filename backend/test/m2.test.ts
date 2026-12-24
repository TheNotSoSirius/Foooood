// M2 tests: real Worker code against in-memory SQLite (D1-shaped) and a fake YouTube API.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { ensureVideos } from "../src/videos";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- D1 stand-in -------------------------------------------------------------
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"]) {
  raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
}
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
const DB = {
  prepare: (sql: string) => stmt(sql),
  batch: async (stmts: any[]) => raw.transaction(() => stmts.map((s) => s._run()))(),
} as unknown as D1Database;

// ---- Fake YouTube ------------------------------------------------------------
const daysAgo = (d: number) => new Date(Date.now() - d * 86400000).toISOString();
const vid = (id: string, ch: string, title: string, dur: string, days: number, views = 1000) => ({
  id,
  snippet: {
    title, description: `Ingredients for ${title}`, channelId: ch, channelTitle: ch.toUpperCase(),
    publishedAt: daysAgo(days), thumbnails: { high: { url: `https://i.ytimg.com/${id}.jpg` } },
  },
  contentDetails: { duration: dur },
  statistics: { viewCount: String(views), likeCount: "10" },
});
const VIDEOS: Record<string, any> = {
  a1: vid("a1", "UCa", "Paneer butter masala", "PT12M30S", 2),
  a2: vid("a2", "UCa", "Quick chutney", "PT45S", 1),             // Short by length
  a3: vid("a3", "UCa", "Masala chai #shorts", "PT2M", 1),       // Short by hashtag
  a4: vid("a4", "UCa", "Old dal recipe", "PT10M", 90),          // older than 60 days
  a5: vid("a5", "UCa", "Chilli Chicken Restaurant Style", "PT9M", 0.5), // meat: must never appear
  a6: vid("a6", "UCa", "Dhaba Biryani", "PT9M", 0.2),           // meat only in the ingredients
  x3: vid("x3", "UCx", "पनीर नहीं, मटन करी", "PT9M", 1),          // meat in Hindi
  b1: vid("b1", "UCb", "Palak paneer", "PT8M", 3, 50000),
  b2: vid("b2", "UCb", "Live cooking", "P0D", 0),               // live placeholder
  x1: vid("x1", "UCx", "Paneer tikka (other channel)", "PT1H2M3S", 5),
  x2: vid("x2", "UCx", "Paneer short", "PT30S", 5),
};
VIDEOS.a6.snippet.description = "Ingredients:\n500 g mutton\nrice";
for (let i = 0; i < 120; i++) VIDEOS[`bulk${i}`] = vid(`bulk${i}`, "UCz", `Bulk ${i}`, "PT5M", 1);
const PLAYLISTS: Record<string, string[] | "error"> = {
  UUa: ["a1", "a2", "a3", "a4", "a5", "a6"],
  UUb: ["b1", "b2"],
  UUc: "error",
};
let searchMode: "ok" | "403" = "ok";
const calls: string[] = [];
const fetchedIds: string[] = [];
let keyOk = true;
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  // The channel's free feed: this fake has none, so Tonight falls back to the uploads list (paid).
  if (u.pathname === "/feeds/videos.xml") { calls.push(`feed:${u.searchParams.get("channel_id")}`); return new Response("gone", { status: 404 }); }
  if (u.searchParams.get("key") !== "TEST_KEY") keyOk = false;
  const path = u.pathname.split("/").pop()!;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (path === "playlistItems") {
    const pl = u.searchParams.get("playlistId")!;
    calls.push(`playlistItems:${pl}`);
    const v = PLAYLISTS[pl];
    if (v === "error") return reply({ error: { message: "backendError" } }, 500);
    // "id@ISO-date" entries carry the upload date, like YouTube's videoPublishedAt.
    return reply({ items: (v ?? []).map((e) => {
      const [id, at] = e.split("@");
      return { contentDetails: at ? { videoId: id, videoPublishedAt: at } : { videoId: id } };
    }) });
  }
  if (path === "videos") {
    const ids = u.searchParams.get("id")!.split(",");
    calls.push(`videos:${ids.length}`);
    fetchedIds.push(...ids);
    return reply({ items: ids.map((id) => VIDEOS[id]).filter(Boolean) });
  }
  if (path === "search") {
    calls.push(`search:${u.searchParams.get("q")}`);
    if (searchMode === "403") return reply({ error: { message: "quotaExceeded" } }, 403);
    return reply({ items: ["x1", "x3", "b1", "x2"].map((id) => ({ id: { videoId: id } })) });
  }
  if (path === "channels") {
    const ids = (u.searchParams.get("id") ?? "").split(",");
    calls.push(`channels:${ids.join("+")}`);
    const items = ids.filter((id) => id !== "UCa").map((id) => ({
      id, snippet: { title: `${id} renamed`, customUrl: `@${id}`, thumbnails: { medium: { url: `https://yt3.ggpht.com/${id}-240` } } },
      contentDetails: { relatedPlaylists: { uploads: "UU" + id.slice(2) } },
      statistics: { subscriberCount: "999", hiddenSubscriberCount: false },
    }));
    return reply({ items });
  }
  return reply({}, 404);
}) as typeof fetch;
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

// Approved A, B, C (C's playlist errors) + unapproved D.
for (const [id, approved] of [["UCa", 1], ["UCb", 1], ["UCc", 1], ["UCd", 0]] as const) {
  raw.prepare(
    `INSERT INTO channels (id, name, uploads_playlist_id, language, approved, enabled, seed_name, expires_at)
     VALUES (?, ?, ?, 'hi', ?, 1, ?, datetime('now', '+30 days'))`
  ).run(id, `Chan ${id}`, "UU" + id.slice(2), approved, `Seed ${id}`);
}

// No Claude key: these tests cover the YouTube feed; recipes are tested in m3.test.ts.
const env = { DB, YOUTUBE_API_KEY: "TEST_KEY", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };
const get = async (path: string) => {
  const r = await worker.fetch(new Request("https://w.test" + path), env as any);
  return { status: r.status, body: (await r.json()) as any };
};
const quota = () => Object.fromEntries((raw.prepare("SELECT kind, count FROM quota_log").all() as any[]).map((r) => [r.kind, r.count]));

const main = async () => {
  // ---- Tonight
  let r = await get("/v1/tonight");
  const ids = r.body.results.map((v: any) => v.id);
  ok(r.status === 200 && JSON.stringify(ids) === JSON.stringify(["a1", "b1"]), `tonight → playable recent videos only, newest first (${ids})`);
  ok(r.body.warnings.filter((w: string) => /Chan UCc/.test(w)).length === 1, "failing channel reported as warning, others still served");
  ok(r.body.channels_checked === 2 && r.body.channels_total === 3, "only approved channels checked (the failing one isn't counted as read)");
  const st = (id: string) => (raw.prepare("SELECT extraction_status s FROM videos WHERE id = ?").get(id) as any)?.s;
  ok(st("a5") === "non_veg" && st("a6") === "non_veg" && st("a1") === "pending", "meat videos stored as non_veg (title or ingredients)");
  ok(!calls.includes("playlistItems:UUd"), "unapproved channel never fetched");
  const v0 = r.body.results[0];
  ok(v0.url === "https://www.youtube.com/watch?v=a1" && v0.channel.approved === true && v0.duration_seconds === 750 && v0.recipe === null, "API video shape");
  ok(quota().units === 5, `quota: 1 channel pictures + 3 playlist + 1 videos call (${JSON.stringify(quota())})`);
  const logoOf = (ch: string) => r.body.results.find((v: any) => v.channel.id === ch)?.channel.logo_url;
  ok(logoOf("UCb") === "https://yt3.ggpht.com/UCb-240", `channel picture on each video (${logoOf("UCb")})`);
  ok(logoOf("UCa") === null, "no picture from YouTube: null (the app shows initials)");
  ok(calls.filter((c) => c.startsWith("channels:")).length === 1, `one channels.list call for every channel's picture (${calls})`);
  raw.prepare(
    "INSERT INTO videos (id, channel_id, title, duration_seconds, published_at, expires_at) VALUES ('old1', 'UCb', 'Fish Fry', 600, ?, ?)"
  ).run(daysAgo(0.1), new Date(Date.now() + 86400000).toISOString());
  const again = (await get("/v1/tonight")).body.results.map((v: any) => v.id);
  ok(!again.includes("old1") && !again.includes("a5"), "meat never served, even a cached row marked pending");

  calls.length = 0;
  r = await get("/v1/tonight");
  ok(JSON.stringify(calls) === JSON.stringify(["playlistItems:UUc"]), `another open: cached channels skipped, failed one retried (${calls})`);

  // Channels are reused for 30 minutes; Refresh (fresh=1) reads every one again, every time.
  raw.prepare("UPDATE channels SET uploads_checked_at = datetime('now', '-20 minutes') WHERE uploads_checked_at IS NOT NULL").run();
  calls.length = 0;
  await get("/v1/tonight");
  ok(!calls.includes("playlistItems:UUa") && !calls.includes("playlistItems:UUb"), `plain open: 20-minute-old channels reused (${calls})`);
  raw.prepare("UPDATE channels SET uploads_checked_at = datetime('now', '-40 minutes') WHERE uploads_checked_at IS NOT NULL").run();
  calls.length = 0;
  await get("/v1/tonight");
  ok(calls.includes("playlistItems:UUa") && calls.includes("playlistItems:UUb"), `plain open: channels older than 30 minutes read again (${calls})`);
  calls.length = 0;
  await get("/v1/tonight?fresh=1");
  ok(calls.includes("playlistItems:UUa") && calls.includes("playlistItems:UUb"), `refresh: just-checked channels read again (${calls})`);
  calls.length = 0;
  await get("/v1/tonight?fresh=1");
  ok(calls.includes("playlistItems:UUa") && calls.includes("playlistItems:UUb"), `refresh again: read again every time (${calls})`);
  calls.length = 0;
  await get("/v1/tonight");
  ok(!calls.includes("playlistItems:UUa") && !calls.includes("playlistItems:UUb"), `plain open after refresh: reused (${calls})`);
  // Uploads older than the 60-day window are never fetched.
  const ua = PLAYLISTS.UUa as string[];
  ua.push(`ancient1@${daysAgo(90)}`, `recent9@${daysAgo(5)}`);
  fetchedIds.length = 0;
  await get("/v1/tonight?fresh=1");
  ok(!fetchedIds.includes("ancient1") && fetchedIds.includes("recent9"), `90-day-old upload skipped, 5-day-old fetched (${fetchedIds})`);
  ua.splice(ua.length - 2, 2);
  r = await get("/v1/tonight?limit=150");
  ok(r.status === 200, "limit up to 150 accepted");

  r = await get("/v1/tonight?limit=1");
  ok(r.body.results.length === 1, "limit clamps results");
  // Favorites: b1 (UCb, older) moves above a1 (UCa, newer) when UCb is a favorite.
  const FAV_B = "UCb" + "x".repeat(21);
  raw.prepare("UPDATE channels SET id = ? WHERE id = 'UCb'").run(FAV_B);
  raw.prepare("UPDATE videos SET channel_id = ? WHERE channel_id = 'UCb'").run(FAV_B);
  r = await get(`/v1/tonight?favorites=${FAV_B},bogus,${FAV_B}`);
  ok(JSON.stringify(r.body.results.map((v: any) => v.id)) === JSON.stringify(["b1", "a1"]), "favorite channel's videos first, even when older");
  r = await get("/v1/tonight");
  ok(r.body.results[0].id === "a1", "without favorites: newest first");
  // Top channel beats the other favorites: both A and B are favorites, a1 is newer, but B is the top channel.
  const FAV_A = "UCa" + "y".repeat(21);
  raw.prepare("UPDATE channels SET id = ? WHERE id = 'UCa'").run(FAV_A);
  raw.prepare("UPDATE videos SET channel_id = ? WHERE channel_id = 'UCa'").run(FAV_A);
  r = await get(`/v1/tonight?favorites=${FAV_A},${FAV_B}`);
  ok(r.body.results[0].id === "a1", "two favorites, no top channel: newest first");
  r = await get(`/v1/tonight?top=${FAV_B}&favorites=${FAV_A},${FAV_B}`);
  ok(JSON.stringify(r.body.results.map((v: any) => v.id)) === JSON.stringify(["b1", "a1"]), "top channel first, even among favorites");
  r = await get(`/v1/tonight?top=${FAV_B}`);
  ok(r.body.results[0].id === "b1", "top channel first even when it isn't a favorite");
  raw.prepare("UPDATE videos SET channel_id = 'UCa' WHERE channel_id = ?").run(FAV_A);
  raw.prepare("UPDATE channels SET id = 'UCa' WHERE id = ?").run(FAV_A);
  raw.prepare("UPDATE videos SET channel_id = 'UCb' WHERE channel_id = ?").run(FAV_B);
  raw.prepare("UPDATE channels SET id = 'UCb' WHERE id = ?").run(FAV_B);

  // stats older than 24h get refreshed
  raw.prepare("UPDATE videos SET fetched_at = ? WHERE id = 'a1'").run(daysAgo(2));
  raw.prepare("UPDATE channels SET uploads_checked_at = NULL WHERE id = 'UCa'").run();
  calls.length = 0;
  await get("/v1/tonight");
  ok(calls.includes("videos:1"), `stale stats re-fetched for just that video (${calls})`);

  // ---- Search
  calls.length = 0;
  r = await get("/v1/search?q=%20%20Paneer%20%20");
  const sids = r.body.results.map((v: any) => v.id);
  ok(r.status === 200 && r.body.query === "paneer" && r.body.cached === false, "query normalized, fresh search");
  ok(JSON.stringify(sids) === JSON.stringify(["b1", "x1"]), `approved channel first, Short dropped (${sids})`);
  ok(calls[0] === "search:paneer recipe", "searches '<q> recipe'");
  ok(r.body.results[1].channel.approved === false && r.body.results[1].channel.title === "UCX", "other channel marked unapproved");

  calls.length = 0;
  r = await get("/v1/search?q=PANEER");
  ok(r.body.cached === true && calls.length === 0, "repeat search served from cache, no YouTube calls");

  r = await get("/v1/search?q=a");
  ok(r.status === 400 && r.body.error === "invalid_query", "1-character query → 400");
  r = await get("/v1/search");
  ok(r.status === 400, "missing query → 400");

  raw.prepare("UPDATE quota_log SET count = 90 WHERE kind = 'search'").run();
  calls.length = 0;
  r = await get("/v1/search?q=dal");
  ok(r.status === 429 && r.body.error === "search_quota_reached" && calls.length === 0, "soft limit: new search refused before calling YouTube");
  r = await get("/v1/search?q=paneer");
  ok(r.status === 200 && r.body.cached, "cached search still works at the limit");
  raw.prepare("UPDATE quota_log SET count = 5 WHERE kind = 'search'").run();

  searchMode = "403";
  r = await get("/v1/search?q=rajma");
  ok(r.status === 429 && r.body.error === "youtube_quota", "YouTube 403 → friendly 429");
  searchMode = "ok";

  // ---- Bulk: D1 parameter chunking + videos.list batching
  calls.length = 0;
  const bulk = Array.from({ length: 120 }, (_, i) => `bulk${i}`);
  await ensureVideos(DB, "TEST_KEY", bulk);
  ok(JSON.stringify(calls) === JSON.stringify(["videos:50", "videos:50", "videos:20"]), `120 IDs → 3 videos.list calls (${calls})`);
  calls.length = 0;
  await ensureVideos(DB, "TEST_KEY", bulk);
  ok(calls.length === 0, "already-fresh videos not re-fetched");

  // ---- Purge
  raw.prepare("UPDATE videos SET expires_at = ? WHERE id = 'a1'").run(daysAgo(1));
  raw.prepare("INSERT INTO recipes (id, video_id, title, diet) VALUES (1, 'a1', 'Paneer', 'vegetarian')").run();
  raw.prepare("INSERT INTO recipe_ingredients (recipe_id, position, raw_text) VALUES (1, 1, '200 g paneer')").run();
  raw.prepare("UPDATE search_cache SET expires_at = ? WHERE query = 'paneer'").run(daysAgo(1));
  raw.prepare("UPDATE channels SET expires_at = datetime('now', '-1 day') WHERE id = 'UCd'").run();
  raw.prepare("UPDATE channels SET expires_at = datetime('now', '+1 day') WHERE id IN ('UCa', 'UCb')").run();
  const unauth = await worker.fetch(new Request("https://w.test/admin/purge", { method: "POST" }), env as any);
  ok(unauth.status === 401, "/admin/purge needs the admin token");
  calls.length = 0;
  const p = (await (await worker.fetch(
    new Request("https://w.test/admin/purge", { method: "POST", headers: { authorization: "Bearer tok" } }), env as any
  )).json()) as any;
  ok(p.videos_deleted === 1 && p.recipes_deleted === 1 && p.searches_deleted === 1, `expired video + its recipe + expired search deleted ${JSON.stringify(p)}`);
  ok((raw.prepare("SELECT COUNT(*) n FROM recipe_ingredients").get() as any).n === 0, "recipe ingredients deleted too");
  ok(p.channels_deleted === 1 && !raw.prepare("SELECT 1 FROM channels WHERE id='UCd'").get(), "stale unapproved channel deleted");
  ok(calls.length === 1 && calls[0] === "channels:UCa+UCb", `due approved channels refreshed in one call (${calls})`);
  const b = raw.prepare("SELECT name, enabled, expires_at > datetime('now', '+29 days') AS fresh FROM channels WHERE id='UCb'").get() as any;
  ok(b.name === "UCb renamed" && b.fresh === 1, "refreshed channel updated + expiry pushed out");
  ok(p.channels_disabled === 1 && (raw.prepare("SELECT enabled FROM channels WHERE id='UCa'").get() as any).enabled === 0, "channel missing from YouTube disabled");

  // ---- Cron
  let waited: Promise<unknown> | null = null;
  await worker.scheduled!({} as any, env as any, { waitUntil: (pr: Promise<unknown>) => (waited = pr) } as any);
  await waited;
  ok(waited !== null, "cron runs purge via waitUntil");

  // ---- Health + secrets
  const h = await get("/health");
  ok(h.body.tables.includes("search_cache") && h.body.tables.includes("videos"), "health lists new tables");
  ok(keyOk, "API key sent on every YouTube call");
  ok(!JSON.stringify([r.body, p, h.body]).includes("TEST_KEY"), "API key never in responses");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
