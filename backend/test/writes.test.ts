// The database's daily write limit (2026-12-23): price loads stop early, and the app keeps reading when it's reached.
import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import worker from "../src/index";
import { NAME_WRITES, PRICE_WRITES, resetTime } from "../src/writes";
import { nameItems } from "../src/items";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
for (const m of readdirSync(`${ROOT}/migrations`).filter((f) => f.endsWith(".sql")).sort()) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));

let full = false; // the day's writes are used up: every writing statement fails, as D1 does
const guard = (sql: string) => {
  if (full && !raw.prepare(sql).readonly) throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.");
};
const args = (sql: string, p: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(p.map((v, i) => [i + 1, v]))] : p);
const stmt = (sql: string, params: unknown[] = []): any => ({
  bind: (...p: unknown[]) => stmt(sql, p),
  run: async () => (guard(sql), { meta: { changes: raw.prepare(sql).run(...args(sql, params)).changes } }),
  all: async () => (guard(sql), { results: raw.prepare(sql).all(...args(sql, params)) }),
  first: async () => (guard(sql), raw.prepare(sql).get(...args(sql, params)) ?? null),
  _run: () => {
    guard(sql);
    const s = raw.prepare(sql);
    return s.reader ? { results: s.all(...args(sql, params)), meta: {} } : { meta: { changes: s.run(...args(sql, params)).changes } };
  },
});
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const env: any = { DB, YOUTUBE_API_KEY: "yt", ANTHROPIC_API_KEY: "key", ADMIN_TOKEN: "tok", REQUIRE_DEVICE: "1" };

let claudeCalls = 0;
globalThis.fetch = (async (u: any) => {
  if (String(u).includes("anthropic")) claudeCalls++;
  return new Response("{}", { status: 404 });
}) as any;

