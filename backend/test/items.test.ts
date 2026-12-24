// Shopping tab grouping: product names → plain items (Claude once, kept), fallback cleaning, best store per item.
import Database from "better-sqlite3";
import { useNewestPrices } from "./newest";
import { readFileSync } from "node:fs";
import { canonName, fallbackItem, nameItems as nameQueued, queueMissingNames } from "../src/items";
import { catalog, groupItem, pickCandidates, rowSection, type Candidate } from "../src/shop";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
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

// Products here are inserted by hand, so look for new names first (in the app: when they're saved, and once a day).
const nameItems = async (db: D1Database, cfg: { key: string; dailyCap?: number }) => (await queueMissingNames(db), nameQueued(db, cfg));

let calls: any[] = [];
let answer: (lines: string[]) => any = () => ({ items: [] });
globalThis.fetch = (async (_input: any, init?: any) => {
  const body = JSON.parse(init.body);
  calls.push(body);
  const lines = String(body.messages[0].content[0].text).split("\n");
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "name_items", input: answer(lines) }] }), { status: 200 });
}) as typeof fetch;

const cand = (store: string, name: string, price: number, unit: number | null, basis: string | null, extra: Partial<Candidate> = {}): Candidate => ({
  cand_key: `${store}|${name}`, store_id: store, store_name: store, name, size_text: null, price, unit_price: unit, unit_basis: basis,
  source: "shelf", quantity: 1, per: null, note: null, valid_to: null, observed_at: "2026-12-20", section: "vegetables", ...extra,
});

