// Phase 3 / S2: matching shopping-list items to what the stores sell.
//   POST /v1/match            { items: [{ key, name }] }  → per item, the products/deals that ARE that item, cheapest first
//   POST /v1/match/feedback   { item_key, cand_key, verdict: "yes" | "no" } → the owner's "Yes" / "Not this" (wins)
// Candidates: collected prices (Aldi shelf, later receipts) seen in the last 30 days, and flyer deals running today,
// whose name mentions the item (spellings from match.ts: coriander ↔ cilantro, baingan ↔ eggplant).
// A name match isn't enough ("potato" → Potato Chips), so Claude decides once per (item, product), and the verdict
// is kept. Items also join the collector's watch list, so the next Aldi run searches for them.

import { callTool, chicagoDay, FlyerError } from "./flyer";
import { isNonVegProduct } from "./diet";
import { matchesQuery, queryMatcher } from "./match";
import { addQuota, quotaToday } from "./quota";
import { isWriteLimit } from "./writes";
import { canonName, fallbackItem, MEAT_GROUP, normName, type ItemName } from "./items";
import { priceList, type PriceListStore } from "./pricelist";

const MAX_ITEMS = 80;
const MAX_CANDIDATES = 30; // per item, before judging (products already judged "yes" are always kept)
const MAX_JUDGE_PER_CALL = 150; // pairs per Claude call
const PRICE_FRESH_DAYS = 30;
const RECEIPT_FRESH_DAYS = 120;
const DEFAULT_MATCH_CAP = 40; // Claude calls per day for matching
const MAX_WATCH = 200;

export interface MatchItemIn {
  key?: unknown;
  name?: unknown;
}

export interface Candidate {
  cand_key: string;
  store_id: string;
  store_name: string;
  name: string;
  size_text: string | null;
  price: number;
  unit_price: number | null;
  unit_basis: string | null;
  /** shelf = collected from the store's site; flyer = this week's ad; receipt = what the owner paid */
  source: "shelf" | "flyer" | "receipt";
  quantity: number; // deals: price is for this many (e.g. 3 for $1)
  per: string | null; // deals: lb | each | pack…
  note: string | null; // deals: "with Jewel-Osco for U"
  valid_to: string | null;
  observed_at: string;
  /** For a deal covering several products, the one that is the item ("Seedless Cucumbers"); else null. */
  focus?: string | null;
  /** Shopping tab: vegetables | fruits | herbs | dairy | bakery (whole sections read), produce (a produce deal), other. */
  section?: string;
  /** Shelf price before a sale, when the store shows one. */
  regular_price?: number | null;
  url?: string | null;
  /** The product's photo from the store's listing. */
  image_url?: string | null;
  /** The product's own name (a deal's name without its varieties), for grouping by item. */
  raw_name?: string;
  /** Shopping tab: organic product. */
  organic?: boolean;
}

