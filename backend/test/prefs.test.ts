// M5 tests: preferences (never-show ingredients, weeknight time, regions) and re-fetching expired saved recipes.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { mentions } from "../src/match";
import { parsePrefs } from "../src/prefs";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Ingredient matching
ok(mentions("mushrooms", "Mushroom Masala"), "plural typed, singular in title");
ok(mentions("karela", "Bitter Gourd Fry"), "karela = bitter gourd");
ok(mentions("bitter gourd", "करेला सब्ज़ी"), "bitter gourd = करेला");
ok(mentions("pyaz", "2 onions, sliced"), "pyaz = onions");
ok(!mentions("onion", "Jain Dal without onion or garlic"), "'without onion' doesn't count");
ok(!mentions("onion", "Amritsari Chole (No Onion)"), "'No Onion' doesn't count");
ok(!mentions("onion", "छोले बिना प्याज़"), "'बिना प्याज़' doesn't count");
ok(mentions("onion", "No-fail onion pakoda"), "'No-fail onion' still counts");
ok(!mentions("egg", "Eggless Chocolate Cake"), "eggless isn't egg");
ok(!mentions("peas", "Chickpea curry"), "chickpea isn't peas");

// ---- Parsing
const p = parsePrefs(new URLSearchParams("max_minutes=45&dislike=Mushroom, karela,,x&regions=Punjabi"));
ok(p.maxMinutes === 45 && p.dislikes.join() === "mushroom,karela" && p.regions.join() === "punjabi", "prefs parsed and cleaned");
ok(parsePrefs(new URLSearchParams("max_minutes=abc")).maxMinutes === null, "bad max_minutes ignored");

// ---- D1 stand-in
const raw = new Database(":memory:");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql"]) {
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

const YFL = "UCe2JAC5FUfbxLCfAvBWmNJA", SK = "UCmoX4QULJ9MB00xW4coMiOw", KK = "UCChqsCRFePrP2X897iQkyAA";
for (const [id, name] of [[YFL, "Your Food Lab"], [SK, "Sanjeev Kapoor Khazana"], [KK, "Kabita's Kitchen"]]) {
  raw.prepare(
    `INSERT INTO channels (id, name, language, approved, enabled, seed_name, uploads_playlist_id, uploads_checked_at, expires_at)
     VALUES (?, ?, 'hi', 1, 1, ?, 'UUx', datetime('now'), datetime('now', '+30 days'))`
  ).run(id, name, name);
}
let n = 0;
const add = (ch: string, title: string, o: { minutes?: number; region?: string | null; ingredients?: string[]; days?: number; views?: number } = {}) => {
  const id = `p${++n}`;
  raw.prepare(
    `INSERT INTO videos (id, channel_id, channel_title, title, duration_seconds, view_count, published_at, expires_at, extraction_status)
     VALUES (?, ?, 'ch', ?, 600, ?, ?, ?, 'done')`
  ).run(id, ch, title, o.views ?? 10000, new Date(Date.now() - (o.days ?? 3) * 86400000).toISOString(), new Date(Date.now() + 86400000).toISOString());
  raw.prepare(
    `INSERT INTO recipes (video_id, title, diet, course, total_minutes, region, watch_only, steps_json) VALUES (?, ?, 'vegetarian', 'main', ?, ?, 0, '[]')`
  ).run(id, title, o.minutes ?? 40, o.region ?? null);
  const rid = (raw.prepare("SELECT id FROM recipes WHERE video_id = ?").get(id) as any).id;
  (o.ingredients ?? []).forEach((ing, i) => {
    raw.prepare("INSERT OR IGNORE INTO ingredients (normalized_name) VALUES (?)").run(ing);
    raw.prepare(
      `INSERT INTO recipe_ingredients (recipe_id, position, ingredient_id, raw_text) VALUES (?, ?, (SELECT id FROM ingredients WHERE normalized_name = ?), ?)`
    ).run(rid, i + 1, ing, `1 cup ${ing}`);
  });
  return id;
};
const yflMushroom = add(YFL, "Mushroom Do Pyaza", { ingredients: ["mushroom", "onion"] });
const yflDal = add(YFL, "Dal Makhani", { minutes: 120, ingredients: ["black lentil", "butter"] });
const yflJeera = add(YFL, "Jeera Aloo", { minutes: 20, ingredients: ["potato", "cumin"] });
const skPulao = add(SK, "Veg Pulao", { ingredients: ["rice", "mushroom", "peas"] });          // mushroom hidden in ingredients
const skPunjabi = add(SK, "Rajma Masala", { region: "Punjabi", ingredients: ["kidney bean"] });
const kkKarela = add(KK, "Bharwa Bitter Gourd", { ingredients: ["bitter gourd"] });
const kkChana = add(KK, "Chana Masala", { ingredients: ["chickpea", "tomato"] });

