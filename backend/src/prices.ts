// Saving store prices with few database writes (2026-12-23). A product's row carries its current price:
//   - nothing changed: nothing written, except once every RESEEN_DAYS to say the price still stands
//   - something changed: the product's row, plus one price_history row when the price itself moved
// Used by the collector (collect.ts), Update Prices (browser.ts) and receipts (receipt.ts).

/**
 * An unchanged price is written again only when it's this old. Prices show for 30 days, so a store that can't be read
 * for up to two weeks keeps all its prices (Jewel and Walmart are only read when the owner taps Update Prices).
 */
export const RESEEN_DAYS = 15;

export interface PriceIn {
  pid: string; // the store's own product id
  name: string;
  brand?: string | null;
  size_text: string | null;
  size: { qty: number; unit: string } | null;
  url: string | null;
  image_url: string | null;
  term: string;
  price: number;
  regular_price: number | null;
  unit: { unit_price: number; unit_basis: string } | null;
  in_stock: number | null;
  source: "collector" | "receipt";
  /** When the price was seen (a receipt's own day). */
  at: string;
}

export interface Current {
  id: number;
  name: string;
  size_text: string | null;
  size_qty: number | null;
  image_url: string | null;
  term: string | null;
  price: number | null;
  regular_price: number | null;
  in_stock: number | null;
  price_at: string | null;
}

/** What's saved now for just these products of a store. */
export async function currentPrices(db: D1Database, storeId: string, pids: string[]): Promise<Map<string, Current>> {
  if (!pids.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT store_product_id AS pid, id, name, size_text, size_qty, image_url, term, price, regular_price, in_stock, price_at
         FROM products WHERE store_id = ?1 AND store_product_id IN (SELECT value FROM json_each(?2))`
    )
    .bind(storeId, JSON.stringify([...new Set(pids)]))
    .all<Current & { pid: string }>();
  return new Map(rows.results.map((r) => [r.pid, r]));
}

const samePrice = (was: Current, is: PriceIn) => was.price === is.price && was.regular_price === is.regular_price;

/** The same text can be read as another size after a fix in units.ts: then the row is corrected (once). */
const sameSize = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) <= Math.abs(b) * 0.001);

const unchanged = (was: Current, is: PriceIn) =>
  samePrice(was, is) && was.in_stock === is.in_stock && was.term === is.term && was.name === is.name && was.size_text === is.size_text &&
  sameSize(was.size_qty, is.size?.qty ?? null) &&
  (is.image_url === null || was.image_url === is.image_url) &&
  (was.price_at ?? "") > new Date(Date.parse(is.at) - RESEEN_DAYS * 86400000).toISOString();

/** The statements that save one price (none when nothing changed). They belong together: see batchWithin. */
export function savePrice(db: D1Database, storeId: string, was: Current | undefined, is: PriceIn, now = new Date().toISOString()): D1PreparedStatement[] {
  if (was && unchanged(was, is)) return [];
  const values = [
    is.name, is.brand ?? null, is.size_text, is.size?.qty ?? null, is.size?.unit ?? null, is.url, is.image_url, now,
    is.term, is.price, is.regular_price, is.unit?.unit_price ?? null, is.unit?.unit_basis ?? null, is.in_stock, is.source, is.at,
  ];
  const product = was
    ? // Known: a plain update of one row. An older receipt never replaces a newer price.
      db
        .prepare(
          `UPDATE products SET name = ?1, brand = COALESCE(?2, brand), size_text = ?3, size_qty = ?4, size_unit = ?5, url = COALESCE(?6, url),
                  image_url = COALESCE(?7, image_url), updated_at = ?8, term = ?9, price = ?10, regular_price = ?11, unit_price = ?12,
                  unit_basis = ?13, in_stock = ?14, source = ?15, price_at = ?16
            WHERE id = ?17 AND COALESCE(price_at, '') <= ?16`
        )
        .bind(...values, was.id)
    : db
        .prepare(
          `INSERT INTO products (name, brand, size_text, size_qty, size_unit, url, image_url, updated_at, term, price, regular_price,
                                 unit_price, unit_basis, in_stock, source, price_at, store_id, store_product_id)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
           ON CONFLICT(store_id, store_product_id) DO UPDATE SET
             name = excluded.name, size_text = excluded.size_text, size_qty = excluded.size_qty, size_unit = excluded.size_unit,
             updated_at = excluded.updated_at, term = excluded.term, price = excluded.price, regular_price = excluded.regular_price,
             unit_price = excluded.unit_price, unit_basis = excluded.unit_basis, in_stock = excluded.in_stock,
             source = excluded.source, price_at = excluded.price_at`
        )
        .bind(...values, storeId, is.pid);
  if (was && samePrice(was, is)) return [product];
  return [
    product,
    db
      .prepare(
        `INSERT OR REPLACE INTO price_history (product_id, observed_at, price, regular_price, source)
         VALUES (COALESCE(?1, (SELECT id FROM products WHERE store_id = ?2 AND store_product_id = ?3)), ?4, ?5, ?6, ?7)`
      )
      .bind(was?.id ?? null, storeId, is.pid, is.at, is.price, is.regular_price, is.source),
  ];
}
