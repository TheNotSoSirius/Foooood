// Patel Brothers: there is no product catalog online, only weekly sale flyers (images) per region.
//   1. Load the promotions page once and find the block that lists the owner's store (store_ref, e.g. "Schaumburg").
//      That block holds the region's flyer images (Chicagoland: Devon, Niles, Naperville, Schaumburg).
//   2. Skip images an earlier run already read (the backend lists them), unless --reread.
//   3. Open each image in the browser and cut it into overlapping pieces ~1600 px tall: Claude shrinks very tall
//      images until the prices can't be read. A product card cut by one piece's edge is whole in the next.
//   4. The Worker has Claude read each piece; the pieces are merged here (overlaps give duplicates).
// No clicking, searching or crawling: one page load plus the region's images, with pauses.

import type { Page } from "playwright";
import type { AdapterContext, AdapterOutput, DealItem, FlyerInfo, FlyerPiece, StoreAdapter } from "../types";

export const PROMO_URL = "https://www.patelbros.com/store-promotions";
export const SLICE_HEIGHT = 1600;
export const SLICE_OVERLAP = 700; // taller than one product card, so every card is whole in some piece
const MAX_WIDTH = 1400;

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

/**
 * The flyer images for the region that includes `storeName` ("Schaumburg"), from the promotions page HTML.
 * Each region is a `store-promo-list-item` listing its stores (`promo-location-name`) and its images.
 */
export function flyersFromHtml(html: string, storeName: string): { region: string | null; images: string[] } | null {
  const want = storeName.trim().toLowerCase();
  if (!want) return null;
  for (const chunk of html.split(/class="store-promo-list-item\b/).slice(1)) {
    const names = [...chunk.matchAll(/class="promo-location-name"[^>]*>([^<]+)</g)].map((m) => decode(m[1]).toLowerCase());
    if (!names.some((n) => n.includes(want))) continue;
    const region = /<div class="hide">([^<]+)<\/div>/.exec(chunk);
    const images = [...new Set([...chunk.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/g)].map((m) => decode(m[1])))].filter((u) =>
      !/\.svg(\?|$)/i.test(u) && // site icons (footer logo), never a flyer
      /^https:\/\//.test(u)
    );
    return { region: region ? decode(region[1]) : null, images };
  }
  return null;
}

/** Top edges of the pieces for an image this tall: overlapping, the last one flush with the bottom. */
export function sliceOffsets(height: number, slice = SLICE_HEIGHT, overlap = SLICE_OVERLAP): number[] {
  if (height <= slice) return [0];
  const step = slice - overlap;
  const tops: number[] = [];
  for (let y = 0; y + slice < height; y += step) tops.push(y);
  tops.push(height - slice);
  return tops;
}

const key = (d: { name: string; size_text: string | null; price: number; quantity: number }) =>
  `${d.name.toLowerCase().replace(/[^a-z0-9]/g, "")}|${(d.size_text ?? "").toLowerCase().replace(/\s/g, "")}|${d.price}|${d.quantity}`;

