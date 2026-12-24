// Phase 3 / S2 tests: list items → matching store products, Claude's verdicts kept, owner feedback, watch list.
import Database from "better-sqlite3";
import { useNewestPrices } from "./newest";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { candKey, cleanKey, focusOf } from "../src/shop";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

ok(cleanKey(" Green  Chili ") === "green chili" && cleanKey("x".repeat(41)) === null && cleanKey("<b>") === null, "item keys cleaned");
ok(focusOf("cucumber", "Fuyu Persimmons ea., Seedless Cucumbers ea., Zucchini Squash or Eggplant lb., Andy Boy Rapini bunch") === "Seedless Cucumbers", "multi-product deal → the part that is the item");
ok(focusOf("eggplant", "Fuyu Persimmons ea., Seedless Cucumbers ea., Zucchini Squash or Eggplant lb.") === "Eggplant", "last 'or' part, unit word dropped");
ok(focusOf("cucumber", "English Cucumbers") === null && focusOf("kiwi", "Hass Avocados, Lemons or Cucumbers") === null, "single product or no part → null");
ok(candKey("aldi", "Russet Potatoes, 5 lb!", "5 lb") === "aldi|russet potatoes 5 lb|5 lb", "candidate key");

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
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok", MATCH_DAILY_CAP: "5" };

// Store data: Aldi shelf prices + Jewel/Patel deals.
const now = new Date().toISOString();
const old = new Date(Date.now() - 40 * 86400000).toISOString();
const product = (id: number, name: string, size: string | null, price: number, unit: number | null, basis: string | null, when = now) => {
  raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, size_text, updated_at) VALUES (?, 'aldi', ?, ?, ?, ?)").run(id, `sku${id}`, name, size, when);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, unit_price, unit_basis, source, observed_at) VALUES (?, 'aldi', 'x', ?, ?, ?, 'collector', ?)").run(id, price, unit, basis, when);
  useNewestPrices(raw);
};
product(1, "Russet Potatoes", "5 lb", 3.49, 1.54, "kg");
product(2, "Clancy's Wavy Potato Chips", "10 oz", 2.29, 8.08, "kg");
product(3, "Sweet Potatoes", "3 lb", 2.99, 2.2, "kg");
product(4, "Earthly Grains Basmati Rice", "32 oz", 3.55, 3.91, "kg");
product(5, "Old Gold Potatoes", "3 lb", 1.0, 0.73, "kg", old); // too old to count
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const deal = (store: string, name: string, price: number, qty: number, per: string, unit: number, note: string | null = null, validTo = "2099-01-01") =>
  raw.prepare("INSERT INTO deals (store_id, flyer_url, name, size_text, price, quantity, per, unit_price, unit_basis, category, valid_to, observed_at, note) VALUES (?, 'f', ?, '', ?, ?, ?, ?, 'kg', 'produce', ?, ?, ?)").run(store, name, price, qty, per, unit, validTo, now, note);
deal("walmart", "Fresh Whole Russet Potatoes", 2.47, 1, "pack", 1.09);
deal("jewel", "Cubed Butternut Squash or Sweet Potatoes", 3.99, 1, "each", 3.99);
deal("patel", "Cilantro", 1, 3, "bunch", 0.33);
deal("jewel", "Ended Potato Deal", 0.1, 1, "lb", 0.22, null, "2000-01-01");

