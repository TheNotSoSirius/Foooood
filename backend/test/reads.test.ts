// Round 3 of using the database less: sync, ingredients, view counts, counting rows read, and a guard that everyday
// requests never read a whole big table.
import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import worker from "../src/index";
import { sha256 } from "../src/household";
import { nameItems } from "../src/items";
import { counted, readsToday, saveReads } from "../src/reads";
import { loadRecipes } from "../src/recipes";
import { applyFeedViews } from "../src/uploads";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
const files = readdirSync(`${ROOT}/migrations`).filter((f) => f.endsWith(".sql")).sort();
const apply = (keep: (f: string) => boolean) => files.filter(keep).forEach((f) => raw.exec(readFileSync(`${ROOT}/migrations/${f}`, "utf8")));

let ran: string[] = [];
const args = (sql: string, p: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(p.map((v, i) => [i + 1, v]))] : p);
const stmt = (sql: string, params: unknown[] = []): any => {
  const go = () => {
    ran.push(sql);
    const s = raw.prepare(sql);
    const meta = { rows_read: 10 }; // pretend: 10 rows a query
    return s.reader ? { results: s.all(...args(sql, params)) as any[], meta: { ...meta, changes: 0 } } : { results: [], meta: { ...meta, changes: s.run(...args(sql, params)).changes } };
  };
  return { bind: (...p: unknown[]) => stmt(sql, p), run: async () => go(), all: async () => go(), first: async () => go().results[0] ?? null, _run: go };
};
const DB = { prepare: (sql: string) => stmt(sql), batch: async (x: any[]) => raw.transaction(() => x.map((s) => s._run()))() } as unknown as D1Database;
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const kept = new Map<string, ArrayBuffer>();
const env: any = {
  DB, YOUTUBE_API_KEY: "yt", ANTHROPIC_API_KEY: "key", ADMIN_TOKEN: "tok", REQUIRE_DEVICE: "1",
  PRICE_LIST: { get: async (k: string) => kept.get(k) ?? null, put: async (k: string, v: ArrayBuffer) => void kept.set(k, v) },
};
globalThis.fetch = (async () => new Response("{}", { status: 404 })) as any;
const DEVICE = "a".repeat(64), TOKEN = "b".repeat(64);
const call = async (method: string, path: string, body?: unknown) => {
  ran = [];
  const auth = path.startsWith("/admin") ? "tok" : TOKEN;
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers: { "x-foooood-device": DEVICE, authorization: `Bearer ${auth}` }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const one = (sql: string) => raw.prepare(sql).get() as any;
const now = new Date().toISOString();

const main = async () => {
  // ---- ingredients with the recipe: the same recipes before and after the move
  apply((f) => f < "0032");
  raw.exec(`INSERT INTO ingredients (id, normalized_name, category) VALUES (1, 'onion', 'produce'), (2, 'urad dal', 'pantry')`);
  const ids: string[] = [];
  for (let i = 1; i <= 60; i++) {
    ids.push(`vid${i}`);
    raw.prepare("INSERT INTO videos (id, channel_id, channel_title, title, duration_seconds, view_count, published_at, fetched_at, expires_at, extraction_status) VALUES (?, 'UC1', 'C', 'Bhindi Masala Recipe', 600, 1000, ?, ?, '2099-01-01T00:00:00.000Z', 'done')").run(`vid${i}`, now, now);
    raw.prepare("INSERT INTO recipes (id, video_id, title, diet, course, steps_json, watch_only) VALUES (?, ?, 'Bhindi', 'vegetarian', 'main', '[\"Fry\"]', 0)").run(i, `vid${i}`);
    for (let k = i % 5; k > 0; k--) // written last first, so the order has to come from `position`
      raw.prepare("INSERT INTO recipe_ingredients (recipe_id, position, ingredient_id, raw_text, quantity, unit, optional) VALUES (?, ?, ?, ?, ?, ?, ?)").run(i, k, [null, 1, 2][k % 3], k === 2 ? "URAD DAL | उड़द दाल 1/2 CUP" : `${k} "big" onions`, k === 3 ? null : k, k === 1 ? "cup" : null, k % 2);
  }
  const before = JSON.stringify([...(await loadRecipes(DB, ids))]);
  apply((f) => f >= "0032");
  ran = [];
  const after = JSON.stringify([...(await loadRecipes(DB, ids))]);
  ok(before === after && /urad dal/i.test(after), "every recipe reads the same after the move");
  ok(ran.length === 2 && !ran.some((s) => /recipe_ingredients/.test(s)), "…without the ingredients table");
  raw.exec("UPDATE recipes SET ingredients_json = NULL WHERE id = 4");
  ok(JSON.stringify([...(await loadRecipes(DB, ids))]) === before, "a recipe saved without its own list still finds its ingredients");

  // ---- view counts
  const views = async (n: number) => (await applyFeedViews(DB, [{ videoId: "vid1", views: n } as any]), one("SELECT view_count v FROM videos WHERE id = 'vid1'").v);
  ok((await views(1049)) === 1000 && (await views(1050)) === 1050, "views are saved once they moved 5%");
  raw.exec("UPDATE videos SET view_count = NULL WHERE id = 'vid1'");
  ok((await views(3)) === 3 && (await views(4)) === 4, "…and always when unknown or small");

  // ---- sync
  const cols = (raw.prepare("PRAGMA table_info(households)").all() as any[]).filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => c.name);
  const h: Record<string, unknown> = { id: "h1", ...Object.fromEntries(cols.map((c) => [c, "x"])), created_at: now, status: "active", is_admin: 1 };
  raw.prepare(`INSERT INTO households (${Object.keys(h).join(",")}) VALUES (${Object.keys(h).map(() => "?").join(",")})`).run(...Object.values(h));
  raw.prepare("INSERT INTO devices (id, household_id, name, key_hash, created_at, last_seen_at, is_primary) VALUES ('d1', 'h1', 'Mac', ?, ?, ?, 1)").run(await sha256(DEVICE), now, now);
  const ch = (id: number, at = Date.now()) => ({ kind: "shopping", id: id.toString(16).padStart(16, "0"), updated_at: at, deleted: false, payload: "YWJj" });
  await call("POST", "/v1/sync/push", { changes: [ch(1), ch(2)] });
  ran = [];
  let r = await call("POST", "/v1/sync/push", { changes: [ch(2, Date.now() + 5), ch(3), ch(3, Date.now() + 9)] });
  ok(r.status === 200 && r.body.seq === 5 && one("SELECT records n FROM sync_spaces").n === 3 && one("SELECT COUNT(*) n FROM sync_records").n === 3, "records counted without recounting them all");
  ok(ran.filter((s) => /sync_spaces/.test(s) && !/^\s*SELECT/.test(s)).length === 1, "one write to the space per push");
  await call("GET", "/v1/sync/pull?since=0");
  raw.exec("UPDATE sync_spaces SET last_seen = '2026-01-01T00:00:00.000Z'");
  await call("GET", "/v1/sync/pull?since=0");
  ok(one("SELECT last_seen s FROM sync_spaces").s > "2026-12", "reading marks the space as used, once a day");
  raw.exec("UPDATE sync_spaces SET records = 25000");
  ok((await call("POST", "/v1/sync/push", { changes: [ch(99)] })).status === 413 && (await call("POST", "/v1/sync/push", { changes: [ch(1, Date.now() + 9)] })).status === 200, "a full space takes changes but no new records");
  raw.exec("UPDATE sync_spaces SET records = 3");

  // ---- counting rows read
  const start = await readsToday(DB);
  const db = counted(DB);
  await db.prepare("SELECT 1 AS a").first();
  const [b] = await db.batch([db.prepare("SELECT ?1 AS a").bind(7)]);
  ok((await readsToday(DB)) === start + 20 && (b.results[0] as any).a === 7 && (await db.prepare("SELECT 5 AS a").first("a")) === 5, "rows read are counted, results unchanged");
  const writes = () => one("SELECT COUNT(*) n FROM quota_log WHERE kind = 'db_reads'").n;
  await saveReads(DB);
  ok(writes() === 0, "small counts wait in memory instead of costing a write each");
  await saveReads(DB, 1);
  ok(writes() === 1 && (await readsToday(DB)) >= start + 30, "bigger ones are saved for the day");
  raw.exec("UPDATE quota_log SET count = 4100000 WHERE kind = 'db_reads'");
  r = await call("GET", "/v1/household/usage");
  ok(r.body.meters.some((m: any) => m.key === "db_reads" && m.limit === 5_000_000) && r.body.warnings.some((w: string) => /Database rows read/.test(w)), `Usage warns past 80% (${r.body.warnings})`);

  // ---- the guard: these run all day, so none may read a whole big table
  raw.exec(`INSERT INTO channels (id, seed_name, name, handle, approved, enabled, uploads_playlist_id, uploads_checked_at, logo_checked_at) VALUES ('UC1', 'C', 'C', '@c', 1, 1, 'UU1', datetime('now'), datetime('now'))`);
  raw.exec(`INSERT INTO household_channels (household_id, channel_id, added_at) VALUES ('h1', 'UC1', 'x')`);
  await call("POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items: [{ term: "fresh vegetables", store_product_id: "1", name: "Okra", price: 2 }] });
  await call("GET", "/v1/catalog"); // builds the kept price list
  await nameItems(DB, { key: "k", dailyCap: 0 });
  raw.prepare("UPDATE price_list SET names_checked = ?").run(now.slice(0, 10));
  raw.exec("DELETE FROM name_queue");
  const BIG = /^SCAN (?:TABLE )?(\S+)/;
  const names = new Set(["products", "price_observations", "price_history", "item_names", "sync_records", "match_verdicts", "recipe_ingredients", "recipes", "household_quota"]);
  const blanks = (sql: string) => {
    const n = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
    return args(sql, Array(n || (sql.match(/\?/g) ?? []).length).fill(null));
  };
  const scans = () =>
    ran.flatMap((sql) => {
      const alias = new Map([...sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/g)].flatMap((m) => [[m[1], m[1]], ...(m[2] ? [[m[2], m[1]]] : [])] as [string, string][]));
      return (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...blanks(sql)) as any[]).map((p) => alias.get(BIG.exec(p.detail)?.[1] ?? "") ?? "").filter((t) => names.has(t)).map((t) => `${t}: ${sql.replace(/\s+/g, " ").slice(0, 90)}`);
    });
  const everyday: [string, string, unknown?][] = [
    ["GET", "/v1/sync/pull?since=1"], ["POST", "/v1/sync/push", { changes: [ch(1, Date.now() + 20)] }], ["GET", "/v1/tonight?picks=10&more=9&limit=150"],
    ["GET", "/v1/catalog"], ["POST", "/v1/match", { items: [{ key: "okra", name: "Okra" }] }], ["POST", "/v1/plan", { items: [{ key: "okra", name: "Okra", amounts: [] }], threshold: 5 }],
    ["GET", "/v1/price-refresh"], ["GET", "/admin/browser/next"], ["GET", "/v1/channels"], ["GET", "/v1/recipes/vid2"], ["GET", "/v1/household"],
    ["POST", "/admin/collect/results", { store_id: "aldi", status: "ok", items: [{ term: "fresh vegetables", store_product_id: "1", name: "Okra", price: 2 }] }],
  ];
  for (const [m, p, body] of everyday) {
    r = await call(m, p, body);
    const found = scans();
    ok(r.status === 200 && !found.length, `${m} ${p.split("?")[0]} reads no big table whole ${r.status === 200 ? "" : r.status}${found.join("; ")}`);
  }
  ran = [];
  const n = await nameItems(DB, { key: "k", dailyCap: 50 });
  ok((n as any).calls === 0 && !scans().length, `product naming with nothing to do: same ${scans().join("; ")}`);
  ran = ["SELECT * FROM products p"];
  ok(scans().length === 1, "(the guard does catch a whole-table read)");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
