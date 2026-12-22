// M2: the two live ways into Foooood. Both read YouTube on demand and cache for at most 30 days.
//   Tonight: recent uploads from the approved channels (cheap: 1 unit per channel, reused for 30 minutes; Refresh reads them now)
//   Search:  one search.list call per new query (100/day bucket), reused for 24 hours

import { channelIn, GLOBAL_SCOPE, Scope } from "./scope";
import { channelsByIds, playlistVideoIds, searchVideoIds, YouTubeError } from "./youtube";
import { addQuota, quotaToday } from "./quota";
import { ApiVideo, DAY, ensureVideos, HOUR, isoAgo, isoIn, isVegRow, loadVideos, PLAYABLE_SQL, SearchGroup, toApi, VideoRow } from "./videos";
import { matchesQuery } from "./match";
import { Candidate, ClaudeConfig, EXTRACT_PER_REQUEST, withRecipes } from "./recipes";
import { parseAvoid, topPicks } from "./rank";
import { isDisliked, NO_PREFS, Prefs } from "./prefs";

const UPLOADS_PER_CHANNEL = 50;      // YouTube's most per call, same 1 unit as 10
const TONIGHT_MAX_LIMIT = 150;       // the app asks for up to 150 videos in the list
const OUTBOUND_BUDGET = 45;          // Cloudflare allows 50 outbound calls per request; YouTube calls come first
const UPLOADS_REUSE_MINUTES = 30;    // a channel's uploads are read again after 30 minutes, or on every Refresh (owner, 2026-12-22)
// Safety net for YouTube's 10,000 daily units: past this many, Refresh stops re-reading and channels are reused for
// 3 hours, so the day's units never run out (Tonight keeps working from what was read).
export const UNITS_GUARD = 8500;
const GUARD_REUSE_MINUTES = 180;
const TONIGHT_WINDOW_DAYS = 60;      // only suggest videos published in the last 60 days
const SEARCH_CACHE_HOURS = 24;
export const SEARCH_SOFT_LIMIT = 90; // of YouTube's 100 search.list calls per day; keeps a margin

export class FeedError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const clampLimit = (raw: string | null, dflt: number, max = 50) => {
  const n = Number(raw ?? dflt);
  return Number.isFinite(n) ? Math.min(max, Math.max(1, Math.floor(n))) : dflt;
};

// ---------------------------------------------------------------- Tonight

interface ChannelRef {
  id: string;
  name: string;
  uploads_playlist_id: string;
  stale: number;
  logo_stale: number;
}

const LOGO_RECHECK_DAYS = 7;

