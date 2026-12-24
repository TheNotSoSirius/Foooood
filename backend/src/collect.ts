// Phase 2 (P1): what the Mac collector asks for, and what it sends back.
//   GET  /admin/collect/jobs     → { run_id, stores, terms }      (stores to visit, terms to price)
//   POST /admin/collect/results  ← one store's results for a run   (prices + store health)
//   GET/POST /admin/watch        ← terms to price (shopping list later; by hand for now)
//   POST /admin/stores           ← which branch of a chain to use (site store id + label), on/off
// Public read side for the app:
//   GET /v1/prices?term=…        → cheapest recent products per store, with freshness
//   GET /v1/stores               → each store's source and last run health
// Flyer stores (Patel Brothers) send `deals` + `flyers` instead of term prices; see src/flyer.ts.

import { batchWithin, PRICE_WRITES } from "./writes";
import { queueName } from "./items";
import { priceListChanged } from "./pricelist";
import { isNonVegProduct } from "./diet";
import { parseSize, unitPrice } from "./units";
import { apiDeal, dealsForTerm, dealStatements, DealIn, FlyerIn, knownFlyers } from "./flyer";

export const HISTORY_DAYS = 180;
const PRICE_FRESH_DAYS = 30;
const MAX_ITEMS = 2500; // per call: the collector sends bigger runs (dairy, bakery) in parts of 2,000
const MAX_TERMS = 200;
const MAX_DEALS = 3000; // all of a store's flyers (Jewel has ~8 at a time); written 100 statements per batch

export class CollectError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const normTerm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export interface StoreRow {
  id: string;
  name: string;
  source: string;
  store_ref: string | null;
  location_label: string | null;
  zip: string | null;
  enabled: number;
  last_run_at: string | null;
  last_ok_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

// ---------------------------------------------------------------- jobs

export async function getJobs(db: D1Database) {
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO collect_runs (id, started_at, summary) VALUES (?1, ?2, '{}')").bind(runId, now).run();
  const rows = (
    await db
      .prepare("SELECT id, name, store_ref, location_label, zip FROM stores WHERE source = 'collector' AND enabled = 1 ORDER BY id")
      .all<{ id: string }>()
  ).results;
  // Flyers already read recently, per store, so the collector doesn't pay Claude to read them again.
  const stores = await Promise.all(rows.map(async (s) => ({ ...s, known_flyers: await knownFlyers(db, s.id) })));
  const terms = (await db.prepare(`SELECT term FROM watch_terms ORDER BY term LIMIT ${MAX_TERMS}`).all<{ term: string }>()).results.map(
    (r) => r.term
  );
  return { run_id: runId, stores, terms };
}

// ---------------------------------------------------------------- results

export interface ResultItem {
  term: string;
  store_product_id: string;
  name: string;
  brand?: string | null;
  size_text?: string | null;
  price: number;
  regular_price?: number | null;
  in_stock?: boolean | null;
  url?: string | null;
  /** The product's photo on the store's site (https). */
  image_url?: string | null;
}

/** A product photo address worth keeping: https, not absurdly long. */
export const imageUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s"']{8,600}$/.test(v.trim()) ? v.trim() : null);

export interface ResultsBody {
  run_id?: string;
  store_id: string;
  status: "ok" | "blocked" | "error" | "skipped";
  error?: string | null;
  items?: ResultItem[];
  /** Flyer stores: the sale items read from this run's flyers, and every flyer image read (ads included). */
  deals?: DealIn[];
  flyers?: FlyerIn[];
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 10000 ? Math.round(v * 100) / 100 : null);

/** A price seen again unchanged is written again only after this many days (history needs changes, not repeats). */
const REPEAT_DAYS = 7;
/** An unchanged product's row is refreshed only when it's this old (product naming looks at the last 30 days). */
export const PRODUCT_REWRITE_DAYS = 20;

export interface Seen {
  name: string;
  size_text: string | null;
  image_url: string | null;
  term: string;
  price: number;
  regular_price: number | null;
  in_stock: number | null;
}

/** Each of a store's products with a price written in the last REPEAT_DAYS days: its newest price. */
export async function recentPrices(db: D1Database, storeId: string, now = new Date()): Promise<Map<string, Seen>> {
  const rows = await db
    .prepare(
      `SELECT p.store_product_id AS pid, p.name, p.size_text, p.image_url, o.term, o.price, o.regular_price, o.in_stock
         FROM products p
         JOIN price_observations o
           ON o.id = (SELECT o2.id FROM price_observations o2 WHERE o2.product_id = p.id ORDER BY o2.observed_at DESC, o2.id DESC LIMIT 1)
        WHERE p.store_id = ?1 AND o.source = 'collector' AND o.observed_at > ?2`
    )
    .bind(storeId, new Date(now.getTime() - REPEAT_DAYS * 86400000).toISOString())
    .all<Seen & { pid: string }>();
  return new Map(rows.results.map((r) => [r.pid, r]));
}

/** Nothing about the product or its price changed since it was last written. */
export const unchanged = (was: Seen | undefined, is: Seen) =>
  !!was && was.price === is.price && was.regular_price === is.regular_price && was.in_stock === is.in_stock && was.term === is.term &&
  was.name === is.name && was.size_text === is.size_text && (is.image_url === null || was.image_url === is.image_url);

export async function ingestResults(db: D1Database, body: ResultsBody) {
  const store = await db.prepare("SELECT * FROM stores WHERE id = ?1").bind(String(body?.store_id ?? "")).first<StoreRow>();
  if (!store) throw new CollectError(400, "unknown store_id");
  if (store.source !== "collector") throw new CollectError(400, `${store.name} isn't collected (source: ${store.source})`);
  if (!["ok", "blocked", "error", "skipped"].includes(body.status)) throw new CollectError(400, "status must be ok | blocked | error | skipped");
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length > MAX_ITEMS) throw new CollectError(400, `too many items (max ${MAX_ITEMS})`);
  const rawDeals = Array.isArray(body.deals) ? body.deals : [];
  const rawFlyers = Array.isArray(body.flyers) ? body.flyers.slice(0, 20) : [];
  if (rawDeals.length > MAX_DEALS) throw new CollectError(400, `too many deals (max ${MAX_DEALS})`);

