// Phase 2 / P3 tests: flyer pieces read by Claude (fake), deals stored with end dates, deals in /v1/prices.
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import worker from "../src/index";
import { chicagoDay, dealUnitPrice, normalizeItem, normalizePiece } from "../src/flyer";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Cleaning Claude's answer
ok(normalizeItem({ name: " Cilantro ", price: 1, quantity: 3, per: "bunch", category: "produce" })?.quantity === 3, "3/$1 keeps quantity 3");
ok(normalizeItem({ name: "x", price: "1.29" }) === null && normalizeItem({ price: 2 }) === null, "no number price / no name → dropped");
ok(normalizeItem({ name: "Amul Paneer", size_text: "200 g", price: 3.49, was_price: 3.99 })?.per === "pack", "packaged item without per → pack");
ok(normalizeItem({ name: "Onion", price: 0.59, was_price: 0.5 })?.was_price === null, "was price below sale price ignored");
ok(normalizeItem({ name: "Onion", price: 0.59, quantity: 0 })?.quantity === 1, "bad quantity → 1");
ok(normalizeItem({ name: "Swad Khakhra (200 G)", size_text: "200 g", price: 3 })?.name === "Swad Khakhra", "size in brackets moved out of the name");
ok(normalizeItem({ name: "Paneer (Malai)", price: 3 })?.name === "Paneer (Malai)", "other brackets kept");
const piece = normalizePiece({ is_price_flyer: false, valid_from: "2026-12-10", valid_to: "12/15/26", items: [{ name: "Opo", price: 0.99, per: "lb" }] });
ok(piece.is_price_flyer && piece.valid_from === "2026-12-10" && piece.valid_to === null, "items mean it's a price flyer; non-ISO date dropped");

// ---- Unit prices for deals
const u = (d: any) => dealUnitPrice({ quantity: 1, size_text: null, name: "x", ...d });
ok(u({ price: 1, quantity: 4, per: "lb" }).unit_price === 0.55 && u({ price: 1, quantity: 4, per: "lb" }).unit_basis === "kg", "$1 for 4 lb = $0.55/kg");
ok(u({ price: 0.59, per: "lb" }).unit_price === 1.3, "59¢/lb = $1.30/kg");
ok(u({ price: 1, quantity: 3, per: "bunch" }).unit_price === 0.33 && u({ price: 1, quantity: 3, per: "bunch" }).unit_basis === "each", "3 bunches for $1 = $0.33 each");
ok(u({ price: 15.99, per: "pack", size_text: "20 lb" }).unit_price === 1.76, "20 lb rice at $15.99 = $1.76/kg");
ok(u({ price: 3, quantity: 2, per: "pack", size_text: "200 g" }).unit_price === 7.5, "2 for $3, 200 g each = $7.50/kg");
ok(u({ price: 2.49, per: "pack" }).unit_basis === "each", "pack without a size → per each");

// ---- D1 stand-in
const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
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
(crypto.subtle as any).timingSafeEqual = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