/** Most common non-null value (the sale dates are printed in some pieces only). */
const mostCommon = (values: (string | null)[]) => {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/** Merge the pieces of one flyer image: one deal per product, the flyer's dates on every deal. */
export function mergePieces(url: string, region: string | null, pieces: FlyerPiece[]): { deals: DealItem[]; info: FlyerInfo } {
  const validFrom = mostCommon(pieces.map((p) => p.valid_from));
  const validTo = mostCommon(pieces.map((p) => p.valid_to));
  const byKey = new Map<string, DealItem>();
  for (const piece of pieces) {
    for (const it of piece.items) {
      const k = key(it);
      const seen = byKey.get(k);
      if (seen) {
        // Same card read twice (overlap): keep whatever either reading found.
        seen.variants ??= it.variants;
        seen.was_price ??= it.was_price;
        continue;
      }
      byKey.set(k, { ...it, flyer_url: url, valid_from: validFrom, valid_to: validTo });
    }
  }
  const deals = [...byKey.values()];
  return { deals, info: { url, region, valid_from: validFrom, valid_to: validTo, items: deals.length } };
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const shortName = (url: string) => decodeURIComponent(url.split("/").pop() ?? url).replace(/^[0-9a-f]{24}_/, "");

/** Open the image in a blank tab and screenshot it in overlapping pieces (JPEG, base64). */
async function slicesOf(page: Page, url: string): Promise<string[]> {
  const tab = await page.context().newPage();
  try {
    await tab.setViewportSize({ width: MAX_WIDTH, height: SLICE_HEIGHT });
    await tab.setContent(
      `<!doctype html><html><body style="margin:0;background:#fff"><img id="f" style="display:block;max-width:${MAX_WIDTH}px" src="${attr(url)}"></body></html>`
    );
    await tab.waitForFunction(() => (document.getElementById("f") as HTMLImageElement).complete, null, { timeout: 60_000 });
    const size = await tab.evaluate(() => {
      const img = document.getElementById("f") as HTMLImageElement;
      const r = img.getBoundingClientRect();
      return { ok: img.naturalWidth > 0, w: Math.round(r.width), h: Math.round(r.height) };
    });
    if (!size.ok || size.w < 100 || size.h < 100) throw new Error(`couldn't load flyer image ${shortName(url)}`);
    await tab.setViewportSize({ width: size.w, height: Math.min(size.h, SLICE_HEIGHT) });
    const out: string[] = [];
    for (const y of sliceOffsets(size.h)) {
      const buf = await tab.screenshot({
        type: "jpeg",
        quality: 85,
        fullPage: true,
        clip: { x: 0, y, width: size.w, height: Math.min(SLICE_HEIGHT, size.h - y) },
      });
      out.push(buf.toString("base64"));
    }
    return out;
  } finally {
    await tab.close();
  }
}

export const patelAdapter: StoreAdapter = {
  id: "patel",
  needsTerms: false,
  async collect(ctx: AdapterContext): Promise<AdapterOutput> {
    const storeName = ctx.store.store_ref;
    if (!storeName) {
      throw new Error('pick your Patel Brothers store first:  npm run set-store -- patel Schaumburg "Patel Brothers Schaumburg"');
    }
    await ctx.pause();
    const res = await ctx.page.goto(PROMO_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await ctx.checkBlocked(res?.status());
    const found = flyersFromHtml(await ctx.page.content(), storeName);
    if (!found) throw new Error(`couldn't find Patel Brothers ${storeName} on the promotions page (did the site change?)`);
    if (!found.images.length) throw new Error(`no flyer images for ${storeName}'s region on the promotions page`);
    ctx.log(`${found.region ?? "region"}: ${found.images.length} flyer image(s)`);

    const known = new Set(ctx.reread ? [] : ctx.store.known_flyers ?? []);
    const deals: DealItem[] = [];
    const flyers: FlyerInfo[] = [];
    let priceFlyerSeen = false;
    for (const url of found.images) {
      if (known.has(url)) {
        ctx.log(`already read: ${shortName(url)}`);
        continue;
      }
      await ctx.pause();
      const slices = await slicesOf(ctx.page, url);
      const pieces: FlyerPiece[] = [];
      for (const data of slices) pieces.push(await ctx.readFlyer({ media_type: "image/jpeg", data }));
      const merged = mergePieces(url, found.region, pieces);
      priceFlyerSeen ||= pieces.some((p) => p.is_price_flyer);
      const dates = merged.info.valid_to ? `, sale ${merged.info.valid_from ?? "?"} → ${merged.info.valid_to}` : "";
      ctx.log(`${shortName(url)}: ${slices.length} piece(s), ${merged.deals.length} deal(s)${dates}`);
      deals.push(...merged.deals);
      flyers.push(merged.info);
    }
    // A sale flyer with no deals read means the reading broke (ads like the WhatsApp banner legitimately have none).
    const error = priceFlyerSeen && deals.length === 0 ? "read the sale flyer but found no deals" : undefined;
    return { items: [], deals, flyers, error };
  },
};
