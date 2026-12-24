// Phase 2 (P3): sale flyers read by Claude (Patel Brothers only publishes flyer images).
//   POST /admin/collect/flyer/read  ← one piece of a flyer image (base64 JPEG/PNG) → the sale items Claude reads
//                                     (stores nothing; the collector merges the pieces and sends them as deals)
//   deals arrive with POST /admin/collect/results ({ deals, flyers }) and are stored in `deals` / `flyers`
//   POST /admin/collect/flyer/tiles ← up to 10 item tiles of a Flipp weekly ad (Jewel-Osco): name, listed price and
//                                     the tile image URL on Flipp's image server → the deal terms Claude reads
//   GET  /v1/deals?store=patel       → current deals
// The Claude key stays in the Worker. Never log the request: it carries the key in a header.

import { ClaudeUsage, recordClaude } from "./usage";
import { ClaudeError, DEFAULT_MODEL } from "./claude";
import { addQuota, quotaToday } from "./quota";
import { parseSize, unitPrice } from "./units";
import { matchesQuery } from "./match";
import { isNonVegProduct } from "./diet";

const API = "https://api.anthropic.com/v1/messages";
// Flyer reads have their own daily allowance, so recipe reading can never starve the weekly flyers (or the reverse).
// A week: Patel ~6 pieces + Jewel ~30 tile batches (a dry run reads them again).
const DEFAULT_DAILY_CAP = 100;
const MAX_IMAGE_BYTES = 4_500_000; // base64 length; Claude's limit is 5 MB per image
const MAX_PDF_BYTES = 12_000_000; // base64 length of one PDF page (Woodman's print-quality pages pass 5 MB); Claude takes 32 MB
const MAX_ITEMS_PER_PIECE = 80;

export const PER = ["lb", "kg", "each", "bunch", "pack"] as const;
export type Per = (typeof PER)[number];
const CATEGORIES = ["produce", "grocery", "other"] as const;

export interface FlyerItem {
  name: string;
  variants: string | null;
  size_text: string | null;
  price: number;
  quantity: number;
  per: Per;
  was_price: number | null;
  category: (typeof CATEGORIES)[number];
  /** Conditions printed with the deal: "with Jewel-Osco for U", "when you buy 4", "limit 2". */
  note?: string | null;
}

export interface FlyerPiece {
  is_price_flyer: boolean;
  valid_from: string | null;
  valid_to: string | null;
  items: FlyerItem[];
}

export class FlyerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const TOOL = {
  name: "save_flyer_items",
  description: "Save the sale items printed on this piece of a grocery store's weekly flyer.",
  input_schema: {
    type: "object",
    properties: {
      is_price_flyer: {
        type: "boolean",
        description: "True if this image shows products with prices. False for ads, sign-up banners, store announcements.",
      },
      valid_from: { type: ["string", "null"], description: "First day of the sale as YYYY-MM-DD if printed in this image (e.g. '12/10 - 12/15/26' → 2026-12-10). Else null." },
      valid_to: { type: ["string", "null"], description: "Last day of the sale as YYYY-MM-DD if printed in this image. Else null." },
      items: {
        type: "array",
        description: "Every product whose name AND price are both fully visible. Skip a product card that is cut off at the top or bottom edge of the image (the next piece shows it whole). Never invent.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Product name as printed, including the brand, without the size: 'Swad Sona Masoori Rice', 'Loose Red Onion', 'Cilantro'." },
            variants: { type: ["string", "null"], description: "Flavors/varieties the same deal covers, comma-separated, as printed: 'Methi, Double Methi, Masala'. Else null." },
            size_text: { type: ["string", "null"], description: "Package size if printed: '20 lb', '200 g', '1 kg'. null for loose produce sold per lb or each." },
            price: { type: "number", description: "The sale price in dollars for `quantity` units: '59¢' → 0.59; '$1 for 4 lb' → 1; '3/$1' → 1; '2 for $3' → 3; '$15.99' → 15.99. Use the NOW price, never the WAS price." },
            quantity: { type: "number", description: "How many units that price buys: '3/$1' → 3; '2 for $3' → 2; '$1 for 4 lb' → 4; otherwise 1." },
            per: { type: "string", enum: [...PER], description: "The unit: lb or kg for produce priced by weight ('PER LB', 'FOR 4 LB'); each ('PER EACH'); bunch ('PER 3 BUNCH'); pack for a packaged product (bag, box, jar), even when sold 2 for $X." },
            was_price: { type: ["number", "null"], description: "Regular price for the same quantity if printed ('WAS $17.99' → 17.99). Else null." },
            category: { type: "string", enum: [...CATEGORIES], description: "produce = fresh fruit, vegetables, herbs; grocery = packaged food, dairy, frozen, rice, flour, snacks, non-alcoholic drinks; other = anything else (meat, fish, alcohol, household, personal care, flowers, pet items)." },
            note: { type: ["string", "null"], description: "Conditions printed with the deal: 'limit 2', 'with digital coupon', 'when you buy 4'. Else null." },
          },
          required: ["name", "variants", "size_text", "price", "quantity", "per", "was_price", "category"],
        },
      },
    },
    required: ["is_price_flyer", "valid_from", "valid_to", "items"],
  },
};

