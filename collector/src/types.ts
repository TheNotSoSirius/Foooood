// Shared shapes between the collector and the backend (see backend/src/collect.ts).

import type { Page } from "playwright";

export interface StoreJob {
  id: string;                 // 'aldi', 'patel', 'jewel', 'walmart'
  name: string;
  store_ref: string | null;   // the site's store id, once chosen
  location_label: string | null;
  zip: string | null;
  /** Flyer images this store already read recently (the backend skips paying Claude for them twice). */
  known_flyers?: string[];
}

export interface Jobs {
  run_id: string;
  stores: StoreJob[];
  terms: string[];
}

export interface ResultItem {
  term: string;
  store_product_id: string;
  name: string;
  brand?: string | null;
  size_text?: string | null;
  price: number;
  regular_price?: number | null;
  in_stock?: boolean | null;
  url?: string | null;
  /** The product's photo on the store's site. */
  image_url?: string | null;
}

/** One sale item from a flyer (see backend/src/flyer.ts). Price is for `quantity` of `per`. */
export interface FlyerItem {
  name: string;
  variants: string | null;
  size_text: string | null;
  price: number;
  quantity: number;
  per: "lb" | "kg" | "each" | "bunch" | "pack";
  was_price: number | null;
  category: "produce" | "grocery" | "other";
  note?: string | null;
}

/** What Claude read from one piece of a flyer image. */
export interface FlyerPiece {
  is_price_flyer: boolean;
  valid_from: string | null;
  valid_to: string | null;
  items: FlyerItem[];
}

/** One item of a Flipp weekly ad, sent to the backend so Claude can read its ad tile. */
export interface FlippTile {
  id: string;
  name: string;
  price: string;
  image_url: string;
}
export interface TileDeal extends FlyerItem {
  tile_id: string;
}
export interface TileRead {
  items: TileDeal[];
  skipped: { tile_id: string; reason: string }[];
}

export interface DealItem extends FlyerItem {
  flyer_url: string;
  valid_from: string | null;
  valid_to: string | null;
}

/** Every flyer image read in a run (ads too, with 0 items), so the next run can skip it. */
export interface FlyerInfo {
  url: string;
  region: string | null;
  valid_from: string | null;
  valid_to: string | null;
  items: number;
}

export type RunStatus = "ok" | "blocked" | "error" | "skipped";

export interface StoreResult {
  run_id: string;
  store_id: string;
  status: RunStatus;
  error?: string | null;
  items: ResultItem[];
  deals?: DealItem[];
  flyers?: FlyerInfo[];
}

/** Flyer stores return deals instead of (or as well as) term prices. */
export interface AdapterOutput {
  items: ResultItem[];
  deals?: DealItem[];
  flyers?: FlyerInfo[];
  /** Something went wrong but what was collected is still worth keeping: sent with status "error". */
  error?: string;
}

export interface AdapterContext {
  page: Page;
  store: StoreJob;
  terms: string[];
  log: (msg: string) => void;
  /** Wait 2–5 s between requests. Adapters call this before every page load/search. */
  pause: () => Promise<void>;
  /** Throws BlockedError if the page is a CAPTCHA / bot wall / access-denied page. Call after every navigation. */
  checkBlocked: (status?: number) => Promise<void>;
  /** Flyer stores: have the backend (Claude) read one piece of a flyer image, or one page of a PDF flyer. Nothing is stored. */
  readFlyer: (piece: { media_type: "image/jpeg" | "image/png" | "application/pdf"; data: string }) => Promise<FlyerPiece>;
  /** Flipp stores: have the backend (Claude) read up to 10 weekly-ad tiles. Nothing is stored by this call. */
  readTiles: (tiles: FlippTile[]) => Promise<TileRead>;
  /** Read flyers again even if a previous run already read them (--reread). */
  reread: boolean;
  /** Read every department today, not only those whose turn it is (--everything). */
  everything?: boolean;
}

/** One store's scraper. Each lives in src/adapters/<id>.ts with fixture tests. */
export interface StoreAdapter {
  id: string;
  /** False for flyer stores, which don't search for the watch-list terms (default true). */
  needsTerms?: boolean;
  /** Visit the site and return prices for as many terms as possible. Throw BlockedError to stop the store. */
  collect(ctx: AdapterContext): Promise<ResultItem[] | AdapterOutput>;
}
