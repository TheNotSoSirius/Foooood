// Reading channels' new uploads (2026-12-22, to cut YouTube reads by a lot):
//   - a channel's first read: the uploads list (1 unit, 50 videos) so Tonight has its recent videos
//   - after that: the free public feed (15 newest + view counts); the uploads list only if the feed fails
//   - details (length, Shorts) only for videos we don't have yet, or whose data is about to turn 30 days old
// Views of the 15 newest come from the feed, so known videos aren't read again just for their counts.

import { addQuota } from "./quota";
import { ensureVideos, isoAgo, DAY } from "./videos";
import { playlistVideoIds } from "./youtube";
import { FeedEntry, readFeed } from "./ytfeed";

export const UPLOADS_PER_CHANNEL = 50;
export const WINDOW_DAYS = 60;

export interface UploadsChannel {
  id: string;
  name: string;
  uploads_playlist_id: string;
  uploads_checked_at: string | null;
}

export interface UploadsResult {
  checked: number;      // channels read
  units: number;        // YouTube units spent
  outbound: number;     // outbound calls made (Cloudflare's per-request limit)
  feedReads: number;
  warnings: string[];
}

/**
 * Store view counts from feeds for videos we already have (free; the API copy stays the source for the rest). Only when they
 * moved by 5% or more: ranking compares views by order of magnitude, so smaller steps change nothing.
 */
export async function applyFeedViews(db: D1Database, entries: FeedEntry[]): Promise<void> {
  const withViews = entries.filter((e) => e.views != null);
  if (!withViews.length) return;
  await db.batch(withViews.map((e) => db.prepare("UPDATE videos SET view_count = ?2 WHERE id = ?1 AND (view_count IS NULL OR ABS(?2 - view_count) * 20 >= MAX(view_count, 1))").bind(e.videoId, e.views)));
}

export async function readUploads(
  db: D1Database,
  key: string,
  channels: UploadsChannel[],
  opts: { allowApi: boolean }
): Promise<UploadsResult> {
  const since = isoAgo(WINDOW_DAYS * DAY);
  const res: UploadsResult = { checked: 0, units: 0, outbound: 0, feedReads: 0, warnings: [] };
  if (!channels.length) return res;
  type One = { apiIds: string[]; entries: FeedEntry[]; units: number; calls: number; feed: boolean; error?: string };
  const results = await Promise.all(
    channels.map(async (c): Promise<One> => {
      const one: One = { apiIds: [], entries: [], units: 0, calls: 0, feed: false };
      const viaApi = async () => {
        one.units++; // counted even if the call fails
        one.calls++;
        one.apiIds = await playlistVideoIds(c.uploads_playlist_id, key, UPLOADS_PER_CHANNEL, since);
      };
      try {
        // First read: the uploads list gives up to 50 recent videos (the feed only has 15).
        if (!c.uploads_checked_at && opts.allowApi) {
          await viaApi();
          return one;
        }
        try {
          one.calls++;
          one.feed = true;
          one.entries = (await readFeed(c.id)).filter((e) => !e.published || e.published > since);
        } catch (e) {
          if (!opts.allowApi) throw e;
          await viaApi();
        }
      } catch (e) {
        one.error = (e as Error).message;
      }
      return one;
    })
  );
  const apiIds: string[] = [];
  const entries: FeedEntry[] = [];
  const checked: string[] = [];
  results.forEach((r, i) => {
    res.units += r.units;
    res.outbound += r.calls;
    if (r.feed) res.feedReads++;
    if (r.error) {
      res.warnings.push(`${channels[i].name}: ${r.error}`);
      return;
    }
    apiIds.push(...r.apiIds);
    entries.push(...r.entries);
    checked.push(channels[i].id);
  });
  if (res.units) await addQuota(db, "units", res.units);
  try {
    await applyFeedViews(db, entries);
    // From the feed: details only for new videos (views came with it). From the uploads list: the usual day-old refresh.
    const feedIds = entries.map((e) => e.videoId).filter((id) => !apiIds.includes(id));
    const calls = (await ensureVideos(db, key, apiIds)) + (await ensureVideos(db, key, feedIds, { newOnly: true }));
    res.units += calls;
    res.outbound += calls;
    if (checked.length) {
      await db.batch(checked.map((id) => db.prepare("UPDATE channels SET uploads_checked_at = datetime('now') WHERE id = ?1").bind(id)));
    }
    res.checked = checked.length;
  } catch (e) {
    res.warnings.push(`video details: ${(e as Error).message}`);
  }
  return res;
}
