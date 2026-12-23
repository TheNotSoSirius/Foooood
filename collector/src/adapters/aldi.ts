// Aldi (aldi.us). The site is a storefront whose pages load product data as GraphQL JSON. The main search results
// come back INSIDE the "SearchResultsPlacements" response (placements[].content.items[]); more products arrive in
// later "Items" responses. The adapter searches the way a person does (type in the search box, press Enter, scroll
// twice) and reads every product object (__typename "ItemsItem") in the page's own GraphQL responses.
// The local store comes from the saved profile (picked during capture).
// Woodman's (shopwoodmans.com) is the same Instacart storefront: instacartAdapter() serves both.

import type { Page, Response } from "playwright";
import type { AdapterContext, ResultItem, StoreAdapter } from "../types";
import { BlockedError } from "../guard";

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
  viewSection?: { itemImage?: { url?: string | null } | null } | null;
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
    image_url: /^https:\/\//.test(it.viewSection?.itemImage?.url ?? "") ? it.viewSection!.itemImage!.url! : null,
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
 * Prices must come from the owner's store AND service. Aldi's site prices the same location under different
 * "shop" ids (e.g. Delivery vs Pickup, which are priced differently). store_ref is "<location>" or
 * "<location>:<shopId>" (e.g. "20764:360185"). Returns an error message, or null when it's fine / nothing to compare.
 */
export function wrongStore(
  locations: Set<string>,
  expected: string | null,
  shops: Set<string> = new Set(),
  label = "Aldi",
  storeId = "aldi"
): string | null {
  if (!expected) return null;
  const [loc, shop] = expected.split(":");
  const fix = `Run \`npm run capture -- ${storeId}\`, pick your store and In-Store again, search once, then close the window.`;
  if (locations.size && !locations.has(loc)) {
    return `priced at ${label} location ${[...locations].join(", ")}, but your store is ${loc}. ${fix}`;
  }
  if (shop && shops.size && !shops.has(shop)) {
    return `priced under ${label} shop ${[...shops].join(", ")}, but yours is ${shop} (In-Store, Pickup and Delivery prices differ). ${fix}`;
  }
  return null;
}

