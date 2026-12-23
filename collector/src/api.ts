// Talks to the Foooood Worker's collector endpoints.

import { API_BASE, adminToken } from "./config";
import type { FlippTile, FlyerPiece, Jobs, StoreResult, TileRead } from "./types";

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${adminToken()}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

export const getJobs = () => call<Jobs>("GET", "/admin/collect/jobs");

export const getWatch = () => call<{ terms: string[] }>("GET", "/admin/watch");

export const updateWatch = (change: { add?: string[]; remove?: string[] }) =>
  call<{ terms: string[] }>("POST", "/admin/watch", change);

export const updateStore = (change: { id: string; store_ref?: string; location_label?: string; enabled?: boolean }) =>
  call<Record<string, unknown>>("POST", "/admin/stores", change);

type ResultReply = { store_id: string; status: string; accepted: number; deals?: number; rejected: string[]; /** Prices that didn't fit in today's database budget. */ deferred?: number };
const RESULT_PART = 1000; // the Worker takes up to 2,500 items per call; whole stores are bigger than that

/** Send a store's results; a big run goes in parts (deals and flyers with the first part), replies added up. */
export async function postResults(result: StoreResult): Promise<ResultReply> {
  if (result.items.length <= RESULT_PART) return call<ResultReply>("POST", "/admin/collect/results", result);
  let total: ResultReply | null = null;
  for (let i = 0; i < result.items.length; i += RESULT_PART) {
    const part: StoreResult = {
      ...result,
      items: result.items.slice(i, i + RESULT_PART),
      deals: i === 0 ? result.deals : undefined,
      flyers: i === 0 ? result.flyers : undefined,
    };
    const reply = await call<ResultReply>("POST", "/admin/collect/results", part);
    total = total
      ? { ...reply, accepted: total.accepted + reply.accepted, deals: (total.deals ?? 0) + (reply.deals ?? 0), rejected: [...total.rejected, ...reply.rejected], deferred: (total.deferred ?? 0) + (reply.deferred ?? 0) }
      : reply;
  }
  return total!;
}

/** Claude (in the Worker) reads up to 10 Flipp weekly-ad tiles. Stores nothing. */
export const readTiles = (storeId: string, tiles: FlippTile[]) => call<TileRead>("POST", "/admin/collect/flyer/tiles", { store_id: storeId, tiles });

/** Claude (in the Worker) reads one piece of a flyer image. Stores nothing. */
export const readFlyer = (storeId: string, piece: { media_type: string; data: string }) =>
  call<FlyerPiece>("POST", "/admin/collect/flyer/read", { store_id: storeId, ...piece });