  const now = new Date().toISOString();
  const runId = str(body.run_id, 64);
  let accepted = 0;
  const rejected: string[] = [];
  const prices: D1PreparedStatement[] = []; // product + price pairs, saved within the day's write budget
  const saving: { name: string; isNew: boolean }[] = []; // one per pair in `prices`
  const stmts: D1PreparedStatement[] = [];
  const rewriteBefore = new Date(Date.now() - PRODUCT_REWRITE_DAYS * 86400000).toISOString();
  const recent = rawItems.length ? await recentPrices(db, store.id) : new Map<string, Seen>();

  for (const [i, it] of rawItems.entries()) {
    const term = str(it?.term, 80);
    const pid = str(it?.store_product_id, 200);
    const name = str(it?.name, 300);
    const price = money(it?.price);
    if (!term || !pid || !name || price === null) {
      rejected.push(`item ${i}: needs term, store_product_id, name and a price`);
      continue;
    }
    // Whole dairy and bakery departments carry the odd meat item ("Ham & Cheese Croissant"): never kept.
    if (isNonVegProduct(name)) continue;
    const sizeText = str(it.size_text, 100);
    const size = parseSize(sizeText) ?? parseSize(name);
    const up = unitPrice(price, size);
    accepted++;
    const inStock = typeof it.in_stock === "boolean" ? (it.in_stock ? 1 : 0) : null;
    if (unchanged(recent.get(pid), { name, size_text: sizeText, image_url: imageUrl(it.image_url), term: normTerm(term), price, regular_price: money(it.regular_price), in_stock: inStock })) continue;
    saving.push({ name, isNew: recent.get(pid)?.name !== name });
    prices.push(
      db
        .prepare(
          `INSERT INTO products (store_id, store_product_id, name, brand, size_text, size_qty, size_unit, url, image_url, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10, ?9)
           ON CONFLICT(store_id, store_product_id) DO UPDATE SET
             name = excluded.name, brand = excluded.brand, size_text = excluded.size_text, size_qty = excluded.size_qty,
             size_unit = excluded.size_unit, url = excluded.url, image_url = COALESCE(excluded.image_url, products.image_url),
             updated_at = excluded.updated_at
           WHERE products.name IS NOT excluded.name OR products.size_text IS NOT excluded.size_text
              OR products.image_url IS NOT COALESCE(excluded.image_url, products.image_url)
              OR products.url IS NOT COALESCE(excluded.url, products.url) OR products.updated_at < ?11`
        )
        .bind(store.id, pid, name, str(it.brand, 100), sizeText, size?.qty ?? null, size?.unit ?? null, str(it.url, 500), now, imageUrl(it.image_url), rewriteBefore),
      db
        .prepare(
          `INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, in_stock, source, run_id, observed_at)
           VALUES ((SELECT id FROM products WHERE store_id = ?1 AND store_product_id = ?2), ?1, ?3, ?4, ?5, ?6, ?7, ?8, 'collector', ?9, ?10)`
        )
        .bind(
          store.id, pid, normTerm(term), price, money(it.regular_price), up?.unit_price ?? null, up?.unit_basis ?? null,
          inStock, runId, now
        )
    );
  }

