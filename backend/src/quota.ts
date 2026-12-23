// Tracks YouTube quota use per Pacific-time day (YouTube resets quotas at midnight PT).

import { isWriteLimit } from "./writes";

export type QuotaKind = "search" | "units" | "claude" | "flyer" | "match" | "shelf" | "receipt" | "catalog" | "channel_search";

export function ptDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

/** Count a use. Fails when the database can't be written, except for YouTube reads (those cost nothing uncounted). */
export async function addQuota(db: D1Database, kind: QuotaKind, n = 1): Promise<void> {
  try {
    await count(db, kind, n);
  } catch (e) {
    if (kind !== "units" || !isWriteLimit(e)) throw e;
  }
}

async function count(db: D1Database, kind: QuotaKind, n: number): Promise<void> {
  await db
    .prepare(
      "INSERT INTO quota_log (day, kind, count) VALUES (?1, ?2, ?3) " +
        "ON CONFLICT(day, kind) DO UPDATE SET count = count + excluded.count"
    )
    .bind(ptDay(), kind, n)
    .run();
}

export async function quotaToday(db: D1Database): Promise<Record<QuotaKind, number>> {
  const rows = await db
    .prepare("SELECT kind, count FROM quota_log WHERE day = ?1")
    .bind(ptDay())
    .all<{ kind: QuotaKind; count: number }>();
  const out: Record<QuotaKind, number> = { search: 0, units: 0, claude: 0, flyer: 0, match: 0, shelf: 0, receipt: 0, catalog: 0, channel_search: 0 };
  for (const r of rows.results) out[r.kind] = r.count;
  return out;
}
