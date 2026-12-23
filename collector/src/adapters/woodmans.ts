// Woodman's Markets, Bloomingdale. Two sources in one run:
//   1. Regular prices: every fruit, vegetable and herb (whole sections, read daily), plus the watch-list searches.
//      shopwoodmans.com is an Instacart storefront like aldi.us, so the Aldi code runs
//      unchanged (collectInstacart). The store must be in IN-STORE mode (shelf prices) at Bloomingdale: store_ref
//      "130842:360246" = location 130842, in-store shop 360246. Picked once with `npm run capture -- woodmans`.
//   2. Sale prices: the store's weekly flyer is a PDF on Google Drive behind a short link that stays the same.
//      Each page goes to the Worker, where Claude reads it (like Patel's flyer); the pages are merged into deals.
//      A flyer is known by its Drive file id + a hash of its bytes, so an unchanged flyer isn't read twice.
// If the shop shows any check, the store stops (BlockedError) as everywhere else. A flyer problem only costs the
// flyer: the shop's prices are still sent, marked with the error.

import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import type { AdapterContext, AdapterOutput, DealItem, FlyerInfo, FlyerPiece, ResultItem, StoreAdapter } from "../types";
import { BlockedError } from "../guard";
import { collectAll, DEPARTMENTS, MORE_DEPARTMENTS, type Department, type Section } from "./aldi";
import { mergePieces } from "./patel";

export const SHOP = "https://shopwoodmans.com/store/woodmans-food-markets/storefront";
const BASE = "https://shopwoodmans.com/store/woodmans-food-markets";
export const WOODMANS_SECTIONS: Section[] = [
  { slug: "n-fresh-vegetables-55064", term: "fresh vegetables" }, // 516 listed on 2026-12-20
  { slug: "n-fresh-fruits-93574", term: "fresh fruits" },
  { slug: "n-herbs-14804", term: "fresh herbs" },
];
/** Woodman's is huge: produce, dairy, bakery and ice cream every day, each other food department every third day. */
export const WOODMANS_DEPARTMENTS: Department[] = [...DEPARTMENTS, ...MORE_DEPARTMENTS.map((d) => ({ ...d, everyDays: 3 }))];
export const FLYER_LINK = "http://woodmans.market/BloomingdaleFlyer";
const MAX_PAGES = 24;
const MAX_PAGE_B64 = 11_900_000; // the Worker refuses PDF pages over 12 MB

/** The Google Drive file id in a Drive address ("…/file/d/<id>/view", "…?id=<id>"). */
export function driveFileId(url: string): string | null {
  return /\/file\/d\/([\w-]{20,})/.exec(url)?.[1] ?? /[?&]id=([\w-]{20,})/.exec(url)?.[1] ?? null;
}

/** How the flyer is remembered between runs: same file and same bytes = already read. */
export const flyerKey = (fileId: string, bytes: Uint8Array) =>
  `https://drive.google.com/file/d/${fileId}/view#${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`;

/** One single-page PDF (base64) per page of the flyer. */
export async function splitPdf(bytes: Uint8Array): Promise<string[]> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const count = src.getPageCount();
  if (count === 0) throw new Error("the flyer PDF has no pages");
  if (count > MAX_PAGES) throw new Error(`the flyer PDF has ${count} pages (more than ${MAX_PAGES}): not a weekly flyer?`);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const one = await PDFDocument.create();
    const [page] = await one.copyPages(src, [i]);
    one.addPage(page);
    out.push(Buffer.from(await one.save()).toString("base64"));
  }
  return out;
}

async function fetchFlyer(ctx: AdapterContext): Promise<{ fileId: string; bytes: Uint8Array }> {
  const request = ctx.page.context().request;
  await ctx.pause();
  const link = await request.get(FLYER_LINK, { maxRedirects: 10, timeout: 45_000 });
  const fileId = driveFileId(link.url());
  if (!fileId) throw new Error(`the flyer link didn't lead to a Google Drive file (ended at ${link.url().slice(0, 120)})`);
  await ctx.pause();
  const file = await request.get(`https://drive.google.com/uc?export=download&id=${fileId}`, { maxRedirects: 10, timeout: 90_000 });
  const bytes = new Uint8Array(await file.body());
  if (!file.ok() || Buffer.from(bytes.slice(0, 5)).toString() !== "%PDF-") {
    throw new Error(`couldn't download the flyer PDF (HTTP ${file.status()}, ${file.headers()["content-type"] ?? "?"})`);
  }
  return { fileId, bytes };
}

export async function readFlyer(ctx: AdapterContext): Promise<{ deals: DealItem[]; flyers: FlyerInfo[] }> {
  const { fileId, bytes } = await fetchFlyer(ctx);
  const key = flyerKey(fileId, bytes);
  if (!ctx.reread && (ctx.store.known_flyers ?? []).includes(key)) {
    ctx.log("weekly flyer: already read (unchanged)");
    return { deals: [], flyers: [] };
  }
  const pages = await splitPdf(bytes);
  ctx.log(`weekly flyer: ${pages.length} page(s), ${Math.round(bytes.length / 1024)} KB`);
  const pieces: FlyerPiece[] = [];
  for (const [i, data] of pages.entries()) {
    if (data.length > MAX_PAGE_B64) {
      ctx.log(`weekly flyer page ${i + 1}: too large to read (${Math.round(data.length / 1e6)} MB), skipped`);
      continue;
    }
    let piece: FlyerPiece;
    try {
      piece = await ctx.readFlyer({ media_type: "application/pdf", data });
    } catch (e) {
      // A page the Worker finds too large costs only that page; anything else (daily cap, Claude down) stops the flyer.
      if (!/HTTP 413|too large/i.test((e as Error).message)) throw e;
      ctx.log(`weekly flyer page ${i + 1}: refused as too large, skipped`);
      continue;
    }
    ctx.log(`weekly flyer page ${i + 1}: ${piece.items.length} deal(s)`);
    pieces.push(piece);
  }
  if (!pieces.length) throw new Error("no flyer page could be read");
  const merged = mergePieces(key, "Bloomingdale", pieces);
  if (pieces.some((p) => p.is_price_flyer) && merged.deals.length === 0) throw new Error("read the weekly flyer but found no deals");
  ctx.log(`weekly flyer: ${merged.deals.length} deal(s), sale ${merged.info.valid_from ?? "?"} → ${merged.info.valid_to ?? "?"}`);
  return { deals: merged.deals, flyers: [merged.info] };
}

export const woodmansAdapter: StoreAdapter = {
  id: "woodmans",
  needsTerms: false, // the flyer is read even when the watch list is empty
  async collect(ctx): Promise<AdapterOutput> {
    if (!ctx.store.store_ref) throw new Error('set the store first: npm run set-store -- woodmans 130842:360246 "Woodman\'s Bloomingdale (in store)"');
    // All fruits, vegetables and herbs, then the watch-list searches, then the weekly flyer.
    const shop = await collectAll(ctx, SHOP, BASE, WOODMANS_SECTIONS, "Woodman's", "woodmans", WOODMANS_DEPARTMENTS);
    const items: ResultItem[] = shop.items;
    const problems = shop.error ? [shop.error] : [];
    try {
      const { deals, flyers } = await readFlyer(ctx);
      return { items, deals, flyers, error: problems.length ? problems.join("; ") : undefined };
    } catch (e) {
      if (e instanceof BlockedError) throw e;
      problems.push(`weekly flyer: ${(e as Error).message}`);
      return { items, deals: [], flyers: [], error: problems.join("; ") };
    }
  },
};
