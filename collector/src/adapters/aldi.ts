// Aldi (aldi.us). The site is a storefront whose pages load product data as GraphQL JSON. The main search results
// come back INSIDE the "SearchResultsPlacements" response (placements[].content.items[]); more products arrive in
// later "Items" responses. The adapter searches the way a person does (type in the search box, press Enter, scroll
// twice) and reads every product object (__typename "ItemsItem") in the page's own GraphQL responses.
// The local store comes from the saved profile (picked during capture).

import type { Page, Response } from "playwright";
import type { AdapterContext, ResultItem, StoreAdapter } from "../types";

const SITE = "https://www.aldi.us/store/aldi/storefront";

// ---------------------------------------------------------------- pure parsing (fixture-tested)

interface AldiItem {
  id?: string;
  name?: string;
  size?: string | null;
  brandName?: string | null;
  productId?: string | number | null;
  productCanonicalUrl?: { canonicalUrl?: string | null } | null;
  availability?: { available?: boolean | null } | null;
  price?: { viewSection?: { priceValueString?: string | null; priceString?: string | null; fullPriceString?: string | null } | null } | null;
}

const money = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const m = /(\d+(?:\.\d{1,2})?)/.exec(s.replace(/,/g, ""));
  return m ? Number(m[1]) : null;
};

/** "per lb" / "/lb" means the price is for one pound. */
const sizeText = (size: string | null | undefined): string | null => {
  if (!size) return null;
  const s = size.trim();
  if (/^(per|\/)\s*lb$/i.test(s)) return "1 lb";
  if (/^(per|\/)\s*(each|ea)$/i.test(s)) return "1 each";
  return s;
};

/** Every product object anywhere in a GraphQL response body (search placements, Items batches, …). */
export function parseItemsResponse(body: unknown): AldiItem[] {
  const out: AldiItem[] = [];
  const walk = (o: unknown, depth: number) => {
    if (depth > 12 || o === null || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (const v of o) walk(v, depth + 1);
      return;
    }
    const rec = o as Record<string, unknown>;
    const isProduct =
      rec.__typename === "ItemsItem" ||
      (typeof rec.name === "string" && typeof rec.id === "string" && /^items_\d+-/.test(rec.id) && typeof rec.price === "object");
    if (isProduct) {
      out.push(rec as AldiItem);
      return;
    }
    for (const v of Object.values(rec)) walk(v, depth + 1);
  };
  walk(body, 0);
  return out;
}

/** The store location an item is priced at ("items_20764-21089428" → "20764"). */
export const locationOf = (id: string | undefined) => /^items_(\d+)-/.exec(id ?? "")?.[1] ?? null;

export function toResult(it: AldiItem, term: string): ResultItem | null {
  const price = money(it.price?.viewSection?.priceValueString ?? it.price?.viewSection?.priceString);
  if (!it.id || !it.name || price === null || price <= 0) return null;
  const full = money(it.price?.viewSection?.fullPriceString);
  return {
    term,
    store_product_id: String(it.productId ?? it.id),
    name: it.name.trim(),
    brand: it.brandName ?? null,
    size_text: sizeText(it.size),
    price,
    regular_price: full !== null && full > price ? full : null,
    in_stock: typeof it.availability?.available === "boolean" ? it.availability.available : null,
    url: it.productCanonicalUrl?.canonicalUrl ?? null,
  };
}

const WORD_VARIANTS: Record<string, string[]> = {
  dal: ["dal", "daal", "dhal", "lentil", "lentils"],
  toor: ["toor", "tuvar", "toovar", "arhar", "pigeon pea", "pigeon peas"],
  chana: ["chana", "channa", "chickpea", "chickpeas", "garbanzo"],
  paneer: ["paneer", "panir"],
  ghee: ["ghee", "clarified butter"],
  atta: ["atta", "chapati flour", "whole wheat flour"],
  curd: ["curd", "yogurt", "yoghurt", "dahi"],
};

