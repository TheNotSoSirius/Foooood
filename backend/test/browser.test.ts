// Update Prices: app queues Jewel/Walmart refreshes (2 per store per day), the extension claims and answers them.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { parseUnitPrice, sizeFor, requestRefresh } from "../src/browser";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql"]) {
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
// timingSafeEqual is Cloudflare-specific; mirror it for Node.
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };

const call = async (method: string, path: string, token: string | null, body?: unknown) => {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  // unit prices and sizes
  ok(parseUnitPrice("($1.00 / Lb)")?.per === 1 && parseUnitPrice("($1.00 / Lb)")?.unit === "lb", "Jewel $1.00 / Lb");
  ok(Math.abs((parseUnitPrice("15.6 ¢/oz")?.per ?? 0) - 0.156) < 1e-9, "Walmart cents per oz");
  ok(parseUnitPrice("$1.54/lb")?.per === 1.54, "Walmart $/lb");
  let s = sizeFor("Yellow Onion - 3 Lb", null, 2.99, "($1.00 / Lb)");
  ok(s.size?.unit === "g" && Math.round(s.size.qty) === 1361, "size in the name wins (3 lb)");
  s = sizeFor("Fresh Whole Sweet Onion, Each", null, 1.08, "$1.54/lb");
  ok(s.size?.unit === "g" && Math.round(s.size.qty) === 318 && s.text === "0.7 lb", "loose produce: weight from price / unit price");
  s = sizeFor("Organic Green Bell Pepper", null, 1.79, "($1.79 / Each)");
  ok(s.size?.unit === "each" && s.size.qty === 1, "per each → 1 each");
  s = sizeFor("Romaine Lettuce Heart - 3 Count", null, 3.99, "($1.33 / Count)");
  ok(s.size?.unit === "each" && s.size.qty === 3, "count in the name");

  // app asks
  ok((await call("GET", "/admin/browser/next", null)).status === 401, "extension endpoint needs the admin token");
  let r = await call("POST", "/v1/price-refresh", null, {});
  ok(r.status === 200 && r.body.refreshes.length === 2 && r.body.refreshes.every((x: any) => x.status === "queued"), "tap → jewel + walmart queued");
  r = await call("POST", "/v1/price-refresh", null, {});
  ok(r.body.refreshes.every((x: any) => x.status === "queued"), "tapping again while queued doesn't add more");
  ok((raw.prepare("SELECT COUNT(*) n FROM price_refreshes").get() as any).n === 2, "still two rows");

  // extension claims jewel, reports prices
  r = await call("GET", "/admin/browser/next", "tok");
  const job = r.body.job;
  ok(job && job.store_id && (raw.prepare("SELECT status FROM price_refreshes WHERE id=?").get(job.id) as any).status === "running", "next → claims the oldest, now running");
  r = await call("POST", "/admin/browser/result", "tok", {
    id: job.id, status: "ok", pages: 2,
    items: [
      { store_product_id: "184660258", name: "Yellow Onion - 3 Lb", price: 2.99, unit_price_text: "($1.00 / Lb)", category: "vegetables", image_url: "https://images.albertsons-media.com/is/image/ABS/184660258" },
      { store_product_id: "1", name: "Bananas", price: 0.29, unit_price_text: "$0.29/lb", category: "fruits", regular_price: 0.25 },
      { store_product_id: "1", name: "Bananas dup", price: 0.29 },
      { store_product_id: "2", name: "Chicken Breast", price: 5 },
      { store_product_id: "3", name: "No price" },
      { store_product_id: "4", name: "Amul Paneer 400 g", price: 6.49, category: "dairy" },
      { store_product_id: "5", name: "Stonefire Original Naan 2 ct", price: 3.99, category: "bakery" },
      { store_product_id: "6", name: "Ham & Cheese Croissant", price: 4.99, category: "bakery" },
      { store_product_id: "7", name: "Kwality Walls Kulfi Malai 6 ct", price: 5.49, category: "icecream" },
    ],
  });
  ok(r.status === 200 && r.body.status === "ok" && r.body.accepted === 5 && r.body.skipped === 4, `5 saved; duplicate, meat (chicken, ham croissant) and no-price skipped (${JSON.stringify(r.body)})`);
  const termOf = (pid: string) => (raw.prepare("SELECT o.term FROM price_observations o JOIN products p ON p.id=o.product_id WHERE p.store_product_id=?").get(pid) as any)?.term;
  ok(termOf("4") === "dairy & eggs" && termOf("5") === "bakery" && termOf("7") === "ice cream", "dairy, bakery and ice cream filed under their own sections");
  const onion = raw.prepare("SELECT o.unit_price, o.unit_basis, o.term, o.regular_price FROM price_observations o JOIN products p ON p.id=o.product_id WHERE p.store_product_id='184660258'").get() as any;
  ok(onion && onion.unit_basis === "kg" && Math.abs(onion.unit_price - 2.2) < 0.01 && onion.term === "fresh vegetables", "onion priced per kg ($2.20/kg)");
  ok((raw.prepare("SELECT image_url FROM products WHERE store_product_id='184660258'").get() as any).image_url === "https://images.albertsons-media.com/is/image/ABS/184660258", "product photo saved");
  ok((raw.prepare("SELECT image_url FROM products WHERE store_product_id='1'").get() as any).image_url === null, "no photo → none");
  const banana = raw.prepare("SELECT regular_price, term FROM price_observations o JOIN products p ON p.id=o.product_id WHERE p.store_product_id='1'").get() as any;
  ok(banana.regular_price === null && banana.term === "fresh fruits", "a 'regular' price below the price is dropped");
  ok((await call("POST", "/admin/browser/result", "tok", { id: job.id, status: "ok", items: [] })).status === 409, "a finished refresh can't be answered again");

  // the other store is blocked → nothing saved, reason kept
  r = await call("GET", "/admin/browser/next", "tok");
  const job2 = r.body.job;
  const before = (raw.prepare("SELECT COUNT(*) n FROM price_observations").get() as any).n;
  r = await call("POST", "/admin/browser/result", "tok", { id: job2.id, status: "blocked", error: "Robot or human check", items: [{ store_product_id: "9", name: "Kale", price: 1 }] });
  ok(r.body.status === "blocked" && (raw.prepare("SELECT COUNT(*) n FROM price_observations").get() as any).n === before, "blocked → nothing saved");
  ok((await call("GET", "/admin/browser/next", "tok")).body.job === null, "queue empty");

  // status for the app
  r = await call("GET", "/v1/price-refresh", null);
  const st = Object.fromEntries(r.body.stores.map((x: any) => [x.store_id, x]));
  ok(st[job.store_id].last_ok_prices === 5 && st[job.store_id].left_today === 1, "status: last ok + 1 refresh left today");
  ok(st[job2.store_id].latest.status === "blocked" && st[job2.store_id].latest.error === "Robot or human check", "status: blocked reason shown");

  // a store updated today isn't read again; a blocked one can be retried, up to 2 tries a day
  ok(st[job.store_id].updated_today === true && st[job2.store_id].updated_today === false, "status: updated_today");
  r = await call("POST", "/v1/price-refresh", null, {});
  const by = Object.fromEntries(r.body.refreshes.map((x: any) => [x.store_id, x.status]));
  ok(by[job.store_id] === "done_today" && by[job2.store_id] === "queued", "tap again → updated store skipped, blocked store retried");
  const j3 = (await call("GET", "/admin/browser/next", "tok")).body.job;
  ok(j3.store_id === job2.store_id, "only the blocked store is read again");
  await call("POST", "/admin/browser/result", "tok", { id: j3.id, status: "error", error: "x" });
  r = await call("POST", "/v1/price-refresh", null, { stores: [job2.store_id] });
  ok(r.body.refreshes[0].status === "limit", "third try today refused");

  // a wrong-store stop doesn't use up a try: fix the store in the browser and tap again
  raw.exec("DELETE FROM price_refreshes");
  for (let i = 0; i < 3; i++) {
    r = await call("POST", "/v1/price-refresh", null, { stores: ["walmart"] });
    ok(r.body.refreshes[0].status === "queued", `wrong store ${i + 1}: still allowed`);
    const jw = (await call("GET", "/admin/browser/next", "tok")).body.job;
    await call("POST", "/admin/browser/result", "tok", { id: jw.id, status: "error", error: "Walmart is set to store 5402, not Bloomingdale (1553)" });
  }
  const st2 = Object.fromEntries((await call("GET", "/v1/price-refresh")).body.stores.map((s: any) => [s.store_id, s]));
  ok(st2.walmart.left_today === 2, `wrong-store stops leave both tries (${st2.walmart.left_today})`);

  // whole stores: each finished section is saved right away; a later stop keeps them and is still reported
  raw.exec("DELETE FROM price_refreshes");
  await call("POST", "/v1/price-refresh", null, { stores: ["jewel"] });
  const big = (await call("GET", "/admin/browser/next", "tok")).body.job;
  const soup = { store_product_id: "s1", name: "Tomato Soup 10 oz", price: 1.99, category: "pantry" };
  r = await call("POST", "/admin/browser/result", "tok", { id: big.id, status: "partial", pages: 3, items: [soup, { store_product_id: "s2", name: "Ball Park Hot Dogs", price: 5, category: "deli" }, { store_product_id: "s3", name: "Frozen Peas 12 oz", price: 1.49, category: "frozen" }] });
  ok(r.body.status === "partial" && r.body.accepted === 2 && termOf("s1") === "pantry" && termOf("s3") === "frozen", `finished section saved under its own section (${JSON.stringify(r.body)})`);
  ok(!raw.prepare("SELECT 1 FROM products WHERE store_product_id = 's2'").get(), "hot dogs never saved");
  ok((raw.prepare("SELECT status FROM price_refreshes WHERE id=?").get(big.id) as any).status === "running", "still running after a section");
  r = await call("POST", "/admin/browser/result", "tok", { id: big.id, status: "blocked", error: "robot check" });
  ok(r.body.status === "blocked" && r.body.accepted === 2 && termOf("s1") === "pantry", "robot check later → reported, finished sections kept");
  await call("POST", "/v1/price-refresh", null, { stores: ["jewel"] });
  const again = (await call("GET", "/admin/browser/next", "tok")).body.job;
  await call("POST", "/admin/browser/result", "tok", { id: again.id, status: "partial", items: [soup] });
  const obs = () => (raw.prepare("SELECT COUNT(*) n FROM price_observations o JOIN products p ON p.id=o.product_id WHERE p.store_product_id='s1'").get() as any).n;
  ok(obs() === 1, "same price again → not written twice");
  r = await call("POST", "/admin/browser/result", "tok", { id: again.id, status: "ok", items: [{ ...soup, price: 1.79 }] });
  ok(obs() === 2 && r.body.status === "ok" && r.body.accepted === 2, "a changed price is written");

  // nobody picks up: queued request lapses after 30 min and doesn't count
  raw.exec("DELETE FROM price_refreshes");
  const t = new Date("2026-12-21T15:00:00Z");
  await requestRefresh(DB, { stores: ["walmart"] }, t);
  await requestRefresh(DB, { stores: ["walmart"] }, new Date(t.getTime() + 31 * 60000));
  const rows = raw.prepare("SELECT status FROM price_refreshes ORDER BY requested_at").all() as any[];
  ok(rows.length === 2 && rows[0].status === "expired" && rows[1].status === "queued", "unclaimed request expires; a new tap queues again");
  ok((await call("POST", "/v1/price-refresh", null, { stores: ["costco"] })).status === 400, "only jewel / walmart");

  // ok with nothing usable = error, old prices kept
  raw.exec("DELETE FROM price_refreshes");
  await call("POST", "/v1/price-refresh", null, { stores: ["jewel"] });
  const j4 = (await call("GET", "/admin/browser/next", "tok")).body.job;
  r = await call("POST", "/admin/browser/result", "tok", { id: j4.id, status: "ok", items: [] });
  ok(r.body.status === "error" && r.body.error === "no prices found on the pages", "ok with no prices → error");

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  if (failures) process.exit(1);
};
main();
