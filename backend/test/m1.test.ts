// Runs the real Worker code against an in-memory SQLite (shaped like D1) and a fake YouTube API.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- D1 stand-in -------------------------------------------------------------
function makeD1() {
  const db = new Database(":memory:");
  db.exec(readFileSync(`${ROOT}/migrations/0001_init.sql`, "utf8"));
  db.exec(readFileSync(`${ROOT}/migrations/0002_channels_m1.sql`, "utf8"));
  db.exec(readFileSync(`${ROOT}/migrations/0020_channel_logos.sql`, "utf8")); // /v1/channels lists logo_url
  db.exec(readFileSync(`${ROOT}/migrations/0021_suggested_channels.sql`, "utf8")); // …and suggested
  db.exec(readFileSync(`${ROOT}/migrations/0023_households.sql`, "utf8")); // /v1/channels looks for the owner's household
  db.exec(readFileSync(`${ROOT}/migrations/0024_household_channels.sql`, "utf8"));
  db.exec(readFileSync(`${ROOT}/migrations/0025_push.sql`, "utf8"));
  db.exec(readFileSync(`${ROOT}/migrations/0026_primary_device.sql`, "utf8"));
  db.exec(readFileSync(`${ROOT}/migrations/0027_claude_usage.sql`, "utf8"));
  // D1 binds ?1, ?2… positionally; better-sqlite3 wants them as an object keyed by number.
  const args = (sql: string, p: unknown[]) => (/\?\d/.test(sql) ? [Object.fromEntries(p.map((v, i) => [i + 1, v]))] : p);
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    run: async () => {
      const r = db.prepare(sql).run(...args(sql, params));
      return { meta: { changes: r.changes } };
    },
    all: async () => {
      const s = db.prepare(sql);
      return { results: s.reader ? s.all(...args(sql, params)) : [] };
    },
    first: async () => db.prepare(sql).get(...args(sql, params)) ?? null,
    _run: () => db.prepare(sql).run(...args(sql, params)),
  });
  const d1 = {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => db.transaction(() => stmts.map((s) => s._run()))(),
  };
  return { d1: d1 as unknown as D1Database, raw: db };
}

// ---- Fake YouTube ------------------------------------------------------------
const chan = (id: string, title: string, handle: string, subs: string | null) => ({
  id,
  snippet: { title, customUrl: handle.toLowerCase() },
  contentDetails: { relatedPlaylists: { uploads: "UU" + id.slice(2) } },
  statistics: subs === null ? { hiddenSubscriberCount: true } : { subscriberCount: subs, hiddenSubscriberCount: false },
});
const byHandle: Record<string, any> = {
  "@YourFoodLab": chan("UCyfl", "Your Food Lab", "@yourfoodlab", "10000000"),
  "@ChefKunalKapur": chan("UCkk", "Kunal Kapur", "@chefkunalkapur", "5000000"), // 2nd handle hits
  "@RanveerBrar": chan("UCrb", "Ranveer Brar", "@ranveerbrar", null), // hidden subs
  "@fixedhandle": chan("UCfix", "Masala Kitchen (correct)", "@fixedhandle", "100"),
};
const byId: Record<string, any> = {
  UCsearch: chan("UCsearch", "Hebbars Kitchen", "@hebbarskitchen", "7000000"),
  ...Object.fromEntries(Object.values(byHandle).map((c: any) => [c.id, c])),
};
const calls: string[] = [];
let keyLeak = false;
globalThis.fetch = (async (input: string) => {
  const u = new URL(input);
  if (u.searchParams.get("key") !== "TEST_KEY") keyLeak = true;
  const path = u.pathname.split("/").pop()!;
  calls.push(path + ":" + (u.searchParams.get("forHandle") ?? u.searchParams.get("id") ?? u.searchParams.get("q")));
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (path === "channels") {
    const h = u.searchParams.get("forHandle");
    const id = u.searchParams.get("id");
    if (h === "@NishaMadhulika") return reply({ error: { message: "quotaExceeded" } }, 403);
    const c = h ? byHandle[h] : id ? byId[id] : undefined;
    return reply(c ? { items: [c] } : {});
  }
  if (path === "search") {
    const q = u.searchParams.get("q");
    if (q === "Hebbars Kitchen") return reply({ items: [{ id: { channelId: "UCsearch" } }] });
    return reply({ items: [] });
  }
  return reply({}, 404);
}) as typeof fetch;

// timingSafeEqual is Cloudflare-specific; mirror it for Node.
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

