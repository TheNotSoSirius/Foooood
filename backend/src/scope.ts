// Phase 5 step 2 (H3): whose channel list a request uses.
//   A member device → its household's list (household_channels).
//   No device (before REQUIRE_DEVICE is on) → the owner's household list, or, before any household exists,
//   the old global list (channels.approved).
// channels.approved stays true while at least one household subscribes: it is what the server fetches and reads,
// so a channel two households share is fetched and read once.

import type { DeviceAuth } from "./household";

export interface Scope {
  household: string | null; // null = the old global list
  admin: boolean;           // the owner's household: no channel limit, Refresh any time
}

export const GLOBAL_SCOPE: Scope = { household: null, admin: true };

export const HOUSEHOLD_CHANNEL_LIMIT = 30;   // owner's decision, 2026-12-22 (the owner's household has no limit)
export const ALL_CHANNELS_LIMIT = 300;       // different channels across everyone (keeps hourly reads well under quota)
export const REFRESH_MINUTES = 5;            // a full Refresh at most this often per invited household

export async function scopeOf(db: D1Database, device: DeviceAuth | null): Promise<Scope> {
  if (device) return { household: device.household_id, admin: device.is_admin };
  const owner = await db
    .prepare("SELECT id FROM households WHERE is_admin = 1 ORDER BY created_at LIMIT 1")
    .first<{ id: string }>();
  return { household: owner?.id ?? null, admin: true };
}

/** SQL: channel `alias` is in the scope's list. ?p is bound to scope.household (NULL = the old global list). */
export const channelIn = (alias: string, p: number) =>
  `(${alias}.enabled = 1 AND CASE WHEN ?${p} IS NULL THEN ${alias}.approved = 1 ` +
  `ELSE ${alias}.id IN (SELECT channel_id FROM household_channels WHERE household_id = ?${p}) END)`;

/** SQL: channel `alias` is subscribed in the scope (without the enabled check), for flags. */
export const subscribedIn = (alias: string, p: number) =>
  `(CASE WHEN ?${p} IS NULL THEN (${alias}.approved = 1 AND ${alias}.enabled = 1) ` +
  `ELSE ${alias}.id IN (SELECT channel_id FROM household_channels WHERE household_id = ?${p}) END)`;

/**
 * Statements that take a household's channels away (household deleted): channels nobody else has stop being
 * fetched. Run before deleting the household row.
 */
export function releaseHouseholdChannels(db: D1Database, householdId: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `UPDATE channels SET approved = 0, enabled = 0, expires_at = datetime('now', '+365 days')
          WHERE approved = 1
            AND id IN (SELECT channel_id FROM household_channels WHERE household_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM household_channels o WHERE o.channel_id = channels.id AND o.household_id != ?1)`
      )
      .bind(householdId),
    db.prepare("DELETE FROM household_channels WHERE household_id = ?1").bind(householdId),
  ];
}

/** A Refresh from an invited household is honored at most every REFRESH_MINUTES. True = go ahead. */
export async function allowRefresh(db: D1Database, scope: Scope, now = Date.now()): Promise<boolean> {
  if (!scope.household || scope.admin) return true;
  const row = await db
    .prepare("SELECT last_refresh_at FROM households WHERE id = ?1")
    .bind(scope.household)
    .first<{ last_refresh_at: string | null }>();
  if (row?.last_refresh_at && now - Date.parse(row.last_refresh_at) < REFRESH_MINUTES * 60_000) return false;
  await db.prepare("UPDATE households SET last_refresh_at = ?2 WHERE id = ?1").bind(scope.household, new Date(now).toISOString()).run();
  return true;
}
