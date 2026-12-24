// Phase 3 / S4 tests: amounts → packs/weights/multi-buys, store choice with the extra-stop threshold, end to end.
import Database from "better-sqlite3";
import { useNewestPrices } from "./newest";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { choosePlan, mustBuy, needFrom, optionFor, PlanLine } from "../src/plan";
import type { Candidate } from "../src/shop";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Amounts from the app's list
const n = needFrom([{ quantity: 500, unit: "g" }, { quantity: 1, unit: "kg" }, { quantity: 2, unit: "cup" }, { quantity: 3, unit: null }, { quantity: 1, unit: "inch" }]);
ok(n.g === 1500 && Math.round(n.ml!) === 473 && n.each === 3, `amounts → 1500 g, 473 ml, 3 each (${JSON.stringify(n)})`);
ok(JSON.stringify(needFrom(undefined)) === "{}", "no amounts → nothing known");
ok(mustBuy("when you buy 4") === 4 && mustBuy("When you buy in multiples of 2") === 2 && mustBuy("must buy TWO") === 2 && mustBuy("with Jewel-Osco for U") === 1 && mustBuy(null) === 1, "deal minimums read from notes");

// ---- One product, what you'd pay
const cand = (o: Partial<Candidate>): Candidate => ({
  cand_key: "x", store_id: "aldi", store_name: "Aldi", name: "x", size_text: null, price: 1, unit_price: null, unit_basis: null,
  source: "shelf", quantity: 1, per: null, note: null, valid_to: null, observed_at: "", ...o,
});
let o = optionFor(cand({ name: "Basmati Rice", size_text: "32 oz", price: 3.55 }), { g: 1500 });
ok(o.cost === 7.1 && o.buy.startsWith("2 × $3.55") && !o.estimate, `1.5 kg of rice in 32 oz bags → 2 bags, $7.10 (${o.buy})`);
o = optionFor(cand({ name: "Onions", price: 0.59, per: "lb", source: "flyer", unit_price: 1.3, unit_basis: "kg" }), { g: 1000 });
ok(o.cost === 1.3 && /2\.2 lb/.test(o.buy), `1 kg of onions at 59¢/lb → $1.30 (${o.buy})`);
o = optionFor(cand({ name: "Onions", price: 0.59, per: "lb", source: "flyer", unit_price: 1.3, unit_basis: "kg" }), { each: 2 });
ok(o.cost === 0.59 && o.estimate, "count needed, sold by weight → 1 lb, marked as an estimate");
o = optionFor(cand({ name: "Seedless Cucumbers", price: 0.99, per: "each", source: "flyer" }), { each: 3 });
ok(o.cost === 2.97 && o.buy.startsWith("3 ×"), `3 cucumbers at 99¢ each → $2.97`);
o = optionFor(cand({ name: "Cilantro", price: 1, quantity: 3, per: "bunch", source: "flyer" }), {});
ok(o.cost === 0.33 && /3 for \$1\.00/.test(o.buy), `3 bunches for $1, need one → $0.33 (${o.buy})`);
o = optionFor(cand({ name: "Utz Chips", price: 6, quantity: 2, per: "pack", note: "when you buy 2", source: "flyer" }), {});
ok(o.cost === 6 && /must buy 2/.test(o.buy), `2 for $6 when you buy 2 → $6 (${o.buy})`);
o = optionFor(cand({ name: "Greek Yogurt", size_text: "32 oz", price: 3.79 }), { ml: 100 });
ok(o.cost === 3.79 && o.estimate, "needed in ml, sold by weight → one pack, estimate");

// ---- Choosing stores
const line = (key: string, cost: number): PlanLine => ({ key, name: key, product: key, size_text: null, source: "shelf", note: null, valid_to: null, unit_price: null, unit_basis: null, cost, buy: "", estimate: false });
const best = new Map<string, Map<string, PlanLine>>([
  ["rice", new Map([["aldi", line("rice", 7.1)], ["jewel", line("rice", 9.0)]])],
  ["potato", new Map([["aldi", line("potato", 3.49)], ["jewel", line("potato", 2.47)]])],
]);
let p = choosePlan(best, ["rice", "potato"], 5);
ok(p.stores.join() === "aldi" && p.total === 10.59, `saving $1.02 isn't worth a $5 stop → Aldi only ($${p.total})`);
p = choosePlan(best, ["rice", "potato"], 0.5);
ok(p.stores.sort().join() === "aldi,jewel" && p.total === 9.57, `with a $0.50 threshold → both stores ($${p.total})`);
best.set("cucumber", new Map([["jewel", line("cucumber", 2.97)]]));
p = choosePlan(best, ["rice", "potato", "cucumber"], 5);
ok(p.stores.join() === "jewel" && p.total === 14.44 && p.missing.length === 0, `Jewel has all three for $14.44 < Aldi+Jewel $12.54 + $5 stop → Jewel only (${p.stores})`);
best.get("rice")!.delete("jewel");
p = choosePlan(best, ["rice", "potato", "cucumber"], 5);
ok(p.stores.sort().join() === "aldi,jewel" && p.missing.length === 0, "rice only at Aldi, cucumber only at Jewel → both stores, nothing missing");
best.set("toor dal", new Map());
p = choosePlan(best, ["rice", "potato", "cucumber", "toor dal"], 5);
ok(p.missing.join() === "toor dal", "an item nobody has → missing");

