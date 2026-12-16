// Shared shapes between the collector and the backend (see backend/src/collect.ts).

import type { Page } from "playwright";

export interface StoreJob {
  id: string;                 // 'aldi', 'patel', 'jewel', 'walmart'
  name: string;
  store_ref: string | null;   // the site's store id, once chosen
  location_label: string | null;
  zip: string | null;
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
}

export type RunStatus = "ok" | "blocked" | "error" | "skipped";

export interface StoreResult {
  run_id: string;
  store_id: string;
  status: RunStatus;
  error?: string | null;
  items: ResultItem[];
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
}

/** One store's scraper. Each lives in src/adapters/<id>.ts with fixture tests. */
export interface StoreAdapter {
  id: string;
  /** Visit the site and return prices for as many terms as possible. Throw BlockedError to stop the store. */
  collect(ctx: AdapterContext): Promise<ResultItem[]>;
}
