// Counting the rows this Worker reads (2026-12-23), for the Usage screen. Cloudflare bills and limits by rows read, and one
// careless query can read millions. Counts are kept in memory and saved a few thousand at a time, so counting doesn't cost
// a write per request; a little is lost when Cloudflare restarts the Worker. Queries run by hand (wrangler) aren't seen here.

/** Not Cloudflare's limit (25 billion a month on the paid plan): more than this in a day means something reads far too much. */
export const DB_READS_PER_DAY = 5_000_000;
const SAVE_EVERY = 5_000;
const KIND = "db_reads"; // in quota_log, under the UTC day, like db_writes

let pending = 0;
const utcDay = () => new Date().toISOString().slice(0, 10);

/** The same database, counting rows read. */
export function counted(db: D1Database): D1Database {
  const inner = new WeakMap<object, D1PreparedStatement>();
  const add = <T extends { meta?: { rows_read?: number } }>(r: T): T => {
    pending += r?.meta?.rows_read ?? 0;
    return r;
  };
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...p: unknown[]) => wrap(s.bind(...p)),
      all: async () => add(await s.all()),
      run: async () => add(await s.run()),
      // D1's first() runs the whole query too, but doesn't say what it read.
      first: async (col?: string) => {
        const row = (add(await s.all<Record<string, unknown>>()).results?.[0] ?? null) as Record<string, unknown> | null;
        return row && col !== undefined ? row[col] : row;
      },
      raw: (o?: unknown) => (s.raw as (o?: unknown) => unknown)(o),
    } as unknown as D1PreparedStatement;
    inner.set(w, s);
    return w;
  };
  return {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (stmts: D1PreparedStatement[]) => {
      const res = await db.batch(stmts.map((s) => inner.get(s) ?? s));
      res.forEach(add);
      return res;
    },
  } as unknown as D1Database;
}

/** Save the count once enough has built up. Never fails the request it runs in. */
export async function saveReads(db: D1Database, least = SAVE_EVERY): Promise<void> {
  if (pending < Math.max(1, least)) return;
  const n = pending;
  pending = 0;
  try {
    await db
      .prepare("INSERT INTO quota_log (day, kind, count) VALUES (?1, ?2, ?3) ON CONFLICT(day, kind) DO UPDATE SET count = count + excluded.count")
      .bind(utcDay(), KIND, n)
      .run();
  } catch (e) {
    pending += n;
    console.error("rows read not counted", (e as Error).message);
  }
}

export async function readsToday(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT count FROM quota_log WHERE day = ?1 AND kind = ?2").bind(utcDay(), KIND).first<{ count: number }>();
  return (row?.count ?? 0) + pending;
}
