// Minimal YouTube Data API v3 client. Never log request URLs: they contain the API key.

const YT = "https://www.googleapis.com/youtube/v3";

export interface YtChannel {
  id: string;
  snippet: { title: string; customUrl?: string };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; videoCount?: string };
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
