// Round 1 of using the database less: the kept price list, the naming queue, and "nothing changed" replies.
import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import worker from "../src/index";
import { nameItems } from "../src/items";
import { catalog } from "../src/shop";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
for (const m of readdirSync(`${ROOT}/migrations`).filter((f) => f.endsWith(".sql")).sort()) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));

let ran: string[] = [];
const args = (sql: string, p: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(p.map((v, i) => [i + 1, v]))] : p);
const stmt = (sql: string, params: unknown[] = []): any => {
  const go = () => {
    ran.push(sql);
    const s = raw.prepare(sql);
    return s.reader ? { results: s.all(...args(sql, params)) as any[], meta: {} } : { results: [], meta: { changes: s.run(...args(sql, params)).changes } };
  };
  return { bind: (...p: unknown[]) => stmt(sql, p), run: async () => go(), all: async () => go(), first: async () => go().results[0] ?? null, _run: go };
};
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;

const kept = new Map<string, ArrayBuffer>();
let kvDown = false;
const PRICE_LIST = {
  get: async (k: string) => { if (kvDown) throw new Error("KV down"); return kept.get(k) ?? null; },
  put: async (k: string, v: ArrayBuffer) => { if (kvDown) throw new Error("KV down"); kept.set(k, v); },
};
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const env: any = { DB, PRICE_LIST, VERSION: { id: "v1" }, YOUTUBE_API_KEY: "yt", ANTHROPIC_API_KEY: "key", ADMIN_TOKEN: "tok" };

let claudeCalls = 0;
globalThis.fetch = (async (_u: any, init?: any) => {
  claudeCalls++;
  const lines = String(JSON.parse(init.body).messages[0].content[0].text).split("\n");
  const items = lines.map((l) => ({ id: l.split(":")[0], item: /pizza/i.test(l) ? "pizza" : "okra", group: /pizza/i.test(l) ? "pizza" : "okra", organic: false, meat: /supreme/i.test(l) }));
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "name_items", input: { items } }] }), { status: 200 });
}) as any;

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  ran = [];
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers: { ...headers, ...(path.startsWith("/admin") ? { authorization: "Bearer tok" } : {}) }, body: body ? JSON.stringify(body) : undefined }), env);
  const text = await r.text();
  return { status: r.status, text, body: text ? JSON.parse(text) : null, etag: r.headers.get("etag") ?? "" };
};
const readsProducts = () => ran.some((s) => /FROM (products|price_observations|item_names|deals)\b/.test(s) && /^\s*SELECT/.test(s));
const save = (items: unknown[], extra = {}) => call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items, ...extra });
const item = (id: string, name: string, price: number, term = "fresh vegetables") => ({ term, store_product_id: id, name, price });
const queue = () => (raw.prepare("SELECT name_norm FROM name_queue ORDER BY 1").all() as any[]).map((r) => r.name_norm);

