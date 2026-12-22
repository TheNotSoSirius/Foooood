// Suggested channels (2026-12-22): big cooking channels with vegetarian recipes (seed/suggested.json, Indian and
// international) that the owner can add from the app's channel list. They're stored as channels with
// suggested = 1, approved = 0, so Tonight fetches nothing from them, until he taps Subscribe.
//   GET  /v1/channels/suggested    the not-yet-subscribed ones, most subscribers first (looks up new seed names)
//   POST /v1/channels/subscribe    {id}: approve it; Tonight reads its uploads on the next load
//   POST /v1/channels/unsubscribe  {id}: back to a suggestion (only channels that came from this list)
// Lookups are by @handle only (1 unit each, never a 100-unit search); subscriber and view counts refresh weekly.

import seed from "../seed/suggested.json";
import { channelLogo, SEARCH_SOFT_LIMIT } from "./feed";
import { addQuota, quotaToday } from "./quota";
import { DAY } from "./videos";
import { channelByHandle, channelsByIds, searchChannelIds, YtChannel } from "./youtube";

interface SeedSuggestion {
  name: string;
  region: "indian" | "international";
  handles: string[];
}
export const seedSuggestions = (seed as { channels: SeedSuggestion[] }).channels;

const LOOKUPS_PER_REQUEST = 30;  // Cloudflare allows 50 outbound calls per request
const RETRY_NOT_FOUND_DAYS = 30; // a handle that didn't resolve is tried again after a month
const STATS_REFRESH_DAYS = 7;

export class SuggestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface Suggestion {
  id: string;
  name: string;
  handle: string | null;
  region: string;
  subscriber_count: number | null;
  view_count: number | null;
  logo_url: string | null;
}

const num = (v: string | undefined) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

async function saveSuggestion(db: D1Database, s: SeedSuggestion, ch: YtChannel | null): Promise<void> {
  const now = new Date().toISOString();
  const statements = [
    db
      .prepare(
        `INSERT INTO channel_suggestions (name, region, channel_id, checked_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(name) DO UPDATE SET region = excluded.region, channel_id = excluded.channel_id, checked_at = excluded.checked_at`
      )
      .bind(s.name, s.region, ch?.id ?? null, now),
  ];
  if (ch) {
    const subs = ch.statistics?.hiddenSubscriberCount ? null : num(ch.statistics?.subscriberCount);
    // A new channel comes in as a suggestion (not approved, nothing fetched). One the owner already has only gets
    // fresher numbers and picture: its approved/suggested flags are left alone.
    statements.push(
      db
        .prepare(
          `INSERT INTO channels
             (id, name, handle, uploads_playlist_id, language, subscriber_count, view_count, logo_url, logo_checked_at,
              seed_name, match_method, approved, enabled, suggested, expires_at, last_fetched_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'handle', 0, 0, 1, datetime('now', '+365 days'), ?9)
           ON CONFLICT(id) DO UPDATE SET
             subscriber_count = excluded.subscriber_count, view_count = excluded.view_count,
             logo_url = COALESCE(excluded.logo_url, channels.logo_url), logo_checked_at = excluded.logo_checked_at`
        )
        .bind(
          ch.id,
          ch.snippet.title,
          ch.snippet.customUrl ?? null,
          ch.contentDetails?.relatedPlaylists?.uploads ?? null,
          s.region === "indian" ? "hi" : "en",
          subs,
          num(ch.statistics?.viewCount),
          channelLogo(ch.snippet.thumbnails),
          now,
          s.name
        )
    );
  }
  await db.batch(statements);
}