// ---- Fake YouTube (re-fetch) + Claude (re-read)
const calls: string[] = [];
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const u = new URL(input);
  if (u.hostname === "api.anthropic.com") {
    calls.push("claude");
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "save_recipe", input: {
      is_recipe: true, course: "main", contains_meat_or_fish: false, diet: "vegetarian", has_recipe_text: true,
      title_en: "Saved Palak Paneer", summary: "x", cuisine: "Indian", region: null, total_minutes: 30, servings: 2,
      ingredients: [{ name: "spinach", text: "1 bunch spinach", quantity: 1, unit: null, optional: false, category: "vegetable" }],
      steps: ["Cook."], confidence: 0.9 } }] }), { status: 200 });
  }
  const path = u.pathname.split("/").pop();
  if (path === "videos") {
    calls.push(`videos:${u.searchParams.get("id")}`);
    const id = u.searchParams.get("id")!;
    if (id !== "oldsaved123") return new Response(JSON.stringify({ items: [] }), { status: 200 });
    return new Response(JSON.stringify({ items: [{
      id, snippet: { title: "Palak Paneer", description: "Ingredients: spinach", channelId: YFL, channelTitle: "Your Food Lab", publishedAt: "2026-09-01T00:00:00Z" },
      contentDetails: { duration: "PT8M" }, statistics: { viewCount: "5000" },
    }] }), { status: 200 });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const env = { DB, YOUTUBE_API_KEY: "yt", ANTHROPIC_API_KEY: "sk", ADMIN_TOKEN: "t" };
const get = async (path: string) => {
  const r = await worker.fetch(new Request("https://w.test" + path), env as any);
  return { status: r.status, body: (await r.json()) as any };
};
const ids = (b: any) => [...(b.picks ?? []), ...b.results].map((v: any) => v.id);

const main = async () => {
  let r = await get(`/v1/tonight?limit=50&top=${YFL}`);
  ok(ids(r.body).includes(yflMushroom) && ids(r.body).includes(skPulao), "no preferences: everything shown");

  r = await get(`/v1/tonight?limit=50&top=${YFL}&dislike=mushrooms,karela`);
  const shown = ids(r.body);
  ok(!shown.includes(yflMushroom), "disliked ingredient in the title → hidden");
  ok(!shown.includes(skPulao), "disliked ingredient only in the ingredient list → hidden");
  ok(!shown.includes(kkKarela), "karela hides 'Bitter Gourd'");
  ok(shown.includes(kkChana) && shown.includes(yflJeera), "other recipes still shown");
  ok(!r.body.picks.some((p: any) => [yflMushroom, skPulao, kkKarela].includes(p.id)), "disliked never picked");

  r = await get(`/v1/tonight?limit=50&top=${YFL}&max_minutes=45`);
  ok(!r.body.picks.some((p: any) => p.id === yflDal), "120-min Dal Makhani not a weeknight pick at 45 min max");
  ok(r.body.results.some((v: any) => v.id === yflDal), "…but still in the full list");
  ok(r.body.picks[0].channel.id === YFL, "Your Food Lab still #1 with a dish that fits");

  r = await get(`/v1/tonight?limit=50&top=${YFL}&regions=punjabi`);
  const rajma = r.body.picks.find((p: any) => p.id === skPunjabi);
  ok(rajma && /Punjabi/.test(rajma.pick_reason), `liked region boosts and is named in the reason (${rajma?.pick_reason})`);

  // Search with dislikes (results come from cache so no YouTube call is needed).
  raw.prepare("INSERT INTO search_cache (query, video_ids, expires_at) VALUES ('pulao', ?, ?)").run(
    JSON.stringify([skPulao, kkChana]), new Date(Date.now() + 3600000).toISOString()
  );
  r = await get("/v1/search?q=pulao&dislike=mushroom");
  ok(!r.body.results.some((v: any) => v.id === skPulao) && r.body.results.some((v: any) => v.id === kkChana), "search hides disliked recipes");

  // Saved recipe whose video was purged after 30 days: re-fetched from YouTube and re-read.
  calls.length = 0;
  r = await get("/v1/recipes/oldsaved123");
  ok(r.status === 200 && r.body.video.recipe?.title === "Saved Palak Paneer", "expired saved recipe comes back");
  ok(calls.includes("videos:oldsaved123") && calls.includes("claude"), `re-fetched (1 YouTube unit) and re-read (${calls})`);
  calls.length = 0;
  r = await get("/v1/recipes/oldsaved123");
  ok(r.status === 200 && calls.length === 0, "second open served from cache");
  r = await get("/v1/recipes/deletedvid1");
  ok(r.status === 404, "video gone from YouTube → 404");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