const main = async () => {
  await save([item("1", "Okra 1 lb", 2.99), item("2", "Supreme Pizza", 5, "frozen"), item("3", "Cheese Pizza", 4, "frozen")]);
  const direct = JSON.stringify(await catalog(DB));

  // ---- the kept list
  const a = await call("GET", "/v1/catalog");
  ok(a.status === 200 && readsProducts() && kept.size === 1, "first load builds the list and keeps it");
  ok(a.text === direct, "…same answer as building it from the database");
  const b = await call("GET", "/v1/catalog");
  ok(b.text === a.text && !readsProducts(), `second load reads no products (${ran.length} small queries)`);
  const m = await call("POST", "/v1/match", { items: [{ key: "okra", name: "Okra" }] });
  ok(m.status === 200 && m.body.items[0].matches.length + m.body.items[0].maybe.length === 1 && !readsProducts(), "the List's prices use it too");
  const p = await call("POST", "/v1/plan", { items: [{ key: "okra", name: "Okra", amounts: [] }], threshold: 5 });
  ok(p.status === 200 && !readsProducts(), "and Where to Buy");

  // ---- nothing changed → no download
  const c = await call("GET", "/v1/catalog", undefined, { "if-none-match": `W/${a.etag}` });
  ok(c.status === 304 && c.text === "" && c.etag === a.etag && ran.length <= 2, `unchanged → 304 (${ran.length} queries)`);

  // ---- changes show at once
  await save([item("1", "Okra 1 lb", 1.99)]);
  const d = await call("GET", "/v1/catalog", undefined, { "if-none-match": a.etag });
  ok(d.status === 200 && /1\.99/.test(d.text) && !/2\.99/.test(d.text), "a new price shows on the very next load");
  await save([item("1", "Okra 1 lb", 1.99)]);
  await call("GET", "/v1/catalog");
  ok(!readsProducts(), "saving the same price again doesn't rebuild the list");
  await save([], { flyers: [{ url: "f1", items: 1 }], deals: [{ flyer_url: "f1", name: "Red Onions", price: 0.59, quantity: 1, per: "lb", category: "produce" }] });
  ok(/Red Onions/.test((await call("GET", "/v1/catalog")).text), "a new deal shows");
  await call("POST", "/v1/price-refresh", { stores: ["jewel"] });
  const job = (await call("GET", "/admin/browser/next")).body.job;
  await call("POST", "/admin/browser/result", { id: job.id, status: "partial", pages: 1, items: [{ store_product_id: "j1", name: "Fresh Karela", price: 3, category: "vegetables" }] });
  ok(/Fresh Karela/.test((await call("GET", "/v1/catalog")).text), "Update Prices: a finished section shows");
  ok(queue().includes("fresh karela") && queue().includes("red onions"), "deals and Update Prices products wait for naming");
  raw.exec("UPDATE deals SET valid_to = '2020-01-01'");
  env.VERSION = { id: "v2" };
  ok(!/Red Onions/.test((await call("GET", "/v1/catalog")).text), "a new deploy builds a new list");

  // ---- NO MEAT
  ok(!/Pizza/.test((await call("GET", "/v1/catalog")).text), "packaged food not checked for meat → hidden");
  await nameItems(DB, { key: "k", dailyCap: 50 });
  const e = await call("GET", "/v1/catalog");
  ok(/Cheese Pizza/.test(e.text) && !/Supreme/.test(e.text), "after Claude's check: the meat-free one shows, the meat one never does");
  const key = `prices:${e.etag.replaceAll('"', "")}`;
  const good = kept.get(key)!;
  const bad = [{ c: { cand_key: "aldi|x|", store_id: "aldi", store_name: "Aldi", name: "Chicken Wings", price: 1, unit_price: null, unit_basis: null, source: "shelf", quantity: 1, observed_at: "x", section: "deli" }, named: null }];
  kept.set(key, await new Response(new Blob([JSON.stringify(bad)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  const g = await call("GET", "/v1/catalog");
  ok(!!good && g.body.products === 0 && !/Chicken/.test(g.text), "meat in a kept list is still dropped before it's shown");
  kept.set(key, good);

  // ---- the naming queue
  ok(queue().length === 0, "named products leave the queue");
  ran = [];
  const calls = claudeCalls;
  await nameItems(DB, { key: "k", dailyCap: 50 });
  ok(claudeCalls === calls && !readsProducts(), `nothing waiting → no product read (${ran.length} small queries)`);
  await save([item("9", "Purple Okra", 3)]);
  ok(queue().join() === "purple okra", "a new product goes in the queue when it's saved");
  await save([item("9", "Purple Okra", 4)]);
  ok(queue().length === 1, "…once");
  await nameItems(DB, { key: "k", dailyCap: 50 });
  ok(claudeCalls === calls + 1 && queue().length === 0, "…and is named by the next run");
  await save([item("9", "Purple Okra", 5)]);
  ok(queue().length === 0, "a new price for a named product isn't queued again");
  raw.exec("INSERT INTO products (store_id, store_product_id, name, updated_at) VALUES ('aldi', 'lost', 'Lost Okra', strftime('%Y-%m-%dT%H:%M:%fZ','now')); UPDATE price_list SET names_checked = '2020-01-01'");
  await nameItems(DB, { key: "k", dailyCap: 50 });
  ok(raw.prepare("SELECT 1 FROM item_names WHERE name_norm = 'lost okra'").get(), "the daily look finds a product that slipped past the queue");

  // ---- KV trouble
  const before = (await call("GET", "/v1/catalog")).text;
  kvDown = true;
  const f = await call("GET", "/v1/catalog");
  ok(f.status === 200 && f.text === before, "KV down → built from the database instead");
  kvDown = false;
  kept.clear();
  ok((await call("GET", "/v1/catalog")).text === before && kept.size === 1, "a list that's gone from KV is built again");
  delete env.PRICE_LIST;
  ok((await call("GET", "/v1/catalog")).text === before, "works without KV");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