export interface ItemMatches {
  key: string;
  matches: Candidate[]; // verdict yes, cheapest unit price first
  maybe: Candidate[]; // not judged yet (daily cap reached): name matches only
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const candKey = (storeId: string, name: string, size: string | null) => `${storeId}|${norm(name)}|${norm(size ?? "")}`;
const KEY_RE = /^[a-z0-9][a-z0-9 -]{0,39}$/;
export const cleanKey = (v: unknown) => {
  const k = typeof v === "string" ? v.toLowerCase().replace(/\s+/g, " ").trim() : "";
  return KEY_RE.test(k) ? k : null;
};

/** Which Shopping-tab section a collected price belongs to, from the term it was filed under. */
export const sectionOf = (term: string) =>
  term === "fresh vegetables" ? "vegetables"
  : term === "fresh fruits" ? "fruits"
  : term === "fresh herbs" ? "herbs"
  : term === "dairy & eggs" ? "dairy" // whole departments since 2026-12-22
  : term === "bakery" ? "bakery"
  : term === "ice cream" ? "icecream"
  : term === "frozen" ? "frozen" // every food department since 2026-12-23
  : term === "breakfast" ? "breakfast"
  : term === "deli" ? "deli"
  : term === "snacks & candy" ? "snacks"
  : term === "drinks" ? "drinks"
  : term === "pantry" ? "pantry"
  : "other";

export interface CatalogItem {
  /** A row: the basic item ("onion"); inside it, a variety ("yellow onion"). From item_names (Claude) or fallbackItem(). */
  item: string;
  section: string;
  /** Each store's best buy for this item, cheapest first: by the unit most of the options use (per kg / per each). */
  stores: { store_id: string; store_name: string; best: Candidate }[];
  /** Every product behind it, cheapest per unit first. (Rows leave this empty: their varieties hold the products.) */
  options: Candidate[];
  /** Rows only: the kinds inside ("yellow onion", "red onion"), each with its stores and products. */
  varieties?: CatalogItem[];
  /** A photo for the card: the plainest product's (shortest name) that has one. */
  image?: string | null;
}

/** The picture for a group of products: the plainest product that has a photo ("Gala Apple" over "Snack Dipperz"). */
export const imageOf = (options: Candidate[]) =>
  options.filter((o) => o.image_url).sort((a, b) => a.name.length - b.name.length)[0]?.image_url ?? null;

const SECTION_RANK: Record<string, number> = { vegetables: 0, fruits: 1, herbs: 2, dairy: 3, bakery: 4, icecream: 5, produce: 6, pantry: 7, breakfast: 8, deli: 9, frozen: 10, snacks: 11, drinks: 12, other: 13 };

/** Comparable cost of one option: price per unit of `basis` when it has one, else its price per piece. */
const costIn = (c: Candidate, basis: string | null) =>
  basis && c.unit_basis === basis && c.unit_price !== null ? c.unit_price : c.unit_price ?? c.price / Math.max(c.quantity, 1);

/**
 * A row's section: the first in shelf order that holds at least a fifth of its products. (Any single product used to
 * be enough, so one Breyers bar listed among a store's vegetables put all ice cream under Vegetables.)
 */
export function rowSection(options: Pick<Candidate, "section">[]): string {
  const count = new Map<string, number>();
  for (const o of options) count.set(o.section ?? "other", (count.get(o.section ?? "other") ?? 0) + 1);
  const rank = (s: string) => SECTION_RANK[s] ?? 99;
  const sections = [...count.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
  const most = Math.max(0, ...count.values());
  return (sections.find(([, n]) => n >= options.length / 5) ?? sections.find(([, n]) => n === most))?.[0] ?? "other";
}

/** Group options into one row: the row's section, the comparison unit, each store's best option. */
export function groupItem(item: string, options: Candidate[]): CatalogItem {
  const basisCount = new Map<string, number>();
  for (const o of options) if (o.unit_basis) basisCount.set(o.unit_basis, (basisCount.get(o.unit_basis) ?? 0) + 1);
  const basis = [...basisCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // An option in the row's unit beats one in another unit; then the lower cost.
  const better = (a: Candidate, b: Candidate) => {
    const ua = a.unit_basis === basis ? 0 : 1;
    const ub = b.unit_basis === basis ? 0 : 1;
    return ua !== ub ? ua - ub : costIn(a, basis) - costIn(b, basis);
  };
  const sorted = [...options].sort(better);
  const byStore = new Map<string, Candidate>();
  for (const o of sorted) if (!byStore.has(o.store_id)) byStore.set(o.store_id, o);
  const section = rowSection(options);
  return {
    item,
    section,
    stores: [...byStore.values()].map((best) => ({ store_id: best.store_id, store_name: best.store_name, best })),
    options: sorted,
    image: imageOf(options),
  };
}

/**
 * GET /v1/catalog: the Shopping tab. One row per item ("yellow onion") with every store's best price for it, and
 * every product behind it. Products: newest price per product (30 days collected, 120 receipts) + running deals.
 */
export async function catalog(db: D1Database, list?: PriceListStore) {
  const all = await currentProducts(db, list);
  // basic item ("onion") → variety ("yellow onion") → products
  const groups = new Map<string, Map<string, Candidate[]>>();
  let unnamed = 0;
  for (const { c, named } of all) {
    const raw = c.raw_name ?? c.name;
    if (!named) unnamed++;
    const picked = named ?? fallbackItem(raw);
    // One form per name, so names saved in different spellings still land in one row and one kind.
    const group = canonName(picked.group) || canonName(picked.item);
    const item = canonName(picked.item) || group;
    const organic = picked.organic;
    c.organic = organic;
    delete c.raw_name;
    const kinds = groups.get(group) ?? new Map<string, Candidate[]>();
    const same = kinds.get(item);
    if (same) same.push(c);
    else kinds.set(item, [c]);
    groups.set(group, kinds);
  }
  const items = [...groups.entries()]
    .map(([group, kinds]) => {
      const varieties = [...kinds.entries()].map(([item, options]) => groupItem(item, options));
      // The row: each store's best buy of any kind (cheapest onion at each store); products stay in the varieties.
      varieties.sort((a, b) => b.options.length - a.options.length || a.item.localeCompare(b.item));
      const row = groupItem(group, varieties.flatMap((v) => v.options));
      // The card's photo comes from the main kind (most products), so "onion" shows an onion, not a cocktail onion jar.
      const image = varieties.map((v) => v.image).find(Boolean) ?? row.image;
      return { ...row, options: [], varieties, image };
    })
    .sort((a, b) => a.item.localeCompare(b.item));
  const counts = new Map<string, { store_id: string; name: string; items: number }>();
  for (const { c } of all) {
    const e = counts.get(c.store_id) ?? { store_id: c.store_id, name: c.store_name, items: 0 };
    e.items++;
    counts.set(c.store_id, e);
  }
  return { items, stores: [...counts.values()].sort((a, b) => a.name.localeCompare(b.name)), products: all.length, unnamed };
}

/** A product or deal, with the item name Claude gave it (null: not named yet). */
interface Product {
  c: Candidate;
  named: ItemName | null;
}

/**
 * Everything that could be bought right now, from the kept price list when nothing has changed since it was built.
 * No meat, ever: names are checked when the list is built and once more here, before anything is shown.
 */
async function currentProducts(db: D1Database, list?: PriceListStore): Promise<Product[]> {
  const products = await priceList(db, list, () => allProducts(db));
  return products.filter(({ c }) => !isNonVegProduct(c.name));
}

/** Sections whose products don't hide meat; everywhere else a product waits for Claude's check. */
const PLAIN_SECTIONS = new Set(["vegetables", "fruits", "herbs", "produce", "dairy", "bakery", "icecream"]);

/** Reads every product: newest collected price per product, plus running deals. Use currentProducts(). */
async function allProducts(db: D1Database): Promise<Product[]> {
  const since = new Date(Date.now() - PRICE_FRESH_DAYS * 86400000).toISOString();
  const prices = await db
    .prepare(
      `SELECT o.store_id, s.name AS store_name, p.name, p.size_text, p.url, p.image_url, o.term, o.price, o.regular_price, o.unit_price, o.unit_basis,
              o.source, o.observed_at
         FROM products p
         JOIN price_observations o
           ON o.id = (SELECT o2.id FROM price_observations o2 WHERE o2.product_id = p.id ORDER BY o2.observed_at DESC, o2.id DESC LIMIT 1)
         JOIN stores s ON s.id = o.store_id
        WHERE o.observed_at > CASE WHEN o.source = 'receipt' THEN ?2 ELSE ?1 END`
    )
    // What the owner paid stays useful longer (Costco runs are monthly): 120 days for receipts.
    .bind(since, new Date(Date.now() - RECEIPT_FRESH_DAYS * 86400000).toISOString())
    .all<{
      store_id: string; store_name: string; name: string; size_text: string | null; url: string | null; image_url: string | null;
      term: string; price: number;
      regular_price: number | null; unit_price: number | null; unit_basis: string | null; source: string; observed_at: string;
    }>();
  const deals = await db
    .prepare(
      `SELECT d.store_id, s.name AS store_name, d.name, d.variants, d.size_text, d.price, d.quantity, d.per, d.unit_price, d.unit_basis,
              d.note, d.valid_to, d.observed_at, d.was_price, d.category
         FROM deals d JOIN stores s ON s.id = d.store_id
        WHERE d.valid_to >= ?1`
    )
    .bind(chicagoDay())
    .all<{
      store_id: string; store_name: string; name: string; variants: string | null; size_text: string; price: number; quantity: number;
      per: string; unit_price: number | null; unit_basis: string | null; note: string | null; valid_to: string; observed_at: string;
      was_price: number | null; category: string | null;
    }>();

  const out = new Map<string, Candidate>();
  for (const r of prices.results) {
    const c: Candidate = {
      cand_key: candKey(r.store_id, r.name, r.size_text), store_id: r.store_id, store_name: r.store_name, name: r.name,
      size_text: r.size_text, price: r.price, unit_price: r.unit_price, unit_basis: r.unit_basis,
      source: r.source === "receipt" ? "receipt" : "shelf", quantity: 1, per: null, note: null, valid_to: null, observed_at: r.observed_at,
      section: sectionOf(r.term), regular_price: r.regular_price, url: r.url, image_url: r.image_url, raw_name: r.name,
    };
    const seen = out.get(c.cand_key);
    if (!seen || seen.observed_at < c.observed_at) out.set(c.cand_key, c);
  }
  for (const d of deals.results) {
    const name = d.variants ? `${d.name} (${d.variants})` : d.name;
    const c: Candidate = {
      cand_key: candKey(d.store_id, d.name, d.size_text || null), store_id: d.store_id, store_name: d.store_name, name,
      size_text: d.size_text || null, price: d.price, unit_price: d.unit_price, unit_basis: d.unit_basis, source: "flyer",
      quantity: d.quantity, per: d.per, note: d.note, valid_to: d.valid_to, observed_at: d.observed_at,
      section: d.category === "produce" ? "produce" : "other", regular_price: d.was_price, raw_name: d.name,
    };
    const seen = out.get(c.cand_key);
    // A deal running now beats an older shelf price for the same product, and the cheaper deal wins a tie.
    if (!seen || seen.source !== "flyer" || (c.unit_price ?? c.price) < (seen.unit_price ?? seen.price)) out.set(c.cand_key, c);
  }
  // No meat, ever (owner's hard rule): checked when saving, and again here, so nothing saved before a word was added
  // to the filter can show in the Shopping tab, the list's prices or a plan.
  // Claude's word counts too: products it said contain meat though the name doesn't ("Chili with Beans").
  // Packaged food (pizza, soup, snacks…) can hide meat, so it isn't shown until Claude has checked it (every 30 minutes).
  const meat = new Set<string>();
  const checked = new Set<string>();
  const names = new Map<string, ItemName>(); // Claude's; products without one are grouped by catalog() with fallbackItem()
  const rows = await db
    .prepare("SELECT name_norm, item, grp, organic, source, meat_checked FROM item_names")
    .all<{ name_norm: string; item: string; grp: string | null; organic: number; source: string; meat_checked: number }>();
  for (const r of rows.results) {
    if (r.meat_checked === 1) (r.grp === MEAT_GROUP ? meat : checked).add(r.name_norm);
    if (r.source === "claude" && r.grp !== null) names.set(r.name_norm, { item: r.item, group: r.grp, organic: r.organic === 1 });
  }
  const products: Product[] = [];
  for (const c of out.values()) {
    if (isNonVegProduct(c.name)) continue;
    const norm = normName(c.raw_name ?? c.name);
    if (meat.has(norm) || !(PLAIN_SECTIONS.has(c.section ?? "") || checked.has(norm))) continue;
    products.push({ c, named: names.get(norm) ?? null });
  }
  return products;
}

const JUDGE_TOOL = {
  name: "judge_matches",
  description: "Say which store products are the shopping-list item.",
  input_schema: {
    type: "object",
    properties: {
      verdicts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "The pair id given (e.g. 'p12')." },
            match: { type: "boolean", description: "True if buying this product gets the shopping-list item itself." },
          },
          required: ["id", "match"],
        },
      },
    },
    required: ["verdicts"],
  },
};