const SYSTEM = `You read a grocery store's weekly sale flyer (an Indian grocery's, or a large supermarket's) for a home cook in the US who compares prices.
You get one piece of a tall flyer image, or one whole page of a PDF flyer. In a piece, product cards at the top or bottom edge may be cut off: only report a product when its name and its price are both fully visible; another piece shows the rest.
Read prices exactly as printed. Large prices are often printed with small raised cents ('$1²⁹' is $1.29, '99¢' is $0.99).
Multi-buy deals keep their quantity: '3/$1' is price 1 for quantity 3; '2 FOR $3' is price 3 for quantity 2; '$1 FOR 4LB' is price 1 for quantity 4 per lb.
Ignore store hours, disclaimers, sign-up forms and decoration. Never guess a product or price you cannot read.
Always answer by calling save_flyer_items.`;

const capOf = (dailyCap: string | number | undefined) => {
  const n = Number(dailyCap ?? DEFAULT_DAILY_CAP);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
};

export interface FlyerReadBody {
  store_id?: unknown;
  media_type?: unknown;
  data?: unknown;
}

/** Read one piece of a flyer image with Claude. Counts against FLYER_DAILY_CAP (separate from recipes). */
export async function readFlyerPiece(
  db: D1Database,
  body: FlyerReadBody,
  cfg: { key: string; model?: string; dailyCap?: string | number }
): Promise<FlyerPiece> {
  // A piece of a flyer image (Patel Brothers), or one page of a PDF flyer (Woodman's).
  const mediaType =
    body.media_type === "image/png" || body.media_type === "image/jpeg" || body.media_type === "application/pdf" ? body.media_type : null;
  if (!mediaType) throw new FlyerError(400, "media_type must be image/jpeg, image/png or application/pdf");
  if (typeof body.data !== "string" || body.data.length < 100) throw new FlyerError(400, "data must be the base64 image or PDF page");
  if (body.data.length > (mediaType === "application/pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES)) throw new FlyerError(413, "image piece too large (slice it smaller)");
  const store = await db.prepare("SELECT id FROM stores WHERE id = ?1").bind(String(body.store_id ?? "")).first();
  if (!store) throw new FlyerError(400, "unknown store_id");
  if (!cfg.key) throw new FlyerError(503, "Claude isn't configured (ANTHROPIC_API_KEY)");
  if ((await quotaToday(db)).flyer >= capOf(cfg.dailyCap)) throw new FlyerError(429, "daily flyer-reading cap (FLYER_DAILY_CAP) reached; try tomorrow");

  await addQuota(db, "flyer");
  const pdf = mediaType === "application/pdf";
  const input = await callTool(cfg, SYSTEM, TOOL, [
    pdf
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: body.data } }
      : { type: "image", source: { type: "base64", media_type: mediaType, data: body.data } },
    { type: "text", text: pdf ? "Read the sale items on this page of the flyer." : "Read the sale items in this piece of the flyer." },
  ]);
  const piece = normalizePiece(input);
  // Supermarket flyers carry meat, fish, alcohol and household goods too: none of it is kept for this household.
  piece.items = piece.items.filter((i) => i.category !== "other" && !isNonVegProduct(i.name) && !AD_MEAT.test(i.name));
  return piece;
}