/** The shopId a GraphQL request was made for (from its ?variables= JSON), if any. */
export function shopIdOf(url: string): string | null {
  try {
    const v = new URL(url).searchParams.get("variables");
    const id = v ? (JSON.parse(v) as { shopId?: unknown }).shopId : null;
    return typeof id === "string" || typeof id === "number" ? String(id) : null;
  } catch {
    return null;
  }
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

/** Menu collections that show on every page, never part of a department. */
const MENU_SLUG = /shop-by-diet|aldi-brands/i;

/**
 * Collections never opened: meat and fish (the owner's hard rule: NO MEAT, anywhere), alcohol, non-food. Product names
 * are checked again by the server before saving and before showing (isNonVegProduct).
 */
const SKIP_SLUG =
  /meat|seafood|poultry|chicken|beef|pork|turkey|sausage|bacon|hot-?dog|corn-?dog|jerky|shellfish|shrimp|salami|(^|-)(ham|fish|tuna|wings|sushi|charcuterie|wine|wines|beer|beers|liquor|spirits|alcohol|cocktails|pet|pets|flowers|catering)(-|$)/i;
const VEG_SLUG = /meatless|meat-(alternative|substitute|free)|plant-based|vegan|vegetarian|non-?alcoholic/i;
export const skipSlug = (slug: string) => SKIP_SLUG.test(slug) && !VEG_SLUG.test(slug);

/** Open a page; a dropped connection (Wi-Fi blip, timeout) gets one more try after a short wait. */
async function openPage(page: Page, url: string) {
  try {
    return await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch (e) {
    if (!/net::ERR_|Timeout/.test((e as Error).message)) throw e;
    await page.waitForTimeout(20000);
    return await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  }
}

/** A store section read in full ("Fresh Vegetables"): its page slug and the term its prices are filed under. */
export interface Section {
  slug: string;
  term: string;
}

/**
 * A whole department (2026-12-22: Dairy & Eggs, Bakery), found on the storefront by its name rather than a fixed
 * address: its sub-collections (Milk, Eggs, Cheese, …) are read one by one, every product filed under `term`.
 */
export interface Department {
  find: RegExp;
  term: string;
  /** Found inside another department (Ice Cream inside Frozen): only its sub-collections whose names match `find`. */
  parent?: RegExp;
  /** Only some stores have it (Woodman's splits the pantry into several): not there is not a problem. */
  optional?: boolean;
  /** Read every N days instead of every run (big stores: shelf-stable prices change slowly). */
  everyDays?: number;
}

export const DEPARTMENTS: Department[] = [
  { find: /^dairy/i, term: "dairy & eggs" },
  { find: /^(bakery|bread|baked goods)/i, term: "bakery" }, // anchored: "Garlic Bread" products are links too
  { find: /ice[ -]?cream|popsicle|frozen[ -](dessert|treat|novelt)/i, term: "ice cream", parent: /^frozen/i }, // owner, 2026-12-22
];

/** Every other food department (owner, 2026-12-23: "live pricing for everything"). Never meat, seafood or alcohol. */
export const MORE_DEPARTMENTS: Department[] = [
  { find: /^frozen/i, term: "frozen" }, // after ice cream, whose collections are already taken
  { find: /^pantry/i, term: "pantry", optional: true }, // Aldi
  { find: /^dry goods/i, term: "pantry", optional: true }, // Woodman's, and the next five
  { find: /^canned goods/i, term: "pantry", optional: true },
  { find: /^oils/i, term: "pantry", optional: true },
  { find: /^condiments/i, term: "pantry", optional: true },
  { find: /^baking/i, term: "pantry", optional: true },
  { find: /^natural & organic/i, term: "pantry", optional: true },
  { find: /^breakfast/i, term: "breakfast" },
  { find: /^snacks/i, term: "snacks & candy" },
  { find: /^beverages/i, term: "drinks" },
  { find: /^deli$/i, term: "deli" },
  { find: /^prepared foods/i, term: "deli", optional: true },
];

/** Today's departments: those read every run, plus the everyDays ones whose turn it is. */
export function dueDepartments(departments: Department[], day = Math.floor(Date.now() / 86400000), everything = false): Department[] {
  let turn = 0;
  return departments.filter((d) => {
    if (!d.everyDays || d.everyDays <= 1) return true;
    const mine = turn++ % d.everyDays;
    return everything || day % d.everyDays === mine;
  });
}

/** The store's own department links ("Dairy & Eggs" → its page), read once from the storefront. */
export interface DeptLink {
  text: string;
  href: string;
}
export async function storeDepartments(ctx: AdapterContext, site: string): Promise<DeptLink[]> {
  await ctx.pause();
  const res = await openPage(ctx.page, site);
  await ctx.checkBlocked(res?.status());
  await ctx.page.waitForSelector('a[href*="/collections/n-"], a[href*="/pages/"]', { timeout: 20000, state: "attached" }).catch(() => null);
  await ctx.pause();
  await ctx.checkBlocked();
  return ctx.page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))
      .map((a) => ({ text: (a.textContent || "").replace(/\s+/g, " ").trim(), href: a.href }))
      .filter((l) => l.text && l.text.length < 40 && /\/(collections|pages)\/[^/]+$/.test(new URL(l.href).pathname))
  );
}

