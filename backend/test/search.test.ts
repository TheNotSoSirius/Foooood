// Search ordering: Your Food Lab's top match first, then favorites, then other channels, then the rest.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { matchesQuery } from "../src/match";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- matchesQuery unit checks
ok(matchesQuery("dum aloo", "Kashmiri Dum Aloo Recipe"), "match: exact words");
ok(matchesQuery("dum aloo", "Punjabi Dum Alu | Restaurant style"), "match: alu spelling");
ok(matchesQuery("dum aloo", "दम आलू | Banarasi style"), "match: Hindi script");
ok(matchesQuery("dum aloo", "Banarasi Potatoes", "Slow-cooked dum style potatoes"), "match: words in description");
ok(!matchesQuery("dum aloo", "Aloo Paratha Recipe"), "no match: only one word");
ok(!matchesQuery("dum aloo", "Aloo Gobi", "More videos:\nDum Aloo: https://youtu.be/x"), "no match: only in a link line");
ok(!matchesQuery("dum aloo", "Damaged pan fixes with aloo"), "no match: 'dum' inside another word");
ok(matchesQuery("paneer recipe", "Kadhai Paneer"), "'recipe' ignored");
ok(matchesQuery("strawberry", "Strawberries 1 lb") && matchesQuery("blueberry", "Organic Blueberries, Pint"), "match: y → ies plurals");
ok(matchesQuery("curry leaf", "Fresh Curry Leaves") && !matchesQuery("berry", "Berryessa Farms Honey") , "match: f → ves; still whole words");

// ---- D1 stand-in
const raw = new Database(":memory:");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"]) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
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

const YFL = "UCe2JAC5FUfbxLCfAvBWmNJA";
const SK = "UCmoX4QULJ9MB00xW4coMiOw";
const RB = "UCEHCDn_BBnk3uTK1M64ptyw";
const KK = "UCChqsCRFePrP2X897iQkyAA"; // approved, not a favorite
for (const id of [YFL, SK, RB, KK]) {
  raw.prepare("INSERT INTO channels (id, name, language, approved, enabled, seed_name) VALUES (?, ?, 'hi', 1, 1, ?)").run(id, id, id);
}

// ---- Fake YouTube
const v = (id: string, ch: string, title: string, description = "") => ({
  id,
  snippet: { title, description, channelId: ch, channelTitle: ch, publishedAt: "2025-03-01T10:00:00Z" },
  contentDetails: { duration: "PT9M" },
  statistics: { viewCount: "1000" },
});
const VIDEOS: Record<string, any> = Object.fromEntries(
  [
    v("y0", YFL, "Aloo Paratha Recipe"),                // YouTube returns it, but it isn't dum aloo
    v("y1", YFL, "Kashmiri Dum Aloo | Sanjyot Keer"),
    v("y2", YFL, "Punjabi Dum Alu Restaurant Style"),
    v("s1", SK, "Dum Aloo Banarasi"),
    v("s2", SK, "Chicken Dum Aloo Biryani"),            // meat: never shown
    v("s3", SK, "Dum Aloo Lakhnawi"),
    v("r1", RB, "Aloo Gobi"),                           // Ranveer has no dum aloo
    v("c1", KK, "Dum Aloo Dhaba Style"),
    v("o1", "UCother000000000000000000", "Easy Dum Aloo"),
  ].map((x) => [x.id, x])
);
const CHANNEL_SEARCH: Record<string, string[]> = { [YFL]: ["y0", "y1", "y2"], [SK]: ["s1", "s2", "s3"], [RB]: ["r1"] };
const calls: string[] = [];
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  const path = u.pathname.split("/").pop()!;
  const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (path === "search") {
    const ch = u.searchParams.get("channelId");
    calls.push(ch ? `search@${ch.slice(0, 6)}` : "search");
    const ids = ch ? CHANNEL_SEARCH[ch] ?? [] : ["o1", "c1", "s1"];
    return reply({ items: ids.map((id) => ({ id: { videoId: id } })) });
  }
  if (path === "videos") {
    const ids = u.searchParams.get("id")!.split(",");
    return reply({ items: ids.map((id) => VIDEOS[id]).filter(Boolean) });
  }
  return reply({}, 404);
}) as typeof fetch;

const env = { DB, YOUTUBE_API_KEY: "K", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "t" };
const get = async (path: string) => {
  const r = await worker.fetch(new Request("https://w.test" + path), env as any);
  return { status: r.status, body: (await r.json()) as any };
};
const favs = `${YFL},${SK},${RB}`;
const summary = (b: any) => b.results.map((x: any) => `${x.id}:${x.group}`).join(" ");

const main = async () => {
  let r = await get(`/v1/search?q=dum%20aloo&top=${YFL}&favorites=${favs}`);
  ok(r.status === 200, "search ok");
  ok(summary(r.body) === "y1:top_pick y2:favorite s1:favorite s3:favorite c1:channel o1:other",
     `order: top pick, favorites, your channels, others (${summary(r.body)})`);
  ok(!r.body.results.some((x: any) => x.id === "y0"), "YFL's non-matching video isn't used as the top pick");
  ok(!r.body.results.some((x: any) => x.id === "s2"), "meat video never shown, even from a favorite");
  ok(calls.join(",") === `search@${YFL.slice(0, 6)},search,search@${SK.slice(0, 6)},search@${RB.slice(0, 6)}`,
     `4 searches: YFL, general, then favorites (${calls})`);
  ok(r.body.cached === false, "first search not cached");

  calls.length = 0;
  r = await get(`/v1/search?q=DUM%20ALOO&top=${YFL}&favorites=${favs}`);
  ok(r.body.cached === true && calls.length === 0 && r.body.results[0].id === "y1", "repeat: all from cache, same order");

  // Without a top channel or favorites: plain behaviour.
  r = await get("/v1/search?q=dum%20aloo");
  ok(!r.body.results.some((x: any) => x.group === "top_pick" || x.group === "favorite"), "no top/favorites → no top pick or favorites groups");

  // YFL has no match → no top pick, favorites still first.
  CHANNEL_SEARCH[YFL] = ["y0"];
  r = await get(`/v1/search?q=aloo%20dum%20recipe&top=${YFL}&favorites=${favs}`);
  ok(r.body.results[0].group === "favorite" && !r.body.results.some((x: any) => x.group === "top_pick"),
     "top channel without a real match → no top pick");
  CHANNEL_SEARCH[YFL] = ["y0", "y1", "y2"];

  // Running low on searches: top channel + general still run, favorites skipped with a warning.
  raw.prepare("INSERT INTO quota_log (day, kind, count) VALUES (?, 'search', 88) ON CONFLICT(day, kind) DO UPDATE SET count = 88")
    .run(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()));
  calls.length = 0;
  r = await get(`/v1/search?q=shahi%20dum%20aloo&top=${YFL}&favorites=${favs}`);
  ok(calls.length === 2 && calls[0].startsWith("search@") && calls[1] === "search", `low quota: only YFL + general searched (${calls})`);
  ok(r.body.warnings.some((w: string) => /almost used up/.test(w)), "low quota warning returned");
  ok(r.body.status !== 429, "still answers");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
