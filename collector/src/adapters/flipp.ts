// Stores whose own sites block automated browsers (Jewel-Osco: its site and Instacart; Walmart: "Robot or human"),
// so the collector does NOT use them. Instead it reads the store's ad from Flipp, the weekly-ad app that publishes
// it for the owner's ZIP (Jewel: "Weekly Ad"; Walmart: "Flyer"):
//   1. Open Flipp's weekly-ads page for the ZIP (where entering a ZIP on flipp.com leads) like a visitor, and read
//      the answers the page itself gets from Flipp's web API: /api/flipp/data?postal_code=… lists the ads near the
//      ZIP; then open the Jewel ad's link, whose page loads /flyers/<id>/flyer_items (the ad's items).
//   2. Pick Jewel-Osco's current "Weekly Ad"; skip it if an earlier run already read it (unless --reread).
//   3. Items list a name and a price but not the terms (per lb? 10 for $10? card only?), so the backend has Claude
//      read each item's ad tile (by its URL on Flipp's image server), 10 tiles per request. Meat and non-food
//      items are skipped by the backend before anything is read.
// Ad prices only: these stores' regular prices come from receipts (Phase 3).

import type { Page } from "playwright";
import type { AdapterContext, AdapterOutput, DealItem, FlippTile, StoreAdapter, TileDeal } from "../types";

export const flippAdsPage = (zip: string) => `https://flipp.com/en-us/weekly_ads?postal_code=${encodeURIComponent(zip)}`;
export const flippData = (zip: string) => `https://dam.flippenterprise.net/api/flipp/data?locale=en&postal_code=${encodeURIComponent(zip)}`;
export const flippItems = (flyerId: number | string) => `https://dam.flippenterprise.net/api/flipp/flyers/${flyerId}/flyer_items?locale=en`;
export const TILES_PER_READ = 10;
// Claude fetches the tile images itself, and its URL fetching is limited to 100 images a minute: one read of
// 10 tiles at a time, started at least 7 s apart (≤ ~86 images a minute), and a wait + retry if it's hit anyway.
export const READ_SPACING_MS = 7_000;
const RATE_LIMIT_WAIT_MS = 65_000;
const RATE_LIMIT_RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const isRateLimit = (e: unknown) => /\b429\b|rate limit/i.test(String((e as Error)?.message ?? e));

/** Read batches one by one, spaced out; on Claude's rate limit, wait a minute and retry the same batch. */
export async function readPaced<B, R>(batches: B[], read: (b: B) => Promise<R>, spacingMs = READ_SPACING_MS, waitMs = RATE_LIMIT_WAIT_MS, log = (_: string) => {}) {
  const out: R[] = [];
  for (const [i, b] of batches.entries()) {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        out.push(await read(b));
        break;
      } catch (e) {
        if (!isRateLimit(e) || attempt >= RATE_LIMIT_RETRIES) throw e;
        log(`Claude's rate limit reached at read ${i + 1}/${batches.length}; waiting ${Math.round(waitMs / 1000)} s`);
        await sleep(waitMs);
      }
    }
    if (i < batches.length - 1) await sleep(Math.max(0, spacingMs - (Date.now() - started)));
  }
  return out;
}

export interface FlippFlyer {
  id: number;
  merchant: string;
  name: string;
  valid_from: string;
  valid_to: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);

/** The merchant's ad running on `today` (YYYY-MM-DD) whose name matches; the newest if two overlap. */
export function pickWeeklyAd(data: unknown, merchant: string, today: string, adName: RegExp = /weekly ad/i): FlippFlyer | null {
  const flyers = ((data as { flyers?: FlippFlyer[] })?.flyers ?? []).filter(
    (f) =>
      norm(f.merchant ?? "") === norm(merchant) &&
      adName.test(f.name ?? "") &&
      (day(f.valid_from) ?? "9999") <= today &&
      today <= (day(f.valid_to) ?? "0000")
  );
  return flyers.sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0] ?? null;
}

/** Items with a plain listed price and a tile image, once each (ads repeat items on several pages).
 *  (Price-less items are BOGO / % off deals.) */
export function tilesFrom(items: unknown): FlippTile[] {
  const list = Array.isArray(items) ? items : [];
  const out: FlippTile[] = [];
  const seen = new Set<string>();
  for (const it of list as { id?: number; name?: string; price?: string; cutout_image_url?: string }[]) {
    const price = Number(it?.price);
    if (!it?.id || !it.name?.trim() || !(price > 0) || !it.cutout_image_url?.startsWith("https://f.wishabi.net/")) continue;
    const id = String(it.id);
    const same = `${norm(it.name)}|${price}`;
    if (seen.has(id) || seen.has(same)) continue;
    seen.add(id);
    seen.add(same);
    out.push({ id, name: it.name.trim().replace(/\s+/g, " "), price: String(it.price), image_url: it.cutout_image_url });
  }
  return out;
}