/** The department's sub-collections, from the storefront's own menu and the department page. */
export async function departmentSections(ctx: AdapterContext, site: string, dep: Department, alsoTry: string[] = [], links: DeptLink[] = []): Promise<Section[]> {
  const page = ctx.page;
  const want = dep.parent ?? dep.find;
  // Where department links can be: the storefront (its rows load as you scroll), then a section page we already
  // read (Instacart collection pages list the store's departments down the side).
  const seenLinks = new Set<string>();
  let deptHref: string | null = links.find((l) => want.test(l.text))?.href ?? null;
  if (!deptHref && dep.optional) return [];
  for (const url of deptHref ? [] : [site, ...alsoTry]) {
    await ctx.pause();
    const res = await openPage(page, url);
    await ctx.checkBlocked(res?.status());
    await page.waitForSelector('a[href*="/collections/"]', { timeout: 20000 }).catch(() => null);
    for (let i = 0; i < 6 && !deptHref; i++) {
      const found = await page.evaluate(
        ([src, flags]) => {
          const re = new RegExp(src, flags);
          // Any link with the department's name (Aldi's side list: "Dairy & Eggs", "Bakery & Bread", "Frozen Foods").
          // (No named helper functions in here: tsx wraps them in __name(), which doesn't exist inside the page.)
          const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
          const hit = links.find((x) => {
            const t = (x.textContent || x.getAttribute("aria-label") || "").trim();
            return t.length < 40 && re.test(t) && !/recipe/i.test(x.href);
          });
          return {
            hit: hit ? hit.href : null,
            names: links.map((x) => `${(x.textContent || x.getAttribute("aria-label") || "").trim().slice(0, 30)} → ${new URL(x.href).pathname.split("/").pop()}`),
          };
        },
        [want.source, want.flags] as const
      );
      found.names.forEach((n) => seenLinks.add(n));
      deptHref = found.hit;
      if (deptHref) break;
      // Not a link: a button in the side list. Click it, as a person would, and take the page it opens.
      const button = page.getByRole("button", { name: want }).first();
      if (await button.isVisible().catch(() => false)) {
        await ctx.pause();
        const before = page.url();
        await button.click().catch(() => null);
        await page.waitForURL((u) => u.toString() !== before, { timeout: 15000 }).catch(() => null);
        if (page.url() !== before) {
          deptHref = page.url();
          break;
        }
      }
      await ctx.pause();
      await page.mouse.wheel(0, 2400);
    }
    await ctx.checkBlocked();
    if (deptHref) break;
  }
  if (!deptHref) {
    // Say what the pages did have, so a renamed department can be fixed from one run's output.
    const names = [...seenLinks].filter((t) => t.length > 6).slice(0, 80);
    ctx.log(`${dep.term}: no department link found. Links seen: ${names.join(" | ") || "none"}`);
    return [];
  }
  await ctx.pause();
  const res = await openPage(page, deptHref);
  await ctx.checkBlocked(res?.status());
  await page.waitForSelector('a[href*="/collections/"]', { timeout: 20000 }).catch(() => null);
  // The sub-collections show as rows down the page: scroll a few times so all of their links are there.
  for (let i = 0; i < 6; i++) {
    await ctx.pause();
    await page.mouse.wheel(0, 2400);
  }
  await ctx.checkBlocked();
  const deptSlug = new URL(deptHref).pathname.split("/").pop() ?? "";
  const subs = await page.evaluate(
    ([src, flags]) => {
      const only = src ? new RegExp(src, flags) : null;
      return Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/collections/n-"]'))
        .filter((a) => !a.closest("header, nav")) // the site menu (Shop By Diet, ALDI Brands) is on every page
        .filter((a) => !only || only.test((a.textContent || a.getAttribute("aria-label") || "").trim()) || only.test(a.href))
        .map((a) => new URL(a.href).pathname.split("/").pop() ?? "");
    },
    [dep.parent ? dep.find.source : "", dep.find.flags] as const
  );
  const slugs = [...new Set(subs.filter((s) => s && s !== deptSlug && !MENU_SLUG.test(s) && !skipSlug(s)))];
  // Inside a parent department, nothing matching means it isn't there (never read the whole parent).
  if (dep.parent && !slugs.length) {
    ctx.log(`${dep.term}: no matching collection inside the department`);
    return [];
  }
  // No sub-collections listed: read the department page itself as one section (only a collection page can be).
  if (!slugs.length && !deptSlug.startsWith("n-")) return [];
  return (slugs.length ? slugs : [deptSlug]).map((slug) => ({ slug, term: dep.term }));
}

/** The product ids a section says it has, from its "CollectionProducts" responses. */
export function sectionIds(bodies: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const b of bodies) {
    const s = JSON.stringify(b);
    if (s.includes('"collectionProducts"')) for (const id of s.match(/items_\d+-\d+/g) ?? []) ids.add(id);
  }
  return ids;
}

/**
 * Every product in a section's responses, de-duplicated, filed under the section's term. `only`: the section's own
 * ids, because "Placements" responses also carry products advertised from other departments.
 */
export function sectionResults(bodies: unknown[], term: string, only?: Set<string>): ResultItem[] {
  const seen = new Set<string>();
  const out: ResultItem[] = [];
  for (const body of bodies) {
    for (const it of parseItemsResponse(body)) {
      if (only?.size && !only.has(it.id ?? "")) continue;
      const r = toResult(it, term);
      if (!r || seen.has(r.store_product_id)) continue;
      seen.add(r.store_product_id);
      out.push(r);
    }
  }
  return out;
}

