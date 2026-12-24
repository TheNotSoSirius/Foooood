// "Update Prices" (2026-12-20): fruits & vegetables prices from Jewel-Osco and Walmart, read in the owner's own
// browser on his always-on Mac by our Chrome extension (extension/), only when he taps the button in the app.
//   POST /v1/price-refresh           ← app: queue a refresh for jewel + walmart; a store already updated today is
//                                      skipped ("done_today"); failed tries are limited to REFRESHES_PER_DAY per store (wrong-store stops don't count)
//   GET  /v1/price-refresh           → app: each store's latest refresh (status, when, how many prices)
//   GET  /admin/browser/next         → extension: claim the oldest queued refresh, or { job: null }
//   POST /admin/browser/result       ← extension: one store's prices, or why it stopped (blocked / error)
// The extension stops a store at any robot check, CAPTCHA, sign-in page or wrong store, and never retries.

import { imageUrl, normTerm, PRODUCT_REWRITE_DAYS, recentPrices, unchanged } from "./collect";
import { batchWithin, PRICE_WRITES, resetTime, writesToday } from "./writes";
import { queueName } from "./items";
import { priceListChanged } from "./pricelist";
import { isNonVegProduct } from "./diet";
import { parseSize, Size, unitPrice } from "./units";

export const BROWSER_STORES = ["jewel", "walmart"] as const;
export type BrowserStore = (typeof BROWSER_STORES)[number];
export const REFRESHES_PER_DAY = 2;
// A stop because the browser is set to another store ("Walmart is set to store 5402, not Bloomingdale (1553)")
// doesn't use up a try: it reads one page and stops, and the owner fixes the store and taps again (2026-12-22).
const COUNTS_AS_TRY = "status != 'expired' AND NOT (status = 'error' AND COALESCE(error, '') LIKE '%is set to store %')";
const MAX_ITEMS = 4000; // fruits & vegetables plus whole dairy and bakery aisles (2026-12-22)
const QUEUED_EXPIRES_MIN = 30; // Mac asleep or Chrome closed: the request lapses instead of firing hours later
const RUNNING_TIMEOUT_MIN = 30; // since the last sign of life: each finished section restarts it (whole stores take a while)

/** The term each section's prices are filed under (the collector's terms, see sectionOf in shop.ts). */
const CATEGORY_TERMS: Record<string, string> = {
  vegetables: "fresh vegetables", fruits: "fresh fruits", dairy: "dairy & eggs", bakery: "bakery", icecream: "ice cream",
  frozen: "frozen", breakfast: "breakfast", deli: "deli", snacks: "snacks & candy", drinks: "drinks", pantry: "pantry",
};

const MIN_WRITES_TO_START = 5_000;

export class BrowserError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Today's date in Chicago, as YYYY-MM-DD, and the UTC instant that day started. */
function chicagoDayStart(now: Date): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);
  // Find the UTC time of local midnight: try the two possible offsets (CST -6, CDT -5).
  for (const off of [6, 5]) {
    const t = new Date(`${day}T${String(off).padStart(2, "0")}:00:00Z`);
    if (new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(t.getTime() - 1)) !== day) return t.toISOString();
  }
  return new Date(`${day}T06:00:00Z`).toISOString();
}

/** Queued requests nobody picked up, and runs that never reported back, are closed out. */
async function expireStale(db: D1Database, now: Date) {
  const q = new Date(now.getTime() - QUEUED_EXPIRES_MIN * 60000).toISOString();
  const r = new Date(now.getTime() - RUNNING_TIMEOUT_MIN * 60000).toISOString();
  await db.batch([
    db
      .prepare("UPDATE price_refreshes SET status = 'expired', finished_at = ?2, error = 'the Mac did not pick this up (asleep, or Chrome closed?)' WHERE status = 'queued' AND requested_at < ?1 AND NOT EXISTS (SELECT 1 FROM price_refreshes r WHERE r.status = 'running' OR (r.finished_at > ?3 AND r.status != 'expired'))")
      // Not while the Mac is busy with the other store, or has just finished it (whole stores take a while).
      .bind(q, now.toISOString(), new Date(now.getTime() - 10 * 60000).toISOString()),
    db
      .prepare("UPDATE price_refreshes SET status = 'error', finished_at = ?2, error = 'timed out' WHERE status = 'running' AND started_at < ?1")
      .bind(r, now.toISOString()),
  ]);
}

// ---------------------------------------------------------------- app side

