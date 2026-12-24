// The owner view (2026-12-22): today's use across everyone, per household, the last 7 days, the estimated Claude
// cost, and warnings past 80%. Only the owner household's main device (the MacBook) can open it.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { sha256 } from "../src/household";
import { ptDay } from "../src/quota";
import { recordClaude } from "../src/usage";
import { callTool } from "../src/flyer";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const MIGRATIONS = ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"];
const raw = new Database(":memory:");
for (const m of MIGRATIONS) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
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
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "k", ADMIN_TOKEN: "t", CLAUDE_DAILY_CAP: "150", MATCH_DAILY_CAP: "40" };

globalThis.fetch = (async () =>
  new Response(JSON.stringify({ content: [{ type: "tool_use", name: "judge", input: { ok: true } }], usage: { input_tokens: 2000, output_tokens: 300 } }))) as typeof fetch;

const key = (n: number) => n.toString(16).padStart(64, "d");
const MAC = key(1), PHONE = key(2), FRIEND = key(3);
const today = ptDay();
const call = async (device?: string) => {
  const r = await worker.fetch(new Request("https://w.test/v1/household/usage", { headers: device ? { "x-foooood-device": device } : {} }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  raw.exec(`INSERT INTO households (id, name, zip, address_hash, is_admin, created_at) VALUES ('owner', 'Thakkar Home', '60108', 'a', 1, '2026-12-01'),
            ('friend', 'Patels', '08817', 'b', 0, '2026-12-20')`);
  const dev = async (id: string, h: string, k: string, primary: number, seen: string) =>
    raw.prepare("INSERT INTO devices (id, household_id, name, key_hash, created_at, last_seen_at, is_primary) VALUES (?, ?, ?, ?, '2026-12-01', ?, ?)")
      .run(id, h, id, await sha256(k), seen, primary);
  await dev("Mac", "owner", MAC, 1, new Date().toISOString());
  await dev("iPhone", "owner", PHONE, 0, new Date().toISOString());
  await dev("Patel iPhone", "friend", FRIEND, 1, "2026-12-21T10:00:00Z");
  raw.exec(`INSERT INTO channels (id, name, approved, enabled, push_expires_at) VALUES ('UC1', 'a', 1, 1, datetime('now', '+4 days')), ('UC2', 'b', 1, 1, NULL), ('UC3', 'c', 0, 0, NULL)`);
  raw.exec(`INSERT INTO household_channels (household_id, channel_id, added_at) VALUES ('owner', 'UC1', 'x'), ('owner', 'UC2', 'x'), ('friend', 'UC2', 'x')`);
  raw.prepare("INSERT INTO quota_log (day, kind, count) VALUES (?, 'units', 8200), (?, 'search', 12), (?, 'claude', 30), (?, 'match', 5)").run(today, today, today, today);
  raw.prepare("INSERT INTO household_quota (day, household_id, kind, count) VALUES (?, 'friend', 'search', 38), (?, 'owner', 'match', 5)").run(today, today);

  // token counting: from callTool (cfg.db) and directly
  await callTool({ key: "k", db: DB }, "sys", { name: "judge" }, [{ type: "text", text: "x" }]);
  await recordClaude(DB, "recipe", "claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  await recordClaude(DB, "recipe", "claude-haiku-5-5", { input_tokens: 0, output_tokens: 0 });
  const rows = raw.prepare("SELECT kind, calls, input_tokens, output_tokens FROM claude_usage ORDER BY kind").all() as any[];
  ok(rows.length === 2 && rows[0].kind === "judge" && rows[0].input_tokens === 2000 && rows[1].calls === 2, `Claude tokens counted per kind (${JSON.stringify(rows)})`);
  await recordClaude(undefined, "x", "m", { input_tokens: 1 });
  ok(raw.prepare("SELECT COUNT(*) AS n FROM claude_usage").get() !== null, "no database: nothing recorded, no error");

  // ---- access
  ok((await call()).status === 401, "needs a device");
  ok((await call(PHONE)).status === 403, "the owner's iPhone can't open it");
  ok((await call(FRIEND)).status === 403, "another household can't open it");
  const r = await call(MAC);
  ok(r.status === 200, "the MacBook opens it");
  const b = r.body;

  // ---- today
  const units = b.meters.find((m: any) => m.key === "youtube_units");
  ok(units.used === 8200 && units.limit === 10000 && Math.abs(units.share - 0.82) < 1e-9, "YouTube reads today out of 10,000");
  ok(b.meters.find((m: any) => m.key === "claude_recipes").limit === 150, "caps come from the Worker's settings");
  ok(b.warnings.length === 1 && /YouTube reads: 8200 of 10000/.test(b.warnings[0]), `a warning past 80% (${b.warnings})`);

  // ---- cost: 1M in + 1M out at $0.10/$0.50 = $0.60, plus the small judge call
  const judge = (2000 * 0.1 + 300 * 0.5) / 1e6;
  ok(Math.abs(b.claude_cost.today_usd - (0.6 + judge)) < 0.0001 && Math.abs(b.claude_cost.month_usd - b.claude_cost.today_usd) < 0.0001, `estimated cost today and this month ($${b.claude_cost.today_usd})`);
  ok(b.claude_cost.by_kind[0].kind === "recipe" && b.claude_cost.by_kind[0].calls === 2, "cost by kind, most first");

  // ---- channels, households, history
  ok(b.channels.followed === 2 && b.channels.push_on === 1, "channels followed and with push on");
  const friend = b.households.find((h: any) => h.id === "friend");
  ok(b.households[0].id === "owner" && b.households[0].channel_limit === null && b.households[0].devices === 2, "the owner's household first, no channel limit, 2 devices");
  ok(friend.channels === 1 && friend.channel_limit === 30 && Boolean(friend.last_active), "friend: channels out of 30, last active");
  ok(friend.usage.find((u: any) => u.kind === "search").used === 38 && friend.usage.find((u: any) => u.kind === "search").cap === 40, "friend: today's searches against its cap");
  ok(b.history.length === 7 && b.history[6].day === today && b.history[6].youtube_units === 8200 && b.history[6].claude_calls === 35, "last 7 days, today last");

  console.log(failures ? `${failures} FAILED` : "all passed");
  if (failures) process.exit(1);
};
main();
