// Video cache: store YouTube video data for at most 30 days, and shape it for the app.

import { subscribedIn } from "./scope";
import { parseDuration, videosByIds, YtVideo } from "./youtube";
import { addQuota } from "./quota";
import { isNonVeg } from "./diet";

export const VIDEO_TTL_DAYS = 30;     // YouTube API policy: refresh or delete within 30 days
const STATS_REFRESH_HOURS = 24;       // re-read views/likes for cached videos older than this
const SHORT_MAX_SECONDS = 60;
const D1_MAX_PARAMS = 50;             // stay well under D1's 100 bound parameters per query

export const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();
export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export interface VideoRow {
  id: string;
  channel_id: string;
  channel_title: string | null;
  title: string;
  description: string | null;
  thumbnail_url: string | null;
  duration_seconds: number | null;
  is_short: number;
  view_count: number | null;
  like_count: number | null;
  published_at: string;
  fetched_at: string;
  expires_at: string;
  extraction_status: string;
  extraction_attempts?: number;
  approved_channel?: number | null;
  /** The channel's YouTube picture (joined from channels.logo_url), when known. */
  channel_logo?: string | null;
}

export interface ApiVideo {
  id: string;
  url: string;
  title: string;
  channel: { id: string; title: string | null; approved: boolean; logo_url: string | null };
  thumbnail_url: string | null;
  duration_seconds: number | null;
  views: number | null;
  likes: number | null;
  published_at: string;
  recipe: unknown; // set by withRecipes (src/recipes.ts)
  recipe_status?: string;
  /** Search only: which section the app shows it in. */
  group?: SearchGroup;
}

export type SearchGroup = "top_pick" | "favorite" | "channel" | "other";

export function toApi(v: VideoRow): ApiVideo {
  return {
    id: v.id,
    url: `https://www.youtube.com/watch?v=${v.id}`,
    title: v.title,
    channel: { id: v.channel_id, title: v.channel_title, approved: Boolean(v.approved_channel), logo_url: v.channel_logo ?? null },
    thumbnail_url: v.thumbnail_url,
    duration_seconds: v.duration_seconds,
    views: v.view_count,
    likes: v.like_count,
    published_at: v.published_at,
    recipe: null,
  };
}

const bestThumb = (t: YtVideo["snippet"]["thumbnails"]) =>
  t?.high?.url ?? t?.medium?.url ?? t?.standard?.url ?? t?.default?.url ?? null;

export function isShort(v: YtVideo, seconds: number | null): boolean {
  if (seconds !== null && seconds <= SHORT_MAX_SECONDS) return true;
  return /#shorts?\b/i.test(`${v.snippet.title} ${v.snippet.description ?? ""}`);
}

/** Usable in the app: a real video (not a Short, not a live placeholder), not yet expired, not rejected by M3. */
export const PLAYABLE_SQL =
  "v.is_short = 0 AND COALESCE(v.duration_seconds, 0) > 60 AND v.expires_at > ?1 " +
  "AND v.extraction_status NOT IN ('not_recipe', 'non_veg')";

function chunks<T>(xs: T[], n = D1_MAX_PARAMS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** IDs that are missing from the cache, expired, or have stats older than a day. */
async function idsNeedingFetch(db: D1Database, ids: string[], newOnly = false): Promise<string[]> {
  const fresh = new Set<string>();
  // newOnly: only videos we don't have, or whose copy expires within 3 days (views come from the free feed).
  const now = newOnly ? isoIn(3 * DAY) : new Date().toISOString();
  const statsCutoff = newOnly ? "0000" : isoAgo(STATS_REFRESH_HOURS * HOUR);
  for (const part of chunks(ids)) {
    const marks = part.map((_, i) => `?${i + 3}`).join(",");
    const rows = await db
      .prepare(`SELECT id FROM videos WHERE expires_at > ?1 AND fetched_at > ?2 AND id IN (${marks})`)
      .bind(now, statsCutoff, ...part)
      .all<{ id: string }>();
    for (const r of rows.results) fresh.add(r.id);
  }
  return ids.filter((id) => !fresh.has(id));
}

/** Make sure these videos are cached and fresh; calls videos.list only for the ones that aren't. */
/** Fetches details for videos not stored yet (or with day-old stats). Returns how many YouTube calls it made. */
export async function ensureVideos(db: D1Database, key: string, ids: string[], opts: { newOnly?: boolean } = {}): Promise<number> {
  const unique = [...new Set(ids)];
  const need = await idsNeedingFetch(db, unique, opts.newOnly);
  if (!need.length) return 0;
  const { videos, calls } = await videosByIds(need, key);
  await addQuota(db, "units", calls);
  if (!videos.length) return calls;
  const now = new Date().toISOString();
  const expires = isoIn(VIDEO_TTL_DAYS * DAY);
  await db.batch(
    videos.map((v) => {
      const secs = parseDuration(v.contentDetails?.duration);
      return db
        .prepare(
          `INSERT INTO videos (id, channel_id, channel_title, title, description, thumbnail_url, duration_seconds,
                               is_short, view_count, like_count, published_at, fetched_at, expires_at, extraction_status)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
           ON CONFLICT(id) DO UPDATE SET
             channel_id = excluded.channel_id, channel_title = excluded.channel_title, title = excluded.title,
             description = excluded.description, thumbnail_url = excluded.thumbnail_url,
             duration_seconds = excluded.duration_seconds, is_short = excluded.is_short,
             view_count = excluded.view_count, like_count = excluded.like_count,
             published_at = excluded.published_at, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at,
             extraction_status = CASE WHEN excluded.extraction_status = 'non_veg' THEN 'non_veg'
                                      ELSE videos.extraction_status END`
        )
        .bind(
          v.id,
          v.snippet.channelId,
          v.snippet.channelTitle ?? null,
          v.snippet.title,
          v.snippet.description ?? null,
          bestThumb(v.snippet.thumbnails),
          secs,
          isShort(v, secs) ? 1 : 0,
          v.statistics?.viewCount != null ? Number(v.statistics.viewCount) : null,
          v.statistics?.likeCount != null ? Number(v.statistics.likeCount) : null,
          v.snippet.publishedAt,
          now,
          expires,
          isNonVeg(v.snippet.title, v.snippet.description) ? "non_veg" : "pending"
        );
    })
  );
  return calls;
}

/** Load cached, playable videos by ID, keeping the given order. */
export async function loadVideos(db: D1Database, ids: string[], household: string | null = null): Promise<VideoRow[]> {
  const now = new Date().toISOString();
  const byId = new Map<string, VideoRow>();
  for (const part of chunks([...new Set(ids)])) {
    const marks = part.map((_, i) => `?${i + 3}`).join(",");
    const rows = await db
      .prepare(
        `SELECT v.*, COALESCE(${subscribedIn("c", 2)}, 0) AS approved_channel, c.logo_url AS channel_logo
           FROM videos v LEFT JOIN channels c ON c.id = v.channel_id
          WHERE ${PLAYABLE_SQL} AND v.id IN (${marks})`
      )
      .bind(now, household, ...part)
      .all<VideoRow>();
    for (const r of rows.results) byId.set(r.id, r);
  }
  return ids.map((id) => byId.get(id)).filter((v): v is VideoRow => v !== undefined && isVegRow(v));
}

/** Last line of defence: never serve a row whose text mentions meat or fish, whatever its stored status. */
export const isVegRow = (v: VideoRow) => !isNonVeg(v.title, v.description);
