// Receipts: a photo read once by Claude; food lines at known stores become prices that matching can use.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";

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
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok", RECEIPT_DAILY_CAP: "2" };

let calls = 0;
let lastBody: any = null;
let answer: any = {};
globalThis.fetch = (async (_i: any, init?: any) => {
  calls++;
  lastBody = JSON.parse(init.body);
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: lastBody.tool_choice.name, input: answer }] }), { status: 200 });
}) as typeof fetch;

const post = async (body: unknown) => {
  const r = await worker.fetch(new Request("https://w.test/v1/receipt", { method: "POST", body: JSON.stringify(body) }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const img = { media_type: "image/jpeg", data: "QUJDRA==" };

const main = async () => {
  ok((await post({ images: [] })).status === 400, "needs at least one image");
  ok((await post({ images: [{ media_type: "image/gif", data: "QUJD" }] })).status === 400, "only jpeg, png, webp");
  ok(calls === 0, "bad requests don't call Claude");

  answer = {
    store: "costco", store_name: "Costco Wholesale", date: "2026-12-12", total: 41.47,
    items: [
      { name: "Kirkland Organic Spinach", key: "spinach", size_text: "1 lb", quantity: 2, price: 9.98, food: true },
      { name: "Paneer", key: "paneer", size_text: "2 lb", quantity: 1, price: 11.49, food: true },
      { name: "Paper Towels", key: "paper towel", size_text: null, quantity: 1, price: 20, food: false },
      { name: "Bad line", key: "NOT A KEY!!", size_text: null, quantity: 1, price: 3, food: true },
    ],
  };
  let r = await post({ images: [img, img] });
  ok(r.status === 200 && calls === 1, "one Claude call for the receipt");
  ok(lastBody.messages[0].content.filter((c: any) => c.type === "image").length === 2 && /2 slices/.test(JSON.stringify(lastBody.messages[0].content)), "both slices sent, in order");
  ok(r.body.store === "costco" && r.body.date === "2026-12-12" && r.body.items.length === 3, "store, date and the 3 valid lines");
  ok(r.body.saved === 2, "food lines kept as prices (not the paper towels)");
  const spinach = raw.prepare("SELECT price, term, source, unit_basis, price_at AS observed_at FROM products WHERE name LIKE '%Spinach%'").get() as any;
  ok(spinach?.price === 4.99 && spinach.term === "spinach" && spinach.source === "receipt", "price per item (2 for $9.98 → $4.99), source receipt");
  ok(spinach?.unit_basis === "kg" && spinach.observed_at.startsWith("2026-12-12"), "unit price from the size, dated the receipt day");

  answer = { store: "other", store_name: "Corner Shop", date: null, total: null, items: [{ name: "Milk", key: "milk", size_text: null, quantity: 1, price: 3.5, food: true }] };
  r = await post({ images: [img] });
  ok(r.body.store === "other" && r.body.saved === 0 && r.body.items.length === 1, "unknown store: items returned, no prices kept");

  r = await post({ images: [img] });
  ok(r.status === 429 && calls === 2, "daily cap reached → 429, no Claude call");
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