  // Past the day's budget the rest is left out: the collector keeps it and sends it again on its next run.
  const deferred = (await batchWithin(db, prices, PRICE_WRITES, priceListChanged(db))) / 2;
  accepted -= deferred;

  const flyerPart = dealStatements(db, store.id, runId, rawFlyers, rawDeals, now);
  stmts.push(...flyerPart.stmts);
  if (flyerPart.accepted) stmts.push(priceListChanged(db));
  // New names wait for Claude (naming + meat check).
  const newNames = [...saving.slice(0, saving.length - deferred).filter((s) => s.isNew).map((s) => s.name), ...flyerPart.names];
  await batchWithin(db, [...new Set(newNames)].map((n) => queueName(db, n)), PRICE_WRITES);
  rejected.push(...flyerPart.rejected);

  // Store health: "ok" also needs at least one price, otherwise a silently broken adapter looks healthy.
  // For flyer stores: the collector says it read deals, but none of them were valid here. (A flyer with 0 items,
  // like an ad or a liquor catalog, is fine; the collector reports a sale flyer with no deals as an error itself.)
  const noPrices = rawItems.length > 0 && accepted + deferred === 0;
  const noDeals = rawFlyers.some((f) => Number(f?.items) > 0) && flyerPart.accepted === 0;
  const status = body.status === "ok" && (noPrices || noDeals) ? "error" : body.status;
  const error =
    status === "ok"
      ? null
      : str(body.error, 500) ?? (status === "error" && noDeals ? "no deals read from the flyers" : status === "error" && accepted === 0 ? "no valid prices in results" : null);
  stmts.push(
    db
      .prepare(
        `UPDATE stores SET last_run_at = ?2, last_status = ?3, last_error = ?4,
                last_ok_at = CASE WHEN ?3 = 'ok' THEN ?2 ELSE last_ok_at END
          WHERE id = ?1`
      )
      .bind(store.id, now, status, error)
  );
  if (runId) {
    stmts.push(
      db
        .prepare(
          `UPDATE collect_runs SET finished_at = ?2, summary = json_set(COALESCE(summary, '{}'), '$.' || ?3, json(?4)) WHERE id = ?1`
        )
        .bind(runId, now, store.id, JSON.stringify({ status, accepted, deals: flyerPart.accepted, rejected: rejected.length, ...(deferred ? { deferred } : {}) }))
    );
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return { store_id: store.id, status, accepted, deals: flyerPart.accepted, rejected, deferred };
}

// ---------------------------------------------------------------- watch list + stores

export async function updateWatch(db: D1Database, body: { add?: unknown; remove?: unknown }) {
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => (typeof x === "string" ? normTerm(x) : "")).filter((x) => x.length >= 2 && x.length <= 80);
  const add = list(body.add);
  const remove = list(body.remove);
  const count = (await db.prepare("SELECT COUNT(*) AS n FROM watch_terms").first<{ n: number }>())?.n ?? 0;
  if (count + add.length > MAX_TERMS) throw new CollectError(400, `watch list is limited to ${MAX_TERMS} terms`);
  const stmts = [
    ...add.map((t) => db.prepare("INSERT OR IGNORE INTO watch_terms (term) VALUES (?1)").bind(t)),
    ...remove.map((t) => db.prepare("DELETE FROM watch_terms WHERE term = ?1").bind(t)),
  ];
  if (stmts.length) await db.batch(stmts);
  return listWatch(db);
}

export async function listWatch(db: D1Database) {
  const terms = (await db.prepare("SELECT term FROM watch_terms ORDER BY term").all<{ term: string }>()).results.map((r) => r.term);
  return { terms };
}

export async function updateStore(db: D1Database, body: { id?: unknown; store_ref?: unknown; location_label?: unknown; enabled?: unknown }) {
  const id = str(body.id, 40);
  const store = id ? await db.prepare("SELECT id FROM stores WHERE id = ?1").bind(id).first() : null;
  if (!store) throw new CollectError(400, "unknown store id");
  await db
    .prepare(
      `UPDATE stores SET store_ref = COALESCE(?2, store_ref), location_label = COALESCE(?3, location_label),
              enabled = COALESCE(?4, enabled) WHERE id = ?1`
    )
    .bind(id, str(body.store_ref, 100), str(body.location_label, 200), typeof body.enabled === "boolean" ? (body.enabled ? 1 : 0) : null)
    .run();
  return db.prepare("SELECT * FROM stores WHERE id = ?1").bind(id).first<StoreRow>();
}

