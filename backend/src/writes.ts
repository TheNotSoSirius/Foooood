// Cloudflare's free D1 plan allows 100,000 rows written a day (reset at midnight UTC = 6 or 7 pm in Chicago); past that
// every write fails until the reset. On 2026-12-23 the first whole-store price load used it all and took the app down with it.
//   1. Price loads and product naming count their writes and stop early (PRICE_WRITES, NAME_WRITES), leaving the rest
//      of the day's writes for the app: lists, sync, recipes.
//   2. If the limit is reached anyway, `tolerant` lets the app keep reading: bookkeeping writes are skipped.

export const DB_WRITES_PER_DAY = 100_000;
export const PRICE_WRITES = 70_000;
export const NAME_WRITES = 85_000;
const KIND = "db_writes"; // in quota_log, under the UTC day (the other kinds use the Pacific day)

const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

export async function writesToday(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT count FROM quota_log WHERE day = ?1 AND kind = ?2").bind(utcDay(), KIND).first<{ count: number }>())?.count ?? 0;
}

async function addWrites(db: D1Database, n: number): Promise<void> {
  if (n <= 0) return;
  await db
    .prepare("INSERT INTO quota_log (day, kind, count) VALUES (?1, ?2, ?3) ON CONFLICT(day, kind) DO UPDATE SET count = count + excluded.count")
    .bind(utcDay(), KIND, n)
    .run();
}

/** "6 PM": when the day's writes come back, in Chicago time. */
export const resetTime = (now = new Date()) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric" }).format(new Date(Date.parse(utcDay(now)) + 86400000));

export const isWriteLimit = (e: unknown) => /row write limit/i.test(String((e as Error)?.message ?? e));

export const WRITE_LIMIT_MESSAGE = () => `Foooood can't save anything new until ${resetTime()} (its database's daily limit). What's already there still works.`;

/**
 * Run statements about 100 at a time while the day's counted writes stay under `limit`. An entry that is a list (a product
 * and its price history) is never split between batches. `mark` is added to every batch (priceListChanged).
 * Returns how many entries were left out.
 */
export async function batchWithin(
  db: D1Database, entries: (D1PreparedStatement | D1PreparedStatement[])[], limit: number, mark?: D1PreparedStatement
): Promise<number> {
  if (!entries.length) return 0;
  let used = await writesToday(db);
  let counted = 0;
  let done = 0;
  try {
    while (done < entries.length) {
      const part: D1PreparedStatement[] = [];
      let next = done;
      while (next < entries.length && part.length < 99) part.push(...[entries[next++]].flat());
      if (used + part.length * 4 > limit) break; // at most ~4 rows a statement (the row and its indexes)
      const res = await db.batch(mark ? [...part, mark] : part);
      const n = res.reduce((sum, r) => sum + (r.meta?.rows_written ?? 3), 0);
      used += n;
      counted += n;
      done = next;
    }
  } finally {
    await addWrites(db, counted);
  }
  return entries.length - done;
}

/**
 * A database for requests that mostly read: when the day's writes are used up, writes are skipped instead of failing
 * the request. Counters (quota_log, household_quota) still fail, so nothing that costs money runs uncounted.
 */
export function tolerant(db: D1Database): D1Database {
  const raw = new WeakMap<object, D1PreparedStatement>();
  const skipped = () => ({ success: true, results: [], meta: { changes: 0, rows_written: 0 } }) as unknown as D1Result<never>;
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const w = {
      bind: (...p: unknown[]) => wrap(s.bind(...p), sql),
      all: () => s.all(),
      first: (col?: string) => (col === undefined ? s.first() : s.first(col)),
      raw: (o?: unknown) => (s.raw as (o?: unknown) => unknown)(o),
      run: async () => {
        try {
          return await s.run();
        } catch (e) {
          if (!isWriteLimit(e) || /quota/.test(sql)) throw e;
          return skipped();
        }
      },
    } as unknown as D1PreparedStatement;
    raw.set(w, s);
    return w;
  };
  return {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      try {
        return await db.batch(stmts.map((s) => raw.get(s) ?? s));
      } catch (e) {
        if (!isWriteLimit(e)) throw e;
        return stmts.map(skipped);
      }
    },
  } as unknown as D1Database;
}