export async function requestRefresh(db: D1Database, body: { stores?: unknown }, now = new Date()) {
  await expireStale(db, now);
  const wanted = Array.isArray(body?.stores) ? body.stores.filter((s): s is BrowserStore => BROWSER_STORES.includes(s as BrowserStore)) : [...BROWSER_STORES];
  if (!wanted.length) throw new BrowserError(400, "stores must include jewel and/or walmart");
  // Don't open a store's pages when there's no room left today to save what they say.
  if ((await writesToday(db)) > PRICE_WRITES - MIN_WRITES_TO_START) {
    throw new BrowserError(429, `Today's room for new prices is used up. Update Prices works again after ${resetTime(now)}.`);
  }
  const dayStart = chicagoDayStart(now);
  const results: { store_id: string; status: string; id?: string; message?: string }[] = [];
  for (const store of wanted) {
    const open = await db
      .prepare("SELECT id, status FROM price_refreshes WHERE store_id = ?1 AND status IN ('queued', 'running') ORDER BY requested_at DESC LIMIT 1")
      .bind(store)
      .first<{ id: string; status: string }>();
    if (open) {
      results.push({ store_id: store, status: open.status, id: open.id });
      continue;
    }
    // Already updated today: don't read the store again (prices don't change during the day). A failed or
    // blocked run doesn't count as updated, so it can be tried again within the daily limit.
    const doneToday = await db
      .prepare("SELECT finished_at FROM price_refreshes WHERE store_id = ?1 AND status = 'ok' AND requested_at >= ?2 ORDER BY finished_at DESC LIMIT 1")
      .bind(store, dayStart)
      .first<{ finished_at: string }>();
    if (doneToday) {
      results.push({ store_id: store, status: "done_today", message: "already updated today" });
      continue;
    }
    const n =
      (await db
        .prepare(`SELECT COUNT(*) AS n FROM price_refreshes WHERE store_id = ?1 AND requested_at >= ?2 AND ${COUNTS_AS_TRY}`)
        .bind(store, dayStart)
        .first<{ n: number }>())?.n ?? 0;
    if (n >= REFRESHES_PER_DAY) {
      results.push({ store_id: store, status: "limit", message: `already updated ${REFRESHES_PER_DAY} times today` });
      continue;
    }
    const id = crypto.randomUUID();
    await db
      .prepare("INSERT INTO price_refreshes (id, store_id, requested_at, status) VALUES (?1, ?2, ?3, 'queued')")
      .bind(id, store, now.toISOString())
      .run();
    results.push({ store_id: store, status: "queued", id });
  }
  return { refreshes: results, ...(await refreshStatus(db, now, false)) };
}

export async function refreshStatus(db: D1Database, now = new Date(), expire = true) {
  if (expire) await expireStale(db, now);
  const dayStart = chicagoDayStart(now);
  const stores = [];
  for (const store of BROWSER_STORES) {
    const latest = await db
      .prepare("SELECT id, status, requested_at, started_at, finished_at, accepted, pages, error FROM price_refreshes WHERE store_id = ?1 ORDER BY requested_at DESC LIMIT 1")
      .bind(store)
      .first<Record<string, unknown>>();
    const lastOk = await db
      .prepare("SELECT finished_at, accepted FROM price_refreshes WHERE store_id = ?1 AND status = 'ok' ORDER BY finished_at DESC LIMIT 1")
      .bind(store)
      .first<{ finished_at: string; accepted: number }>();
    const used =
      (await db
        .prepare(`SELECT COUNT(*) AS n FROM price_refreshes WHERE store_id = ?1 AND requested_at >= ?2 AND ${COUNTS_AS_TRY}`)
        .bind(store, dayStart)
        .first<{ n: number }>())?.n ?? 0;
    stores.push({
      store_id: store,
      latest,
      last_ok_at: lastOk?.finished_at ?? null,
      last_ok_prices: lastOk?.accepted ?? null,
      left_today: Math.max(0, REFRESHES_PER_DAY - used),
      updated_today: !!lastOk && lastOk.finished_at >= dayStart,
    });
  }
  return { stores };
}

// ---------------------------------------------------------------- extension side

export async function nextJob(db: D1Database, now = new Date()) {
  await expireStale(db, now);
  const job = await db
    .prepare("SELECT id, store_id, requested_at FROM price_refreshes WHERE status = 'queued' ORDER BY requested_at LIMIT 1")
    .first<{ id: string; store_id: string; requested_at: string }>();
  if (!job) return { job: null };
  await db.prepare("UPDATE price_refreshes SET status = 'running', started_at = ?2 WHERE id = ?1 AND status = 'queued'").bind(job.id, now.toISOString()).run();
  return { job };
}