const KEY = "a".repeat(64);
const hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const call = async (method: string, path: string, body?: unknown, token: string | null = path.startsWith("/admin") ? "tok" : null) => {
  const headers: Record<string, string> = { "x-foooood-device": KEY, ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const insert = (table: string, row: Record<string, unknown>) =>
  raw.prepare(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
const count = (sql: string) => (raw.prepare(sql).get() as any).n as number;
const setWrites = (n: number) => raw.prepare("INSERT OR REPLACE INTO quota_log (day, kind, count) VALUES (?, 'db_writes', ?)").run(new Date().toISOString().slice(0, 10), n);
const item = (i: number, price = 2) => ({ term: "fresh vegetables", store_product_id: `v${i}`, name: `Okra kind ${i} 1 lb`, price });

const main = async () => {
  ok(resetTime(new Date("2026-12-23T20:00:00Z")) === "6 PM" && resetTime(new Date("2026-07-01T20:00:00Z")) === "7 PM", "writes come back at 6 PM (7 PM in summer), Chicago time");

  const now = new Date().toISOString();
  const cols = (raw.prepare("PRAGMA table_info(households)").all() as any[]).filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => c.name);
  insert("households", { id: "h1", ...Object.fromEntries(cols.map((c) => [c, "x"])), created_at: now, status: "active", is_admin: 1 });
  insert("devices", { id: "d1", household_id: "h1", name: "Mac", key_hash: await hash(KEY), created_at: now, last_seen_at: "2020-01-01T00:00:00.000Z", is_primary: 1 });

  // ---- the budget
  setWrites(PRICE_WRITES - 900);
  const items = [...Array(300)].map((_, i) => item(i));
  let r = await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items });
  const saved = count("SELECT COUNT(*) n FROM price_observations");
  ok(r.status === 200 && r.body.deferred > 0 && r.body.accepted === saved && saved + r.body.deferred === 300, `over budget: ${saved} saved, ${r.body.deferred} left for the next run`);
  ok(count("SELECT COUNT(*) n FROM products") === saved, "a product and its price are never split");
  ok(count("SELECT count n FROM quota_log WHERE kind = 'db_writes'") <= PRICE_WRITES, "the counted writes stay inside the budget");
  r = await call("POST", "/v1/price-refresh", {});
  ok(r.status === 429 && /works again after \d+ [AP]M/.test(r.body.message), "Update Prices says when it works again instead of reading for nothing");
  setWrites(0); // the next day
  r = await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items });
  ok(r.body.deferred === 0 && r.body.accepted === 300 && count("SELECT COUNT(*) n FROM price_observations") === 300, "next run: the rest saved, the saved ones not written twice");

  // ---- cheaper saves
  raw.exec("UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-9 days')");
  const old = (raw.prepare("SELECT updated_at u FROM products WHERE store_product_id = 'v1'").get() as any).u;
  await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items: [item(1, 3), { ...item(2, 3), name: "Okra renamed 1 lb" }] });
  const row = (id: string) => raw.prepare("SELECT name, updated_at u FROM products WHERE store_product_id = ?").get(id) as any;
  ok(row("v1").u === old && count("SELECT COUNT(*) n FROM price_observations o JOIN products p ON p.id = o.product_id WHERE p.store_product_id = 'v1'") === 2, "a new price alone doesn't rewrite the product");
  ok(row("v2").name === "Okra renamed 1 lb" && row("v2").u > old, "a changed product is updated");
  raw.exec("UPDATE products SET updated_at = '2020-01-01T00:00:00.000Z' WHERE store_product_id = 'v3'");
  await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items: [item(3, 3)] });
  ok(row("v3").u > old, "a product row older than 20 days is refreshed");

  // ---- Update Prices running out part-way
  await call("POST", "/v1/price-refresh", { stores: ["jewel"] });
  const job = (await call("GET", "/admin/browser/next")).body.job;
  setWrites(PRICE_WRITES - 500);
  r = await call("POST", "/admin/browser/result", { id: job.id, status: "partial", pages: 3, items: items.map((i) => ({ ...i, category: "vegetables" })) });
  ok(r.body.status === "error" && r.body.accepted > 0 && /tap again after/.test(r.body.error), `a read that runs out ends and keeps what fitted (${r.body.accepted})`);
  ok((await call("POST", "/admin/browser/result", { id: job.id, status: "partial", items: [] })).status === 409, "the extension's next section is refused, so it stops reading");
  setWrites(NAME_WRITES);
  ok(((await nameItems(DB, { key: "k" })) as any).calls === 0 && claudeCalls === 0, "product naming stops before the app's share of the writes");
  setWrites(0);

  // ---- the limit reached anyway
  const COLS = { channel_id: "UC1", channel_title: "C", title: "Bhindi Masala Recipe", description: "okra", duration_seconds: 600, is_short: 0, published_at: now, fetched_at: now, expires_at: "2099-01-01T00:00:00.000Z", extraction_status: "pending" };
  insert("channels", { id: "UC1", seed_name: "C", name: "C", handle: "@c", approved: 1, enabled: 1, uploads_playlist_id: "UU1" });
  insert("household_channels", { household_id: "h1", channel_id: "UC1", ...((raw.prepare("PRAGMA table_info(household_channels)").all() as any[]).some((c) => c.name === "added_at") ? { added_at: now } : {}) });
  insert("videos", { id: "vid1", ...COLS });
  full = true;
  for (const p of ["/v1/catalog", "/v1/price-refresh", "/v1/tonight?picks=10&limit=150", "/v1/channels", "/v1/household", "/v1/stores"]) {
    r = await call("GET", p);
    ok(r.status === 200, `${p.split("?")[0]} still answers (${r.status} ${r.body.error ?? ""})`);
  }
  r = await call("GET", "/v1/sync/pull?since=0", undefined, "b".repeat(64));
  ok(r.status === 200, "sync still reads");
  r = await call("POST", "/v1/match", { items: [{ key: "okra", name: "Okra" }] });
  ok(r.status === 200 && r.body.items[0].maybe.length > 0, "the list shows unjudged matches as maybe");
  r = await call("POST", "/v1/shelf-life", { items: [{ key: "okra", name: "Okra" }] });
  ok(r.status === 200 && r.body.capped === true, "shelf life answers without Claude");
  ok(claudeCalls === 0, `no Claude call that couldn't be counted or kept (${claudeCalls})`);
  r = await call("POST", "/v1/sync/push", { changes: [{ kind: "shopping", id: "c".repeat(32), updated_at: Date.now(), deleted: true }] }, "b".repeat(64));
  ok(r.status === 503 && r.body.error === "write_limit" && /can't save anything new until \d+ [AP]M/.test(r.body.message), `saving says why and until when (${r.status})`);
  full = false;
  ok((await call("POST", "/v1/sync/push", { changes: [{ kind: "shopping", id: "c".repeat(32), updated_at: Date.now(), deleted: true }] }, "b".repeat(64))).status === 200, "and works again after the reset");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