/** How many products the section says it has: the item ids in its "CollectionProducts" response. */
export function sectionSize(bodies: unknown[], location: string | null): number | null {
  let best: number | null = null;
  for (const b of bodies) {
    const s = JSON.stringify(b);
    if (!s.includes('"collectionProducts"')) continue;
    const re = location ? new RegExp(`"items_${location}-\\d+"`, "g") : /"items_\d+-\d+"/g;
    const n = new Set(s.match(re) ?? []).size;
    if (n && (best === null || n > best)) best = n;
  }
  return best;
}

/** The page answered with its product list and the list is empty: the store has nothing there, the site isn't broken. */
export const listedEmpty = (bodies: unknown[]) =>
  sectionIds(bodies).size === 0 && bodies.some((b) => JSON.stringify(b).includes('"collectionProducts":{'));

/** Empty sub-collections only matter when their whole department came back empty. */
export const emptyDepartments = (empty: string[], items: ResultItem[]) =>
  [...new Set(empty)].filter((term) => !items.some((i) => i.term === term));

// ---------------------------------------------------------------- browser part

const isGraphql = (res: Response) => res.url().includes("/graphql");

/**
 * The responses that carry a section's products. "Placements" was missed until 2026-12-23: it delivers more than half
 * of a section (47 of Aldi's 84 vegetables), so sections looked cut short.
 */
const SECTION_OPS = /operationName=(Items|CollectionProducts|Placements)/;

async function searchOnce(page: Page, ctx: AdapterContext, term: string, shops: Set<string>): Promise<unknown[]> {
  const bodies: unknown[] = [];
  const pending: Promise<void>[] = [];
  const onResponse = (res: Response) => {
    if (!isGraphql(res) || res.status() !== 200) return;
    if (/operationName=(SearchResultsPlacements|Items|CollectionProducts)/.test(res.url())) {
      const shop = shopIdOf(res.url());
      if (shop) shops.add(shop);
    }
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
    // Wait for the results themselves: the page keeps polling, so "network idle" always ran out its full timeout.
    const results = page.waitForResponse((r) => isGraphql(r) && /operationName=SearchResultsPlacements/.test(r.url()), { timeout: 20000 }).catch(() => null);
    await box.press("Enter");
    await results;
    await ctx.checkBlocked();
    for (let i = 0; i < 2; i++) {
      await ctx.pause();
      const more = page.waitForResponse((r) => isGraphql(r) && SECTION_OPS.test(r.url()), { timeout: 5000 }).catch(() => null);
      await page.mouse.wheel(0, 1400);
      await more;
    }
  } finally {
    page.off("response", onResponse);
  }
  await Promise.allSettled(pending); // every response fully read before matching
  return bodies;
}

const MAX_SCROLLS = 120; // ~8 products load per scroll; Woodman's 500+ vegetables need ~65

/**
 * Read a whole section (every fruit, every vegetable): open its page and scroll down, at a person's pace, until
 * every listed product is in, or four scrolls in a row bring nothing new. Products are read from the page's own responses, like a search.
 */
