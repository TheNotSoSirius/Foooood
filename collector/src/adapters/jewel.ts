// Jewel-Osco: its own site and its Instacart storefront both block automated browsers, so the collector does NOT use
// them. Instead it reads Jewel's weekly ad from Flipp, the weekly-ad app that publishes it for the owner's ZIP:
//   1. Open flipp.com once (like a visitor), then ask Flipp's web API for the ads near the ZIP, the same requests
//      the Flipp page makes: /api/flipp/data?postal_code=… lists the flyers, /flyers/<id>/flyer_items lists items.
//   2. Pick Jewel-Osco's current "Weekly Ad"; skip it if an earlier run already read it (unless --reread).
//   3. Items list a name and a price but not the terms (per lb? 10 for $10? card only?), so the backend has Claude
//      read each item's ad tile (by its URL on Flipp's image server), 10 tiles per request. Meat and non-food
//      items are skipped by the backend before anything is read.
// Sale prices only: Jewel's regular prices come from receipts (Phase 3).

import type { Page } from "playwright";
import type { AdapterContext, AdapterOutput, DealItem, FlippTile, StoreAdapter, TileDeal } from "../types";

export const FLIPP_HOME = "https://flipp.com/en-us";
export const flippData = (zip: string) => `https://dam.flippenterprise.net/api/flipp/data?locale=en&postal_code=${encodeURIComponent(zip)}`;
export const flippItems = (flyerId: number | string) => `https://dam.flippenterprise.net/api/flipp/flyers/${flyerId}/flyer_items?locale=en`;
export const TILES_PER_READ = 10;
const PARALLEL_READS = 3;

export interface FlippFlyer {
  id: number;
  merchant: string;
  name: string;
  valid_from: string;
  valid_to: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);

/** The merchant's weekly ad running on `today` (YYYY-MM-DD); the newest if two overlap. Specialty flyers are ignored. */
export function pickWeeklyAd(data: unknown, merchant: string, today: string): FlippFlyer | null {
  const flyers = ((data as { flyers?: FlippFlyer[] })?.flyers ?? []).filter(
    (f) =>
      norm(f.merchant ?? "") === norm(merchant) &&
      /weekly ad/i.test(f.name ?? "") &&
      (day(f.valid_from) ?? "9999") <= today &&
      today <= (day(f.valid_to) ?? "0000")
  );
  return flyers.sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0] ?? null;
}

/** Items with a plain listed price and a tile image. (Price-less items are BOGO / % off deals.) */
export function tilesFrom(items: unknown): FlippTile[] {
  const list = Array.isArray(items) ? items : [];
  const out: FlippTile[] = [];
  const seen = new Set<string>();
  for (const it of list as { id?: number; name?: string; price?: string; cutout_image_url?: string }[]) {
    const price = Number(it?.price);
    if (!it?.id || !it.name?.trim() || !(price > 0) || !it.cutout_image_url?.startsWith("https://f.wishabi.net/")) continue;
    const id = String(it.id);
    if (seen.has(id)) continue;
    seen.add(id);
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

async function getJson(page: Page, ctx: AdapterContext, url: string): Promise<unknown> {
  const res = await page.request.get(url, { headers: { accept: "application/json" }, timeout: 60_000 });
  if (res.status() === 403 || res.status() === 429) await ctx.checkBlocked(res.status());
  if (!res.ok()) throw new Error(`Flipp answered ${res.status()} for ${url.split("?")[0]}`);
  return res.json();
}

export const jewelAdapter: StoreAdapter = {
  id: "jewel",
  needsTerms: false,
  async collect(ctx: AdapterContext): Promise<AdapterOutput> {
    const merchant = ctx.store.store_ref || "Jewel-Osco";
    const zip = ctx.store.zip || "60188";
    await ctx.pause();
    const res = await ctx.page.goto(FLIPP_HOME, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await ctx.checkBlocked(res?.status());

    await ctx.pause();
    const flyer = pickWeeklyAd(await getJson(ctx.page, ctx, flippData(zip)), merchant, chicagoToday());
    if (!flyer) throw new Error(`no current ${merchant} weekly ad on Flipp for ${zip}`);
    const url = flippItems(flyer.id);
    const dates = `${day(flyer.valid_from)} → ${day(flyer.valid_to)}`;
    if (!ctx.reread && (ctx.store.known_flyers ?? []).includes(url)) {
      ctx.log(`weekly ad ${dates} already read`);
      return { items: [], deals: [], flyers: [] };
    }

    await ctx.pause();
    const tiles = tilesFrom(await getJson(ctx.page, ctx, url));
    ctx.log(`weekly ad ${dates}: ${tiles.length} priced item(s); reading their tiles…`);
    if (!tiles.length) throw new Error("the weekly ad on Flipp has no priced items (did Flipp change?)");

    const read: TileDeal[] = [];
    const skipped = new Map<string, number>();
    const batches = chunks(tiles, TILES_PER_READ);
    for (const group of chunks(batches, PARALLEL_READS)) {
      for (const r of await Promise.all(group.map((b) => ctx.readTiles(b)))) {
        read.push(...r.items);
        for (const s of r.skipped) skipped.set(s.reason, (skipped.get(s.reason) ?? 0) + 1);
      }
    }
    const deals = toDeals(url, flyer, read);
    const why = [...skipped.entries()].map(([k, v]) => `${v} ${k}`).join(", ");
    ctx.log(`${deals.length} deal(s) from ${batches.length} read(s)${why ? `; skipped ${why}` : ""}`);
    return {
      items: [],
      deals,
      flyers: [{ url, region: `Flipp ${zip}: ${flyer.merchant} ${flyer.name}`, valid_from: day(flyer.valid_from), valid_to: day(flyer.valid_to), items: deals.length }],
    };
  },
};
