// Phase 4 / Round 3 (was Phase 3 / S3): receipt photos.
//   POST /v1/receipt { images: [{ media_type, data }] } → { store, store_name, date, items, total, saved }
// The app sends a receipt photo (a long receipt as a few slices, top to bottom). Claude reads it once with a forced
// tool call. What the owner paid at a known store is kept as a price (source 'receipt'), so Costco and Patel's
// everyday prices reach Where to Buy. The app puts the food items in At Home, dated the receipt day.

import { callTool, FlyerError } from "./flyer";
import { addQuota, quotaToday } from "./quota";
import { queueName } from "./items";
import { priceListChanged } from "./pricelist";
import { cleanKey } from "./shop";
import { parseSize, unitPrice } from "./units";

const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 2_000_000; // base64 per image (~1.5 MB)
const MEDIA = ["image/jpeg", "image/png", "image/webp"];
const DEFAULT_RECEIPT_CAP = 10; // Claude calls per day
const STORES = ["aldi", "patel", "jewel", "walmart", "costco", "woodmans", "other"] as const;

export interface ReceiptItem {
  name: string;
  key: string;
  size_text: string | null;
  quantity: number;
  price: number; // total paid for this line, after discounts
  food: boolean;
}

const TOOL = {
  name: "save_receipt",
  description: "Save what a grocery receipt says was bought.",
  input_schema: {
    type: "object",
    properties: {
      store: { type: "string", enum: [...STORES], description: "aldi, patel (Patel Brothers), jewel (Jewel-Osco), walmart, costco, woodmans (Woodman's Markets / Woodman's Food Market), or other." },
      store_name: { type: "string", description: "The store's name as printed." },
      date: { type: ["string", "null"], description: "Purchase date as YYYY-MM-DD, or null if not printed." },
      total: { type: ["number", "null"], description: "The receipt total paid, or null." },
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "A readable product name: expand receipt abbreviations ('KS ORG SPNCH' → 'Kirkland Organic Spinach')." },
            key: { type: "string", description: "What a shopping list would call it: lowercase, singular, generic, 1-3 words ('spinach', 'basmati rice', 'paneer', 'toor dal')." },
            size_text: { type: ["string", "null"], description: "Package size if printed or obvious ('2 lb', '1 gal'), else null." },
            quantity: { type: "number", description: "How many were bought (1 if not shown). For weighed produce, 1." },
            price: { type: "number", description: "Total paid for this line in dollars, after any discount or coupon lines that apply to it." },
            food: { type: "boolean", description: "true for food and drink; false for anything else (bags, household, deposits, tax)." },
          },
          required: ["name", "key", "size_text", "quantity", "price", "food"],
        },
      },
    },
    required: ["store", "store_name", "date", "total", "items"],
  },
};

const SYSTEM = `You read grocery receipts for a home cook in the Chicago suburbs (Indian vegetarian, eggs OK).
The photo may come as several slices of one long receipt, top to bottom; slices overlap a little, so a line repeated
at the edge of two slices is ONE line. List every purchased line once. Apply discount, coupon and "instant savings"
lines to the item they belong to; leave out tax, totals, payment, bag fees and deposits as items. If a line is
unreadable, skip it rather than guess. Always answer by calling save_receipt.`;

