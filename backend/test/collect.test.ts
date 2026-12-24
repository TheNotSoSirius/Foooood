// Phase 2 / P1 tests: sizes + unit prices, and the collector endpoints.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { parseSize, unitPrice } from "../src/units";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Sizes and unit prices
const kg = (t: string, price: number) => unitPrice(price, parseSize(t));
ok(Math.abs(parseSize("2 lb")!.qty - 907.18) < 0.01 && parseSize("2 lb")!.unit === "g", "2 lb → 907 g");
ok(parseSize("16 fl oz")!.unit === "ml" && parseSize("16 oz")!.unit === "g", "fl oz is volume, oz is weight");
ok(parseSize("Laxmi Sona Masoori 20 lbs")!.unit === "g", "size inside a product name");
ok(parseSize("4 x 100 g")!.qty === 400, "multipack 4 x 100 g = 400 g");
ok(parseSize("6 pk 8 fl oz")!.unit === "ml" && Math.round(parseSize("6 pk 8 fl oz")!.qty) === 1420, "6 pk 8 fl oz = 1420 ml");
ok(parseSize("Large Eggs, Dozen")!.qty === 12, "dozen = 12 each");
ok(parseSize("12 ct, 24 oz")!.unit === "g", "weight wins over count");
ok(parseSize("1 1/2 lb")!.qty > 680 && parseSize("1/2 gal")!.unit === "ml", "fractions");
ok(parseSize("Fresh Cilantro") === null, "no size → null");
for (const [t, qty, unit] of [
  [".75 oz", 21.3, "g"], ["0.75 oz", 21.3, "g"], ["1 lb 4 oz", 567, "g"], ["1 lb, 16 oz", 453.6, "g"], ["12 oz can, 6 ct", 2041.2, "g"], ["6 ct, 12 oz cans", 2041.2, "g"],
  ["8 ct 1.5 oz", 340.2, "g"], ["12 ct, 24 oz", 680.4, "g"], ["Biscuits, 8 ct, 16 oz can", 453.6, "g"], ["Tea Bags 100 ct 7 oz", 198.4, "g"],
  ["26g Protein Shake 14 fl oz", 414, "ml"], ["2 lb Protein Powder", 907.2, "g"], ["24 ct, 16.9 fl oz", 11995, "ml"], ["Ice Pops 12 ct 36 fl oz", 1064.6, "ml"],
  ["1/2 gal", 1892.7, "ml"], ["1 1/2 lb", 680.4, "g"], ["2 x 500 g", 1000, "g"], ["18 ct", 18, "each"], ["1 each", 1, "each"],
] as const) {
  const z = parseSize(t);
  ok(z?.unit === unit && Math.abs(z.qty - qty) < qty * 0.002, `size of "${t}" = ${qty} ${unit} (read ${z?.qty.toFixed(1)} ${z?.unit})`);
}
ok(kg("10 lb", 19.99)!.unit_price < kg("2 lb", 4.99)!.unit_price, "10 lb bag at $19.99 is cheaper per kg than 2 lb at $4.99");
ok(kg("Dozen", 3.6)!.unit_price === 0.3 && kg("Dozen", 3.6)!.unit_basis === "each", "eggs priced per each");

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
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

