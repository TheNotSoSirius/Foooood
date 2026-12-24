// Device sync: a space per token (hashed), newest change wins, pulls page by change number, deletes sync too.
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
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "tok" };

const A = "a".repeat(64);
const B = "b".repeat(64);
const call = async (method: string, path: string, token: string | null, body?: unknown) => {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const r = await worker.fetch(new Request(`https://w.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const t0 = Date.now() - 60_000;
const ch = (id: string, at: number, payload: string | null = "c2VhbGVk") => ({ kind: "shopping", id, updated_at: at, deleted: payload === null, payload });

const main = async () => {
  ok((await call("GET", "/v1/sync/pull", null)).status === 401, "no token → 401");
  ok((await call("GET", "/v1/sync/pull", "short")).status === 401, "malformed token → 401");
  ok((await call("POST", "/v1/sync/push", A, { changes: [{ ...ch("0123456789abcdef", t0), kind: "secrets" }] })).status === 400, "unknown kind → 400");
  ok((await call("POST", "/v1/sync/push", A, { changes: [ch("NOT-HEX", t0)] })).status === 400, "bad id → 400");

  let r = await call("POST", "/v1/sync/push", A, { changes: [ch("0123456789abcdef", t0), ch("fedcba9876543210", t0)] });
  ok(r.status === 200 && r.body.seq === 2 && r.body.accepted === 2, "push two records → seq 2");
  const stored = raw.prepare("SELECT space FROM sync_spaces").get() as any;
  ok(stored.space !== A && /^[a-f0-9]{64}$/.test(stored.space), "only a hash of the token is stored");

  r = await call("GET", "/v1/sync/pull?since=0", A);
  ok(r.body.records.length === 2 && r.body.seq === 2 && !r.body.more, "pull everything");
  ok((await call("GET", "/v1/sync/pull?since=0", B)).body.records.length === 0, "another token sees nothing");

  r = await call("POST", "/v1/sync/push", A, { changes: [ch("0123456789abcdef", t0 - 1000, "b2xkZXI=")] });
  ok(r.body.accepted === 0, "an older change loses");
  r = await call("POST", "/v1/sync/push", A, { changes: [ch("0123456789abcdef", t0 + 1000, null)] });
  ok(r.body.accepted === 1 && r.body.seq === 4, "a newer delete wins (seq reserved even for the loser)");
  r = await call("GET", "/v1/sync/pull?since=2", A);
  ok(r.body.records.length === 1 && r.body.records[0].deleted === true && r.body.records[0].payload === null, "pull since 2: just the delete");
  r = await call("GET", "/v1/sync/pull?since=4", A);
  ok(r.body.records.length === 0 && r.body.seq === 4, "nothing new: cursor stays");

  const many = Array.from({ length: 500 }, (_, i) => ch((1000 + i).toString(16).padStart(16, "0"), t0));
  await call("POST", "/v1/sync/push", A, { changes: many });
  r = await call("GET", "/v1/sync/pull?since=4", A);
  ok(r.body.records.length === 500 && r.body.more === false, "500 in one page");
  r = await call("GET", "/v1/sync/pull?since=0", A);
  ok(r.body.records.length === 500 && r.body.more === true, "more than 500 → paged");
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
