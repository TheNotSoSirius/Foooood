// The owner view (2026-12-22): how much of everything was used today, per household, the last 7 days, and an
// estimated Claude cost (from the text sent to and from Claude, counted per call).
//   GET /v1/household/usage   (the owner household's main device only)

import { HOUSEHOLD_CAPS, HouseholdError, type DeviceAuth } from "./household";
import { ptDay, quotaToday } from "./quota";
import { DB_READS_PER_DAY, readsToday } from "./reads";
import { DB_WRITES_PER_DAY, writesToday } from "./writes";
import { HOUSEHOLD_CHANNEL_LIMIT } from "./scope";

/** US dollars per million tokens (input, output). Unknown models are priced like the default. */
const PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5],
};
const DEFAULT_PRICE: [number, number] = [0.1, 0.5];
export const YOUTUBE_UNITS_PER_DAY = 10_000;
export const YOUTUBE_SEARCHES_PER_DAY = 100;
const WARN_AT = 0.8;

export interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
}

/** Called after every Claude answer. Never throws: counting must not break the call it counts. */
export async function recordClaude(db: D1Database | undefined, kind: string, model: string, usage: ClaudeUsage | undefined) {
  if (!db || !usage) return;
  try {
    await db
      .prepare(
        `INSERT INTO claude_usage (day, kind, model, calls, input_tokens, output_tokens) VALUES (?1, ?2, ?3, 1, ?4, ?5)
         ON CONFLICT(day, kind, model) DO UPDATE SET calls = calls + 1,
           input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`
      )
      .bind(ptDay(), kind.slice(0, 40), model.slice(0, 60), usage.input_tokens ?? 0, usage.output_tokens ?? 0)
      .run();
  } catch (e) {
    console.log("claude usage not recorded", (e as Error).message);
  }
}

const cost = (model: string, input: number, output: number) => {
  const [pi, po] = PRICES[model] ?? DEFAULT_PRICE;
  return (input * pi + output * po) / 1_000_000;
};
const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

export interface ClaudeCaps {
  recipe?: string | number;
  flyer?: string | number;
  match?: string | number;
  shelf?: string | number;
  receipt?: string | number;
  catalog?: string | number;
}