// ---- Tests -------------------------------------------------------------------
const { d1, raw } = makeD1();
const env = { DB: d1, YOUTUBE_API_KEY: "TEST_KEY", ANTHROPIC_API_KEY: "x", ADMIN_TOKEN: "s3cret-token" };
const req = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request("https://w.test" + path, init), env as any);
const admin = (path: string, body: unknown, token = "s3cret-token") =>
  req(path, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

const main = async () => {
  ok((await admin("/admin/channels/resolve", {}, "wrong")).status === 401, "wrong admin token → 401");
  ok((await req("/admin/channels/resolve", { method: "POST" })).status === 401, "missing admin token → 401");
  ok((await req("/admin/channels/resolve")).status === 401, "GET admin without token → 401");

  const res = await admin("/admin/channels/resolve", {});
  const out = (await res.json()) as any;
  const by = (n: string) => out.results.find((r: any) => r.seed_name === n);
  ok(res.status === 200 && out.results.length === 16, "resolve processes all 16 seed channels");
  ok(by("Your Food Lab").status === "matched" && by("Your Food Lab").match_method === "handle", "first handle match");
  ok(by("Kunal Kapur").id === "UCkk", "falls through to second handle");
  ok(by("Hebbars Kitchen").match_method === "search" && by("Hebbars Kitchen").id === "UCsearch", "search fallback when no handle matches");
  ok(by("Ranveer Brar").subscribers === null, "hidden subscriber count → null");
  ok(by("Nisha Madhulika").status === "error" && /quotaExceeded/.test(by("Nisha Madhulika").error), "YouTube error reported per channel, run continues");
  ok(by("Get Curried").status === "not_found", "no handle + empty search → not_found");
  ok(!JSON.stringify(out).includes("TEST_KEY") && !keyLeak, "API key never appears in output; sent on every call");
  ok(out.summary.matched === 4 && out.summary.errors === 1 && out.summary.not_found === 11, `summary counts ${JSON.stringify(out.summary)}`);
  ok(out.quota_today.search === 12 && out.quota_today.units > 0, `quota logged ${JSON.stringify(out.quota_today)}`);

  const row = raw.prepare("SELECT * FROM channels WHERE id='UCkk'").get() as any;
  ok(row.uploads_playlist_id === "UUkk" && row.approved === 0 && row.enabled === 1 && row.expires_at, "row stored unapproved with uploads playlist + expiry");

  // Override replaces an unapproved wrong match; only the named channel is re-resolved.
  calls.length = 0;
  raw.prepare("INSERT INTO channels (id,name,language,seed_name,approved) VALUES ('UCwrong','Fan channel','hi','Masala Kitchen',0)").run();
  const o = (await (await admin("/admin/channels/resolve", { only: ["Masala Kitchen"], overrides: { "Masala Kitchen": "@fixedhandle" } })).json()) as any;
  ok(o.results.length === 1 && o.results[0].match_method === "override" && o.results[0].id === "UCfix", "override + only");
  ok(calls.length === 1, `override makes exactly one YouTube call (${calls.join(", ")})`);
  const mk = raw.prepare("SELECT id FROM channels WHERE seed_name='Masala Kitchen'").all() as any[];
  ok(mk.length === 1 && mk[0].id === "UCfix", "old unapproved match replaced");

  // Re-resolve keeps approval.
  const rv = (await (await admin("/admin/channels/review", { approve: ["UCyfl", "UCkk"], reject: ["UCrb"] })).json()) as any;
  ok(rv.approved === 2 && rv.rejected === 1, "review approves/rejects by id");
  await admin("/admin/channels/resolve", { only: ["Your Food Lab"] });
  ok((raw.prepare("SELECT approved FROM channels WHERE id='UCyfl'").get() as any).approved === 1, "re-resolve keeps approval");
  ok((raw.prepare("SELECT enabled FROM channels WHERE id='UCrb'").get() as any).enabled === 0, "rejected channel disabled");

  ok((await admin("/admin/channels/resolve", "not json" as any)).status === 400, "non-object JSON body → 400");
  const bad = await req("/admin/channels/review", { method: "POST", headers: { authorization: "Bearer s3cret-token" }, body: "{oops" });
  ok(bad.status === 400, "malformed JSON → 400");

  const pub = (await (await req("/v1/channels")).json()) as any;
  ok(pub.channels.length >= 5 && "seed_name" in pub.channels[0] && !JSON.stringify(pub).includes("TEST_KEY"), "public /v1/channels lists rows, no secrets");
  const h = (await (await req("/health")).json()) as any;
  ok(h.secrets.ADMIN_TOKEN === true && !h.tables.includes("d1_migrations") && h.tables.includes("quota_log"), "health shows ADMIN_TOKEN + quota_log");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