const env = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };
const call = async (method: string, path: string, body?: unknown, token = "tok") => {
  const r = await worker.fetch(
    new Request("https://w.test" + path, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env as any
  );
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  // Auth
  ok((await call("GET", "/admin/collect/jobs", undefined, "wrong")).status === 401, "jobs need the admin token");
  ok((await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok" }, "wrong")).status === 401, "results need the admin token");

  // Watch list
  let r = await call("POST", "/admin/watch", { add: ["  Basmati  Rice ", "onion", "toor dal", "x"] });
  ok(JSON.stringify(r.body.terms) === JSON.stringify(["basmati rice", "onion", "toor dal"]), `watch terms normalized (${r.body.terms})`);
  r = await call("POST", "/admin/watch", { remove: ["onion"] });
  ok(!r.body.terms.includes("onion"), "remove a term");

  // Jobs: only enabled collector stores (not Costco = receipts) + the terms.
  r = await call("GET", "/admin/collect/jobs");
  const storeIds = r.body.stores.map((s: any) => s.id);
  ok(typeof r.body.run_id === "string" && JSON.stringify(storeIds) === JSON.stringify(["aldi", "jewel", "patel", "walmart", "woodmans"]), `jobs: collector stores only (${storeIds})`);
  ok(r.body.terms.includes("basmati rice"), "jobs include the watch terms");
  const runId = r.body.run_id;

  // Choose a branch for a chain; disable one.
  r = await call("POST", "/admin/stores", { id: "aldi", store_ref: "aldi-123", location_label: "Aldi, Carol Stream" });
  ok(r.body.store_ref === "aldi-123", "store branch saved");
  await call("POST", "/admin/stores", { id: "walmart", enabled: false });
  r = await call("GET", "/admin/collect/jobs");
  ok(!r.body.stores.some((s: any) => s.id === "walmart"), "disabled store not in jobs");
  ok((await call("POST", "/admin/stores", { id: "nope" })).status === 400, "unknown store rejected");

  // Results: good + bad items.
  r = await call("POST", "/admin/collect/results", {
    run_id: runId, store_id: "aldi", status: "ok",
    items: [
      { term: "Basmati Rice", store_product_id: "A1", name: "Specially Selected Basmati Rice", size_text: "2 lb", price: 4.99 },
      { term: "basmati rice", store_product_id: "A2", name: "Basmati Rice 10 lb Bag", price: 15.99, regular_price: 18.99, in_stock: true, image_url: "https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_a2.jpg" },
      { term: "toor dal", store_product_id: "A3", name: "Toor Dal", price: -1 },
      { term: "toor dal", name: "missing id", price: 2 },
    ],
  });
  ok(r.status === 200 && r.body.accepted === 2 && r.body.rejected.length === 2, `2 accepted, 2 rejected (${JSON.stringify(r.body)})`);
  const a2 = raw.prepare("SELECT * FROM products WHERE store_product_id = 'A2'").get() as any;
  ok(a2.unit_basis === "kg" && a2.unit_price === 3.53 && a2.regular_price === 18.99 && a2.in_stock === 1, `size from name → $${a2.unit_price}/kg`);
  const aldi = raw.prepare("SELECT * FROM stores WHERE id = 'aldi'").get() as any;
  ok(aldi.last_status === "ok" && aldi.last_ok_at && !aldi.last_error, "store health updated");

  // Same product again: product row reused, price change kept in the history.
  await call("POST", "/admin/collect/results", {
    run_id: runId, store_id: "aldi", status: "ok",
    items: [{ term: "basmati rice", store_product_id: "A2", name: "Basmati Rice 10 lb Bag", price: 14.99 }],
  });
  ok((raw.prepare("SELECT COUNT(*) n FROM products WHERE store_product_id = 'A2'").get() as any).n === 1, "product upserted, not duplicated");
  ok((raw.prepare("SELECT image_url FROM products WHERE store_product_id = 'A2'").get() as any).image_url?.endsWith("large_a2.jpg"), "photo kept when a later run has none");
  await call("POST", "/admin/collect/results", {
    run_id: runId, store_id: "aldi", status: "ok",
    items: [{ term: "basmati rice", store_product_id: "A9", name: "Odd", price: 1, image_url: "javascript:alert(1)" }],
  });
  ok((raw.prepare("SELECT image_url FROM products WHERE store_product_id = 'A9'").get() as any).image_url === null, "non-https photo address refused");
  raw.exec("DELETE FROM price_history WHERE product_id = (SELECT id FROM products WHERE store_product_id = 'A9'); DELETE FROM products WHERE store_product_id = 'A9'");
  ok((raw.prepare("SELECT COUNT(*) n FROM price_history").get() as any).n === 3, "price history kept");

  // Blocked store: health records it, no prices.
  r = await call("POST", "/admin/collect/results", { run_id: runId, store_id: "patel", status: "blocked", error: "CAPTCHA on search page" });
  ok(r.body.status === "blocked", "blocked status accepted");
  const patel = raw.prepare("SELECT * FROM stores WHERE id = 'patel'").get() as any;
  ok(patel.last_status === "blocked" && patel.last_error === "CAPTCHA on search page" && patel.last_ok_at === null, "blocked store has no last_ok_at");

  // "ok" with items but none valid → recorded as error (a silently broken adapter shouldn't look healthy).
  r = await call("POST", "/admin/collect/results", { store_id: "jewel", status: "ok", items: [{ term: "onion", name: "x", price: 0 }] });
  ok(r.body.status === "error", "ok + zero valid prices → error");

  // Costco is receipts-only: the collector can't post for it.
  ok((await call("POST", "/admin/collect/results", { store_id: "costco", status: "ok", items: [] })).status === 400, "receipt-only store rejects collector results");
  ok((await call("POST", "/admin/collect/results", { store_id: "aldi", status: "great" })).status === 400, "bad status rejected");
  ok((await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items: Array(2501).fill({}) })).status === 400, "too many items rejected");

  // Run summary
  const run = raw.prepare("SELECT summary FROM collect_runs WHERE id = ?").get(runId) as any;
  const summary = JSON.parse(run.summary);
  ok(summary.aldi?.status === "ok" && summary.patel?.status === "blocked", `run summary per store (${run.summary})`);

  // Public: latest prices, cheapest per unit first, newest observation only.
  const pub = await worker.fetch(new Request("https://w.test/v1/prices?term=Basmati%20Rice"), env as any);
  const prices = (await pub.json()) as any;
  const aldiItems = prices.stores.find((s: any) => s.store_id === "aldi").items;
  ok(aldiItems.length === 2 && aldiItems[0].name.includes("10 lb") && aldiItems[0].price === 14.99, "cheapest per kg first, latest price used");
  ok(prices.stores[0].last_ok_at, "freshness included");
  const st = (await (await worker.fetch(new Request("https://w.test/v1/stores"), env as any)).json()) as any;
  ok(st.stores.find((s: any) => s.id === "costco").source === "receipt" && st.stores.find((s: any) => s.id === "aldi").current_prices === 2, "stores status with sources + counts");
  ok((await worker.fetch(new Request("https://w.test/v1/prices"), env as any)).status === 400, "prices without term → 400");

  // Retention: 180 days.
  raw.prepare("UPDATE price_history SET observed_at = '2020-01-01T00:00:00Z' WHERE product_id = 1").run();
  let waited: Promise<unknown> | null = null;
  await worker.scheduled!({ cron: "0 11 * * *" } as any, env as any, { waitUntil: (p: Promise<unknown>) => (waited = p) } as any);
  await waited;
  ok((raw.prepare("SELECT COUNT(*) n FROM price_history").get() as any).n === 2, "daily cron drops prices older than 180 days");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
