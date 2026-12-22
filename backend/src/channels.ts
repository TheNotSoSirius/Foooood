// M1: resolve the approved seed channels to real YouTube channels, for the owner to review.

import seed from "../seed/channels.json";
import { channelByHandle, channelById, searchChannelId, YtChannel } from "./youtube";
import { addQuota } from "./quota";

export interface SeedChannel {
  name: string;
  language: string;
  handles: string[];
}

export type MatchMethod = "handle" | "search" | "override";

export interface ResolveResult {
  seed_name: string;
  status: "matched" | "not_found" | "error";
  match_method?: MatchMethod;
  id?: string;
  title?: string;
  handle?: string;
  subscribers?: number | null;
  error?: string;
}

export const seedChannels = (seed as { channels: SeedChannel[] }).channels;

/** Find one seed channel: override → each handle → one name search. */
async function findChannel(
  s: SeedChannel,
  key: string,
  db: D1Database,
  override?: string
): Promise<{ ch: YtChannel; method: MatchMethod } | null> {
  if (override) {
    await addQuota(db, "units");
    const ch = override.startsWith("UC")
      ? await channelById(override, key)
      : await channelByHandle(override, key);
    return ch ? { ch, method: "override" } : null;
  }
  for (const h of s.handles) {
    await addQuota(db, "units");
    const ch = await channelByHandle(h, key);
    if (ch) return { ch, method: "handle" };
  }
  await addQuota(db, "search");
  const id = await searchChannelId(s.name, key);
  if (!id) return null;
  await addQuota(db, "units");
  const ch = await channelById(id, key);
  return ch ? { ch, method: "search" } : null;
}

async function saveChannel(db: D1Database, s: SeedChannel, ch: YtChannel, method: MatchMethod): Promise<void> {
  const subs =
    ch.statistics?.hiddenSubscriberCount || ch.statistics?.subscriberCount == null
      ? null
      : Number(ch.statistics.subscriberCount);
  await db.batch([
    // A re-resolve that lands on a different channel replaces the old, unapproved match.
    db.prepare("DELETE FROM channels WHERE seed_name = ?1 AND id != ?2 AND approved = 0").bind(s.name, ch.id),
    db
      .prepare(
        `INSERT INTO channels
           (id, name, handle, uploads_playlist_id, language, subscriber_count,
            seed_name, match_method, approved, enabled, expires_at, last_fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 1, datetime('now', '+30 days'), datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, handle = excluded.handle,
           uploads_playlist_id = excluded.uploads_playlist_id, language = excluded.language,
           subscriber_count = excluded.subscriber_count, seed_name = excluded.seed_name,
           match_method = excluded.match_method, expires_at = excluded.expires_at,
           last_fetched_at = excluded.last_fetched_at`
      )
      .bind(
        ch.id,
        ch.snippet.title,
        ch.snippet.customUrl ?? null,
        ch.contentDetails?.relatedPlaylists?.uploads ?? null,
        s.language,
        subs,
        s.name,
        method
      ),
  ]);
}

/**
 * Resolve seed channels. `only` limits to some seed names; `overrides` maps a seed name
 * to a corrected @handle or UC... channel ID.
 */
export async function resolveChannels(
  db: D1Database,
  key: string,
  opts: { only?: string[]; overrides?: Record<string, string> } = {}
): Promise<ResolveResult[]> {
  const wanted = opts.only?.length ? new Set(opts.only) : null;
  const results: ResolveResult[] = [];
  for (const s of seedChannels) {
    if (wanted && !wanted.has(s.name)) continue;
    try {
      const found = await findChannel(s, key, db, opts.overrides?.[s.name]);
      if (!found) {
        results.push({ seed_name: s.name, status: "not_found" });
        continue;
      }
      await saveChannel(db, s, found.ch, found.method);
      results.push({
        seed_name: s.name,
        status: "matched",
        match_method: found.method,
        id: found.ch.id,
        title: found.ch.snippet.title,
        handle: found.ch.snippet.customUrl,
        subscribers: found.ch.statistics?.subscriberCount ? Number(found.ch.statistics.subscriberCount) : null,
      });
    } catch (e) {
      results.push({ seed_name: s.name, status: "error", error: (e as Error).message });
    }
  }
  return results;
}

/** Owner review: approve confirmed matches, reject (disable) wrong ones. */
export async function reviewChannels(
  db: D1Database,
  approve: string[] = [],
  reject: string[] = []
): Promise<{ approved: number; rejected: number }> {
  let approved = 0;
  let rejected = 0;
  for (const id of approve) {
    const r = await db.prepare("UPDATE channels SET approved = 1, enabled = 1 WHERE id = ?1").bind(id).run();
    approved += r.meta.changes ?? 0;
    // H3: an approved channel goes on the owner's household list (if there is one yet).
    if (r.meta.changes) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO household_channels (household_id, channel_id, added_at)
           SELECT id, ?1, datetime('now') FROM households WHERE is_admin = 1`
        )
        .bind(id)
        .run();
    }
  }
  for (const id of reject) {
    const r = await db.prepare("UPDATE channels SET approved = 0, enabled = 0 WHERE id = ?1").bind(id).run();
    rejected += r.meta.changes ?? 0;
    // A rejected (wrong) channel leaves every household's list.
    await db.prepare("DELETE FROM household_channels WHERE channel_id = ?1").bind(id).run();
  }
  return { approved, rejected };
}
