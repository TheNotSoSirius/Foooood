// Suggested channels: looked up by @handle (never a search), listed biggest first, Subscribe/Unsubscribe only for them.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { seedSuggestions } from "../src/suggest";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

const raw = new Database(":memory:");
for (const m of ["0001_init.sql", "0002_channels_m1.sql", "0003_live_feed_m2.sql", "0004_recipes_m3.sql", "0005_course_m4.sql", "0006_prices_p1.sql", "0007_flyers_p3.sql", "0008_deal_notes.sql", "0009_matching_s2.sql", "0010_shelf_life.sql", "0011_store_section.sql", "0012_sync.sql", "0013_price_refresh.sql", "0014_woodmans.sql", "0015_catalog_index.sql", "0016_item_names.sql", "0017_item_groups.sql", "0018_item_names_reset.sql", "0019_product_images.sql", "0020_channel_logos.sql", "0021_suggested_channels.sql", "0022_channel_searches.sql", "0023_households.sql", "0024_household_channels.sql", "0025_push.sql", "0026_primary_device.sql", "0027_claude_usage.sql", "0028_meat_checked.sql", "0029_fewer_price_indexes.sql", "0030_price_list.sql", "0031_current_price.sql", "0032_recipe_ingredients_json.sql"]) raw.exec(readFileSync(`${ROOT}/migrations/${m}`, "utf8"));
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

// The owner already has Rajshri Food (approved), so it must stay his and never show as a suggestion.
const id = (n: number) => `UC${String(n).padStart(22, "0")}`;
const handleIds = new Map<string, string>();
seedSuggestions.forEach((s, i) => handleIds.set(s.handles[s.handles.length - 1].toLowerCase(), id(i + 1))); // only the last handle resolves
handleIds.delete(seedSuggestions[2].handles[seedSuggestions[2].handles.length - 1].toLowerCase()); // one never resolves
const rajshri = handleIds.get(seedSuggestions[0].handles[0].toLowerCase())!;
raw.prepare("INSERT INTO channels (id, name, approved, enabled, uploads_playlist_id) VALUES (?, 'Rajshri Food', 1, 1, 'UUx')").run(rajshri);

const calls: string[] = [];
const NEW_CHANNEL = "UC9999999999999999999999"; // found only by searching
const ytChannel = (cid: string, n: number) => ({
  id: cid,
  snippet: { title: `Channel ${n}`, customUrl: `@ch${n}`, thumbnails: { medium: { url: `https://yt3.ggpht.com/${cid}` } } },
  contentDetails: { relatedPlaylists: { uploads: "UU" + cid.slice(2) } },
  statistics: { subscriberCount: String(1000 * n), viewCount: String(99000 * n) },
});
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  const path = u.pathname.split("/").pop()!;
  if (path === "channels" && u.searchParams.get("forHandle")) {
    const h = u.searchParams.get("forHandle")!.toLowerCase();
    calls.push(`handle:${h}`);
    const cid = handleIds.get(h);
    return new Response(JSON.stringify({ items: cid ? [ytChannel(cid, Number(cid.slice(2)))] : [] }));
  }
  if (path === "channels") {
    const ids = u.searchParams.get("id")!.split(",");
    calls.push(`ids:${ids.length}`);
    return new Response(JSON.stringify({ items: ids.map((c) => ytChannel(c, Number(c.slice(2)))) }));
  }
  if (path === "search" && u.searchParams.get("type") === "channel") {
    calls.push(`search:${u.searchParams.get("q")}`);
    return new Response(JSON.stringify({ items: [rajshri, NEW_CHANNEL, id(2)].map((c) => ({ id: { channelId: c } })) }));
  }
  calls.push(`other:${path}`);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const env = { DB, YOUTUBE_API_KEY: "k", ANTHROPIC_API_KEY: "", ADMIN_TOKEN: "t" };
