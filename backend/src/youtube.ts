// Minimal YouTube Data API v3 client. Never log request URLs: they contain the API key.

const YT = "https://www.googleapis.com/youtube/v3";

export interface YtChannel {
  id: string;
  snippet: { title: string; customUrl?: string; thumbnails?: Record<string, { url?: string } | undefined> };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; videoCount?: string; viewCount?: string };
}

export class YouTubeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(path: string, params: Record<string, string>, key: string): Promise<T> {
  const qs = new URLSearchParams({ ...params, key });
  const res = await fetch(`${YT}/${path}?${qs}`);
  if (!res.ok) {
    let reason = res.statusText;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      reason = body.error?.message ?? reason;
    } catch {}
    throw new YouTubeError(res.status, `YouTube ${path} failed (${res.status}): ${reason}`);
  }
  return (await res.json()) as T;
}

const CHANNEL_PARTS = "snippet,contentDetails,statistics";

/** channels.list by @handle. 1 quota unit. */
export async function channelByHandle(handle: string, key: string): Promise<YtChannel | null> {
  const h = handle.startsWith("@") ? handle : `@${handle}`;
  const r = await call<{ items?: YtChannel[] }>("channels", { part: CHANNEL_PARTS, forHandle: h }, key);
  return r.items?.[0] ?? null;
}

/** channels.list by channel ID. 1 quota unit. */
export async function channelById(id: string, key: string): Promise<YtChannel | null> {
  const r = await call<{ items?: YtChannel[] }>("channels", { part: CHANNEL_PARTS, id }, key);
  return r.items?.[0] ?? null;
}

/** search.list for a channel by name. Uses 1 of the 100 daily search calls. */
export async function searchChannelId(query: string, key: string): Promise<string | null> {
  const r = await call<{ items?: { id?: { channelId?: string } }[] }>(
    "search",
    { part: "snippet", type: "channel", q: query, maxResults: "1" },
    key
  );
  return r.items?.[0]?.id?.channelId ?? null;
}

/** Channel search (1 of the 100 daily searches): channel ids, best match first. */
export async function searchChannelIds(query: string, key: string, max = 10): Promise<string[]> {
  const r = await call<{ items?: { id?: { channelId?: string } }[] }>(
    "search",
    { part: "snippet", type: "channel", q: query, maxResults: String(Math.min(25, max)) },
    key
  );
  return (r.items ?? []).map((i) => i.id?.channelId).filter((v): v is string => Boolean(v));
}

export interface YtVideo {
  id: string;
  snippet: {
    title: string;
    description?: string;
    channelId: string;
    channelTitle?: string;
    publishedAt: string;
    thumbnails?: Record<string, { url: string; width?: number; height?: number }>;
  };
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string; likeCount?: string };
}

/** playlistItems.list: newest video IDs in a playlist (a channel's uploads). 1 quota unit. */
/** A channel's newest uploads (up to 50 for the same 1 unit). With `since`, uploads published before it are left out. */
export async function playlistVideoIds(playlistId: string, key: string, max = 10, since?: string): Promise<string[]> {
  const r = await call<{ items?: { contentDetails?: { videoId?: string; videoPublishedAt?: string } }[] }>(
    "playlistItems",
    { part: "contentDetails", playlistId, maxResults: String(Math.min(50, max)) },
    key
  );
  return (r.items ?? [])
    .filter((i) => !since || !i.contentDetails?.videoPublishedAt || i.contentDetails.videoPublishedAt > since)
    .map((i) => i.contentDetails?.videoId)
    .filter((v): v is string => Boolean(v));
}

/** videos.list for up to 50 IDs per call. 1 quota unit per call. Returns videos and the number of calls made. */
export async function videosByIds(ids: string[], key: string): Promise<{ videos: YtVideo[]; calls: number }> {
  const videos: YtVideo[] = [];
  let calls = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    calls++;
    const r = await call<{ items?: YtVideo[] }>(
      "videos",
      { part: "snippet,contentDetails,statistics", id: chunk.join(","), maxResults: "50" },
      key
    );
    videos.push(...(r.items ?? []));
  }
  return { videos, calls };
}

/**
 * search.list for videos, optionally inside one channel. Uses 1 of the 100 daily search calls either way.
 * Returns IDs in relevance order.
 */
export async function searchVideoIds(q: string, key: string, max = 25, channelId?: string): Promise<string[]> {
  const params: Record<string, string> = {
    part: "snippet", type: "video", q, maxResults: String(max), safeSearch: "moderate",
  };
  if (channelId) params.channelId = channelId;
  else params.regionCode = "IN";
  const r = await call<{ items?: { id?: { videoId?: string } }[] }>("search", params, key);
  return (r.items ?? []).map((i) => i.id?.videoId).filter((v): v is string => Boolean(v));
}

/** ISO 8601 duration (PT1H2M3S) → seconds. Unknown formats → null. */
export function parseDuration(iso: string | undefined): number | null {
  if (!iso) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
  if (!m) return null;
  const [, d, h, mi, s] = m.map((x) => (x ? Number(x) : 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}

/** channels.list for up to 50 IDs per call. 1 quota unit per call. */
export async function channelsByIds(ids: string[], key: string): Promise<{ channels: YtChannel[]; calls: number }> {
  const channels: YtChannel[] = [];
  let calls = 0;
  for (let i = 0; i < ids.length; i += 50) {
    calls++;
    const r = await call<{ items?: YtChannel[] }>(
      "channels",
      { part: CHANNEL_PARTS, id: ids.slice(i, i + 50).join(","), maxResults: "50" },
      key
    );
    channels.push(...(r.items ?? []));
  }
  return { channels, calls };
}
