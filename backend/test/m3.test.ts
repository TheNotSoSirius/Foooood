// M3 tests: recipe reading with a fake Claude API, against in-memory SQLite shaped like D1.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker, { EXTRACT_CRON } from "../src/index";
import { normalize } from "../src/claude";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- D1 stand-in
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
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;

// One approved channel whose uploads were just checked, so Tonight doesn't call YouTube.
const CH = "UCe2JAC5FUfbxLCfAvBWmNJA";
raw.prepare(
  `INSERT INTO channels (id, name, uploads_playlist_id, language, approved, enabled, seed_name, uploads_checked_at, expires_at)
   VALUES (?, 'Your Food Lab', 'UUx', 'mixed', 1, 1, 'Your Food Lab', datetime('now'), datetime('now', '+30 days'))`
).run(CH);
let minutesAgo = 0;
const addVideo = (id: string, title: string, description = "") =>
  raw.prepare(
    `INSERT INTO videos (id, channel_id, channel_title, title, description, duration_seconds, published_at, expires_at)
     VALUES (?, ?, 'Your Food Lab', ?, ?, 600, ?, ?)`
  ).run(id, CH, title, description, new Date(Date.now() - ++minutesAgo * 60000).toISOString(), new Date(Date.now() + 86400000).toISOString());

addVideo("dumaloo", "Kashmiri Dum Aloo | Sanjyot Keer", "Ingredients:\n12 baby potatoes\n1 cup curd\n2 tsp kashmiri chilli powder\n\nMethod:\n1. Fry potatoes\n2. Make gravy");
addVideo("biryani", "Dhaba Biryani", "Ingredients:\n500 g gosht ke tukde (hidden from keywords on purpose: 'gosht' IS a keyword, so use neutral words)");
addVideo("combo", "What's Your Weirdest Food Combo? ft. Taneesho");
addVideo("ladoo", "Gond Ladoo Recipe | Winter Special", "Full recipe in the video!");
addVideo("eggcurry", "Anda Curry Dhaba Style", "Ingredients:\n4 eggs\n2 onions");
addVideo("weird", "Mystery Dish");
addVideo("flaky", "Paneer Butter Masala");
// The biryani's description mentions 'gosht', which the keyword filter catches; make it neutral so only Claude can catch it.
raw.prepare("UPDATE videos SET description = ? WHERE id = 'biryani'").run("Ingredients:\n500 g special pieces\n2 cups rice");

// ---- Fake Claude
type Mode = "ok" | "no_credits" | "flaky_once" | "bad_request";
let mode: Mode = "ok";
let flakyFailures = 0;
const claudeCalls: { title: string; body: any; headers: Headers }[] = [];
const recipe = (over: Record<string, unknown>) => ({
  is_recipe: true, contains_meat_or_fish: false, diet: "vegetarian", has_recipe_text: true, title_en: "Dish",
  summary: "A dish.", cuisine: "Indian", region: null, total_minutes: 40, servings: 4, ingredients: [], steps: [], confidence: 0.9,
  ...over,
});
const answerFor = (title: string) => {
  if (title.startsWith("Kashmiri Dum Aloo")) return recipe({
    title_en: "Kashmiri Dum Aloo", region: "Kashmiri", total_minutes: 45,
    ingredients: [
      { name: "baby potato", text: "12 baby potatoes", quantity: 12, unit: "piece", optional: false, category: "vegetable" },
      { name: "curd", text: "1 cup curd", quantity: 1, unit: "cup", optional: false, category: "dairy" },
      { name: "kashmiri chili powder", text: "2 tsp kashmiri chilli powder", quantity: 2, unit: "tsp", optional: false, category: "spice" },
    ],
    steps: ["Fry the potatoes.", "Make the gravy."],
  });
  if (title.startsWith("Dhaba Biryani")) return recipe({ contains_meat_or_fish: true, title_en: "Mutton Biryani" });
  if (title.startsWith("What's Your Weirdest")) return recipe({ is_recipe: false });
  if (title.startsWith("Gond Ladoo")) return recipe({ title_en: "Gond Ladoo", has_recipe_text: false });
  if (title.startsWith("Anda Curry")) return recipe({
    title_en: "Egg Curry", diet: "egg",
    ingredients: [
      { name: "egg", text: "4 eggs", quantity: 4, unit: null, optional: false, category: "egg" },
      { name: "onion", text: "2 onions", quantity: 2, unit: null, optional: false, category: "vegetable" },
    ],
  });
  if (title.startsWith("Mystery")) return { title_en: "Mystery" }; // malformed: no meat answer → treated as meat
  return recipe({
    title_en: "Paneer Butter Masala",
    ingredients: [{ name: "onion", text: "1 onion", quantity: 1, unit: null, optional: false, category: "vegetable" }],
  });
};
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const u = new URL(input);
  if (u.hostname !== "api.anthropic.com") return new Response("{}", { status: 404 });
  const body = JSON.parse(String(init!.body));
  const title = /^Title: (.*)$/m.exec(body.messages[0].content)![1];
  claudeCalls.push({ title, body, headers: new Headers(init!.headers) });
  if (body.temperature !== undefined || body.top_p !== undefined || body.top_k !== undefined) {
    return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "temperature is not supported for this model." } }), { status: 400 });
  }
  if (mode === "bad_request") {
    return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "something about the request" } }), { status: 400 });
  }
  if (mode === "no_credits") {
    return new Response(JSON.stringify({ error: { message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 });
  }
  if (title.startsWith("Paneer Butter") && mode === "flaky_once" && flakyFailures++ === 0) {
    return new Response(JSON.stringify({ error: { message: "Overloaded" } }), { status: 529 });
  }
  return new Response(JSON.stringify({
    content: [{ type: "tool_use", id: "t1", name: "save_recipe", input: answerFor(title) }],
  }), { status: 200 });
}) as typeof fetch;