const JUDGE_SYSTEM = `You help a home cook (Indian vegetarian cooking, eggs OK) turn a shopping list into store products.
For each pair, decide whether buying the product gets the shopping-list item itself, as an ingredient to cook with.
Yes: any brand or size, and plain varieties of the same thing ("onion" → yellow or red onions; "rice" → long grain rice; "potato" → russet or gold potatoes; "cilantro" → fresh cilantro bunch).
No: a different ingredient that shares a word ("potato" → sweet potato; "green chili" → green bell pepper), a product made from it or flavored with it ("potato" → potato chips, potato rolls; "onion" → fried onions, onion dip; "tomato" → tomato soup, ketchup), or a mixed pack where the item is a minor part.
For a deal covering several products ("Celery, Brussels Sprouts or Spinach"), yes if the item is one of them.
A specific item needs that kind: "basmati rice" → basmati only; "toor dal" → toor/arhar dal only.
Answer by calling judge_matches with one verdict per pair.`;

/** Match list items to store products. Unjudged pairs are judged by Claude (daily cap), verdicts kept. */
export async function matchItems(
  db: D1Database,
  body: { items?: unknown },
  /** allow: asked right before each Claude call (the household's daily cap); false = answer with what's known. */
  cfg: { key: string; model?: string; dailyCap?: string | number; allow?: () => Promise<boolean>; list?: PriceListStore }
): Promise<{ items: ItemMatches[]; judged: number; capped: boolean }> {
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_ITEMS) {
    throw new FlyerError(400, `items must be 1-${MAX_ITEMS} entries`);
  }
  const keys = [...new Set((body.items as MatchItemIn[]).map((i) => cleanKey(i?.key)).filter((k): k is string => !!k))];
  if (!keys.length) throw new FlyerError(400, "no valid item keys (lowercase words, up to 40 characters)");

  await addWatchTerms(db, keys);

  const all = (await currentProducts(db, cfg.list)).map((p) => p.c);
  // Verdicts already decided.
  const verdicts = new Map<string, "yes" | "no">();
  for (const part of chunk(keys, 50)) {
    const rows = await db
      .prepare(`SELECT item_key, cand_key, verdict FROM match_verdicts WHERE item_key IN (${part.map((_, i) => `?${i + 1}`).join(",")})`)
      .bind(...part)
      .all<{ item_key: string; cand_key: string; verdict: "yes" | "no" }>();
    for (const r of rows.results) verdicts.set(`${r.item_key}\n${r.cand_key}`, r.verdict);
  }

  const byItem = new Map(
    keys.map((k) => {
      const hit = queryMatcher(k);
      return [k, pickCandidates(all.filter((c) => hit(c.name)), (c) => verdicts.get(`${k}\n${c.cand_key}`))] as const;
    })
  );

  // Judge the rest with Claude, while today's cap allows.
  const pending: { item: string; c: Candidate }[] = [];
  for (const [item, cands] of byItem) for (const c of cands) if (!verdicts.has(`${item}\n${c.cand_key}`)) pending.push({ item, c });
  let judged = 0;
  let capped = false;
  const cap = Number(cfg.dailyCap ?? DEFAULT_MATCH_CAP);
  for (const batch of chunk(pending, MAX_JUDGE_PER_CALL)) {
    if (!cfg.key || (await quotaToday(db)).match >= (Number.isFinite(cap) ? cap : DEFAULT_MATCH_CAP)) {
      capped = true;
      break;
    }
    if (cfg.allow && !(await cfg.allow())) {
      capped = true;
      break;
    }
    try {
      await addQuota(db, "match");
    } catch (e) {
      if (!isWriteLimit(e)) throw e;
      capped = true; // can't be counted or kept: show name matches instead
      break;
    }
    const lines = batch.map((p, i) => `p${i}: list item "${p.item}" → product "${p.c.name}"${p.c.size_text ? ` (${p.c.size_text})` : ""}`);
    let input: Record<string, unknown>;
    try {
      input = await callTool(cfg, JUDGE_SYSTEM, JUDGE_TOOL, [{ type: "text", text: lines.join("\n") }]);
    } catch (e) {
      if (e instanceof FlyerError) {
        capped = true; // Claude unavailable: show name matches as "maybe" instead of failing the list
        break;
      }
      throw e;
    }
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
    for (const v of Array.isArray(input.verdicts) ? (input.verdicts as { id?: unknown; match?: unknown }[]) : []) {
      const i = Number(String(v?.id ?? "").replace(/^p/, ""));
      const p = Number.isInteger(i) ? batch[i] : undefined;
      if (!p || typeof v.match !== "boolean") continue;
      const verdict = v.match ? "yes" : "no";
      verdicts.set(`${p.item}\n${p.c.cand_key}`, verdict);
      stmts.push(
        db
          .prepare(
            `INSERT INTO match_verdicts (item_key, cand_key, verdict, source, decided_at) VALUES (?1, ?2, ?3, 'claude', ?4)
             ON CONFLICT(item_key, cand_key) DO NOTHING`
          )
          .bind(p.item, p.c.cand_key, verdict, now)
      );
      judged++;
    }
    for (const part of chunk(stmts, 100)) await db.batch(part);
  }

  const cost = (c: Candidate) => c.unit_price ?? c.price / Math.max(c.quantity, 1);
  const items = keys.map((key) => {
    const cands = byItem.get(key) ?? [];
    const withFocus = (c: Candidate) => ({ ...c, focus: focusOf(key, c.name) });
    const matches = cands.filter((c) => verdicts.get(`${key}\n${c.cand_key}`) === "yes").sort((a, b) => cost(a) - cost(b)).map(withFocus);
    const maybe = cands.filter((c) => !verdicts.has(`${key}\n${c.cand_key}`)).map(withFocus);
    return { key, matches, maybe };
  });
  return { items, judged, capped };
}