export async function suggestedChannels(db: D1Database, key: string): Promise<{ channels: Suggestion[] }> {
  // 1. Look up seed names never tried, not found a month ago, or whose channel row is gone.
  const tried = new Map(
    (await db.prepare("SELECT name, channel_id, checked_at FROM channel_suggestions").all<{ name: string; channel_id: string | null; checked_at: string }>())
      .results.map((r) => [r.name, r])
  );
  const existing = new Set((await db.prepare("SELECT id FROM channels").all<{ id: string }>()).results.map((r) => r.id));
  const retryBefore = new Date(Date.now() - RETRY_NOT_FOUND_DAYS * DAY).toISOString();
  let calls = 0;
  for (const s of seedSuggestions) {
    const t = tried.get(s.name);
    const due = !t || (t.channel_id ? !existing.has(t.channel_id) : t.checked_at < retryBefore);
    if (!due) continue;
    if (calls + s.handles.length > LOOKUPS_PER_REQUEST) break; // the rest next time
    let found: YtChannel | null = null;
    for (const h of s.handles) {
      calls++;
      try {
        found = await channelByHandle(h, key);
      } catch {
        found = null;
      }
      if (found) break;
    }
    await saveSuggestion(db, s, found);
  }

  // 2. Weekly: fresher subscriber and view counts (and pictures) for the suggestions, 1 unit per 50.
  const stale = (
    await db
      .prepare(
        `SELECT id FROM channels WHERE suggested = 1 AND approved = 0
            AND (last_fetched_at IS NULL OR last_fetched_at < datetime('now', '-${STATS_REFRESH_DAYS} days'))`
      )
      .all<{ id: string }>()
  ).results.map((r) => r.id);
  if (stale.length && calls < LOOKUPS_PER_REQUEST) {
    try {
      const { channels, calls: c } = await channelsByIds(stale.slice(0, 50), key);
      calls += c;
      const now = new Date().toISOString();
      if (channels.length) {
        await db.batch(
          channels.map((ch) =>
            db
              .prepare(
                `UPDATE channels SET subscriber_count = ?2, view_count = ?3, logo_url = COALESCE(?4, logo_url),
                        last_fetched_at = ?5, logo_checked_at = ?5, expires_at = datetime('now', '+365 days') WHERE id = ?1`
              )
              .bind(ch.id, ch.statistics?.hiddenSubscriberCount ? null : num(ch.statistics?.subscriberCount),
                    num(ch.statistics?.viewCount), channelLogo(ch.snippet.thumbnails), now)
          )
        );
      }
    } catch {
      // Old numbers are fine for a while; try again on the next open.
    }
  }
  if (calls) await addQuota(db, "units", calls);

  // 3. The suggestions not subscribed yet, biggest first.
  const rows = await db
    .prepare(
      `SELECT c.id, c.name, c.handle, s.region, c.subscriber_count, c.view_count, c.logo_url
         FROM channel_suggestions s JOIN channels c ON c.id = s.channel_id
        WHERE c.suggested = 1 AND c.approved = 0
        ORDER BY COALESCE(c.subscriber_count, -1) DESC, c.name`
    )
    .all<Suggestion>();
  return { channels: rows.results };
}

const channelId = (body: Record<string, unknown>): string => {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!/^UC[\w-]{22}$/.test(id)) throw new SuggestError(400, "id must be a YouTube channel id (UC…)");
  return id;
};

/** Subscribe: only channels from the suggestions list can be added this way. */
export async function subscribe(db: D1Database, body: Record<string, unknown>): Promise<{ ok: true; id: string }> {
  const id = channelId(body);
  const r = await db
    .prepare(
      `UPDATE channels SET approved = 1, enabled = 1, uploads_checked_at = NULL, expires_at = datetime('now', '+30 days')
        WHERE id = ?1 AND suggested = 1 AND uploads_playlist_id IS NOT NULL`
    )
    .bind(id)
    .run();
  if (!r.meta.changes) throw new SuggestError(404, "not one of the suggested channels");
  return { ok: true, id };
}

/** Unsubscribe: a channel added from the suggestions goes back to being a suggestion (its videos leave Tonight). */
export async function unsubscribe(db: D1Database, body: Record<string, unknown>): Promise<{ ok: true; id: string }> {
  const id = channelId(body);
  const r = await db
    .prepare(
      `UPDATE channels SET approved = 0, enabled = 0, expires_at = datetime('now', '+365 days')
        WHERE id = ?1 AND suggested = 1`
    )
    .bind(id)
    .run();
  if (!r.meta.changes) throw new SuggestError(404, "only channels added from the suggestions can be removed here");
  return { ok: true, id };
}

// ---------------------------------------------------------------- channel search (the channel list's search bar)
//   GET /v1/channels/find?q=…   "@handle" → that channel (1 unit); a name → YouTube channel search (1 of the 100
//   daily searches, kept for a day, at most CHANNEL_SEARCHES_PER_DAY a day so recipe Search keeps the rest).
// Channels found are stored as suggestions (suggested = 1, not approved) so Subscribe works for them; ones the
// owner already has keep their flags and only get fresher numbers and picture.

export const CHANNEL_SEARCHES_PER_DAY = 20;
const CHANNEL_SEARCH_HOURS = 24;

export interface FoundChannel extends Omit<Suggestion, "region"> {
  subscribed: boolean;
}