/** One forced tool call to Claude; returns the tool input. */
export async function callTool(
  cfg: { key: string; model?: string; db?: D1Database },
  system: string,
  tool: { name: string },
  content: unknown[]
): Promise<Record<string, unknown>> {
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: cfg.model || DEFAULT_MODEL,
      max_tokens: 4000,
      // No temperature/top_p/top_k: newer Claude models reject non-default sampling settings with a 400.
      system,
      tools: [tool],
      tool_choice: { type: "tool", name: tool.name },
      messages: [{ role: "user", content }],
    }),
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? message;
    } catch {}
    throw new FlyerError(502, new ClaudeError(res.status, `Claude ${res.status}: ${message}`, false).message);
  }
  const out = (await res.json()) as { content?: { type: string; name?: string; input?: unknown }[]; usage?: ClaudeUsage };
  await recordClaude(cfg.db, tool.name, cfg.model || DEFAULT_MODEL, out.usage);
  const call = out.content?.find((c) => c.type === "tool_use" && c.name === tool.name);
  if (!call?.input || typeof call.input !== "object") throw new FlyerError(502, "Claude returned no answer");
  return call.input as Record<string, unknown>;
}

// ---------------------------------------------------------------- Flipp weekly-ad tiles (Jewel-Osco)

const MAX_TILES = 10;
const TILE_URL = /^https:\/\/f\.wishabi\.net\/[\w./-]+\.(jpe?g|png)$/;
// Not food (or not for this household): skipped before paying Claude to read them.
const NON_FOOD =
  /\b(beer|wine|wines|spirits|liquor|vodka|whiskey|bourbon|tequila|rum|seltzers?|hard cider|coors|budweiser|miller|modelo|corona|bath tissue|paper towels?|napkins|aluminum foil|foil|trash bags|detergent|dish soap|diapers|wipes|batteries|gingerbread house kit|pet food|dog food|cat food|dog treats|cat treats|cards|gift card|shampoo|conditioner|toothpaste|soap|lotion|razors?|deodorant|haircare|body wash|cocktails?|750 ?ml|poinsettias?|arrangements|bouquets?|flowers|plush|toys?|ziploc|storage bags|freezer bags)\b/i;
// Store-ad meat words the recipe diet filter (tuned for video titles) doesn't cover.
const AD_MEAT = /\b(hams?|turkeys?|lunch ?meats?|jerky|deli trays?|hot ?dogs?|mini dogs|pretzel dogs|salami|prosciutto|bologna|kielbasa|bratwursts?|brats)\b/i;

export interface TileIn {
  id?: unknown;
  name?: unknown;
  price?: unknown;
  image_url?: unknown;
}
export interface TileDeal extends FlyerItem {
  tile_id: string;
}

const TILE_TOOL = {
  name: "save_tile_deals",
  description: "Save the deal printed on each weekly-ad tile.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        description: "One entry per tile, in the order given.",
        items: {
          type: "object",
          properties: {
            tile_id: { type: "string", description: "The id given before the tile's image." },
            readable: { type: "boolean", description: "False if the tile has no plain price you can read (e.g. Buy 1 Get 1 Free, 25% off, $1 off, no price shown)." },
            price: { type: "number", description: "Sale price in dollars for `quantity` units, as printed on the tile ('10/$10' → 10; '2 for $5' → 5; '$2.99 lb' → 2.99)." },
            quantity: { type: "number", description: "Units that price buys: '10/$10' → 10; '2 for $5' → 2; otherwise 1." },
            per: { type: "string", enum: [...PER], description: "lb or kg when priced by weight ('lb.'); each for single produce items ('ea.'); pack for packaged products." },
            size_text: { type: ["string", "null"], description: "Package size if printed: '14.5-15.25 oz.', '5 lb.', '12 ct.'. Else null." },
            was_price: { type: ["number", "null"], description: "Regular price for the same quantity if printed as a price ('Reg. $3.99'). Else null; don't compute it from 'Save $X'." },
            note: { type: ["string", "null"], description: "Conditions printed with the deal, short: 'with Jewel-Osco for U', 'digital coupon', 'when you buy 4', 'limit 2', 'mix & match'. Else null." },
            category: { type: "string", enum: [...CATEGORIES], description: "produce = fresh fruit, vegetables, herbs; grocery = other food and non-alcoholic drink; other = anything else (alcohol, household, personal care, flowers, toys, pet items)." },
          },
          required: ["tile_id", "readable", "price", "quantity", "per", "size_text", "was_price", "note", "category"],
        },
      },
    },
    required: ["items"],
  },
};

