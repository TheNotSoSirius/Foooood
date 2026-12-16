// Daily cron: keep YouTube-derived data within the 30-day policy.
//   - delete expired videos (and any recipes extracted from them) and expired searches
//   - refresh approved channels before their data turns 30 days old; drop stale unapproved ones
//   - trim old quota counters

import { channelsByIds } from "./youtube";
import { addQuota } from "./quota";

export interface PurgeSummary {
  videos_deleted: number;
  recipes_deleted: number;
  searches_deleted: number;
  channels_refreshed: number;
  channels_disabled: number;
  channels_deleted: number;
  errors: string[];
}

export async function purge(db: D1Database, key: string): Promise<PurgeSummary> {
  const now = new Date().toISOString();
  const errors: string[] = [];

  const expiredRecipes = `SELECT r.id FROM recipes r JOIN videos v ON v.id = r.video_id WHERE v.expires_at <= ?1`;
  const [, recipes, videos, searches, unapproved] = await db.batch([
    db.prepare(`DELETE FROM recipe_ingredients WHERE recipe_id IN (${expiredRecipes})`).bind(now),
    db.prepare(`DELETE FROM recipes WHERE id IN (${expiredRecipes})`).bind(now),
    db.prepare("DELETE FROM videos WHERE expires_at <= ?1").bind(now),
    db.prepare("DELETE FROM search_cache WHERE expires_at <= ?1").bind(now),
    db.prepare("DELETE FROM channels WHERE approved = 0 AND expires_at <= datetime('now')"),
    db.prepare("DELETE FROM quota_log WHERE day < date('now', '-90 days')"),
  ]);

  // Refresh approved channels whose data expires within 3 days (1 unit per 50 channels).
  let refreshed = 0;
  let disabled = 0;
  const due = (
    await db
      .prepare(
        "SELECT id FROM channels WHERE approved = 1 AND (expires_at IS NULL OR expires_at < datetime('now', '+3 days'))"
      )
      .all<{ id: string }>()
  ).results.map((r) => r.id);
  if (due.length && key) {
    try {
      const { channels, calls } = await channelsByIds(due, key);
      await addQuota(db, "units", calls);
      const found = new Set(channels.map((c) => c.id));
      const stmts = channels.map((c) =>
        db
          .prepare(
            `UPDATE channels SET name = ?2, handle = ?3, uploads_playlist_id = ?4, subscriber_count = ?5,
                    expires_at = datetime('now', '+30 days'), last_fetched_at = datetime('now')
              WHERE id = ?1`
          )
          .bind(
            c.id,
            c.snippet.title,
            c.snippet.customUrl ?? null,
            c.contentDetails?.relatedPlaylists?.uploads ?? null,
            c.statistics?.hiddenSubscriberCount || c.statistics?.subscriberCount == null
              ? null
              : Number(c.statistics.subscriberCount)
          )
      );
      // A channel YouTube no longer returns (deleted or private) is switched off.
      const gone = due.filter((id) => !found.has(id));
      for (const id of gone) stmts.push(db.prepare("UPDATE channels SET enabled = 0 WHERE id = ?1").bind(id));
      if (stmts.length) await db.batch(stmts);
      refreshed = channels.length;
      disabled = gone.length;
    } catch (e) {
      errors.push(`channel refresh: ${(e as Error).message}`);
    }
  }

  const changes = (r: D1Result) => r.meta?.changes ?? 0;
  return {
    videos_deleted: changes(videos),
    recipes_deleted: changes(recipes),
    searches_deleted: changes(searches),
    channels_refreshed: refreshed,
    channels_disabled: disabled,
    channels_deleted: changes(unapproved),
    errors,
  };
}
