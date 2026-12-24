// Round 2 of using the database less: the current price on the product. Same prices as before, far fewer writes.
import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { useNewestPrices } from "./newest";
import { currentPrices, PriceIn, RESEEN_DAYS, savePrice } from "../src/prices";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
const files = readdirSync(`${ROOT}/migrations`).filter((f) => f.endsWith(".sql")).sort();
for (const m of files.filter((f) => f < "0031")) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));

const args = (p: unknown[]) => [Object.fromEntries(p.map((v, i) => [i + 1, v]))];
const stmt = (sql: string, params: unknown[] = []): any => ({
  sql,
  bind: (...p: unknown[]) => stmt(sql, p),
  all: async () => ({ results: raw.prepare(sql).all(...args(params)) }),
  exec: () => raw.prepare(sql).run(...args(params)).changes,
});
const DB = { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;

let seed = 7;
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const DAY = 86400000;
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString();

// What the app read before round 2: each product's newest observation, within its freshness window.
const OLD = `SELECT p.id, p.name, o.store_id, o.term, o.price, o.regular_price, o.unit_price, o.unit_basis, o.source, o.observed_at
   FROM products p JOIN price_observations o
     ON o.id = (SELECT o2.id FROM price_observations o2 WHERE o2.product_id = p.id ORDER BY o2.observed_at DESC, o2.id DESC LIMIT 1)
  WHERE o.observed_at > CASE WHEN o.source = 'receipt' THEN ? ELSE ? END ORDER BY p.id`;
const NEW = `SELECT id, name, store_id, term, price, regular_price, unit_price, unit_basis, source, price_at AS observed_at
   FROM products WHERE price_at > CASE WHEN source = 'receipt' THEN ? ELSE ? END ORDER BY id`;
const same = (msg: string) => {
  const cut = [day(120), day(30)];
  const a = raw.prepare(OLD).all(...cut);
  const b = raw.prepare(NEW).all(...cut);
  ok(a.length > 0 && JSON.stringify(a) === JSON.stringify(b), `${msg} (${a.length} products)`);
};

const main = async () => {
  // ---- moving the data: 3,000 products with 0-6 old prices each, some at the very same moment
  const p = raw.prepare("INSERT INTO products (id, store_id, store_product_id, name, updated_at) VALUES (?, ?, ?, ?, ?)");
  const o = raw.prepare("INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const stores = ["aldi", "woodmans", "jewel", "walmart", "costco"];
  raw.transaction(() => {
    for (let i = 1; i <= 3000; i++) {
      const s = stores[rnd(5)];
      p.run(i, s, `p${i}`, `Product ${i}`, day(1));
      let last = day(rnd(200));
      for (let k = rnd(7); k > 0; k--) {
        o.run(i, s, `term ${rnd(9)}`, rnd(900) / 100 + 0.5, rnd(2) ? 9.99 : null, rnd(500) / 100, "kg", s === "costco" ? "receipt" : "collector", last);
        if (rnd(3)) last = day(rnd(200)); // else: the next one is seen at the same moment
      }
    }
  })();
  raw.exec("CREATE INDEX idx_products_updated_at ON products(updated_at)"); // as on the live database
  raw.exec(readFileSync(`${ROOT}/migrations/0031_current_price.sql`, "utf8"));
  same("after the migration: exactly the prices the app showed before");
  ok(!raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_products_updated_at'").get(), "indexes nothing needs are dropped");
  useNewestPrices(raw);
  same("running the move again changes nothing");

  // ---- saving
  const base: PriceIn = { pid: "x1", name: "Okra", size_text: "1 lb", size: { qty: 453.6, unit: "g" }, url: "https://a", image_url: "https://i", term: "fresh vegetables", price: 2.99, regular_price: null, unit: { unit_price: 6.59, unit_basis: "kg" }, in_stock: 1, source: "collector", at: day(20) };
  const save = async (is: PriceIn) => {
    const list = savePrice(DB, "aldi", (await currentPrices(DB, "aldi", [is.pid])).get(is.pid), is) as any[];
    list.forEach((s) => s.exec());
    return list.length;
  };
  const row = () => raw.prepare("SELECT * FROM products WHERE store_product_id = 'x1' AND store_id = 'aldi'").get() as any;
  const history = () => (raw.prepare("SELECT price FROM price_history WHERE product_id = ? ORDER BY observed_at").all(row().id) as any[]).map((h) => h.price).join();
  ok((await save(base)) === 2 && row().price === 2.99 && history() === "2.99", "new product: the product and its first price");
  ok((await save({ ...base, at: day(12) })) === 0, "same price a week later: nothing written");
  ok((await save({ ...base, at: day(20 - RESEEN_DAYS - 1) })) === 1 && row().price_at > day(5) && history() === "2.99", `same price after ${RESEEN_DAYS} days: only its date, no history`);
  ok((await save({ ...base, price: 1.99, regular_price: 2.99, at: day(3) })) === 2 && row().price === 1.99 && history() === "2.99,1.99", "price change: the product and one history row");
  ok((await save({ ...base, price: 1.99, regular_price: 2.99, image_url: null, url: null, brand: null, at: day(2) })) === 0 && row().image_url === "https://i", "no photo this time: nothing written, the old one stays");
  ok((await save({ ...base, name: "Fresh Okra", price: 1.99, regular_price: 2.99, at: day(2) })) === 1 && row().name === "Fresh Okra" && row().url === "https://a", "renamed: the product only");
  await save({ ...base, price: 7.77, source: "receipt", at: day(40) });
  ok(row().price === 1.99, "an older receipt scanned later never replaces a newer price");
  ok((await currentPrices(DB, "woodmans", ["x1"])).size === 0 && (await currentPrices(DB, "aldi", ["x1", "nope"])).size === 1, "looks up only the products asked for, in that store");
  const plan = (raw.prepare("EXPLAIN QUERY PLAN SELECT id FROM products WHERE store_id = ?1 AND store_product_id IN (SELECT value FROM json_each(?2))").all({ 1: "aldi", 2: "[]" }) as any[]).map((r) => r.detail).join(" | ");
  ok(/SEARCH products USING .*INDEX .*store_id=\? AND store_product_id=\?/.test(plan), `…through the index, not the whole store (${plan.slice(0, 90)})`);

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
