// M4 tests: Tonight's Top 3 ranking.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { guessCourse, topPicks } from "../src/rank";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Course guesses for recipes read before courses existed
ok(guessCourse("Shadiyo Wala Gajar ka Halwa") === "dessert", "halwa → dessert");
ok(guessCourse("5 Refreshing Mocktails for Christmas") === "drink", "mocktails → drink");
ok(guessCourse("Instant Mixed Vegetable Pickle") === "condiment", "pickle → condiment");
ok(guessCourse("Green Peas Matar Kachori") === "snack", "kachori → snack");
ok(guessCourse("Gobhi Paratha") === "bread", "paratha → bread");
ok(guessCourse("Kashmiri Dum Aloo") === null, "curry → no guess (eligible)");
ok(guessCourse("Sweet Corn Sabzi") === null, "'sweet' alone isn't dessert");
// Real titles that slipped into the live Top 3 before courses were tagged:
ok(guessCourse("Khatta Meetha Amla Candy (Amla Papad)") === "dessert", "amla candy → dessert");
ok(guessCourse("Street-Style Spicy Korean Momos") === "snack", "momos → snack");
ok(guessCourse("Instant Moong Dal Appe (Masala Paniyaram)") === "snack", "appe → snack");
ok(guessCourse("Super Soft and Moist Banana Bread") === "dessert", "banana bread → dessert");
ok(guessCourse("Veg Tehri (Tahari Rice)") === null && guessCourse("Corn Capsicum Masala") === null, "real dinners still eligible");

// ---- D1 stand-in
const raw = new Database(":memory:");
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
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;

const YFL = "UCe2JAC5FUfbxLCfAvBWmNJA", SK = "UCmoX4QULJ9MB00xW4coMiOw", RB = "UCEHCDn_BBnk3uTK1M64ptyw", KK = "UCChqsCRFePrP2X897iQkyAA";
const NAMES: Record<string, string> = { [YFL]: "Your Food Lab", [SK]: "Sanjeev Kapoor Khazana", [RB]: "Chef Ranveer Brar", [KK]: "Kabita's Kitchen" };
for (const id of [YFL, SK, RB, KK]) {
  raw.prepare(
    `INSERT INTO channels (id, name, language, approved, enabled, seed_name, uploads_playlist_id, uploads_checked_at, expires_at)
     VALUES (?, ?, 'hi', 1, 1, ?, 'UUx', datetime('now'), datetime('now', '+30 days'))`
  ).run(id, NAMES[id], NAMES[id]);
}
let n = 0;
const add = (ch: string, title: string, o: { views: number; days: number; course?: string | null; minutes?: number | null; watchOnly?: boolean }) => {
  const id = `v${++n}`;
  raw.prepare(
    `INSERT INTO videos (id, channel_id, channel_title, title, duration_seconds, view_count, published_at, expires_at, extraction_status)
     VALUES (?, ?, ?, ?, 600, ?, ?, ?, 'done')`
  ).run(id, ch, NAMES[ch], title, o.views, new Date(Date.now() - o.days * 86400000).toISOString(), new Date(Date.now() + 86400000).toISOString());
  raw.prepare(
    `INSERT INTO recipes (video_id, title, diet, course, total_minutes, watch_only, steps_json) VALUES (?, ?, 'vegetarian', ?, ?, ?, '[]')`
  ).run(id, title, o.course === undefined ? "main" : o.course, o.minutes ?? 40, o.watchOnly ? 1 : 0);
  return id;
};
// Baselines: each channel has ordinary videos at ~10k views per 10 days.
for (const ch of [YFL, SK, RB, KK]) for (let i = 0; i < 4; i++) add(ch, `Ordinary ${NAMES[ch]} Sabzi ${i}`, { views: 10000, days: 10 + i });