// Fake Claude: says no to chips/sweet potato/squash, yes otherwise.
let claudeCalls = 0;
let lastPrompt = "";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.startsWith("https://api.anthropic.com/")) {
    claudeCalls++;
    const body = JSON.parse(init.body);
    lastPrompt = body.messages[0].content[0].text;
    const verdicts = lastPrompt.split("\n").map((line: string) => {
      const [id] = line.split(":");
      return { id, match: !/chips|sweet|squash/i.test(line) };
    });
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: body.tool_choice.name, input: { verdicts } }] }), { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;

const post = async (path: string, body: unknown) => {
  const r = await worker.fetch(new Request("https://w.test" + path, { method: "POST", body: JSON.stringify(body) }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  ok((await post("/v1/match", { items: [] })).status === 400, "empty list refused");
  ok((await post("/v1/match", { items: [{ key: "<script>" }] })).status === 400, "bad keys refused");

  let r = await post("/v1/match", { items: [{ key: "potato", name: "Potato" }, { key: "cilantro" }, { key: "coriander" }, { key: "toor dal" }] });
  ok(r.status === 200 && claudeCalls === 1, `one Claude call judges all pairs (${r.status}, ${claudeCalls} calls)`);
  const potato = r.body.items.find((i: any) => i.key === "potato");
  ok(JSON.stringify(potato.matches.map((m: any) => m.store_id + ":" + m.name)) === JSON.stringify(["walmart:Fresh Whole Russet Potatoes", "aldi:Russet Potatoes"]), `potato → russet potatoes only, cheapest first (${potato.matches.map((m: any) => m.name).join(", ")})`);
  ok(!/Old Gold|Ended Potato/.test(lastPrompt), "stale prices and ended deals aren't candidates");
  ok(potato.matches[0].source === "flyer" && potato.matches[1].source === "shelf", "source shown (flyer vs shelf)");
  ok(r.body.items.find((i: any) => i.key === "coriander").matches[0]?.name === "Cilantro", "coriander finds Patel's cilantro (spellings)");
  ok(r.body.items.find((i: any) => i.key === "toor dal").matches.length === 0, "no product → empty matches");
  ok((raw.prepare("SELECT COUNT(*) n FROM match_verdicts WHERE source = 'claude'").get() as any).n >= 6, "verdicts kept");
  ok((raw.prepare("SELECT COUNT(*) n FROM watch_terms WHERE term IN ('potato','cilantro','coriander','toor dal')").get() as any).n === 4, "list items joined the watch list");

  r = await post("/v1/match", { items: [{ key: "potato" }] });
  ok(claudeCalls === 1 && r.body.judged === 0 && r.body.items[0].matches.length === 2, "second time: no Claude call, same matches");

  // Owner says the Walmart one isn't right → gone, and it stays gone.
  const walmartKey = r.body.items[0].matches[0].cand_key;
  ok((await post("/v1/match/feedback", { item_key: "potato", cand_key: walmartKey, verdict: "no" })).status === 200, "feedback saved");
  ok((await post("/v1/match/feedback", { item_key: "potato", cand_key: "nope", verdict: "no" })).status === 400, "bad feedback refused");
  r = await post("/v1/match", { items: [{ key: "potato" }] });
  ok(r.body.items[0].matches.length === 1 && r.body.items[0].matches[0].store_id === "aldi", "owner's 'Not this' wins");
  // And "Yes" on something Claude rejected brings it in.
  const sweet = candKey("aldi", "Sweet Potatoes", "3 lb");
  await post("/v1/match/feedback", { item_key: "potato", cand_key: sweet, verdict: "yes" });
  r = await post("/v1/match", { items: [{ key: "potato" }] });
  ok(r.body.items[0].matches.some((m: any) => m.name === "Sweet Potatoes"), "owner's 'Yes' wins too");

  // Daily cap reached → name matches come back as "maybe", nothing fails.
  raw.prepare("INSERT INTO quota_log (day, kind, count) VALUES (?, 'match', 99) ON CONFLICT(day, kind) DO UPDATE SET count = 99").run(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())
  );
  product(6, "Basmati Rice Organic", "2 lb", 4.29, 4.73, "kg");
  r = await post("/v1/match", { items: [{ key: "basmati rice" }] });
  ok(r.status === 200 && r.body.capped && r.body.items[0].maybe.length === 2 && claudeCalls === 1, "cap reached → 'maybe' list, no Claude call");

  // Shopping tab: one row per item, every store's best price, all products behind it
  raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, size_text, url, updated_at) VALUES (90, 'woodmans', 'w90', 'Okra', '1 lb', 'https://shopwoodmans.com/x', ?)").run(now);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, source, observed_at) VALUES (90, 'woodmans', 'fresh vegetables', 3.49, 3.99, 7.69, 'kg', 'collector', ?)").run(old);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, source, observed_at) VALUES (90, 'woodmans', 'fresh vegetables', 2.99, 3.49, 6.59, 'kg', 'collector', ?)").run(now);
  // Claude named Aldi's russets and Walmart's deal the same item; Woodman's okra stays unnamed (fallback name).
  raw.prepare("INSERT INTO item_names (name_norm, item, organic, decided_at) VALUES ('russet potatoes', 'russet potato', 0, ?), ('fresh whole russet potatoes', 'russet potato', 0, ?) ON CONFLICT(name_norm) DO UPDATE SET item = excluded.item, grp = excluded.grp, source = 'claude'").run(now, now);
  raw.exec("UPDATE products SET image_url = 'https://img/russet.jpg' WHERE id = 1");
  // Two stores' brussels sprouts, named in two spellings → one row
  raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, size_text, updated_at) VALUES (91, 'woodmans', 'w91', 'Roastable Brussel Sprouts', '1 lb', ?), (92, 'aldi', 'a92', 'Brussels Sprouts 12 oz', '12 oz', ?)").run(now, now);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, unit_price, unit_basis, source, observed_at) VALUES (91, 'woodmans', 'fresh vegetables', 2.99, 6.59, 'kg', 'collector', ?), (92, 'aldi', 'fresh vegetables', 2.49, 7.32, 'kg', 'collector', ?)").run(now, now);
  raw.prepare("INSERT INTO item_names (name_norm, item, grp, organic, decided_at) VALUES ('roastable brussel sprouts', 'brussel sprout', 'brussel sprout', 0, ?), ('brussels sprouts 12 oz', 'brussels sprouts', 'brussels sprouts', 0, ?) ON CONFLICT(name_norm) DO UPDATE SET item = excluded.item, grp = excluded.grp, source = 'claude'").run(now, now);
  useNewestPrices(raw);
  const cat = await worker.fetch(new Request("https://w.test/v1/catalog"), env);
  const cj = (await cat.json()) as any;
  const potatoRow = cj.items.find((i: any) => i.item === "potato");
  const russet = potatoRow?.varieties?.find((v: any) => v.item === "russet potato");
  ok(cat.status === 200 && potatoRow && russet?.stores.length === 2, "catalog: one 'potato' row; russet potatoes inside it, two stores");
  ok(potatoRow?.stores[0].store_id === "walmart" && potatoRow.stores[0].best.unit_price === 1.09, "catalog: row lists each store's cheapest potato, cheapest store first");
  ok(russet?.options.length === 2 && potatoRow.options.length === 0, "catalog: products live in the varieties");
  ok(potatoRow?.image === "https://img/russet.jpg" && russet.image === "https://img/russet.jpg", "catalog: card photo from a product in it");
  ok(cj.items.some((i: any) => i.item === "sweet potato") && !potatoRow.varieties.some((v: any) => /chip/.test(v.item)), "catalog: sweet potato its own row; chips not under potato");
  const okra = cj.items.find((i: any) => i.item === "okra");
  ok(okra?.section === "vegetables" && okra.varieties[0].item === "okra" && okra.stores[0].best.price === 2.99 && okra.stores[0].best.regular_price === 3.49 && okra.stores[0].best.url === "https://shopwoodmans.com/x", "catalog: unnamed product grouped by its own words; newest price, sale, link");
  ok(cj.items.some((i: any) => i.item === "cilantro" && i.section === "produce"), "catalog: running deals included");
  const sprouts = cj.items.filter((i: any) => /brussel/.test(i.item));
  ok(sprouts.length === 1 && sprouts[0].item === "brussels sprout" && sprouts[0].stores.length === 2 && sprouts[0].varieties.length === 1, `catalog: brussel/brussels sprout(s) → one row, one kind, two stores (${sprouts.map((x: any) => x.item)})`);
  ok(!cj.items.some((i: any) => i.item === "russet potato"), "catalog: no separate row per variety");
  ok(!JSON.stringify(cj).match(/Old Gold|Ended Potato/), "catalog: stale prices and ended deals left out");
  const items = cj.items.map((i: any) => i.item);
  ok(items.join("|") === [...items].sort((a: string, b: string) => a.localeCompare(b)).join("|"), "catalog: rows sorted by item");
  ok(cj.unnamed > 0 && cj.products >= cj.items.length, "catalog: counts products and not-yet-named ones");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
