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

export const postResults = (result: StoreResult) =>
  call<{ store_id: string; status: string; accepted: number; deals?: number; rejected: string[] }>("POST", "/admin/collect/results", result);

/** Claude (in the Worker) reads up to 10 Flipp weekly-ad tiles. Stores nothing. */
export const readTiles = (storeId: string, tiles: FlippTile[]) => call<TileRead>("POST", "/admin/collect/flyer/tiles", { store_id: storeId, tiles });

/** Claude (in the Worker) reads one piece of a flyer image. Stores nothing. */
export const readFlyer = (storeId: string, piece: { media_type: string; data: string }) =>
  call<FlyerPiece>("POST", "/admin/collect/flyer/read", { store_id: storeId, ...piece });