const main = async () => {
  // fallback cleaning
  ok(fallbackItem("Yellow Onion - 3 Lb").item === "yellow onion", "fallback: size dropped");
  ok(fallbackItem("Fresh Yellow Onions, 3 lb Bag").item === "yellow onion", "fallback: fresh/bag/plural dropped");
  const org = fallbackItem("O Organics Organic Baby Carrots 16 oz");
  ok(org.item === "baby carrot" && org.organic, "fallback: brand + organic flag");
  ok(fallbackItem("Fresh Cherries").item === "cherry", "fallback: -ies → -y");
  ok(fallbackItem("Roastable Brussel Sprouts Ha Ame").group === "brussels sprout", "fallback: brussel/brussels sprouts");
  ok(fallbackItem("Celery Quality Rich Antioxidant").group === "celery" && fallbackItem("Celery Quality Rich Antioxidant").item === "celery", "fallback: marketing words dropped");
  ok(fallbackItem("Ha Ame Mystery Root").group === "ha ame mystery root", "fallback: no known item → whole cleaned name, not one word");
  ok(fallbackItem("Clancy's Wavy Potato Chips").group !== "potato" && fallbackItem("Mango Juice 52 oz").group === "mango juice", "fallback: processed foods keep their own row");
  ok(fallbackItem("Spinach Baby").group === "spinach" && fallbackItem("Pear Asian").group === "pear", "fallback: basic item found anywhere in the name");
  ok(fallbackItem("Bananas, approximately 1 lb").group === "banana" && fallbackItem("Sweet Potatoes 3 lb").group === "sweet potato", "fallback: 'approximately' ignored; most specific basic item wins");
  ok(fallbackItem("Grade A Assorted Peppers").group === "pepper" && fallbackItem("Apple Variety Pack").group === "apple", "fallback: one-letter and filler words skipped");
  ok(fallbackItem("Honeycrisp Apples 3 lb").group === "apple" && fallbackItem("Red Onion").group === "onion", "fallback: basic item found");

  // One spelling per name
  const same = (a: string, b: string, msg: string) => ok(canonName(a) === canonName(b), `${msg} (${canonName(a)} / ${canonName(b)})`);
  same("Brussel Sprouts", "brussels sprout", "brussel/brussels, plural/singular");
  same("brussels sprouts", "Brussels Sprout", "case and plural");
  ok(canonName("Brussel Sprouts") === "brussels sprout", "canonical form: brussels sprout");
  ok(canonName("Curry Leaves") === "curry leaf" && canonName("Olives") === "olive" && canonName("Cloves") === "clove", "-ves plurals");
  ok(canonName("Asparagus") === "asparagus" && canonName("Hummus") === "hummus" && canonName("Swiss Chard") === "swiss chard", "words ending in -s that aren't plurals");
  ok(canonName("Jalapeño Peppers") === "jalapeno pepper" && canonName("Cherries") === "cherry" && canonName("Tomatoes") === "tomato", "accents, -ies, -oes");
  ok(canonName("Ground Coriander") === "ground coriander", "coriander (the spice) left alone");

  // Claude names new products once
  const now = new Date().toISOString();
  const add = (id: number, store: string, name: string) => raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, store, `p${id}`, name, now);
  add(1, "aldi", "Yellow Onions 3 lb");
  add(2, "woodmans", "Fresh Yellow Onions, 3 lb Bag");
  add(3, "walmart", "Yellow Onions 3 lb"); // same name as Aldi's: named once
  add(4, "jewel", "O Organics Organic Baby Spinach - 5 Oz");
  answer = (lines) => ({
    items: lines.map((l) => {
      const [id, name] = [l.split(":")[0], l.slice(l.indexOf(":") + 2)];
      const item = /spinach/i.test(name) ? "baby spinach" : /onion/i.test(name) ? "yellow onion" : "BAD NAME!!";
      return { id, item, group: item.split(" ").pop(), organic: /organic/i.test(name), meat: false };
    }),
  });
  let r = await nameItems(DB, { key: "k", dailyCap: 5 });
  const rows = raw.prepare("SELECT name_norm, item, grp, organic FROM item_names ORDER BY name_norm").all() as any[];
  ok(r.named === 3 && rows.length === 3 && calls.length === 1, `3 distinct names named in one call (${r.named})`);
  ok(rows.find((x) => /spinach/.test(x.name_norm))?.organic === 1, "organic flag kept");
  ok(rows.find((x) => /^yellow onions 3 lb$/.test(x.name_norm))?.grp === "onion", "basic item (group) kept");
  ok(calls[0].tool_choice.name === "name_items", "forced tool call");
  const n1 = calls.length;
  r = await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(r.named === 0 && calls.length === 1, "already named → no Claude call");
  add(5, "aldi", "Mystery Thing");
  r = await nameItems(DB, { key: "k", dailyCap: 5 });
  const stop = raw.prepare("SELECT item, source, attempts FROM item_names WHERE name_norm = 'mystery thing'").get() as any;
  ok(stop?.source === "fallback" && stop.attempts === 1 && calls.length === 2, "bad answer → saved as a stopgap, not as Claude's name");
  await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === 2, "…not sent again right away");
  raw.exec("UPDATE name_queue SET try_after = '2000-01-01' WHERE name_norm = 'mystery thing'");
  await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === 3, "…but tried again after 6 hours");
  raw.exec("UPDATE item_names SET attempts = 2 WHERE name_norm = 'mystery thing'; UPDATE name_queue SET try_after = '2000-01-01' WHERE name_norm = 'mystery thing'");
  await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === 4 && !raw.prepare("SELECT 1 FROM name_queue WHERE name_norm = 'mystery thing'").get(), "…a third time, then it leaves the queue");
  await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === 4, "…and given up on after 3 tries");
  // Later batches see the basic items already in use, and Claude's names are saved in one spelling
  add(7, "aldi", "Brussels Sprouts 12 oz");
  answer = (lines) => ({ items: lines.map((l) => ({ id: l.split(":")[0], item: "Brussel Sprouts", group: "Brussel Sprouts", organic: false, meat: false })) });
  await nameItems(DB, { key: "k", dailyCap: 50 });
  const last = calls[calls.length - 1];
  ok(/already in use/.test(last.system) && /onion/.test(last.system), "prompt lists the basic items already in use");
  ok((raw.prepare("SELECT item, grp FROM item_names WHERE name_norm = 'brussels sprouts 12 oz'").get() as any)?.grp === "brussels sprout", "Claude's 'Brussel Sprouts' saved as 'brussels sprout'");
  answer = (lines) => ({
    items: lines.map((l) => {
      const [id, name] = [l.split(":")[0], l.slice(l.indexOf(":") + 2)];
      const item = /spinach/i.test(name) ? "baby spinach" : /onion/i.test(name) ? "yellow onion" : "BAD NAME!!";
      return { id, item, group: item.split(" ").pop(), organic: /organic/i.test(name), meat: false };
    }),
  });

  // NO MEAT, second layer: Claude says a product contains meat though its name doesn't
  add(8, "aldi", "Supreme Rising Crust Pizza");
  answer = (lines) => ({ items: lines.map((l) => ({ id: l.split(":")[0], item: "pizza", group: "pizza", organic: false, meat: true })) });
  await nameItems(DB, { key: "k", dailyCap: 50 });
  for (const [id, name] of [[8, "x"], [1, "y"]] as const) raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, source, observed_at) VALUES (?, 'aldi', 'frozen', 4.99, 'collector', ?)").run(id, now), void name;
  raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, updated_at) VALUES (9, 'aldi', 'p9', 'Beef Franks', ?)").run(now);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, source, observed_at) VALUES (9, 'aldi', 'deli', 4.99, 'collector', ?)").run(now);
  useNewestPrices(raw);
  const shown = JSON.stringify(await catalog(DB));
  ok(/Yellow Onions/.test(shown) && !/Supreme Rising/.test(shown), "product Claude says has meat → never shown");
  ok(!/Franks/.test(shown), "meat saved before the filter knew the word → never shown");
  raw.exec("UPDATE item_names SET meat_checked = 0, grp = 'pizza', item = 'pizza' WHERE name_norm LIKE 'supreme%'");
  ok(!/Supreme Rising/.test(JSON.stringify(await catalog(DB))), "frozen product not checked for meat yet → hidden");
  const tries = calls.length;
  await nameItems(DB, { key: "k", dailyCap: 50 });
  ok(calls.length === tries + 1 && (raw.prepare("SELECT grp FROM item_names WHERE name_norm LIKE 'supreme%'").get() as any).grp === "non veg", "…and an older name gets its meat check");
  raw.exec("UPDATE item_names SET meat_checked = 1, grp = 'pizza' WHERE name_norm LIKE 'supreme%'");
  ok(/Supreme Rising/.test(JSON.stringify(await catalog(DB))), "checked and meat-free → shown");
  raw.exec("DELETE FROM products WHERE id IN (8, 9)");
  answer = (lines) => ({
    items: lines.map((l) => {
      const [id, name] = [l.split(":")[0], l.slice(l.indexOf(":") + 2)];
      const item = /onion/i.test(name) ? "yellow onion" : "BAD NAME!!";
      return { id, item, group: item.split(" ").pop(), organic: false, meat: false };
    }),
  });

  raw.exec("DELETE FROM quota_log");
  // With whole stores read, an item's plain products aren't crowded out by things that only mention it
  const many = [...Array.from({ length: 300 }, (_, i) => cand("woodmans", `Brand ${i} Sour Cream & Onion Ridged Chips`, 3, null, null)), cand("woodmans", "Yellow Onions", 1, 1, "kg"), cand("aldi", "White Onion 3 lb", 2, 1.5, "kg")];
  const picked = pickCandidates(many, (c) => (/Brand 299 /.test(c.name) ? "yes" : undefined));
  ok(picked.length <= 31 && picked.some((c) => c.name === "Yellow Onions") && picked.some((c) => c.store_id === "aldi") && /Brand 299 /.test(picked[0].name), `plain onions from every store kept, known matches always (${picked.length})`);

  // A Claude row without a group (from before groups existed) → named again once
  raw.exec("UPDATE item_names SET grp = NULL WHERE name_norm = 'yellow onions 3 lb'");
  const n0 = calls.length;
  r = await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === n0 + 1 && r.named === 1 && (raw.prepare("SELECT grp FROM item_names WHERE name_norm = 'yellow onions 3 lb'").get() as any).grp === "onion", "old names without a group are renamed once");
  raw.exec("UPDATE quota_log SET count = 99 WHERE kind = 'catalog'");
  const before = calls.length;
  await nameItems(DB, { key: "k", dailyCap: 5 });
  ok(calls.length === before, "daily cap respected");

  // Big backlog: batches of at most 60 names, so Claude's reply always fits
  raw.exec("DELETE FROM quota_log");
  for (let i = 0; i < 130; i++) add(1000 + i, "woodmans", `Test Vegetable Number ${i}`);
  const c0 = calls.length;
  r = await nameItems(DB, { key: "k", dailyCap: 50 });
  const sizes = calls.slice(c0).map((c) => String(c.messages[0].content[0].text).split("\n").length);
  ok(sizes.length === 3 && Math.max(...sizes) <= 60 && r.left === 0, `130 names → 3 calls of ≤60 (${sizes.join(", ")})`);

  // grouping: best per store in the row's unit
  const g = groupItem("yellow onion", [
    cand("aldi", "Yellow Onions 3 lb", 2.49, 1.83, "kg"),
    cand("woodmans", "White Onion loose", 0.99, 2.18, "kg"),
    cand("woodmans", "Yellow Onion Bag 5 lb", 3.99, 1.76, "kg"),
    cand("walmart", "Fresh Yellow Onion, Each", 0.75, 0.75, "each"),
  ]);
  ok(g.stores.map((s) => s.store_id).join(",") === "woodmans,aldi,walmart", `stores by cost per kg, per-each store last (${g.stores.map((s) => s.store_id)})`);
  ok(g.stores[0].best.name === "Yellow Onion Bag 5 lb", "each store's cheapest per kg option");
  ok(g.options.length === 4 && g.section === "vegetables", "all options kept, section");
  const from = (...parts: [string, number][]) => parts.flatMap(([section, n]) => Array.from({ length: n }, () => ({ section })));
  ok(rowSection(from(["icecream", 60], ["vegetables", 1])) === "icecream", "one stray ice cream bar in the vegetable aisle doesn't make ice cream a vegetable");
  ok(rowSection(from(["dairy", 397], ["snacks", 7], ["vegetables", 2])) === "dairy", "cheese stays in dairy");
  ok(rowSection(from(["vegetables", 8], ["frozen", 20], ["produce", 2])) === "vegetables", "a real share of fresh ones keeps the row in vegetables");
  ok(rowSection([]) === "other", "no products: other");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