async function storeFound(db: D1Database, channels: YtChannel[]): Promise<void> {
  if (!channels.length) return;
  const now = new Date().toISOString();
  await db.batch(
    channels.map((ch) =>
      db
        .prepare(
          `INSERT INTO channels
             (id, name, handle, uploads_playlist_id, language, subscriber_count, view_count, logo_url, logo_checked_at,
              seed_name, match_method, approved, enabled, suggested, expires_at, last_fetched_at)
           VALUES (?1, ?2, ?3, ?4, 'en', ?5, ?6, ?7, ?8, NULL, 'search', 0, 0, 1, datetime('now', '+30 days'), ?8)
           ON CONFLICT(id) DO UPDATE SET
             subscriber_count = excluded.subscriber_count, view_count = excluded.view_count,
             logo_url = COALESCE(excluded.logo_url, channels.logo_url), logo_checked_at = excluded.logo_checked_at,
             uploads_playlist_id = COALESCE(channels.uploads_playlist_id, excluded.uploads_playlist_id)`
        )
        .bind(
          ch.id,
          ch.snippet.title,
          ch.snippet.customUrl ?? null,
          ch.contentDetails?.relatedPlaylists?.uploads ?? null,
          ch.statistics?.hiddenSubscriberCount ? null : num(ch.statistics?.subscriberCount),
          num(ch.statistics?.viewCount),
          channelLogo(ch.snippet.thumbnails),
          now
        )
    )
  );
}

async function loadFound(db: D1Database, ids: string[]): Promise<FoundChannel[]> {
  if (!ids.length) return [];
  const rows = (
    await db
      .prepare(
        `SELECT id, name, handle, subscriber_count, view_count, logo_url, (approved = 1 AND enabled = 1) AS subscribed
           FROM channels WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(",")})`
      )
      .bind(...ids)
      .all<Omit<FoundChannel, "subscribed"> & { subscribed: number }>()
  ).results;
  const byId = new Map(rows.map((r) => [r.id, { ...r, subscribed: Boolean(r.subscribed) }]));
  return ids.map((id) => byId.get(id)).filter((c): c is FoundChannel => Boolean(c));
}

export async function findChannels(
  db: D1Database,
  key: string,
  rawQuery: string | null
): Promise<{ query: string; source: "handle" | "search" | "cache"; channels: FoundChannel[]; searches_left: number }> {
  const query = (rawQuery ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (query.length < 2) throw new SuggestError(400, "type at least 2 letters");
  const used = (await quotaToday(db)).channel_search;
  const left = Math.max(0, CHANNEL_SEARCHES_PER_DAY - used);

  // "@handle": one exact lookup (1 unit), no search needed.
  if (/^@[\w.\-]{2,60}$/.test(query)) {
    await addQuota(db, "units");
    const ch = await channelByHandle(query, key).catch(() => null);
    if (ch) await storeFound(db, [ch]);
    return { query, source: "handle", channels: ch ? await loadFound(db, [ch.id]) : [], searches_left: left };
  }

  const q = query.toLowerCase();
  const cached = await db
    .prepare("SELECT ids_json FROM channel_searches WHERE q = ?1 AND expires_at > datetime('now')")
    .bind(q)
    .first<{ ids_json: string }>();
  if (cached) return { query, source: "cache", channels: await loadFound(db, JSON.parse(cached.ids_json)), searches_left: left };

  if (left <= 0) throw new SuggestError(429, `${CHANNEL_SEARCHES_PER_DAY} channel searches a day — try again tomorrow, or type the channel's @handle`);
  const quota = await quotaToday(db);
  if (quota.search >= SEARCH_SOFT_LIMIT) throw new SuggestError(429, "YouTube searches are used up for today — try the channel's @handle");

  await addQuota(db, "search");
  await addQuota(db, "channel_search");
  const ids = await searchChannelIds(query, key, 10);
  let channels: YtChannel[] = [];
  if (ids.length) {
    const r = await channelsByIds(ids, key);
    await addQuota(db, "units", r.calls);
    const order = new Map(ids.map((id, i) => [id, i]));
    channels = r.channels.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
    await storeFound(db, channels);
  }
  const found = channels.map((c) => c.id);
  await db
    .prepare(
      `INSERT INTO channel_searches (q, ids_json, expires_at) VALUES (?1, ?2, datetime('now', '+${CHANNEL_SEARCH_HOURS} hours'))
       ON CONFLICT(q) DO UPDATE SET ids_json = excluded.ids_json, expires_at = excluded.expires_at`
    )
    .bind(q, JSON.stringify(found))
    .run();
  return { query, source: "search", channels: await loadFound(db, found), searches_left: left - 1 };
}