const baseEnv = { DB, YOUTUBE_API_KEY: "YT", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok", CLAUDE_MODEL: "claude-test-model", CLAUDE_DAILY_CAP: "150" };
let env: any = { ...baseEnv };
const get = async (path: string) => {
  const r = await worker.fetch(new Request("https://w.test" + path), env);
  return { status: r.status, body: (await r.json()) as any };
};
/** Everything Tonight shows: Top 3 picks first, then the list. */
const shown = (b: any): any[] => [...(b.picks ?? []), ...b.results];
const status = (id: string) => (raw.prepare("SELECT extraction_status s, extraction_attempts a FROM videos WHERE id = ?").get(id) as any);
const claudeQuota = () => (raw.prepare("SELECT COALESCE(SUM(count), 0) n FROM quota_log WHERE kind = 'claude'").get() as any).n;

const main = async () => {
  // normalize() is strict on missing/malformed answers.
  ok(normalize({}).contains_meat_or_fish === true && normalize({}).is_recipe === false, "missing answers → treated as meat / not a recipe");

  // ---- First Tonight: Claude reads everything, only verified veg/egg recipes are shown.
  mode = "flaky_once";
  let r = await get("/v1/tonight?limit=10");
  const ids = shown(r.body).map((v: any) => v.id).sort();
  ok(r.status === 200, "tonight ok");
  ok(JSON.stringify(ids) === JSON.stringify(["dumaloo", "eggcurry", "ladoo"]), `only verified recipes shown (${ids})`);
  ok(status("biryani").s === "non_veg", "meat caught from Claude's reading even though title/description passed the keyword filter");
  ok(status("combo").s === "not_recipe", "non-recipe video dropped");
  ok(status("weird").s === "non_veg", "malformed Claude answer → hidden (strict)");
  ok(status("flaky").s === "failed" && status("flaky").a === 1, "Claude error → failed, will retry");

  const byId = (id: string) => shown(r.body).find((v: any) => v.id === id);
  const dum = byId("dumaloo");
  ok(dum.recipe_status === "ready" && dum.recipe.title === "Kashmiri Dum Aloo" && dum.recipe.region === "Kashmiri", "recipe attached to the card");
  ok(dum.recipe.ingredients.length === 3 && dum.recipe.ingredients[1].text === "1 cup curd" && dum.recipe.ingredients[1].unit === "cup", "ingredients stored in order with amounts");
  ok(JSON.stringify(dum.recipe.steps) === JSON.stringify(["Fry the potatoes.", "Make the gravy."]), "steps stored");
  ok(byId("ladoo").recipe_status === "watch_only" && byId("ladoo").recipe.watch_only === true, "no recipe text → watch-only card");
  ok(byId("eggcurry").recipe.diet === "egg", "egg dish allowed and labelled egg");

  const call = claudeCalls[0];
  ok(call.headers.get("x-api-key") === "sk-test" && call.headers.get("anthropic-version") === "2023-06-01", "API key + version headers sent");
  ok(call.body.model === "claude-test-model" && call.body.tool_choice?.name === "save_recipe", "model from config, recipe tool forced");
  ok(!JSON.stringify(r.body).includes("sk-test"), "API key never in responses");

  // ---- Second Tonight: nothing re-read; failed one retried once.
  const before = claudeCalls.length;
  r = await get("/v1/tonight?limit=10");
  ok(claudeCalls.length === before + 1 && claudeCalls.at(-1)!.title === "Paneer Butter Masala", "cached recipes not re-read; failed video retried");
  ok(shown(r.body).some((v: any) => v.id === "flaky" && v.recipe_status === "ready"), "retried video now shown");
  ok((raw.prepare("SELECT COUNT(*) n FROM recipe_ingredients").get() as any).n === 0 && (raw.prepare("SELECT COUNT(*) n FROM recipes WHERE json_array_length(ingredients_json) > 0").get() as any).n > 0, "ingredients kept with the recipe, not a row each");

  // ---- Recipe endpoint
  addVideo("solo", "Palak Paneer Recipe");
  r = await get("/v1/recipes/solo");
  ok(r.status === 200 && r.body.video.recipe_status === "ready" && status("solo").s === "done", "recipe screen reads an unread video on demand");
  r = await get("/v1/recipes/biryani");
  ok(r.status === 404, "meat video: recipe endpoint refuses");
  r = await get("/v1/recipes/../etc");
  ok(r.status === 404, "bad id rejected");

  // ---- Credits run out: app still gets videos (keyword-filtered), marked unavailable, with a warning.
  mode = "no_credits";
  addVideo("new1", "Rajma Chawal");
  addVideo("new2", "Aloo Gobi");
  const callsBefore = claudeCalls.length;
  r = await get("/v1/tonight?limit=10");
  const n1 = shown(r.body).find((v: any) => v.id === "new1");
  ok(n1 && n1.recipe_status === "unavailable" && n1.recipe === null, "no credits → unread videos shown without recipe");
  ok(shown(r.body).find((v: any) => v.id === "dumaloo")?.recipe_status === "ready", "already-read recipes still shown");
  ok(!shown(r.body).some((v: any) => v.id === "biryani" || v.id === "combo"), "known meat / non-recipes stay hidden");
  ok(claudeCalls.length - callsBefore <= 6, `stops calling Claude after the credit error (${claudeCalls.length - callsBefore} calls)`);
  ok(r.body.warnings.some((w: string) => /paused/.test(w)), "warning tells the app recipes are paused");
  ok(status("new1").s === "pending" && status("new1").a === 0, "no attempt counted against the video");
  mode = "ok";

  // ---- Any 400 from Claude (request the model rejects): videos still shown, no attempts burned.
  mode = "bad_request";
  addVideo("new3", "Bhindi Masala");
  r = await get("/v1/tonight?limit=10");
  ok(shown(r.body).find((v: any) => v.id === "new3")?.recipe_status === "unavailable" && status("new3").a === 0,
     "400 from Claude → recipes paused, videos still shown, attempts untouched");
  ok(r.body.warnings.some((w: string) => /paused/.test(w)), "400 → paused warning");
  mode = "ok";

  // ---- Daily cap
  const used = claudeQuota();
  env = { ...baseEnv, CLAUDE_DAILY_CAP: String(used + 1) };
  r = await get("/v1/tonight?limit=10");
  ok(claudeQuota() === used + 1, "daily cap respected (1 more read allowed)");
  r = await get("/v1/tonight?limit=10");
  ok(shown(r.body).some((v: any) => v.recipe_status === "unavailable"), "cap reached → remaining unread shown as unavailable");
  env = { ...baseEnv };

  // ---- Per-request limit: 30 unread videos, at most 20 read in one request.
  for (let i = 0; i < 30; i++) addVideo(`bulk${i}`, `Bulk Veg Dish ${i}`);
  const c0 = claudeCalls.length;
  r = await get("/v1/tonight?limit=30");
  ok(claudeCalls.length - c0 === 20, `one request reads at most 20 (${claudeCalls.length - c0})`);

  // ---- Cron reads the backlog.
  const pendingBefore = (raw.prepare("SELECT COUNT(*) n FROM videos WHERE extraction_status = 'pending'").get() as any).n;
  let waited: Promise<unknown> | null = null;
  await worker.scheduled!({ cron: EXTRACT_CRON } as any, env, { waitUntil: (p: Promise<unknown>) => (waited = p) } as any);
  await waited;
  const pendingAfter = (raw.prepare("SELECT COUNT(*) n FROM videos WHERE extraction_status = 'pending'").get() as any).n;
  ok(pendingBefore > 0 && pendingAfter === 0, `30-minute cron reads the backlog (${pendingBefore} → ${pendingAfter})`);

  // ---- Course back-fill: recipes saved before M4 (course NULL) are re-read once, then never again.
  raw.prepare("UPDATE recipes SET course = NULL WHERE video_id IN ('dumaloo', 'eggcurry')").run();
  const c1 = claudeCalls.length;
  waited = null;
  await worker.scheduled!({ cron: EXTRACT_CRON } as any, env, { waitUntil: (p: Promise<unknown>) => (waited = p) } as any);
  await waited;
  const retitled = claudeCalls.slice(c1).map((c) => c.title);
  ok(retitled.some((t) => t.startsWith("Kashmiri")) && retitled.some((t) => t.startsWith("Anda")), "cron re-reads untagged recipes");
  ok((raw.prepare("SELECT COUNT(*) n FROM recipes WHERE course IS NULL").get() as any).n === 0, "every recipe tagged afterwards");
  const c2 = claudeCalls.length;
  waited = null;
  await worker.scheduled!({ cron: EXTRACT_CRON } as any, env, { waitUntil: (p: Promise<unknown>) => (waited = p) } as any);
  await waited;
  ok(claudeCalls.length === c2, "no re-reading loop when Claude gives no course");

  // ---- Admin backlog endpoint needs the token
  const unauth = await worker.fetch(new Request("https://w.test/admin/extract", { method: "POST" }), env);
  ok(unauth.status === 401, "/admin/extract needs the admin token");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