export async function ownerUsage(db: D1Database, auth: DeviceAuth | null, caps: ClaudeCaps = {}) {
  if (!auth) throw new HouseholdError(401, "this needs a device in a household", "device_required");
  if (!auth.is_admin || !auth.is_primary) throw new HouseholdError(403, "only the owner's main device can see usage", "not_admin");
  const today = ptDay();
  const q = await quotaToday(db);
  const num = (v: string | number | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

  // ---- today, across everyone
  const meters = [
    { key: "youtube_units", label: "YouTube reads", used: q.units, limit: YOUTUBE_UNITS_PER_DAY },
    { key: "youtube_searches", label: "YouTube searches", used: q.search, limit: YOUTUBE_SEARCHES_PER_DAY },
    { key: "db_reads", label: "Database rows read", used: await readsToday(db), limit: DB_READS_PER_DAY },
    { key: "db_writes", label: "Prices saved (database rows)", used: await writesToday(db), limit: DB_WRITES_PER_DAY },
    { key: "claude_recipes", label: "Recipe reads (Claude)", used: q.claude, limit: num(caps.recipe, 150) },
    { key: "claude_match", label: "Price matching (Claude)", used: q.match, limit: num(caps.match, 40) },
    { key: "claude_shelf", label: "Shelf life (Claude)", used: q.shelf, limit: num(caps.shelf, 20) },
    { key: "claude_receipt", label: "Receipt scans (Claude)", used: q.receipt, limit: num(caps.receipt, 10) },
    { key: "claude_flyer", label: "Flyer reads (Claude)", used: q.flyer, limit: num(caps.flyer, 100) },
    { key: "claude_catalog", label: "Product names (Claude)", used: q.catalog, limit: num(caps.catalog, 80) },
  ].map((m) => ({ ...m, share: m.limit ? Math.min(1, m.used / m.limit) : 0 }));
  const warnings = meters.filter((m) => m.share >= WARN_AT).map((m) => `${m.label}: ${m.used} of ${m.limit} today`);

  // ---- Claude cost: today, this month, by kind today
  const rows = (
    await db
      .prepare("SELECT day, kind, model, calls, input_tokens, output_tokens FROM claude_usage WHERE day >= ?1")
      .bind([today.slice(0, 8) + "01", ptDay(new Date(Date.now() - 6 * 86400_000))].sort()[0]) // month start or 7 days ago
      .all<{ day: string; kind: string; model: string; calls: number; input_tokens: number; output_tokens: number }>()
  ).results;
  const monthStart = today.slice(0, 8) + "01";
  let todayUsd = 0;
  let monthUsd = 0;
  const byKind = new Map<string, { kind: string; calls: number; usd: number }>();
  const byDay = new Map<string, number>();
  for (const r of rows) {
    const usd = cost(r.model, r.input_tokens, r.output_tokens);
    if (r.day >= monthStart) monthUsd += usd;
    byDay.set(r.day, (byDay.get(r.day) ?? 0) + usd);
    if (r.day === today) {
      todayUsd += usd;
      const k = byKind.get(r.kind) ?? { kind: r.kind, calls: 0, usd: 0 };
      k.calls += r.calls;
      k.usd += usd;
      byKind.set(r.kind, k);
    }
  }

  // ---- last 7 days
  const days = [...Array(7)].map((_, i) => ptDay(new Date(Date.now() - (6 - i) * 86400_000)));
  const logRows = (
    await db
      .prepare("SELECT day, kind, count FROM quota_log WHERE day >= ?1")
      .bind(days[0])
      .all<{ day: string; kind: string; count: number }>()
  ).results;
  const history = days.map((day) => {
    const of = (kind: string) => logRows.find((r) => r.day === day && r.kind === kind)?.count ?? 0;
    return {
      day,
      youtube_units: of("units"),
      claude_calls: of("claude") + of("match") + of("shelf") + of("receipt") + of("flyer") + of("catalog"),
      claude_usd: round(byDay.get(day) ?? 0),
    };
  });

  // ---- channels and push
  const ch = await db
    .prepare(
      `SELECT COUNT(*) AS followed,
              SUM(CASE WHEN push_expires_at > datetime('now') THEN 1 ELSE 0 END) AS push_on
         FROM channels WHERE approved = 1 AND enabled = 1`
    )
    .first<{ followed: number; push_on: number | null }>();
  const last = await db
    .prepare(
      `SELECT MAX(v.fetched_at) AS at FROM videos v JOIN channels c ON c.id = v.channel_id
        WHERE c.approved = 1 AND c.enabled = 1 AND v.published_at > datetime('now', '-3 days')`
    )
    .first<{ at: string | null }>();

  // ---- each household
  const households = (
    await db
      .prepare(
        `SELECT h.id, h.name, h.zip, h.status, h.is_admin, h.created_at,
                (SELECT COUNT(*) FROM devices d WHERE d.household_id = h.id AND d.revoked_at IS NULL) AS devices,
                (SELECT MAX(d.last_seen_at) FROM devices d WHERE d.household_id = h.id AND d.revoked_at IS NULL) AS last_active,
                (SELECT COUNT(*) FROM household_channels hc WHERE hc.household_id = h.id) AS channels
           FROM households h ORDER BY h.is_admin DESC, h.created_at`
      )
      .all<Record<string, any>>()
  ).results;
  const used = (
    await db
      .prepare("SELECT household_id, kind, count FROM household_quota WHERE day = ?1")
      .bind(today)
      .all<{ household_id: string; kind: string; count: number }>()
  ).results;

  return {
    day: today,
    meters,
    warnings,
    claude_cost: {
      today_usd: round(todayUsd),
      month_usd: round(monthUsd),
      by_kind: [...byKind.values()].map((k) => ({ ...k, usd: round(k.usd) })).sort((a, b) => b.usd - a.usd),
      note: "Estimated from the text sent to and from Claude (counted since 2026-12-22).",
    },
    channels: { followed: ch?.followed ?? 0, push_on: ch?.push_on ?? 0, last_new_video_at: last?.at ?? null },
    households: households.map((h) => ({
      id: h.id,
      name: h.name,
      zip: h.zip,
      status: h.status,
      is_admin: h.is_admin === 1,
      devices: h.devices,
      last_active: h.last_active,
      channels: h.channels,
      channel_limit: h.is_admin === 1 ? null : HOUSEHOLD_CHANNEL_LIMIT,
      usage: Object.entries(HOUSEHOLD_CAPS).map(([kind, cap]) => ({
        kind,
        used: used.find((u) => u.household_id === h.id && u.kind === kind)?.count ?? 0,
        cap,
      })),
    })),
    history,
  };
}