/**
 * Which of an item's name matches are worth judging. With whole stores read, "onion" is in hundreds of names (chips,
 * soups, dips), so: everything already judged "yes", then the plainest names first ("Yellow Onions" before "Sour
 * Cream & Onion Potato Chips"), taking turns between stores so no store is crowded out.
 */
export function pickCandidates(cands: Candidate[], verdictOf: (c: Candidate) => "yes" | "no" | undefined): Candidate[] {
  const yes = cands.filter((c) => verdictOf(c) === "yes");
  const plainness = (c: Candidate) => norm(c.raw_name ?? c.name).split(" ").filter((w) => !/^(\d.*|oz|lbs?|ct|each|ea|pack|bag|fresh|organic)$/.test(w)).length;
  const byStore = new Map<string, Candidate[]>();
  for (const c of cands) {
    if (verdictOf(c) === "yes") continue;
    const list = byStore.get(c.store_id);
    if (list) list.push(c);
    else byStore.set(c.store_id, [c]);
  }
  const queues = [...byStore.values()].map((list) =>
    list.map((c) => ({ c, n: plainness(c) })).sort((a, b) => a.n - b.n || a.c.cand_key.localeCompare(b.c.cand_key)).map((x) => x.c)
  );
  const rest: Candidate[] = [];
  for (let i = 0; rest.length < MAX_CANDIDATES && queues.some((q) => i < q.length); i++) {
    for (const q of queues) if (i < q.length && rest.length < MAX_CANDIDATES) rest.push(q[i]);
  }
  return [...yes, ...rest];
}