const call = async (path: string, body?: unknown) => {
  const r = await worker.fetch(
    new Request(`https://w.test${path}`, body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
    env as any
  );
  return { status: r.status, body: (await r.json()) as any };
};

const main = async () => {
  const totalHandles = seedSuggestions.reduce((n, s) => n + s.handles.length, 0);
  let r = await call("/v1/channels/suggested");
  ok(r.status === 200, "GET /v1/channels/suggested");
  ok(!calls.some((c) => c.startsWith("other:")), `handles only, never a YouTube search (${calls.filter((c) => c.startsWith("other"))})`);
  ok(calls.filter((c) => c.startsWith("handle:")).length <= 30, `at most 30 lookups per request (${calls.length})`);
  // Keep asking until every seed name was tried (the 30-lookup budget spreads it over requests).
  for (let i = 0; i < 5 && (raw.prepare("SELECT COUNT(*) n FROM channel_suggestions").get() as any).n < seedSuggestions.length; i++) {
    r = await call("/v1/channels/suggested");
  }
  const triedAll = (raw.prepare("SELECT COUNT(*) n FROM channel_suggestions").get() as any).n;
  ok(triedAll === seedSuggestions.length, `every seed name looked up (${triedAll}/${seedSuggestions.length}, ${totalHandles} handles)`);
  const list = r.body.channels as any[];
  ok(!list.some((c) => c.id === rajshri), "a channel the owner already has is not suggested");
  ok((raw.prepare("SELECT approved, suggested FROM channels WHERE id = ?").get(rajshri) as any).approved === 1, "…and stays approved");
  ok(list.length === seedSuggestions.length - 2, `the rest are suggested, minus one that never resolved (${list.length})`);
  ok(list.every((c, i) => i === 0 || list[i - 1].subscriber_count >= c.subscriber_count), "biggest first");
  ok(list[0].logo_url?.startsWith("https://yt3.ggpht.com/") && list[0].view_count > 0 && ["indian", "international"].includes(list[0].region),
     `picture, views and region (${JSON.stringify(list[0])})`);
  const before = calls.length;
  await call("/v1/channels/suggested");
  ok(calls.length === before, "next open: nothing looked up again");

  // Nothing fetched for suggestions: Tonight only reads approved channels.
  const pick = list[0].id;
  ok((raw.prepare("SELECT approved, enabled FROM channels WHERE id = ?").get(pick) as any).approved === 0, "suggestions aren't approved");
  r = await call("/v1/channels/subscribe", { id: pick });
  ok(r.status === 200, "subscribe");
  const row = raw.prepare("SELECT approved, enabled, uploads_checked_at FROM channels WHERE id = ?").get(pick) as any;
  ok(row.approved === 1 && row.enabled === 1 && row.uploads_checked_at === null, "subscribed: approved, uploads read on the next Tonight load");
  r = await call("/v1/channels/suggested");
  ok(!r.body.channels.some((c: any) => c.id === pick), "a subscribed channel leaves the suggestions");
  r = await call("/v1/channels/subscribe", { id: rajshri });
  ok(r.status === 404, "can't subscribe to a channel that isn't a suggestion");
  r = await call("/v1/channels/subscribe", { id: "nope" });
  ok(r.status === 400, "bad id rejected");
  r = await call("/v1/channels/unsubscribe", { id: rajshri });
  ok(r.status === 404 && (raw.prepare("SELECT approved FROM channels WHERE id = ?").get(rajshri) as any).approved === 1,
     "the owner's own channels can't be removed this way");
  r = await call("/v1/channels/unsubscribe", { id: pick });
  ok(r.status === 200 && (raw.prepare("SELECT approved FROM channels WHERE id = ?").get(pick) as any).approved === 0, "unsubscribe");
  r = await call("/v1/channels/suggested");
  ok(r.body.channels.some((c: any) => c.id === pick), "…and it's a suggestion again");
  r = await call("/v1/channels");
  ok(r.body.channels.some((c: any) => c.id === pick && c.suggested === 1), "/v1/channels marks suggested ones");

  // ---- channel search bar
  r = await call("/v1/channels/find?q=a");
  ok(r.status === 400, "one letter: refused");
  calls.length = 0;
  const handle = seedSuggestions[1].handles[seedSuggestions[1].handles.length - 1];
  r = await call(`/v1/channels/find?q=${encodeURIComponent(handle)}`);
  ok(r.status === 200 && r.body.source === "handle" && r.body.channels.length === 1 && !calls.some((c) => c.startsWith("search:")),
     `@handle: exact lookup, no search (${JSON.stringify(r.body).slice(0, 120)})`);
  r = await call("/v1/channels/find?q=Veg%20Cooking");
  const found = r.body.channels as any[];
  ok(r.body.source === "search" && found.length === 3 && found[0].id === rajshri && found[1].id === NEW_CHANNEL,
     `name: YouTube channel search, best first (${found.map((c) => c.id)})`);
  ok(found[0].subscribed === true && found[1].subscribed === false && found[1].logo_url && found[1].subscriber_count > 0,
     "results say which are yours, with picture and size");
  ok((raw.prepare("SELECT approved FROM channels WHERE id = ?").get(rajshri) as any).approved === 1, "searching doesn't touch your channels");
  const searches = calls.filter((c) => c.startsWith("search:")).length;
  r = await call("/v1/channels/find?q=veg%20cooking");
  ok(r.body.source === "cache" && calls.filter((c) => c.startsWith("search:")).length === searches, "same search again: kept for a day, no new search");
  r = await call("/v1/channels/suggested");
  ok(!r.body.channels.some((c: any) => c.id === NEW_CHANNEL), "found channels don't fill the Suggested list");
  r = await call("/v1/channels/subscribe", { id: NEW_CHANNEL });
  ok(r.status === 200 && (raw.prepare("SELECT approved FROM channels WHERE id = ?").get(NEW_CHANNEL) as any).approved === 1,
     "subscribe to a channel found by search");
  r = await call("/v1/channels/unsubscribe", { id: NEW_CHANNEL });
  ok(r.status === 200, "…and unsubscribe");
  raw.prepare("INSERT INTO quota_log (day, kind, count) VALUES (?, 'channel_search', 20) ON CONFLICT(day, kind) DO UPDATE SET count = 20")
    .run(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()));
  r = await call("/v1/channels/find?q=paneer%20channels");
  ok(r.status === 429 && /@handle/.test(r.body.message), `21st channel search today refused, @handle suggested (${r.body.message})`);
  r = await call(`/v1/channels/find?q=${encodeURIComponent(handle)}`);
  ok(r.status === 200, "@handle lookups still work after the cap");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