/** The channel's picture: the 240px one (sharp at 34pt on 3× screens), https only. */
export const channelLogo = (t: Record<string, { url?: string } | undefined> | undefined): string | null => {
  const url = t?.medium?.url ?? t?.high?.url ?? t?.default?.url;
  return typeof url === "string" && /^https:\/\/[^\s"']{8,600}$/.test(url) ? url : null;
};

/** Reads the pictures of channels not checked this week (1 unit per 50). Returns the YouTube calls made. */
async function refreshChannelLogos(db: D1Database, key: string, ids: string[], warnings: string[]): Promise<number> {
  if (!ids.length) return 0;
  try {
    const { channels, calls } = await channelsByIds(ids, key);
    await addQuota(db, "units", calls);
    const logos = new Map(channels.map((c) => [c.id, channelLogo(c.snippet?.thumbnails)]));
    const now = new Date().toISOString();
    // Every asked-for channel is marked checked, found or not, so a missing one isn't asked about every hour.
    await db.batch(
      ids.map((id) =>
        db
          .prepare("UPDATE channels SET logo_url = COALESCE(?2, logo_url), logo_checked_at = ?3 WHERE id = ?1")
          .bind(id, logos.get(id) ?? null, now)
      )
    );
    return calls;
  } catch (e) {
    warnings.push(`Channel pictures: ${(e as Error).message}`);
    return 1;
  }
}

/** Parse ?favorites=UC…,UC… (the app keeps the list; the server only uses it for ordering). */
export function parseFavorites(raw: string | null): string[] {
  if (!raw) return [];
  const ids = raw.split(",").map((s) => s.trim()).filter((s) => /^UC[\w-]{22}$/.test(s));
  return [...new Set(ids)].slice(0, 50);
}

export async function tonight(
  db: D1Database,
  key: string,
  limitRaw: string | null,
  favoritesRaw: string | null = null,
  topChannelRaw: string | null = null,
  claude: ClaudeConfig = { key: "" },
  avoidRaw: string | null = null,
  prefs: Prefs = NO_PREFS,
  moreRaw: string | null = null,
  freshRaw: string | null = null,
  picksRaw: string | null = null,
  scope: Scope = GLOBAL_SCOPE
) {
  const limit = clampLimit(limitRaw, 20, TONIGHT_MAX_LIMIT);
  let youtubeCalls = 0;
  // The app's Refresh asks for fresh=1: every channel is read from YouTube again now (1 unit each).
  const saving = (await quotaToday(db)).units >= UNITS_GUARD;
  const fresh = freshRaw === "1" && !saving ? 1 : 0;
  const favorites = parseFavorites(favoritesRaw);
  const top = parseFavorites(topChannelRaw)[0] ?? null;
  const channels = (
    await db
      .prepare(
        `SELECT id, name, uploads_playlist_id,
                (logo_checked_at IS NULL OR logo_checked_at < datetime('now', '-${LOGO_RECHECK_DAYS} days')) AS logo_stale,
                (?2 = 1 OR uploads_checked_at IS NULL OR uploads_checked_at < datetime('now', ?1)) AS stale
           FROM channels c
          WHERE ${channelIn("c", 3)} AND uploads_playlist_id IS NOT NULL`
      )
      .bind(`-${saving ? GUARD_REUSE_MINUTES : UPLOADS_REUSE_MINUTES} minutes`, fresh, scope.household)
      .all<ChannelRef>()
  ).results;

  const warnings: string[] = [];
  // Channel pictures for the app, re-read weekly (one call for up to 50 channels).
  youtubeCalls += await refreshChannelLogos(db, key, channels.filter((c) => c.logo_stale).map((c) => c.id), warnings);
  const stale = channels.filter((c) => c.stale);
  if (stale.length) {
    const settled = await Promise.allSettled(
      // Only uploads inside Tonight's 60-day window: older ones would never be shown.
      stale.map((c) => playlistVideoIds(c.uploads_playlist_id, key, UPLOADS_PER_CHANNEL, isoAgo(TONIGHT_WINDOW_DAYS * DAY)))
    );
    await addQuota(db, "units", stale.length);
    youtubeCalls += stale.length;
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
      youtubeCalls += await ensureVideos(db, key, ids);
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

  // The top channel (Your Food Lab) always comes first, then the other favorites, then everything else;
  // newest first within each group. ?4 = top channel (or NULL), ?5… = favorites.
  const favMarks = favorites.map((_, i) => `?${i + 5}`).join(",");
  // ?4 is always in the SQL (comparing to NULL orders nothing) so parameter numbers have no gaps.
  const favFirst = "(v.channel_id = ?4) DESC, " + (favorites.length ? `(v.channel_id IN (${favMarks})) DESC, ` : "");
  const rows = await db
    .prepare(
      `SELECT v.*, 1 AS approved_channel, c.logo_url AS channel_logo
         FROM videos v JOIN channels c ON c.id = v.channel_id
        WHERE ${channelIn("c", favorites.length + 5)} AND ${PLAYABLE_SQL} AND v.published_at > ?2
        ORDER BY ${favFirst}v.published_at DESC
        LIMIT ?3`
    )
    .bind(new Date().toISOString(), isoAgo(TONIGHT_WINDOW_DAYS * DAY), limit * 3, top, ...favorites, scope.household)
    .all<VideoRow>();
  const candidates: Candidate[] = rows.results.filter(isVegRow).map((row) => ({ row }));
  // Claude reads what's left of the outbound budget now; the cron reads the rest within the hour.
  const maxReads = Math.max(0, Math.min(EXTRACT_PER_REQUEST, OUTBOUND_BUDGET - youtubeCalls));
  const { results: listed, claude: claudeOutcome } = await withRecipes(db, claude, candidates, limit, maxReads);

  // M4: Tonight's Top 3, chosen from all verified recipes; they aren't repeated in the list below.
  // ?more=N adds up to N more top dinners from the favorite channels after the Top 3 (the app's swipeable cards).
  const more = Number(moreRaw ?? 0) || 0;
  // ?picks=N: how many Top picks (default 3, at most 10; the app asks for 10).
  const count = Number(picksRaw ?? 0) || undefined;
  const picks = (await topPicks(db, { top, favorites, avoid: parseAvoid(avoidRaw), prefs, more, count, household: scope.household })).map((p) => p.video);
  const pickIds = new Set(picks.map((p) => p.id));
  const results = listed.filter((v) => !pickIds.has(v.id) && !isDisliked(v, prefs.dislikes));

  return {
    channels_checked: stale.length,
    ...(saving ? { saving_quota: true } : {}),
    channels_total: channels.length,
    picks,
    results,
    warnings: claudeOutcome.unavailable
      ? [...warnings, "Recipes are paused (Claude unavailable: check API credits). Showing videos only."]
      : warnings,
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

export const MAX_CHANNEL_SEARCHES = 4;   // top channel + favorites searched individually per query
const PER_CHANNEL_RESULTS = 3;            // how many matches to show from each favorite channel

interface Lookup {
  channel: string | null;                 // null = general YouTube search
  ids: string[] | null;
  cached: boolean;
}

/**
 * Search, in this order:
 *   1. top pick: the best matching video from the top channel (Your Food Lab), if it has one
 *   2. favorites: up to 3 matches from each favorite channel (top channel's other matches first)
 *   3. channel: the owner's other approved channels, from the general search
 *   4. other: everything else from the general search
 * The top channel and favorites are searched *inside* each channel, because a general YouTube search
 * often leaves them out. Each new lookup costs 1 of the 100 daily searches; each is cached for 24 hours.
 */
export async function search(
  db: D1Database,
  key: string,
  rawQuery: string | null,
  limitRaw: string | null,
  favoritesRaw: string | null = null,
  topChannelRaw: string | null = null,
  claude: ClaudeConfig = { key: "" },
  prefs: Prefs = NO_PREFS,
  scope: Scope = GLOBAL_SCOPE
) {
  const q = normalizeQuery(rawQuery);
  const limit = clampLimit(limitRaw, 10);
  const now = new Date().toISOString();
  const top = parseFavorites(topChannelRaw)[0] ?? null;
  const channelOrder = [...new Set([...(top ? [top] : []), ...parseFavorites(favoritesRaw)])].slice(0, MAX_CHANNEL_SEARCHES);
  const favoriteSet = new Set(channelOrder);

  // Top channel first so it is the last thing dropped when the day's searches run low.
  const lookups: Lookup[] = [
    ...channelOrder.slice(0, 1).map((c) => ({ channel: c, ids: null, cached: false })),
    { channel: null, ids: null, cached: false },
    ...channelOrder.slice(1).map((c) => ({ channel: c, ids: null, cached: false })),
  ];
  const cacheKey = (l: Lookup) => (l.channel ? `ch:${l.channel}|${q}` : q);

  for (const l of lookups) {
    const hit = await db
      .prepare("SELECT video_ids FROM search_cache WHERE query = ?1 AND expires_at > ?2")
      .bind(cacheKey(l), now)
      .first<{ video_ids: string }>();
    if (hit) {
      l.ids = JSON.parse(hit.video_ids) as string[];
      l.cached = true;
    }
  }

  const warnings: string[] = [];
  const pending = lookups.filter((l) => !l.ids);
  if (pending.length) {
    const budget = SEARCH_SOFT_LIMIT - (await quotaToday(db)).search;
    if (budget <= 0 && pending.length === lookups.length) {
      throw new FeedError(
        429,
        "search_quota_reached",
        "Foooood has used today's YouTube searches. Tonight's picks still work; searching resets at midnight Pacific time."
      );
    }
    const toRun = pending.slice(0, Math.max(0, budget));
    if (toRun.length < pending.length) warnings.push("Some channels weren't searched: today's YouTube searches are almost used up.");
    let youtubeQuota = false;
    for (const l of toRun) {
      try {
        l.ids = l.channel
          ? await searchVideoIds(q, key, 5, l.channel)
          : await searchVideoIds(`${q} recipe`, key);
      } catch (e) {
        if (e instanceof YouTubeError && e.status === 403) youtubeQuota = true;
        else warnings.push(`search failed${l.channel ? " for one channel" : ""}: ${(e as Error).message}`);
        continue;
      } finally {
        await addQuota(db, "search");
      }
      await db
        .prepare(
          `INSERT INTO search_cache (query, video_ids, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(query) DO UPDATE SET video_ids = excluded.video_ids,
             created_at = excluded.created_at, expires_at = excluded.expires_at`
        )
        .bind(cacheKey(l), JSON.stringify(l.ids), now, isoIn(SEARCH_CACHE_HOURS * HOUR))
        .run();
    }
    if (lookups.every((l) => !l.ids)) {
      if (youtubeQuota) {
        throw new FeedError(429, "youtube_quota", "YouTube's daily limit was reached. Try again after midnight Pacific time.");
      }
      throw new FeedError(502, "youtube_error", warnings.join("; ") || "YouTube search failed.");
    }
    if (youtubeQuota) warnings.push("YouTube's daily limit was reached; some results may be missing.");
  }

  const allIds = lookups.flatMap((l) => l.ids ?? []);
  await ensureVideos(db, key, allIds);

  const seen = new Set<string>();
  const out: Candidate[] = [];
  const add = (v: VideoRow, group: SearchGroup) => {
    if (seen.has(v.id)) return;
    seen.add(v.id);
    out.push({ row: v, group });
  };

  // 1 + 2: top channel and favorites, searched inside each channel; only real matches count.
  const perChannel = new Map<string, VideoRow[]>();
  for (const l of lookups.filter((x) => x.channel && x.ids)) {
    const rows = (await loadVideos(db, l.ids!, scope.household)).filter(
      (v) => v.channel_id === l.channel && matchesQuery(q, v.title, v.description)
    );
    perChannel.set(l.channel!, rows);
  }
  if (top) {
    const first = perChannel.get(top)?.[0];
    if (first) add(first, "top_pick");
  }
  for (const c of channelOrder) {
    for (const v of (perChannel.get(c) ?? []).filter((x) => !seen.has(x.id)).slice(0, PER_CHANNEL_RESULTS)) {
      add(v, "favorite");
    }
  }

  // 3 + 4: general search. A favorite channel's video found here also goes with the favorites.
  const general = lookups.find((l) => !l.channel)?.ids ?? [];
  const generalRows = await loadVideos(db, general, scope.household);
  for (const v of generalRows) if (favoriteSet.has(v.channel_id)) add(v, "favorite");
  let extra = 0;
  for (const v of [...generalRows.filter((r) => r.approved_channel), ...generalRows.filter((r) => !r.approved_channel)]) {
    if (seen.has(v.id) || extra >= limit) continue;
    add(v, v.approved_channel ? "channel" : "other");
    extra++;
  }

  // Keep the section order stable even if a favorite turned up late.
  const rank: Record<SearchGroup, number> = { top_pick: 0, favorite: 1, channel: 2, other: 3 };
  out.sort((a, b) => rank[a.group!] - rank[b.group!]);

  // Claude reads the ones not read yet; only verified vegetarian/egg recipes are shown.
  const { results: read, claude: claudeOutcome } = await withRecipes(db, claude, out, out.length);
  const results = read.filter((v) => !isDisliked(v, prefs.dislikes));
  if (claudeOutcome.unavailable) warnings.push("Recipes are paused (Claude unavailable: check API credits). Showing videos only.");

  return {
    query: q,
    cached: lookups.every((l) => l.cached),
    results,
    warnings,
    quota_today: await quotaToday(db),
  };
}