export const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Deals carry the flyer's dates (the tile reading doesn't). */
export function toDeals(flyerUrl: string, flyer: FlippFlyer, read: TileDeal[]): DealItem[] {
  return read.map(({ tile_id: _id, ...d }) => ({ ...d, flyer_url: flyerUrl, valid_from: day(flyer.valid_from), valid_to: day(flyer.valid_to) }));
}

const chicagoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

/** Do `action` (a navigation) and return the JSON of the first OK response whose URL passes `test`. */
async function jsonFrom(page: Page, ctx: AdapterContext, test: (url: string) => boolean, action: () => Promise<number | undefined>) {
  const waiting = page.waitForResponse((r) => test(r.url()) && r.status() === 200, { timeout: 60_000 });
  waiting.catch(() => {}); // handled below; avoid an unhandled rejection if the navigation throws first
  await ctx.checkBlocked(await action());
  return (await waiting).json() as Promise<unknown>;
}

const PAGE_TIMEOUT = 60_000;

/** An adapter that reads one merchant's ad from Flipp. store_ref (if set) overrides the Flipp merchant name. */
export function flippAdapter(id: string, defaultMerchant: string, adName: RegExp): StoreAdapter {
  return {
    id,
    needsTerms: false,
    collect: (ctx) => collectFlipp(ctx, ctx.store.store_ref || defaultMerchant, adName),
  };
}

export const jewelAdapter = flippAdapter("jewel", "Jewel-Osco", /weekly ad/i);
export const walmartAdapter = flippAdapter("walmart", "Walmart", /flyer|weekly ad/i);

async function collectFlipp(ctx: AdapterContext, merchant: string, adName: RegExp): Promise<AdapterOutput> {
  {
    const zip = ctx.store.zip || "60188";
    const page = ctx.page;
    await ctx.pause();
    let data: unknown;
    try {
      data = await jsonFrom(
        page,
        ctx,
        (u) => u.includes("/api/flipp/data?") && u.includes(`postal_code=${zip}`),
        async () => (await page.goto(flippAdsPage(zip), { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT }))?.status()
      );
    } catch (e) {
      if ((e as Error).name === "BlockedError") throw e;
      throw new Error(`Flipp's weekly-ads page didn't load the ads for ${zip} (did Flipp change?)`);
    }
    const flyer = pickWeeklyAd(data, merchant, chicagoToday(), adName);
    if (!flyer) throw new Error(`no current ${merchant} ad on Flipp for ${zip}`);
    const url = flippItems(flyer.id);
    const dates = `${day(flyer.valid_from)} → ${day(flyer.valid_to)}`;
    if (!ctx.reread && (ctx.store.known_flyers ?? []).includes(url)) {
      ctx.log(`${flyer.name} ${dates} already read`);
      return { items: [], deals: [], flyers: [] };
    }

    // Open the ad the way a visitor would (its link on the page) and read the item list the page loads.
    await ctx.pause();
    const href = await page
      .locator(`a[href*="/weekly_ad/${flyer.id}"]`)
      .first()
      .getAttribute("href", { timeout: 15_000 })
      .catch(() => null);
    const adUrl = href ? new URL(href, page.url()).toString() : `https://flipp.com/en-us/weekly_ad/${flyer.id}?postal_code=${zip}`;
    const tiles = tilesFrom(
      await jsonFrom(page, ctx, (u) => u.includes(`/flyers/${flyer.id}/flyer_items`), async () =>
        (await page.goto(adUrl, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT }))?.status()
      )
    );
    ctx.log(`${flyer.name} ${dates}: ${tiles.length} priced item(s); reading their tiles…`);
    if (!tiles.length) throw new Error(`the ${merchant} ad on Flipp has no priced items (did Flipp change?)`);

    const read: TileDeal[] = [];
    const skipped = new Map<string, number>();
    const batches = chunks(tiles, TILES_PER_READ);
    for (const r of await readPaced(batches, (b) => ctx.readTiles(b), READ_SPACING_MS, RATE_LIMIT_WAIT_MS, ctx.log)) {
      read.push(...r.items);
      for (const s of r.skipped) skipped.set(s.reason, (skipped.get(s.reason) ?? 0) + 1);
    }
    const deals = toDeals(url, flyer, read);
    const why = [...skipped.entries()].map(([k, v]) => `${v} ${k}`).join(", ");
    ctx.log(`${deals.length} deal(s) from ${batches.length} read(s)${why ? `; skipped ${why}` : ""}`);
    return {
      items: [],
      deals,
      flyers: [{ url, region: `Flipp ${zip}: ${flyer.merchant} ${flyer.name}`, valid_from: day(flyer.valid_from), valid_to: day(flyer.valid_to), items: deals.length }],
    };
  }
}