/** The owner's "Yes" / "Not this" for one product. Overrides Claude. */
export async function saveFeedback(db: D1Database, body: { item_key?: unknown; cand_key?: unknown; verdict?: unknown }) {
  const item = cleanKey(body.item_key);
  const cand = typeof body.cand_key === "string" && body.cand_key.length <= 300 && body.cand_key.split("|").length === 3 ? body.cand_key : null;
  const verdict = body.verdict === "yes" || body.verdict === "no" ? body.verdict : null;
  if (!item || !cand || !verdict) throw new FlyerError(400, "item_key, cand_key and verdict (yes|no) are required");
  await db
    .prepare(
      `INSERT INTO match_verdicts (item_key, cand_key, verdict, source, decided_at) VALUES (?1, ?2, ?3, 'owner', ?4)
       ON CONFLICT(item_key, cand_key) DO UPDATE SET verdict = excluded.verdict, source = 'owner', decided_at = excluded.decided_at`
    )
    .bind(item, cand, verdict, new Date().toISOString())
    .run();
  return { ok: true, item_key: item, cand_key: cand, verdict };
}

/** List items join the collector's watch list (up to its 200-term limit), so Aldi gets searched for them. */
async function addWatchTerms(db: D1Database, keys: string[]) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM watch_terms").first<{ n: number }>();
  const room = MAX_WATCH - (row?.n ?? 0);
  if (room <= 0) return;
  const stmts = keys.slice(0, room).map((k) => db.prepare("INSERT OR IGNORE INTO watch_terms (term) VALUES (?1)").bind(k));
  for (const part of chunk(stmts, 100)) await db.batch(part);
}

/** "Fuyu Persimmons ea., Seedless Cucumbers ea., Zucchini or Eggplant lb." + "cucumber" → "Seedless Cucumbers". */
export function focusOf(key: string, name: string): string | null {
  const parts = name
    .replace(/\s*\([^)]*\)\s*$/, "") // "(variants)" added for flyer variants
    .split(/\s*,\s*|\s+or\s+|\s*;\s*/i)
    .map((p) => p.replace(/\s+(ea|each|lb|lbs|bunch|bulb|bag)\.?$/i, "").trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  return parts.find((p) => matchesQuery(key, p)) ?? null;
}

const chunk = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