/** Every word of the search term (or a known synonym) must appear in the product name. */
export function nameMatches(name: string, term: string): boolean {
  const text = ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const words = term.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  return words.length > 0 && words.every((w) => (WORD_VARIANTS[w] ?? [w]).some((v) => text.includes(` ${v} `) || text.includes(` ${v}s `)));
}

/**
 * Prices must come from the owner's store. Returns an error message when the site priced another location
 * (e.g. Aldi's default downtown Chicago store), or null when it's fine / nothing to compare.
 */
export function wrongStore(locations: Set<string>, expected: string | null): string | null {
  if (!expected || locations.size === 0 || locations.has(expected)) return null;
  return `priced at Aldi location ${[...locations].join(", ")}, but your store is ${expected}. ` +
    "Run `npm run capture -- aldi`, pick your store (Pickup) again, then close the window.";
}

/** Matching, de-duplicated results for one term from all Items responses seen on its search page. */
export function resultsFor(bodies: unknown[], term: string): ResultItem[] {
  const seen = new Set<string>();
  const out: ResultItem[] = [];
  for (const body of bodies) {
    for (const it of parseItemsResponse(body)) {
      if (!it.name || !nameMatches(it.name, term)) continue;
      const r = toResult(it, term);
      if (!r || seen.has(r.store_product_id)) continue;
      seen.add(r.store_product_id);
      out.push(r);
    }
  }
  return out;
}

// ---------------------------------------------------------------- browser part

const isGraphql = (res: Response) => res.url().includes("/graphql");

async function searchOnce(page: Page, ctx: AdapterContext, term: string): Promise<unknown[]> {
  const bodies: unknown[] = [];
  const pending: Promise<void>[] = [];
  const onResponse = (res: Response) => {
    if (!isGraphql(res) || res.status() !== 200) return;
    pending.push(
      res.json().then(
        (b) => void bodies.push(b),
        () => {} // not JSON, or the response went away
      )
    );
  };
  page.on("response", onResponse);
  try {
    const box = page.locator("#search-bar-input");
    await box.waitFor({ state: "visible", timeout: 20000 });
    await box.fill("");
    await box.type(term, { delay: 60 }); // typed at a person's pace
    await box.press("Enter");
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    await ctx.checkBlocked();
    for (let i = 0; i < 2; i++) {
      await ctx.pause();
      await page.mouse.wheel(0, 1400);
      await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    }
  } finally {
    page.off("response", onResponse);
  }
  await Promise.allSettled(pending); // every response fully read before matching
  return bodies;
}

export const aldiAdapter: StoreAdapter = {
  id: "aldi",
  async collect(ctx) {
    const { page } = ctx;
    const first = await page.goto(SITE, { waitUntil: "domcontentloaded", timeout: 45000 });
    await ctx.checkBlocked(first?.status());
    const all: ResultItem[] = [];
    const locations = new Set<string>();
    let productsSeen = 0;
    for (const term of ctx.terms) {
      await ctx.pause();
      const bodies = await searchOnce(page, ctx, term);
      for (const b of bodies) for (const it of parseItemsResponse(b)) {
        productsSeen++;
        const loc = locationOf(it.id);
        if (loc) locations.add(loc);
      }
      // Stop before sending anything if the site isn't pricing the owner's store.
      const problem = wrongStore(locations, ctx.store.store_ref);
      if (problem) throw new Error(problem);
      const found = resultsFor(bodies, term);
      ctx.log(`"${term}": ${found.length} matching product(s)`);
      all.push(...found);
    }
    if (locations.size) ctx.log(`priced at Aldi location ${[...locations].join(", ")}`);
    if (ctx.terms.length && productsSeen === 0) {
      // Searches returned no product data at all: the site changed, not "Aldi doesn't sell these".
      throw new Error("no product data came back from any search (site may have changed)");
    }
    return all;
  },
};
