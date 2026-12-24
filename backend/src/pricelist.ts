// The finished price list: every product and deal that can be bought now, with its item name, built once and kept in
// Cloudflare KV until something changes. Building it reads every product (~100,000 rows); using it reads one row.
//   - Everything that saves prices, deals or product names adds `priceListChanged` to the same batch.
//   - The version is <deploy>.<changes>.<Chicago day>: a new deploy (say, a stricter meat filter), a change, or a new
//     day (deals end) means the next load builds a new list first. A load never gets an outdated one.
//   - No KV, or KV failing: the list is built from the database, as before.

import { chicagoDay } from "./flyer";

export interface PriceListStore {
  kv?: KVNamespace;
  /** This deploy's id. */
  deploy?: string;
}

const KEEP_SECONDS = 3 * 86400; // lists nobody can ask for any more clear themselves

/** Goes in the same batch as the change itself, so a saved price can't be missed. */
export const priceListChanged = (db: D1Database) => db.prepare("UPDATE price_list SET changes = changes + 1 WHERE id = 1");

export async function priceListState(db: D1Database, store: PriceListStore, now = new Date()) {
  const row = await db.prepare("SELECT changes, built FROM price_list WHERE id = 1").first<{ changes: number; built: string | null }>();
  return { version: `${store.deploy ?? "dev"}.${row?.changes ?? 0}.${chicagoDay(now)}`, built: row?.built ?? null };
}

const pack = (v: unknown) => new Response(new Blob([JSON.stringify(v)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
const unpack = <T>(b: ArrayBuffer) => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).json() as Promise<T>;

/** The list for the current version: from KV when it's there, else built now and kept for the next load. */
export async function priceList<T>(db: D1Database, store: PriceListStore | undefined, build: () => Promise<T>): Promise<T> {
  const kv = store?.kv;
  if (!kv) return build();
  // Read the version before the products: a change made while building leaves the new list outdated, never unnoticed.
  const { version, built } = await priceListState(db, store);
  const key = `prices:${version}`;
  if (built === version) {
    try {
      const kept = await kv.get(key, "arrayBuffer");
      if (kept) return await unpack<T>(kept);
    } catch (e) {
      console.error("price list: couldn't read the kept copy", (e as Error).message);
    }
  }
  const list = await build();
  try {
    await kv.put(key, await pack(list), { expirationTtl: KEEP_SECONDS });
    await db.prepare("UPDATE price_list SET built = ?1 WHERE id = 1").bind(version).run();
  } catch (e) {
    console.error("price list: couldn't keep the copy", (e as Error).message);
  }
  return list;
}