const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 2000 ? Math.round(v * 100) / 100 : null);
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export async function readReceipt(
  db: D1Database,
  body: { images?: unknown },
  cfg: { key: string; model?: string; dailyCap?: string | number }
) {
  const images = Array.isArray(body.images) ? (body.images as { media_type?: unknown; data?: unknown }[]) : [];
  if (images.length < 1 || images.length > MAX_IMAGES) throw new FlyerError(400, `images must be 1-${MAX_IMAGES} entries`);
  const content: unknown[] = [];
  for (const [i, img] of images.entries()) {
    const media = typeof img?.media_type === "string" ? img.media_type : "";
    const data = typeof img?.data === "string" ? img.data : "";
    if (!MEDIA.includes(media)) throw new FlyerError(400, `image ${i + 1}: media_type must be jpeg, png or webp`);
    if (!data || data.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 200))) {
      throw new FlyerError(400, `image ${i + 1}: data must be base64, at most ${MAX_IMAGE_CHARS} characters`);
    }
    content.push({ type: "image", source: { type: "base64", media_type: media, data } });
  }
  content.push({ type: "text", text: images.length > 1 ? `One receipt in ${images.length} slices, top to bottom.` : "One receipt." });

  const cap = Number(cfg.dailyCap ?? DEFAULT_RECEIPT_CAP);
  if (!cfg.key) throw new FlyerError(503, "Receipt reading isn't set up (no Claude key).");
  if ((await quotaToday(db)).receipt >= (Number.isFinite(cap) ? cap : DEFAULT_RECEIPT_CAP)) {
    throw new FlyerError(429, "Today's receipt readings are used up; try again tomorrow.");
  }
  await addQuota(db, "receipt");
  const input = await callTool(cfg, SYSTEM, TOOL, content);

  const store = (STORES as readonly string[]).includes(input.store as string) ? (input.store as (typeof STORES)[number]) : "other";
  const dateRaw = text(input.date, 10);
  const date = dateRaw && /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) && !Number.isNaN(Date.parse(dateRaw)) ? dateRaw : null;
  const items: ReceiptItem[] = [];
  for (const raw of Array.isArray(input.items) ? (input.items as Record<string, unknown>[]).slice(0, 150) : []) {
    const name = text(raw?.name, 120);
    const key = cleanKey(raw?.key);
    const price = money(raw?.price);
    if (!name || !key || price === null) continue;
    const quantity = typeof raw.quantity === "number" && raw.quantity >= 1 && raw.quantity <= 50 ? Math.round(raw.quantity) : 1;
    items.push({ name, key, size_text: text(raw.size_text, 40), quantity, price, food: raw.food !== false });
  }

  // Keep what was paid as a price at our known stores (food only, per item when several were bought).
  let saved = 0;
  if (store !== "other") {
    // Observed at noon of the receipt day (or now), so the newest receipt wins over an older one.
    const observed = date && Date.parse(date) <= Date.now() ? `${date}T12:00:00.000Z` : new Date().toISOString();
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
    for (const it of items.filter((i) => i.food)) {
      const each = Math.round((it.price / it.quantity) * 100) / 100;
      if (each <= 0) continue;
      const size = parseSize(it.size_text) ?? parseSize(it.name);
      const up = unitPrice(each, size);
      const pid = `receipt:${norm(it.name)}|${norm(it.size_text ?? "")}`.slice(0, 200);
      stmts.push(
        db
          .prepare(
            `INSERT INTO products (store_id, store_product_id, name, brand, size_text, size_qty, size_unit, url, updated_at)
             VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, NULL, ?7)
             ON CONFLICT(store_id, store_product_id) DO UPDATE SET updated_at = excluded.updated_at`
          )
          .bind(store, pid, it.name, it.size_text, size?.qty ?? null, size?.unit ?? null, now),
        db
          .prepare(
            `INSERT INTO price_observations (product_id, store_id, term, price, regular_price, unit_price, unit_basis, in_stock, source, run_id, observed_at)
             VALUES ((SELECT id FROM products WHERE store_id = ?1 AND store_product_id = ?2), ?1, ?3, ?4, NULL, ?5, ?6, 1, 'receipt', NULL, ?7)`
          )
          .bind(store, pid, it.key, each, up?.unit_price ?? null, up?.unit_basis ?? null, observed)
      );
      saved++;
    }
    const names = [...new Set(items.filter((i) => i.food).map((i) => i.name))];
    for (let i = 0; i < stmts.length; i += 100) await db.batch([...stmts.slice(i, i + 100), priceListChanged(db)]);
    if (saved) await db.batch(names.map((n) => queueName(db, n)));
  }

  return { store, store_name: text(input.store_name, 80) ?? store, date, total: money(input.total), items, saved };
}
