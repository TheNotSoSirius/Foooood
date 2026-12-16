// M2: the two live ways into Foooood. Both read YouTube on demand and cache for at most 30 days.
//   Tonight: recent uploads from the approved channels (cheap: 1 unit per channel, reused for 6 hours)
//   Search:  one search.list call per new query (100/day bucket), reused for 24 hours

import { playlistVideoIds, searchVideoIds, YouTubeError } from "./youtube";
import { addQuota, quotaToday } from "./quota";
import { ApiVideo, DAY, ensureVideos, HOUR, isoAgo, isoIn, isVegRow, loadVideos, PLAYABLE_SQL, toApi, VideoRow } from "./videos";

const UPLOADS_PER_CHANNEL = 10;
const TONIGHT_WINDOW_DAYS = 60;      // only suggest videos published in the last 60 days
const SEARCH_CACHE_HOURS = 24;
export const SEARCH_SOFT_LIMIT = 90; // of YouTube's 100 search.list calls per day; keeps a margin

export class FeedError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const clampLimit = (raw: string | null, dflt: number) => {
  const n = Number(raw ?? dflt);
  return Number.isFinite(n) ? Math.min(50, Math.max(1, Math.floor(n))) : dflt;
};

// ---------------------------------------------------------------- Tonight

interface ChannelRef {
  id: string;
  name: string;
  uploads_playlist_id: string;
  stale: number;
}

/** Parse ?favorites=UC…,UC… (the app keeps the list; the server only uses it for ordering). */
export function parseFavorites(raw: string | null): string[] {
  if (!raw) return [];
  const ids = raw.split(",").map((s) => s.trim()).filter((s) => /^UC[\w-]{22}$/.test(s));
  return [...new Set(ids)].slice(0, 50);
}

export async function tonight(db: D1Database, key: string, limitRaw: string | null, favoritesRaw: string | null = null) {
  const limit = clampLimit(limitRaw, 20);
  const favorites = parseFavorites(favoritesRaw);
  const channels = (
    await db
      .prepare(
        `SELECT id, name, uploads_playlist_id,
                (uploads_checked_at IS NULL OR uploads_checked_at < datetime('now', '-6 hours')) AS stale
           FROM channels
          WHERE approved = 1 AND enabled = 1 AND uploads_playlist_id IS NOT NULL`
      )
      .all<ChannelRef>()
  ).results;

  const warnings: string[] = [];
  const stale = channels.filter((c) => c.stale);
  if (stale.length) {
    const settled = await Promise.allSettled(
      stale.map((c) => playlistVideoIds(c.uploads_playlist_id, key, UPLOADS_PER_CHANNEL))
    );
    await addQuota(db, "units", stale.length);
    const ids: string[] = [];
    const checked: string[] = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") {
        ids.push(...r.value);
        checked.push(stale[i].id);
      } else {
        warnings.push(`${stale[i].name}: ${(r.reason as Error).message}`);
      }
    });
    try {
      await ensureVideos(db, key, ids);
      if (checked.length) {
        await db.batch(
          checked.map((id) =>
            db.prepare("UPDATE channels SET uploads_checked_at = datetime('now') WHERE id = ?1").bind(id)
          )
        );
      }
    } catch (e) {
      warnings.push(`video details: ${(e as Error).message}`);
    }
  }

  // Favorite channels' videos always come first, then everything else; newest first within each group.
  const favMarks = favorites.map((_, i) => `?${i + 4}`).join(",");
  const favFirst = favorites.length ? `(v.channel_id IN (${favMarks})) DESC, ` : "";
  const rows = await db
    .prepare(
      `SELECT v.*, 1 AS approved_channel
         FROM videos v JOIN channels c ON c.id = v.channel_id
        WHERE c.approved = 1 AND c.enabled = 1 AND ${PLAYABLE_SQL} AND v.published_at > ?2
        ORDER BY ${favFirst}v.published_at DESC
        LIMIT ?3`
    )
    .bind(new Date().toISOString(), isoAgo(TONIGHT_WINDOW_DAYS * DAY), limit * 3, ...favorites)
    .all<VideoRow>();
  const veg = rows.results.filter(isVegRow).slice(0, limit);

  return {
    channels_checked: stale.length,
    channels_total: channels.length,
    results: veg.map(toApi),
    warnings,
    quota_today: await quotaToday(db),
  };
}

// ---------------------------------------------------------------- Search

export function normalizeQuery(raw: string | null): string {
  const q = (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (q.length < 2 || q.length > 80) {
    throw new FeedError(400, "invalid_query", "Search for 2 to 80 characters, like “paneer” or “quick dal”.");
  }
  return q;
}

export async function search(db: D1Database, key: string, rawQuery: string | null, limitRaw: string | null) {
  const q = normalizeQuery(rawQuery);
  const limit = clampLimit(limitRaw, 10);
  const now = new Date().toISOString();

  let ids: string[] | null = null;
  const hit = await db
    .prepare("SELECT video_ids FROM search_cache WHERE query = ?1 AND expires_at > ?2")
    .bind(q, now)
    .first<{ video_ids: string }>();
  if (hit) ids = JSON.parse(hit.video_ids) as string[];

  const cached = ids !== null;
  if (!ids) {
    const used = (await quotaToday(db)).search;
    if (used >= SEARCH_SOFT_LIMIT) {
      throw new FeedError(
        429,
        "search_quota_reached",
        "Foooood has used today's YouTube searches. Tonight's picks still work; searching resets at midnight Pacific time."
      );
    }
    try {
      ids = await searchVideoIds(`${q} recipe`, key);
    } catch (e) {
      if (e instanceof YouTubeError && e.status === 403) {
        throw new FeedError(429, "youtube_quota", "YouTube's daily limit was reached. Try again after midnight Pacific time.");
      }
      throw new FeedError(502, "youtube_error", (e as Error).message);
    } finally {
      await addQuota(db, "search");
    }
    await ensureVideos(db, key, ids);
    await db
      .prepare(
        `INSERT INTO search_cache (query, video_ids, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(query) DO UPDATE SET video_ids = excluded.video_ids,
           created_at = excluded.created_at, expires_at = excluded.expires_at`
      )
      .bind(q, JSON.stringify(ids), now, isoIn(SEARCH_CACHE_HOURS * HOUR))
      .run();
  }

  // Approved channels first; otherwise keep YouTube's relevance order.
  const rows = await loadVideos(db, ids);
  const ranked = [...rows.filter((r) => r.approved_channel), ...rows.filter((r) => !r.approved_channel)];
  const results: ApiVideo[] = ranked.slice(0, limit).map(toApi);
  return { query: q, cached, results, quota_today: await quotaToday(db) };
}