// ---------------------------------------------------------------- public read side

export async function storesStatus(db: D1Database) {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const rows = await db
    .prepare(
      `SELECT s.id, s.name, s.source, s.location_label, s.enabled, s.last_run_at, s.last_ok_at, s.last_status, s.last_error,
              (SELECT COUNT(*) FROM price_observations o WHERE o.store_id = s.id AND o.observed_at > ?1) AS prices_last_7_days,
              (SELECT COUNT(*) FROM deals d WHERE d.store_id = s.id AND d.valid_to >= ?2) AS current_deals
         FROM stores s ORDER BY s.name`
    )
    .bind(since, new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()))
    .all();
  return { stores: rows.results };
}

export async function latestPrices(db: D1Database, rawTerm: string | null, perStore = 5) {
  const term = normTerm(rawTerm ?? "");
  if (term.length < 2) throw new CollectError(400, "term is required");
  const since = new Date(Date.now() - PRICE_FRESH_DAYS * 86400000).toISOString();
  // Newest observation per product for this term, within the freshness window.
  const rows = await db
    .prepare(
      `SELECT o.store_id, s.name AS store_name, s.last_ok_at, p.name, p.brand, p.size_text, p.url,
              o.price, o.regular_price, o.unit_price, o.unit_basis, o.in_stock, o.source, o.observed_at
         FROM price_observations o
         JOIN products p ON p.id = o.product_id
         JOIN stores s ON s.id = o.store_id
        WHERE o.term = ?1 AND o.observed_at > ?2
          AND o.observed_at = (SELECT MAX(o2.observed_at) FROM price_observations o2 WHERE o2.product_id = o.product_id AND o2.term = ?1)
        ORDER BY o.store_id, COALESCE(o.unit_price, o.price)`
    )
    .bind(term, since)
    .all<Record<string, unknown> & { store_id: string; store_name: string; last_ok_at: string | null }>();
  const byStore = new Map<string, { store_id: string; name: string; last_ok_at: string | null; items: unknown[] }>();
  for (const r of rows.results) {
    const entry = byStore.get(r.store_id) ?? { store_id: r.store_id, name: r.store_name, last_ok_at: r.last_ok_at, items: [] };
    if (entry.items.length < perStore) {
      const { store_id: _a, store_name: _b, last_ok_at: _c, ...item } = r;
      entry.items.push({ ...item, in_stock: r.in_stock === null ? null : r.in_stock === 1 });
    }
    byStore.set(r.store_id, entry);
  }
  // Flyer deals running now that match the term (e.g. Patel Brothers' weekly sale).
  const deals = await dealsForTerm(db, term);
  if (deals.length) {
    const names = new Map(
      (await db.prepare("SELECT id, name, last_ok_at FROM stores").all<{ id: string; name: string; last_ok_at: string | null }>()).results.map((s) => [s.id, s])
    );
    for (const d of deals) {
      const s = names.get(d.store_id);
      const entry = byStore.get(d.store_id) ?? { store_id: d.store_id, name: s?.name ?? d.store_id, last_ok_at: s?.last_ok_at ?? null, items: [] };
      entry.items.push(apiDeal(d));
      byStore.set(d.store_id, entry);
    }
    const key = (i: any) => i.unit_price ?? i.price;
    for (const e of byStore.values()) e.items = (e.items as any[]).sort((a, b) => key(a) - key(b)).slice(0, perStore);
  }
  for (const e of byStore.values()) e.items = (e.items as { name?: string }[]).filter((i) => !isNonVegProduct(i.name ?? ""));
  return { term, stores: [...byStore.values()] };
}

/** Daily cron: drop price history older than HISTORY_DAYS. */
export async function purgePrices(db: D1Database) {
  const cutoff = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString();
  const [obs, runs, deals] = await db.batch([
    db.prepare("DELETE FROM price_observations WHERE observed_at < ?1").bind(cutoff),
    db.prepare("DELETE FROM collect_runs WHERE started_at < ?1").bind(cutoff),
    db.prepare("DELETE FROM deals WHERE observed_at < ?1").bind(cutoff),
    db.prepare("DELETE FROM flyers WHERE read_at < ?1").bind(cutoff),
  ]);
  return { observations_deleted: obs.meta?.changes ?? 0, runs_deleted: runs.meta?.changes ?? 0, deals_deleted: deals.meta?.changes ?? 0 };
}