const TILE_SYSTEM = `You read item tiles from a US grocery store's weekly ad. Each tile is a small image of one deal; before it you get the tile id, the product listing name and the price the ad listing shows.
Read the tile for the exact deal terms: per lb vs each vs package, multi-buy quantity ('10/$10', '2 for $5'), package size, a printed regular price, and printed conditions (loyalty card, digital coupon, must buy N, limit).
If the tile's big price differs from the listed price, trust the tile. Large prices often have small raised cents ('$2⁹⁹' is $2.99, '99¢' is $0.99).
When several products share one tile, the same terms apply to all of them.
If there is no plain price (Buy 1 Get 1 Free, percent off, dollars off), set readable to false. Never guess.
Always answer by calling save_tile_deals with one entry per tile.`;

/** Read up to 10 Flipp weekly-ad tiles. Meat and non-food items are skipped without calling Claude. */
export async function readFlyerTiles(
  db: D1Database,
  body: { store_id?: unknown; tiles?: unknown },
  cfg: { key: string; model?: string; dailyCap?: string | number }
): Promise<{ items: TileDeal[]; skipped: { tile_id: string; reason: string }[] }> {
  const store = await db.prepare("SELECT id FROM stores WHERE id = ?1").bind(String(body.store_id ?? "")).first();
  if (!store) throw new FlyerError(400, "unknown store_id");
  if (!Array.isArray(body.tiles) || body.tiles.length === 0 || body.tiles.length > MAX_TILES) {
    throw new FlyerError(400, `tiles must be 1-${MAX_TILES} items`);
  }
  const skipped: { tile_id: string; reason: string }[] = [];
  const toRead: { id: string; name: string; price: string; image_url: string }[] = [];
  for (const t of body.tiles as TileIn[]) {
    const id = String(t?.id ?? "").slice(0, 40);
    const name = text(t?.name, 300);
    const url = typeof t?.image_url === "string" && TILE_URL.test(t.image_url) ? t.image_url : null;
    if (!id || !name || !url) throw new FlyerError(400, "each tile needs id, name and an f.wishabi.net image_url");
    if (isNonVegProduct(name) || AD_MEAT.test(name)) skipped.push({ tile_id: id, reason: "meat/fish" });
    else if (NON_FOOD.test(name)) skipped.push({ tile_id: id, reason: "not food" });
    else toRead.push({ id, name, price: String(t.price ?? "").slice(0, 20), image_url: url });
  }
  if (!toRead.length) return { items: [], skipped };
  if (!cfg.key) throw new FlyerError(503, "Claude isn't configured (ANTHROPIC_API_KEY)");
  if ((await quotaToday(db)).flyer >= capOf(cfg.dailyCap)) throw new FlyerError(429, "daily flyer-reading cap (FLYER_DAILY_CAP) reached; try tomorrow");

  await addQuota(db, "flyer");
  const content: unknown[] = [];
  for (const t of toRead) {
    content.push({ type: "text", text: `Tile ${t.id}: listed as "${t.name}", listed price ${t.price ? "$" + t.price : "none"}` });
    content.push({ type: "image", source: { type: "url", url: t.image_url } });
  }
  content.push({ type: "text", text: "Read the deal on each tile." });
  const input = await callTool(cfg, TILE_SYSTEM, TILE_TOOL, content);

  const byId = new Map(toRead.map((t) => [t.id, t]));
  const items: TileDeal[] = [];
  const answered = new Set<string>();
  for (const raw of Array.isArray(input.items) ? (input.items as Record<string, unknown>[]) : []) {
    const tile = byId.get(String(raw?.tile_id ?? ""));
    if (!tile || answered.has(tile.id)) continue;
    answered.add(tile.id);
    if (raw.readable === false) {
      skipped.push({ tile_id: tile.id, reason: "no plain price" });
      continue;
    }
    // The name comes from the listing (it names every product the deal covers), never from Claude.
    const item = normalizeItem({ ...raw, name: tile.name, variants: null });
    if (!item) skipped.push({ tile_id: tile.id, reason: "unreadable" });
    else if (item.category === "other") skipped.push({ tile_id: tile.id, reason: "not food" }); // alcohol, household, flowers…
    else items.push({ ...item, tile_id: tile.id });
  }
  for (const t of toRead) if (!answered.has(t.id)) skipped.push({ tile_id: t.id, reason: "not answered" });
  return { items, skipped };
}