// ---- End to end
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"]) {
  raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
}
// Products here count as already checked for meat (unchecked packaged food is hidden; see items.test.ts).
raw.function("norm", (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
raw.exec("CREATE TRIGGER checked AFTER INSERT ON products BEGIN INSERT OR IGNORE INTO item_names (name_norm, item, grp, organic, decided_at, source, meat_checked) VALUES (norm(NEW.name), norm(NEW.name), NULL, 0, '2000-01-01', 'fallback', 1); END");
const args = (sql: string, ps: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(ps.map((v, i) => [i + 1, v]))] : ps);
const stmt = (sql: string, params: unknown[] = []): any => ({
  bind: (...ps: unknown[]) => stmt(sql, ps),
  run: async () => ({ meta: { changes: raw.prepare(sql).run(...args(sql, params)).changes } }),
  all: async () => ({ results: raw.prepare(sql).all(...args(sql, params)) }),
  first: async () => raw.prepare(sql).get(...args(sql, params)) ?? null,
  _run: () => {
    const s = raw.prepare(sql);
    return s.reader ? { results: s.all(...args(sql, params)), meta: {} } : { meta: { changes: s.run(...args(sql, params)).changes } };
  },
});
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok" };
const now = new Date().toISOString();
const product = (id: number, name: string, size: string, price: number, unit: number) => {
  raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, size_text, updated_at) VALUES (?, 'aldi', ?, ?, ?, ?)").run(id, `sku${id}`, name, size, now);
  raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, unit_price, unit_basis, source, observed_at) VALUES (?, 'aldi', 'x', ?, ?, 'kg', 'collector', ?)").run(id, price, unit, now);
  useNewestPrices(raw);
};
product(1, "Earthly Grains Basmati Rice", "32 oz", 3.55, 3.91);
product(2, "Russet Potatoes", "5 lb", 3.49, 1.54);
raw.prepare("INSERT INTO deals (store_id, flyer_url, name, size_text, price, quantity, per, unit_price, unit_basis, category, valid_to, observed_at, note) VALUES ('jewel', 'f', 'Fuyu Persimmons ea., Seedless Cucumbers ea., Zucchini Squash or Eggplant lb.', '', 0.99, 1, 'each', 0.99, 'each', 'produce', '2099-01-01', ?, 'with Jewel-Osco for U')").run(now);
globalThis.fetch = (async (_input: any, init?: any) => {
  const body = JSON.parse(init.body);
  const verdicts = body.messages[0].content[0].text.split("\n").map((l: string) => ({ id: l.split(":")[0], match: true }));
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: body.tool_choice.name, input: { verdicts } }] }), { status: 200 });
}) as typeof fetch;
const post = async (body: unknown) => {
  const r = await worker.fetch(new Request("https://w.test/v1/plan", { method: "POST", body: JSON.stringify(body) }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  ok((await post({ items: [] })).status === 400, "plan needs items");
  const r = await post({
    threshold: 5,
    items: [
      { key: "basmati rice", name: "Basmati Rice", amounts: [{ quantity: 1500, unit: "g" }] },
      { key: "potato", name: "Potato", amounts: [{ quantity: 1, unit: "kg" }] },
      { key: "cucumber", name: "Cucumber", amounts: [{ quantity: 2, unit: null }] },
      { key: "toor dal", name: "Toor Dal", amounts: [] },
    ],
  });
  ok(r.status === 200, `plan made (${r.status} ${r.body.message ?? ""})`);
  const aldi = r.body.stores.find((s: any) => s.store_id === "aldi");
  const jewel = r.body.stores.find((s: any) => s.store_id === "jewel");
  ok(aldi?.items.length === 2 && aldi.subtotal === 10.59, `Aldi: rice (2 bags) + potatoes = $10.59 (${aldi?.subtotal})`);
  ok(jewel?.items[0]?.product === "Seedless Cucumbers" && jewel.items[0].cost === 1.98 && jewel.items[0].note === "with Jewel-Osco for U", "Jewel: 2 cucumbers $1.98, shown by the matching part, with its condition");
  ok(r.body.total === 12.57 && r.body.missing.map((m: any) => m.key).join() === "toor dal", `total $12.57, toor dal missing (${r.body.total})`);
  ok(r.body.single_store?.store_id === "aldi" && r.body.single_store.missing === 2 && r.body.savings === null, "single-store comparison reported (not comparable: it misses more items)");
  ok(r.body.stores[0].store_id === "aldi", "store with the most items first");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