const yflDessert = add(YFL, "Strawberry Biscoff Tiramisu", { views: 900000, days: 1, course: "dessert" });
const yflHalwaUntagged = add(YFL, "Gajar ka Halwa", { views: 900000, days: 1, course: null });
const yflMain = add(YFL, "Kashmiri Dum Aloo", { views: 30000, days: 3, minutes: 45 });
const yflMain2 = add(YFL, "Paneer Lababdar", { views: 40000, days: 2 });
const kkViral = add(KK, "Dhaba Dal Tadka", { views: 400000, days: 2, minutes: 30 });   // ~40× usual pace
const skMain = add(SK, "Rajma Masala", { views: 25000, days: 4, minutes: 50 });
const rbWatchOnly = add(RB, "Amritsari Chole", { views: 60000, days: 2, watchOnly: true });

const main = async () => {
  let picks = await topPicks(DB, { top: YFL, favorites: [YFL, SK], avoid: [] });
  const ids = picks.map((p) => p.video.id);
  ok(picks.length === 3, "three picks");
  ok(![yflDessert, yflHalwaUntagged].some((x) => ids.includes(x)), "desserts never picked, even viral or untagged");
  ok(YFL === picks[0].video.channel.id, `Your Food Lab is pick #1 (${picks[0].video.recipe?.title})`);
  ok(new Set(picks.map((p) => p.video.channel.id)).size === 3, "three different channels");
  ok(ids.includes(kkViral), "a non-favorite's breakout video can still make the top 3");
  const kk = picks.find((p) => p.video.id === kkViral)!;
  ok(/^10×\+ Kabita's Kitchen's usual views/.test(kk.video.pick_reason), `breakout reason: "${kk.video.pick_reason}"`);
  ok(/^From Your Food Lab/.test(picks[0].video.pick_reason) && !/Your Food Lab's/.test(picks[0].video.pick_reason),
     `YFL reason names the channel once: "${picks[0].video.pick_reason}"`);
  ok(picks.every((p) => p.video.recipe && p.video.recipe.title), "picks carry their recipe");

  // Written recipe beats watch-only: KK's written breakout over RB's watch-only Chole (neither a favorite).
  ok(ids.includes(skMain) && !ids.includes(rbWatchOnly), "written recipe preferred over watch-only");
  // But a favorite's watch-only video still beats a non-favorite: favorites matter to the owner.
  const withRb = (await topPicks(DB, { top: YFL, favorites: [YFL, SK, RB], avoid: [] })).map((p) => p.video.id);
  ok(withRb.includes(rbWatchOnly), "favorites outrank non-favorites even when watch-only");

  // Avoid earlier days' picks.
  picks = await topPicks(DB, { top: YFL, favorites: [YFL, SK], avoid: ids });
  const ids2 = picks.map((p) => p.video.id);
  ok(!ids2.some((x) => ids.includes(x)), `yesterday's picks skipped (${ids2})`);
  ok(picks[0].video.channel.id === YFL, "still Your Food Lab first (its other dinner)");

  // Avoiding everything would leave fewer than three: fall back rather than show nothing.
  const allIds = (raw.prepare("SELECT id FROM videos").all() as any[]).map((r) => r.id);
  picks = await topPicks(DB, { top: YFL, favorites: [], avoid: allIds });
  ok(picks.length === 3, "falls back when everything was avoided");

  // Top 10: ten different dinners, Your Food Lab still #1, no desserts; capped at 10.
  const ten = await topPicks(DB, { top: YFL, favorites: [YFL, SK], avoid: [], count: 10 });
  const tenIds = ten.map((p) => p.video.id);
  ok(ten.length === 10 && new Set(tenIds).size === 10, `top 10: ten different picks (${ten.length})`);
  ok(ten[0].video.channel.id === YFL, "top 10: Your Food Lab still #1");
  ok(![yflDessert, yflHalwaUntagged].some((x) => tenIds.includes(x)), "top 10: still dinners only");
  ok(new Set(ten.slice(0, 4).map((p) => p.video.channel.id)).size === 4, "top 10: first four spread across the four channels");
  ok((await topPicks(DB, { top: YFL, favorites: [], avoid: [], count: 99 })).length === 10, "at most 10 picks");

  // Stable: same data → same picks.
  const a = (await topPicks(DB, { top: YFL, favorites: [SK], avoid: [] })).map((p) => p.video.id).join();
  const b = (await topPicks(DB, { top: YFL, favorites: [SK], avoid: [] })).map((p) => p.video.id).join();
  ok(a === b, "deterministic for the same inputs");

  // Through the API: picks returned and not repeated in the list.
  // Channels were "just checked", so no YouTube calls happen; the key only has to be present.
  const env = { DB, YOUTUBE_API_KEY: "unused", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "t" };
  const r = await worker.fetch(new Request(`https://w.test/v1/tonight?limit=50&top=${YFL}&favorites=${SK}&avoid=${yflMain2}`), env as any);
  const body = (await r.json()) as any;
  const pickIds = body.picks.map((p: any) => p.id);
  ok(body.picks.length === 3 && typeof body.picks[0].pick_reason === "string", "API returns 3 picks with reasons");
  ok(!body.results.some((v: any) => pickIds.includes(v.id)), "picks aren't repeated in the list");
  ok(!pickIds.includes(yflMain2), "avoid parameter honoured");
  const r10 = await worker.fetch(new Request(`https://w.test/v1/tonight?limit=50&top=${YFL}&picks=10&more=3`), env as any);
  const body10 = (await r10.json()) as any;
  const groups10 = body10.picks.map((p: any) => p.pick_group);
  ok(groups10.filter((g: string) => g === "top3").length === 10 && groups10.slice(0, 10).every((g: string) => g === "top3"),
     `API ?picks=10: ten Top picks first (${groups10})`);
  ok(body.results.some((v: any) => v.id === yflDessert), "desserts still appear in the full list, just not as picks");

  // More top dinners from the favorites after the Top 3 (the app's swipeable cards).
  const more = await topPicks(DB, { top: YFL, favorites: [YFL, SK], avoid: [], more: 5 });
  const groups = more.map((p) => (p.video as any).pick_group);
  ok(groups.slice(0, 3).every((g) => g === "top3") && groups.slice(3).every((g) => g === "favorite"), `top 3 first, then 'favorite' extras (${groups})`);
  const extraChannels = more.slice(3).map((p) => p.video.channel.id);
  ok(extraChannels.length >= 1 && extraChannels.every((c) => c === YFL || c === SK), "extras only from favorite channels (Your Food Lab included)");
  ok(new Set(more.map((p) => p.video.id)).size === more.length, "no pick repeated");
  ok(!more.some((p) => p.video.id === yflDessert), "extras are dinners too");
  ok((await topPicks(DB, { top: YFL, favorites: [SK], avoid: [], more: 99 })).length <= 15, "at most 12 extras");
  const rMore = await worker.fetch(new Request(`https://w.test/v1/tonight?limit=50&top=${YFL}&favorites=${SK}&more=4`), env as any);
  const bodyMore = (await rMore.json()) as any;
  const idsMore = bodyMore.picks.map((p: any) => p.id);
  ok(bodyMore.picks.length > 3 && !bodyMore.results.some((v: any) => idsMore.includes(v.id)), "API ?more=4: extras returned and not repeated in the list");

  // Hard rule: Your Food Lab #1 even when its only dinner scores far below a favorite's hit.
  // Leave Your Food Lab with no dinner except one weak, old, watch-only video.
  raw.exec(`DELETE FROM recipes WHERE video_id IN (SELECT id FROM videos WHERE channel_id = '${YFL}') AND course = 'main'`);
  raw.exec(`UPDATE videos SET extraction_status = 'pending' WHERE channel_id = '${YFL}' AND id NOT IN (SELECT video_id FROM recipes)`);
  const weakYfl = add(YFL, "Gochujang Noodles", { views: 2000, days: 25, watchOnly: true, course: null });
  const strongFav = add(SK, "Shahi Paneer", { views: 500000, days: 1, minutes: 30 });
  picks = await topPicks(DB, { top: YFL, favorites: [YFL, SK], avoid: [] });
  ok(picks[0].video.id === weakYfl && picks.some((p) => p.video.id === strongFav),
     `YFL #1 even when outscored (${picks.map((p) => p.video.recipe?.title).join(", ")})`);

  // Empty database → no picks, no crash.
  raw.exec("DELETE FROM recipes; UPDATE videos SET extraction_status = 'pending';");
  picks = await topPicks(DB, { top: YFL, favorites: [], avoid: [] });
  ok(picks.length === 0, "no verified recipes → no picks");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