const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 10000 ? Math.round(v * 100) / 100 : null);
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, max) : null);
export const isoDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

/** One sale item, cleaned. Returns null when it lacks a name or a usable price. */
export function normalizeItem(x: Record<string, unknown>): FlyerItem | null {
  // "Swad Khakhra (200 G)": the size belongs in size_text, not the name.
  const name = text(x?.name, 160)?.replace(/\s*\(([^)]*)\)\s*$/, (m, inner: string) => (parseSize(inner) ? "" : m)) || null;
  const price = money(x?.price);
  if (!name || price === null) return null;
  const q = typeof x.quantity === "number" && Number.isFinite(x.quantity) && x.quantity > 0 && x.quantity <= 100 ? x.quantity : 1;
  const size = text(x.size_text, 40);
  const per: Per = (PER as readonly string[]).includes(x.per as string) ? (x.per as Per) : size ? "pack" : "each";
  const was = money(x.was_price);
  return {
    name,
    variants: text(x.variants, 300),
    size_text: size,
    price,
    quantity: q,
    per,
    was_price: was !== null && was > price ? was : null,
    category: (CATEGORIES as readonly string[]).includes(x.category as string) ? (x.category as FlyerItem["category"]) : "other",
    note: text(x.note, 200),
  };
}

export function normalizePiece(x: Record<string, unknown>): FlyerPiece {
  const items = (Array.isArray(x.items) ? x.items : [])
    .slice(0, MAX_ITEMS_PER_PIECE)
    .map((i) => normalizeItem(i as Record<string, unknown>))
    .filter((i): i is FlyerItem => i !== null);
  return { is_price_flyer: x.is_price_flyer === true || items.length > 0, valid_from: isoDay(x.valid_from), valid_to: isoDay(x.valid_to), items };
}

const LB_G = 453.592;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Price per 1 kg / 1 l / 1 each for a deal, so it compares with other stores' unit prices. */
export function dealUnitPrice(d: Pick<FlyerItem, "price" | "quantity" | "per" | "size_text" | "name">) {
  const one = d.price / d.quantity;
  if (d.per === "lb") return { unit_price: round2((one / LB_G) * 1000), unit_basis: "kg" as const };
  if (d.per === "kg") return { unit_price: round2(one), unit_basis: "kg" as const };
  if (d.per === "pack") return unitPrice(one, parseSize(d.size_text) ?? parseSize(d.name)) ?? { unit_price: round2(one), unit_basis: "each" as const };
  return { unit_price: round2(one), unit_basis: "each" as const };
}

/** Today's date in the owner's time zone (deals end at the end of the printed day there). */
export const chicagoDay = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- storing (called from ingestResults)

export interface DealIn extends Partial<FlyerItem> {
  flyer_url?: unknown;
  valid_from?: unknown;
  valid_to?: unknown;
}
export interface FlyerIn {
  url?: unknown;
  region?: unknown;
  valid_from?: unknown;
  valid_to?: unknown;
  items?: unknown;
}