export interface BrowserItem {
  store_product_id: string;
  name: string;
  price: number;
  regular_price?: number | null;
  /** As the site shows it: "$1.00 / Lb", "$1.54/lb", "15.6 ¢/oz", "($1.33 / Count)". */
  unit_price_text?: string | null;
  size_text?: string | null;
  category?: string | null; // a key of CATEGORY_TERMS
  in_stock?: boolean | null;
  url?: string | null;
  /** The product's photo on the store's site (https). */
  image_url?: string | null;
}

export interface BrowserResult {
  id: string;
  /** partial: one finished section; its prices are saved and the read goes on. */
  status: "ok" | "blocked" | "error" | "partial";
  error?: string | null;
  pages?: number;
  items?: BrowserItem[];
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1000 ? Math.round(v * 100) / 100 : null);

/** "$1.00 / Lb" → 1.00 per lb; "15.6 ¢/oz" → 0.156 per oz; "($1.33 / Count)" → 1.33 per each. */
export function parseUnitPrice(text: string | null | undefined): { per: number; unit: string } | null {
  if (!text) return null;
  const m = /(\$\s*([\d,]+(?:\.\d+)?)|([\d.]+)\s*¢)\s*\/\s*([a-z. ]+)/i.exec(text);
  if (!m) return null;
  const per = m[2] ? Number(m[2].replace(/,/g, "")) : Number(m[3]) / 100;
  if (!(per > 0)) return null;
  return { per, unit: m[4].trim().toLowerCase().replace(/\.$/, "") };
}

/**
 * The package size to price by. A weight or volume in the name wins ("Yellow Onion - 3 Lb"). Otherwise a weight or
 * volume unit price gives the size from the price ($1.08 at $1.54/lb → 0.70 lb), so loose produce compares per kg
 * with bagged. Otherwise a count in the name, else the unit price's count, else none.
 */
export function sizeFor(name: string, sizeText: string | null, price: number, unitText: string | null): { size: Size | null; text: string | null } {
  const named = parseSize(sizeText) ?? parseSize(name);
  if (named && named.unit !== "each") return { size: named, text: sizeText };
  const up = parseUnitPrice(unitText);
  if (up) {
    const one = parseSize(`1 ${up.unit}`);
    if (one && one.unit !== "each") {
      const qty = price / up.per; // in the unit price's unit
      const rounded = Math.round(qty * 100) / 100;
      return { size: { qty: qty * one.qty, unit: one.unit }, text: `${rounded} ${up.unit}` };
    }
  }
  if (named) return { size: named, text: sizeText };
  if (up) {
    const one = parseSize(`1 ${up.unit}`) ?? (/(count|each|ea|ct)/.test(up.unit) ? { qty: 1, unit: "each" as const } : null);
    if (one) {
      const qty = Math.max(1, Math.round(price / up.per));
      return { size: { qty, unit: "each" }, text: `${qty} ct` };
    }
  }
  return { size: null, text: sizeText };
}