const env: any = { DB, YOUTUBE_API_KEY: "", ANTHROPIC_API_KEY: "sk-test", ADMIN_TOKEN: "tok", CLAUDE_DAILY_CAP: "0", FLYER_DAILY_CAP: "3" };
const call = async (method: string, path: string, body?: unknown, token = "tok") => {
  const r = await worker.fetch(
    new Request("https://w.test" + path, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env
  );
  return { status: r.status, body: (await r.json()) as any };
};

// ---- Fake Claude
let claudeRequests: any[] = [];
let claudeAnswer: any = null;
let claudeStatus = 200;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.startsWith("https://api.anthropic.com/")) {
    claudeRequests.push({ headers: init.headers, body: JSON.parse(init.body) });
    if (claudeStatus !== 200) return new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: claudeStatus });
    const tool = JSON.parse(init.body).tool_choice.name;
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: tool, input: claudeAnswer }] }), { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;

const IMG = "A".repeat(2000); // stands in for a base64 JPEG

const main = async () => {
  // Reading a piece
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: IMG }, "nope")).status === 401, "flyer read needs the admin token");
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/avif", data: IMG })).status === 400, "only JPEG/PNG pieces");
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: "A".repeat(4_600_000) })).status === 413, "oversized piece refused");
  ok(claudeRequests.length === 0, "bad requests never reach Claude");

  claudeAnswer = {
    is_price_flyer: true, valid_from: "2026-12-10", valid_to: "2099-12-15",
    items: [
      { name: "Cilantro", variants: null, size_text: null, price: 1, quantity: 3, per: "bunch", was_price: null, category: "produce" },
      { name: "Loose Red Onion", variants: null, size_text: null, price: 0.59, quantity: 1, per: "lb", was_price: null, category: "produce" },
      { name: "", price: 1 },
    ],
  };
  let r = await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: IMG });
  ok(r.status === 200 && r.body.items.length === 2 && r.body.valid_to === "2099-12-15", `piece read: 2 items + dates (${r.status})`);
  const req = claudeRequests[0];
  ok(req.body.messages[0].content[0].type === "image" && req.body.messages[0].content[0].source.media_type === "image/jpeg", "image sent to Claude as base64");
  ok(req.body.tool_choice.name === "save_flyer_items" && req.body.temperature === undefined, "forced tool call, no sampling settings");
  ok(req.headers["x-api-key"] === "sk-test", "key comes from the Worker secret");

  claudeStatus = 529;
  r = await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: IMG });
  ok(r.status === 502 && /529/.test(r.body.message), "Claude error reported as 502");
  claudeStatus = 200;
  await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: IMG });
  const before = claudeRequests.length;
  r = await call("POST", "/admin/collect/flyer/read", { store_id: "patel", media_type: "image/jpeg", data: IMG });
  ok(r.status === 429 && claudeRequests.length === before, "flyer cap respected");
  const q = raw.prepare("SELECT kind, count FROM quota_log").all() as any[];
  ok(q.some((x) => x.kind === "flyer" && x.count === 3) && !q.some((x) => x.kind === "claude"), "flyers use their own allowance, even with the recipe cap used up");

  // Storing a run's deals
  const FLYER = "https://cdn.example/merged-18-2.avif";
  const AD = "https://cdn.example/whatsapp.avif";
  const deal = (d: any) => ({ flyer_url: FLYER, valid_from: "2026-12-10", valid_to: "2099-12-15", quantity: 1, variants: null, was_price: null, ...d });
  r = await call("POST", "/admin/collect/results", {
    run_id: "run-1", store_id: "patel", status: "ok", items: [],
    flyers: [{ url: FLYER, region: "Chicagoland Weekly Sale", valid_from: "2026-12-10", valid_to: "2099-12-15", items: 5 }, { url: AD, region: "Chicagoland Weekly Sale", items: 0 }],
    deals: [
      deal({ name: "Cilantro", price: 1, quantity: 3, per: "bunch", category: "produce" }),
      deal({ name: "Loose Red Onion", price: 0.59, per: "lb", category: "produce" }),
      deal({ name: "Long Eggplant", price: 1, quantity: 4, per: "lb", category: "produce" }),
      deal({ name: "Swad Sona Masoori Rice", size_text: "20 lb", price: 15.99, was_price: 17.99, per: "pack", category: "grocery" }),
      deal({ name: "Swad Khakhra", size_text: "200 g", variants: "Methi, Masala, Plain", price: 3, quantity: 2, per: "pack", category: "grocery" }),
      deal({ name: "Old Sale", price: 2, per: "each", valid_to: "2020-01-01" }),
      deal({ name: "No price", price: 0 }),
    ],
  });
  ok(r.status === 200 && r.body.status === "ok" && r.body.deals === 6 && r.body.rejected.length === 1, `6 deals stored, 1 rejected (${JSON.stringify(r.body)})`);
  const rice = raw.prepare("SELECT * FROM deals WHERE name = 'Swad Sona Masoori Rice'").get() as any;
  ok(rice.unit_price === 1.76 && rice.unit_basis === "kg" && rice.was_price === 17.99 && rice.valid_to === "2099-12-15", "rice deal: $1.76/kg, was $17.99, ends 2099-12-15");

  // A store with many flyers sends hundreds of deals at once.
  const many = Array.from({ length: 450 }, (_, i) => deal({ flyer_url: "https://cdn.example/big.avif", name: `Item ${i}`, price: 1 + i / 100, per: "each" }));
  r = await call("POST", "/admin/collect/results", { store_id: "walmart", status: "ok", flyers: [{ url: "https://cdn.example/big.avif", items: 450 }], deals: many });
  ok(r.status === 200 && r.body.deals === 450, `450 deals in one run accepted (${r.status} ${r.body.deals ?? r.body.message})`);
  raw.exec("DELETE FROM deals WHERE store_id = 'walmart'"); raw.exec("DELETE FROM flyers WHERE store_id = 'walmart'");

  // Same flyer sent again: no duplicates.
  await call("POST", "/admin/collect/results", { run_id: "run-2", store_id: "patel", status: "ok", flyers: [{ url: FLYER, items: 1 }], deals: [deal({ name: "Cilantro", price: 1, quantity: 3, per: "bunch" })] });
  ok((raw.prepare("SELECT COUNT(*) n FROM deals WHERE name = 'Cilantro'").get() as any).n === 1, "same deal from the same flyer isn't duplicated");

  // The collector read deals but none were valid here → error (a broken pipeline shouldn't look healthy).
  r = await call("POST", "/admin/collect/results", { store_id: "patel", status: "ok", flyers: [{ url: "https://cdn.example/new.avif", items: 3 }], deals: [{ name: "", price: 0 }] });
  ok(r.body.status === "error" && /no deals/.test(raw.prepare("SELECT last_error e FROM stores WHERE id='patel'").get().e), "deals claimed but none valid → error");
  // A flyer with nothing for us (an ad, a liquor catalog) is fine.
  r = await call("POST", "/admin/collect/results", { store_id: "patel", status: "ok", flyers: [{ url: "https://cdn.example/ad2.avif", items: 0 }], deals: [] });
  ok(r.body.status === "ok", "flyer with 0 items → ok (recorded so it's skipped next time)");
  // The collector can keep partial results and still report a problem.
  r = await call("POST", "/admin/collect/results", { store_id: "patel", status: "error", error: "Specialty Publication: Flipp answered 500", flyers: [], deals: [] });
  ok(r.body.status === "error" && /Flipp answered 500/.test(raw.prepare("SELECT last_error e FROM stores WHERE id='patel'").get().e), "partial run's error kept");
  // Nothing new to read (all flyers known) → ok.
  r = await call("POST", "/admin/collect/results", { store_id: "patel", status: "ok", flyers: [], deals: [] });
  ok(r.body.status === "ok", "no new flyers this run → still ok");

  // Jobs tell the collector which flyers are already read.
  r = await call("GET", "/admin/collect/jobs");
  const patel = r.body.stores.find((s: any) => s.id === "patel");
  ok(patel.known_flyers.includes(FLYER) && patel.known_flyers.includes(AD), "jobs list flyers already read (ads too)");
  ok(r.body.stores.find((s: any) => s.id === "aldi").known_flyers.length === 0, "other stores have none");

  // Public: deals in /v1/prices (matching spellings), expired ones hidden.
  const prices = async (term: string) => (await (await worker.fetch(new Request(`https://w.test/v1/prices?term=${encodeURIComponent(term)}`), env)).json()) as any;
  let p = await prices("onion");
  const patelOnion = p.stores.find((s: any) => s.store_id === "patel");
  ok(patelOnion?.items[0]?.name === "Loose Red Onion" && patelOnion.items[0].source === "flyer" && patelOnion.items[0].deal.per === "lb", "onion → Patel's red onion deal");
  p = await prices("coriander");
  ok(p.stores.find((s: any) => s.store_id === "patel")?.items[0]?.name === "Cilantro", "coriander finds cilantro");
  p = await prices("baingan");
  ok(p.stores.find((s: any) => s.store_id === "patel")?.items[0]?.unit_price === 0.55, "baingan finds the eggplant deal at $0.55/kg");
  p = await prices("methi khakhra");
  ok(p.stores.find((s: any) => s.store_id === "patel")?.items[0]?.deal.variants.includes("Methi"), "variants are searchable");
  p = await prices("old sale");
  ok(!p.stores.some((s: any) => s.store_id === "patel"), "ended deals aren't shown");
  p = await prices("basmati rice");
  ok(!p.stores.some((s: any) => s.store_id === "patel"), "sona masoori isn't basmati");

  const d = (await (await worker.fetch(new Request("https://w.test/v1/deals?store=patel"), env)).json()) as any;
  ok(d.today === chicagoDay() && d.deals.length === 5 && d.deals[0].deal.category === "grocery", `/v1/deals lists current deals (${d.deals.length})`);
  const st = (await (await worker.fetch(new Request("https://w.test/v1/stores"), env)).json()) as any;
  ok(st.stores.find((s: any) => s.id === "patel").current_deals === 5, "stores status counts current deals");

  // ---- Flipp weekly-ad tiles (Jewel-Osco)
  raw.exec("DELETE FROM quota_log");
  const TILE = (id: string, name: string, price = "1.99") => ({ id, name, price, image_url: `https://f.wishabi.net/page_items/1/${id}/extra_large.jpg` });
  ok((await call("POST", "/admin/collect/flyer/tiles", { store_id: "jewel", tiles: [] })).status === 400, "tiles: empty batch refused");
  ok((await call("POST", "/admin/collect/flyer/tiles", { store_id: "jewel", tiles: Array.from({ length: 11 }, (_, i) => TILE(String(i), "Onion")) })).status === 400, "tiles: more than 10 refused");
  ok((await call("POST", "/admin/collect/flyer/tiles", { store_id: "jewel", tiles: [{ ...TILE("1", "Onion"), image_url: "https://evil.example/x.jpg" }] })).status === 400, "tiles: only Flipp's image server");
  let before2 = claudeRequests.length;
  r = await call("POST", "/admin/collect/flyer/tiles", {
    store_id: "jewel",
    tiles: [TILE("1", "Oscar Mayer Premium Bacon"), TILE("2", "Cook's Spiral Sliced Half Ham"), TILE("3", "Miller, Coors or Budweiser 24pk."), TILE("4", "Head and Shoulders Shampoo")],
  });
  ok(r.status === 200 && r.body.items.length === 0 && r.body.skipped.length === 4 && claudeRequests.length === before2, "meat, ham, beer, shampoo skipped without calling Claude");
  claudeAnswer = {
    items: [
      { tile_id: "10", readable: true, price: 0.29, quantity: 1, per: "each", size_text: null, was_price: null, note: "with Jewel-Osco for U", category: "produce" },
      { tile_id: "11", readable: true, price: 10, quantity: 10, per: "pack", size_text: "6 oz.", was_price: null, note: null, category: "grocery" },
      { tile_id: "12", readable: false, price: 0, quantity: 1, per: "each", size_text: null, was_price: null, note: null, category: "grocery" },
      { tile_id: "999", readable: true, price: 1, quantity: 1, per: "each", size_text: null, was_price: null, note: null, category: "grocery" },
      { tile_id: "15", readable: true, price: 9.99, quantity: 1, per: "each", size_text: "750 ml", was_price: null, note: null, category: "other" },
    ],
  };
  r = await call("POST", "/admin/collect/flyer/tiles", {
    store_id: "jewel",
    tiles: [TILE("10", "Hass Avocados, Green Kiwi, Lemons or Cucumbers", "0.29"), TILE("11", "Hunt's Tomato Paste or Sauce", "5.0"), TILE("12", "Lay's Chips"), TILE("13", "Minute Rice", "2.49"), TILE("14", "Bacon Bits"), TILE("15", "Kendall-Jackson Vintner's Reserve")],
  });
  const req2 = claudeRequests.at(-1)!.body;
  const imgs = req2.messages[0].content.filter((c: any) => c.type === "image");
  ok(imgs.length === 5 && imgs[0].source.type === "url" && imgs[0].source.url.startsWith("https://f.wishabi.net/"), "tiles sent to Claude by URL (4 of 5; bacon skipped)");
  ok(req2.tool_choice.name === "save_tile_deals" && /listed price \$0\.29/.test(req2.messages[0].content[0].text), "listing name + price given with each tile");
  const av = r.body.items.find((i: any) => i.tile_id === "10");
  ok(av?.name === "Hass Avocados, Green Kiwi, Lemons or Cucumbers" && av.price === 0.29 && av.note === "with Jewel-Osco for U", "name kept from the listing; note kept");
  ok(r.body.items.find((i: any) => i.tile_id === "11")?.quantity === 10, "10/$10 read from the tile, not the listed 5.0");
  const reasons = Object.fromEntries(r.body.skipped.map((x: any) => [x.tile_id, x.reason]));
  ok(reasons["12"] === "no plain price" && reasons["13"] === "not answered" && reasons["14"] === "meat/fish" && reasons["15"] === "not food" && !r.body.items.some((i: any) => i.tile_id === "999"), `skips explained (${JSON.stringify(reasons)})`);
  r = await call("POST", "/admin/collect/flyer/tiles", { store_id: "jewel", tiles: [TILE("20", "Native Haircare or Body Wash"), TILE("21", "Festive Poinsettias"), TILE("22", "Cutwater Cocktails 4 pk."), TILE("23", "Three Dog Bakery Dog Treats")] });
  ok(r.body.skipped.every((x: any) => x.reason === "not food") && r.body.skipped.length === 4, "haircare, poinsettias, cocktails, dog treats skipped before reading");
  ok((raw.prepare("SELECT count FROM quota_log WHERE kind = 'flyer'").get() as any).count === 1, "one batch = one flyer read");

  // Deals with notes stored and shown.
  await call("POST", "/admin/collect/results", {
    store_id: "jewel", status: "ok",
    flyers: [{ url: "https://dam.flippenterprise.net/api/flipp/flyers/8268479/flyer_items", region: "Flipp 60188", items: 1 }],
    deals: [{ flyer_url: "https://dam.flippenterprise.net/api/flipp/flyers/8268479/flyer_items", valid_to: "2099-12-24", ...av }],
  });
  p = await prices("cucumber");
  const jw = p.stores.find((s: any) => s.store_id === "jewel");
  ok(jw?.items[0]?.deal.note === "with Jewel-Osco for U" && jw.items[0].unit_price === 0.29, "Jewel deal found by 'cucumber', with its condition");

  // Woodman's: one page of a PDF flyer; meat, fish and non-food are dropped
  raw.exec("DELETE FROM quota_log");
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "woodmans", media_type: "application/zip", data: IMG })).status === 400, "only images or PDF pages");
  claudeAnswer = {
    is_price_flyer: true, valid_from: "2026-12-17", valid_to: "2026-12-23",
    items: [
      { name: "Bagged Navel Oranges", variants: null, size_text: "3 lb", price: 2.99, quantity: 1, per: "pack", was_price: null, category: "produce", note: null },
      { name: "Boneless Chicken Breast", variants: null, size_text: null, price: 1.99, quantity: 1, per: "lb", was_price: null, category: "grocery" },
      { name: "Atlantic Salmon Fillet", variants: null, size_text: null, price: 7.99, quantity: 1, per: "lb", was_price: null, category: "other" },
      { name: "Spiral Sliced Ham", variants: null, size_text: null, price: 1.49, quantity: 1, per: "lb", was_price: null, category: "grocery" },
      { name: "Paper Towels", variants: null, size_text: "6 roll", price: 5.99, quantity: 1, per: "pack", was_price: null, category: "other" },
      { name: "Food Club Large Eggs", variants: null, size_text: "1 dozen", price: 1.99, quantity: 1, per: "pack", was_price: 2.49, category: "grocery", note: "limit 2" },
    ],
  };
  const nReq = claudeRequests.length;
  r = await call("POST", "/admin/collect/flyer/read", { store_id: "woodmans", media_type: "application/pdf", data: IMG });
  const sent = claudeRequests[nReq]?.body.messages[0].content;
  ok(r.status === 200 && sent?.[0].type === "document" && sent[0].source.media_type === "application/pdf" && /page/.test(sent[1].text), "PDF page sent to Claude as a document");
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "woodmans", media_type: "application/pdf", data: "A".repeat(5_300_000) })).status === 200, "print-quality PDF page over 5 MB is read");
  ok((await call("POST", "/admin/collect/flyer/read", { store_id: "woodmans", media_type: "application/pdf", data: "A".repeat(12_100_000) })).status === 413, "PDF page over 12 MB refused");
  const names = (r.body.items ?? []).map((i: any) => i.name);
  ok(names.length === 2 && names.includes("Bagged Navel Oranges") && names.includes("Food Club Large Eggs"), `meat, fish and non-food dropped; eggs kept (${names.join(", ")})`);
  ok(r.body.items.find((i: any) => i.name === "Food Club Large Eggs")?.note === "limit 2", "deal condition kept");

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
};
main();