/** Statements that store a run's flyers and deals; deals without a valid end date get one week from today. */
export function dealStatements(db: D1Database, storeId: string, runId: string | null, flyers: FlyerIn[], deals: DealIn[], now: string) {
  const stmts: D1PreparedStatement[] = [];
  const rejected: string[] = [];
  const names: string[] = [];
  let accepted = 0;
  const today = chicagoDay(new Date(now));
  for (const f of flyers) {
    const url = text(f?.url, 500);
    if (!url) continue;
    stmts.push(
      db
        .prepare(
          `INSERT INTO flyers (url, store_id, region, valid_from, valid_to, items, run_id, read_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT(url) DO UPDATE SET region = excluded.region, valid_from = excluded.valid_from, valid_to = excluded.valid_to,
             items = excluded.items, run_id = excluded.run_id, read_at = excluded.read_at`
        )
        .bind(url, storeId, text(f.region, 200), isoDay(f.valid_from), isoDay(f.valid_to), Number(f.items) || 0, runId, now)
    );
  }
  for (const [i, d] of deals.entries()) {
    const item = normalizeItem(d as Record<string, unknown>);
    const flyerUrl = text(d?.flyer_url, 500);
    if (!item || !flyerUrl) {
      rejected.push(`deal ${i}: needs name, price and flyer_url`);
      continue;
    }
    const validTo = isoDay(d.valid_to) ?? addDays(today, 6);
    const up = dealUnitPrice(item);
    stmts.push(
      db
        .prepare(
          `INSERT INTO deals (store_id, flyer_url, name, variants, size_text, price, quantity, per, was_price, unit_price, unit_basis,
                              category, valid_from, valid_to, run_id, observed_at, note)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
           ON CONFLICT(store_id, flyer_url, name, size_text, price, quantity) DO UPDATE SET
             variants = excluded.variants, per = excluded.per, was_price = excluded.was_price, unit_price = excluded.unit_price,
             unit_basis = excluded.unit_basis, category = excluded.category, valid_from = excluded.valid_from,
             valid_to = excluded.valid_to, run_id = excluded.run_id, observed_at = excluded.observed_at, note = excluded.note`
        )
        .bind(
          storeId, flyerUrl, item.name, item.variants, item.size_text ?? "", item.price, item.quantity, item.per, item.was_price,
          up?.unit_price ?? null, up?.unit_basis ?? null, item.category, isoDay(d.valid_from), validTo, runId, now, item.note ?? null
        )
    );
    accepted++;
    names.push(item.name);
  }
  return { stmts, accepted, rejected, names };
}

/** Flyers this store already read recently: the collector skips them (no need to pay Claude twice). */
export async function knownFlyers(db: D1Database, storeId: string): Promise<string[]> {
  const since = new Date(Date.now() - 21 * 86400000).toISOString();
  const rows = await db.prepare("SELECT url FROM flyers WHERE store_id = ?1 AND read_at > ?2").bind(storeId, since).all<{ url: string }>();
  return rows.results.map((r) => r.url);
}

// ---------------------------------------------------------------- public read side

export interface DealRow {
  store_id: string;
  name: string;
  variants: string | null;
  size_text: string;
  price: number;
  quantity: number;
  per: Per;
  was_price: number | null;
  unit_price: number | null;
  unit_basis: string | null;
  category: string | null;
  valid_from: string | null;
  valid_to: string;
  flyer_url: string;
  observed_at: string;
  note: string | null;
}

/** Deals still running today (Chicago time). */
export async function currentDeals(db: D1Database, storeId?: string | null): Promise<DealRow[]> {
  const today = chicagoDay();
  const rows = await db
    .prepare(
      `SELECT store_id, name, variants, size_text, price, quantity, per, was_price, unit_price, unit_basis, category,
              valid_from, valid_to, flyer_url, observed_at, note
         FROM deals WHERE valid_to >= ?1 AND (?2 IS NULL OR store_id = ?2)
        ORDER BY store_id, category, name`
    )
    .bind(today, storeId ?? null)
    .all<DealRow>();
  return rows.results.filter((d) => !isNonVegProduct(d.name) && !AD_MEAT.test(d.name));
}

/** GET /v1/deals?store=… */
export async function listDeals(db: D1Database, storeId: string | null) {
  const deals = await currentDeals(db, storeId);
  return { today: chicagoDay(), deals: deals.map(apiDeal) };
}

/** The same shape /v1/prices uses for collected prices, plus what the deal is. */
export const apiDeal = (d: DealRow) => ({
  name: d.name,
  brand: null,
  size_text: d.size_text || null,
  url: d.flyer_url,
  price: d.price,
  regular_price: d.was_price,
  unit_price: d.unit_price,
  unit_basis: d.unit_basis,
  in_stock: null,
  source: "flyer",
  observed_at: d.observed_at,
  deal: { quantity: d.quantity, per: d.per, variants: d.variants, note: d.note, category: d.category, valid_from: d.valid_from, valid_to: d.valid_to },
});

/** Current deals that match a shopping term ("onion" → "Loose Red Onion"; "coriander" → "Cilantro"). */
export async function dealsForTerm(db: D1Database, term: string) {
  return (await currentDeals(db)).filter((d) => matchesQuery(term, d.name, d.variants));
}