async function readSection(page: Page, ctx: AdapterContext, url: string, shops: Set<string>): Promise<unknown[]> {
  const bodies: unknown[] = [];
  const pending: Promise<void>[] = [];
  let seen = 0;
  const onResponse = (res: Response) => {
    if (!isGraphql(res) || res.status() !== 200) return;
    if (!SECTION_OPS.test(res.url())) return;
    const shop = shopIdOf(res.url());
    if (shop) shops.add(shop);
    pending.push(res.json().then((b) => void bodies.push(b), () => {}));
  };
  page.on("response", onResponse);
  try {
    await ctx.pause();
    const res = await openPage(page, url);
    await ctx.checkBlocked(res?.status());
    await page.waitForResponse((r) => isGraphql(r) && /operationName=(Items|CollectionProducts)/.test(r.url()), { timeout: 20000 }).catch(() => null);
    let idle = 0;
    const name = url.split("/").pop();
    const got = new Set<string>(); // products so far
    const listed = new Set<string>(); // what the section says it has
    let parsed = 0; // bodies already counted
    const count = () => {
      for (; parsed < bodies.length; parsed++) {
        for (const id of sectionIds([bodies[parsed]])) listed.add(id);
        for (const it of parseItemsResponse(bodies[parsed])) if (it.id) got.add(it.id);
      }
      return listed.size ? [...listed].filter((id) => got.has(id)).length : got.size;
    };
    for (let i = 0; i < MAX_SCROLLS && idle < 4; i++) {
      await ctx.pause();
      // Wait for the next batch of products, not for the page to go quiet: these storefronts keep polling in the
      // background, so "network idle" never comes and every scroll would sit out the full timeout.
      const batch = page.waitForResponse((r) => isGraphql(r) && SECTION_OPS.test(r.url()), { timeout: 6000 }).catch(() => null);
      await page.mouse.wheel(0, 2400);
      await batch;
      await Promise.allSettled(pending);
      const now = count();
      idle = now > seen ? 0 : idle + 1;
      seen = now;
      if (listed.size && now >= listed.size) break; // everything the section lists
      if (i % 10 === 9) {
        ctx.log(`${name}: scrolled ${i + 1}×, ${now} product(s) so far`);
        await ctx.checkBlocked();
      }
    }
    await ctx.checkBlocked();
  } finally {
    page.off("response", onResponse);
  }
  await Promise.allSettled(pending);
  return bodies;
}

/**
 * Read each section in full (e.g. Fresh Fruit, Fresh Vegetables, Herbs) on an Instacart-run storefront. Returns the
 * prices, and an error note when a section loaded far fewer products than it lists (the rest are still kept).
 */
export async function collectSections(
  ctx: AdapterContext,
  base: string,
  sections: Section[],
  label: string,
  storeId: string
): Promise<{ items: ResultItem[]; error?: string }> {
  const items: ResultItem[] = [];
  const shops = new Set<string>();
  const short: string[] = [];
  const empty: string[] = []; // terms of sub-collections the store lists nothing in (Aldi's frozen broths)
  const seen = new Set<string>(); // a product in two sub-collections (Milk and Organic) is sent once
  for (const section of sections) {
    let bodies: unknown[];
    try {
      bodies = await readSection(ctx.page, ctx, `${base}/collections/${section.slug}`, shops);
    } catch (e) {
      if (e instanceof BlockedError) throw e; // a check stops the store
      ctx.log(`${section.term}: couldn't read ${section.slug} (${(e as Error).message.split("\n")[0]})`);
      short.push(`${section.term}: ${section.slug} didn't load`);
      continue; // a page that wouldn't load costs only its section
    }
    const locations = new Set<string>();
    for (const b of bodies) for (const it of parseItemsResponse(b)) {
      const loc = locationOf(it.id);
      if (loc) locations.add(loc);
    }
    const problem = wrongStore(locations, ctx.store.store_ref, shops, label, storeId);
    if (problem) throw new Error(problem);
    const found = sectionResults(bodies, section.term, sectionIds(bodies));
    const listed = sectionSize(bodies, ctx.store.store_ref?.split(":")[0] ?? null);
    ctx.log(`${section.term}: ${found.length} product(s)${listed ? ` of ${listed} listed` : ""}`);
    if (!found.length && listedEmpty(bodies)) empty.push(section.term);
    else if (!found.length) short.push(`${section.term}: no products (site may have changed)`);
    else if (listed && found.length < listed * 0.8) short.push(`${section.term}: read ${found.length} of ${listed}`);
    for (const it of found) {
      if (seen.has(it.store_product_id)) continue;
      seen.add(it.store_product_id);
      items.push(it);
    }
  }
  for (const term of emptyDepartments(empty, items)) short.push(`${term}: no products listed`);
  return { items, error: short.length ? `sections incomplete (${short.join("; ")})` : undefined };
}