export async function saveResult(db: D1Database, body: BrowserResult, now = new Date()) {
  const id = str(body?.id, 64);
  const job = id ? await db.prepare("SELECT id, store_id, status, accepted FROM price_refreshes WHERE id = ?1").bind(id).first<{ id: string; store_id: string; status: string; accepted: number | null }>() : null;
  if (!job) throw new BrowserError(400, "unknown refresh id");
  if (job.status !== "running") throw new BrowserError(409, `refresh is ${job.status}, not running`);
  if (!["ok", "blocked", "error", "partial"].includes(body.status)) throw new BrowserError(400, "status must be ok | blocked | error | partial");
  const raw = Array.isArray(body.items) ? body.items : [];
  if (raw.length > MAX_ITEMS) throw new BrowserError(400, `too many items (max ${MAX_ITEMS})`);

  const at = now.toISOString();
  const stmts: D1PreparedStatement[] = []; // product + price pairs
  const saving: { name: string; isNew: boolean }[] = []; // one per pair in `stmts`
  const rewriteBefore = new Date(now.getTime() - PRODUCT_REWRITE_DAYS * 86400000).toISOString();
  const seen = new Set<string>();
  const recent = raw.length ? await recentPrices(db, job.store_id, now) : new Map();
  const before = job.accepted ?? 0; // saved by this read's earlier sections
  let accepted = 0;
  let skipped = 0;
  for (const it of raw) {
    const pid = str(it?.store_product_id, 100);
    const name = str(it?.name, 300);
    const price = money(it?.price);
    if (!pid || !name || price === null || seen.has(pid) || isNonVegProduct(name)) {
      skipped++;
      continue;
    }
    seen.add(pid);
    let regular = money(it.regular_price);
    if (regular !== null && regular <= price) regular = null;
    const { size, text } = sizeFor(name, str(it.size_text, 100), price, str(it.unit_price_text, 60));
    const up = unitPrice(price, size);
    const term = normTerm(CATEGORY_TERMS[it.category ?? ""] ?? "fresh vegetables");
    accepted++;
    const inStock = typeof it.in_stock === "boolean" ? (it.in_stock ? 1 : 0) : null;
    if (unchanged(recent.get(pid), { name, size_text: text, image_url: imageUrl(it.image_url), term, price, regular_price: regular, in_stock: inStock })) continue;
    saving.push({ name, isNew: recent.get(pid)?.name !== name });
    stmts.push(
      db
        .prepare(
          `INSERT INTO products (store_id, store_product_id, name, brand, size_text, size_qty, size_unit, url, image_url, updated_at)
           VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?9, ?8)
           ON CONFLICT(store_id, store_product_id) DO UPDATE SET
             name = excluded.name, size_text = excluded.size_text, size_qty = excluded.size_qty,
             size_unit = excluded.size_unit, url = COALESCE(excluded.url, products.url),
             image_url = COALESCE(excluded.image_url, products.image_url), updated_at = excluded.updated_at
           WHERE products.name IS NOT excluded.name OR products.size_text IS NOT excluded.size_text
              OR products.image_url IS NOT COALESCE(excluded.image_url, products.image_url)
              OR products.url IS NOT COALESCE(excluded.url, products.url) OR products.updated_at < ?10`
        )
        .bind(job.store_id, pid, name, text, size?.qty ?? null, size?.unit ?? null, str(it.url, 500), at, imageUrl(it.image_url), rewriteBefore),
      db
        .prepare(
          `INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, in_stock, source, run_id, observed_at)
           VALUES ((SELECT id FROM products WHERE store_id = ?1 AND store_product_id = ?2), ?1, ?3, ?4, ?5, ?6, ?7, ?8, 'collector', ?9, ?10)`
        )
        .bind(
          job.store_id, pid, term, price, regular, up?.unit_price ?? null, up?.unit_basis ?? null,
          inStock, `refresh:${job.id}`, at
        )
    );
  }
  const usable = accepted > 0;
  // The section a run stopped in isn't saved (finished sections already were, as "partial").
  const saves = body.status === "partial" || body.status === "ok";
  const deferred = saves ? (await batchWithin(db, stmts, PRICE_WRITES, priceListChanged(db))) / 2 : 0;
  if (saves) {
    const names = saving.slice(0, saving.length - deferred).filter((s) => s.isNew).map((s) => s.name);
    await batchWithin(db, [...new Set(names)].map((n) => queueName(db, n)), PRICE_WRITES);
  }
  accepted -= deferred;
  if (deferred) {
    // The day's budget for saving prices is used up: end the read here (the extension's next section is refused, so it
    // stops opening pages) and keep what fitted. The same departments come round again on the next tap.
    const error = `saved as many prices as fit today; tap again after ${resetTime(now)}`;
    await db
      .prepare("UPDATE price_refreshes SET status = 'error', finished_at = ?2, accepted = ?3, pages = ?4, error = ?5 WHERE id = ?1")
      .bind(job.id, at, before + accepted, Number.isInteger(body.pages) ? body.pages : null, error)
      .run();
    return { id: job.id, store_id: job.store_id, status: "error", accepted: before + accepted, skipped, error };
  }
  if (body.status === "partial") {
    // A whole section is in: stay running, and restart the timeout.
    await db
      .prepare("UPDATE price_refreshes SET accepted = ?2, pages = ?3, started_at = ?4 WHERE id = ?1 AND status = 'running'")
        .bind(job.id, before + accepted, Number.isInteger(body.pages) ? body.pages : null, at)
      .run();
    return { id: job.id, store_id: job.store_id, status: "partial", accepted: before + accepted, skipped, error: null };
  }
  // "ok" with nothing usable means the page changed under us: record it as an error, keep the old prices.
  const status = body.status === "ok" && !usable && before === 0 ? "error" : body.status;
  const error = status === "ok" ? null : str(body.error, 500) ?? (status === "error" ? "no prices found on the pages" : null);
  await db
    .prepare("UPDATE price_refreshes SET status = ?2, finished_at = ?3, accepted = ?4, pages = ?5, error = ?6 WHERE id = ?1")
      .bind(job.id, status, at, status === "ok" ? before + accepted : before, Number.isInteger(body.pages) ? body.pages : null, error)
    .run();
  return { id: job.id, store_id: job.store_id, status, accepted: status === "ok" ? before + accepted : before, skipped, error };
}
