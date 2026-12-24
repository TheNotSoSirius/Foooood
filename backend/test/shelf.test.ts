// Inventory reminders: shelf life suggested by Claude once per item, kept, validated.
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
const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok", SHELF_DAILY_CAP: "3" };

let calls = 0;
let prompt = "";
globalThis.fetch = (async (_i: any, init?: any) => {
  calls++;
  const body = JSON.parse(init.body);
  prompt = body.messages[0].content[0].text;
  const answers: Record<string, any> = {
    avocado: { key: "avocado", days: 4, storage: "counter", tip: "Ripen on the counter, then refrigerate.", section: "produce" },
    cilantro: { key: "cilantro", days: 7, storage: "fridge", tip: null, section: "produce" },
    milk: { key: "milk", days: 99, storage: "fridge", tip: null, section: "dairy" }, // already known: only the section is taken
    rice: { key: "rice", days: 9999, storage: "pantry", tip: null }, // out of range → ignored
    "toor dal": { key: "toor dal", days: 365, storage: "basement", tip: null }, // bad storage → ignored
    egg: { key: "eggs", days: 28, storage: "fridge", tip: null, section: "dairy" }, // answered with the listed name
  };
  const items = prompt.split("\n").map((l: string) => answers[l.split(" (")[0]]).filter(Boolean);
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: body.tool_choice.name, input: { items } }] }), { status: 200 });
}) as typeof fetch;

const post = async (body: unknown) => {
  const r = await worker.fetch(new Request("https://w.test/v1/shelf-life", { method: "POST", body: JSON.stringify(body) }), env);
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  ok((await post({ items: [] })).status === 400, "needs items");
  let r = await post({ items: [{ key: "avocado", name: "Avocados" }, { key: "cilantro" }, { key: "rice" }, { key: "toor dal" }] });
  ok(r.status === 200 && calls === 1 && /avocado \(listed as "Avocados"\)/.test(prompt), "one Claude call for the unknown items");
  const av = r.body.items.find((i: any) => i.key === "avocado");
  ok(av?.days === 4 && av.storage === "counter" && /Ripen/.test(av.tip), "avocado: 4 days on the counter, with a tip");
  ok(av?.section === "produce", "avocado: in the produce section");
  ok(!r.body.items.some((i: any) => i.key === "rice" || i.key === "toor dal"), "out-of-range days or bad storage aren't kept");
  r = await post({ items: [{ key: "avocado" }, { key: "cilantro" }] });
  ok(calls === 1 && r.body.items.length === 2, "known items: no Claude call");
  await post({ items: [{ key: "rice" }] }); // 2nd call
  // A row from before sections existed: asked again for its section only.
  raw.prepare("INSERT INTO shelf_life (item_key, days, storage, tip, decided_at) VALUES ('milk', 7, 'fridge', NULL, 'x')").run();
  r = await post({ items: [{ key: "milk" }] });
  const milk = r.body.items[0];
  ok(calls === 3 && milk?.section === "dairy" && milk.days === 7, "older item: section filled in, shelf life kept (7, not 99)");
  r = await post({ items: [{ key: "milk" }] });
  ok(calls === 3 && r.body.items[0].section === "dairy", "section kept: no new call");
  r = await post({ items: [{ key: "toor dal" }, { key: "avocado" }] });
  ok(calls === 3 && r.body.capped && r.body.items.length === 1, "daily cap reached → known items only, capped flag");
  // Claude answers "eggs" for the key "egg": still matched, so eggs get a section (and aren't asked again).
  raw.exec("DELETE FROM quota_log"); // the daily cap test above used it up
  const before = calls;
  let e = await post({ items: [{ key: "egg", name: "eggs" }] });
  ok(e.status === 200 && e.body.items[0]?.key === "egg" && e.body.items[0]?.section === "dairy", `eggs matched though Claude wrote "eggs" (${JSON.stringify(e.body)})`);
  e = await post({ items: [{ key: "egg", name: "eggs" }] });
  ok(calls === before + 1 && e.body.items[0]?.section === "dairy", "eggs kept: not asked again");
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