/** Search every watch-list term on an Instacart-run storefront (Aldi, Woodman's) and return matching prices. */
export async function collectInstacart(ctx: AdapterContext, site: string, label: string, storeId: string): Promise<ResultItem[]> {
  {
    const { page } = ctx;
    const first = await openPage(page, site);
    await ctx.checkBlocked(first?.status());
    const all: ResultItem[] = [];
    const locations = new Set<string>();
    const shops = new Set<string>();
    let productsSeen = 0;
    for (const term of ctx.terms) {
      await ctx.pause();
      const bodies = await searchOnce(page, ctx, term, shops);
      for (const b of bodies) for (const it of parseItemsResponse(b)) {
        productsSeen++;
        const loc = locationOf(it.id);
        if (loc) locations.add(loc);
      }
      // Stop before sending anything if the site isn't pricing the owner's store.
      const problem = wrongStore(locations, ctx.store.store_ref, shops, label, storeId);
      if (problem) throw new Error(problem);
      const found = resultsFor(bodies, term);
      ctx.log(`"${term}": ${found.length} matching product(s)`);
      all.push(...found);
    }
    if (locations.size) ctx.log(`priced at ${label} location ${[...locations].join(", ")}, shop ${[...shops].join(", ") || "?"}`);
    if (ctx.terms.length && productsSeen === 0) {
      // Searches returned no product data at all: the site changed, not "Aldi doesn't sell these".
      throw new Error("no product data came back from any search (site may have changed)");
    }
    return all;
  }
}

export const ALDI_SECTIONS: Section[] = [
  { slug: "n-fresh-vegetables-9190", term: "fresh vegetables" },
  { slug: "n-fresh-fruits-35754", term: "fresh fruits" },
  { slug: "n-herbs-26407", term: "fresh herbs" },
];

/**
 * Every run: all of Aldi's fruits, vegetables and herbs (whole sections), then the watch-list searches for
 * everything else. A product found both ways is sent once.
 */
/** Watch-list terms the sections already answered ("onion", "cilantro") are not searched again. */
export function termsLeft(terms: string[], produce: ResultItem[]): string[] {
  return terms.filter((t) => !produce.some((p) => nameMatches(p.name, t)));
}

export async function collectAll(
  ctx: AdapterContext,
  site: string,
  base: string,
  sections: Section[],
  label: string,
  storeId: string,
  departments: Department[] = [...DEPARTMENTS, ...MORE_DEPARTMENTS]
) {
  // Whole departments (Dairy & Eggs, Bakery): their sub-collections join the fixed produce sections.
  const notes: string[] = [];
  const all = [...sections];
  const links = await storeDepartments(ctx, site);
  const collections = new Map<string, number>(); // found per term
  for (const dep of dueDepartments(departments, undefined, ctx.everything)) {
    // A department that can't be found costs only that department; a check on the site still stops the store.
    let found: Section[] = [];
    try {
      found = await departmentSections(ctx, site, dep, sections.slice(0, 1).map((x) => `${base}/collections/${x.slug}`), links);
      found = found.filter((f) => !all.some((a) => a.slug === f.slug)); // ice cream is read before the rest of Frozen
    } catch (e) {
      if (e instanceof BlockedError) throw e;
      ctx.log(`${dep.term}: couldn't open the department (${(e as Error).message})`);
    }
    collections.set(dep.term, (collections.get(dep.term) ?? 0) + found.length);
    if (found.length || !dep.optional) ctx.log(`${dep.term}: ${found.length} collection(s) found${found.length ? ` (${found.map((s) => s.slug).join(", ")})` : ""}`);
    all.push(...found);
  }
  for (const [term, n] of collections) if (!n) notes.push(`${term}: department not found on the storefront (site may have changed)`);
  const produce = await collectSections(ctx, base, all, label, storeId);
  if (produce.error) notes.push(produce.error);
  // Only search for what the sections don't cover (rice, dal, paneer, spices, …).
  const left = termsLeft(ctx.terms, produce.items);
  if (ctx.terms.length) ctx.log(`watch list: ${ctx.terms.length - left.length} item(s) already found in produce, searching ${left.length}`);
  const searched = left.length ? await collectInstacart({ ...ctx, terms: left }, site, label, storeId) : [];
  const have = new Set(produce.items.map((i) => i.store_product_id));
  const items = [...produce.items, ...searched.filter((i) => !have.has(i.store_product_id))];
  return { items, error: notes.length ? notes.join("; ") : undefined };
}

export const aldiAdapter: StoreAdapter = {
  id: "aldi",
  needsTerms: false, // the produce sections are read even with an empty watch list
  collect: (ctx) => collectAll(ctx, SITE, "https://www.aldi.us/store/aldi", ALDI_SECTIONS, "Aldi", "aldi"),
};
