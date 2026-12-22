// A channel's public feed (https://www.youtube.com/feeds/videos.xml?channel_id=…): its 15 newest videos with
// upload date and view count. It is free (no API key, not counted against the daily YouTube units).

export interface FeedEntry {
  videoId: string;
  channelId: string | null;
  published: string | null;
  views: number | null;
}

export const feedUrl = (channelId: string) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`));
  return m ? m[1].trim() : null;
};

/** Parse a feed or a push notification (both are Atom with <yt:videoId> entries). */
export function parseFeed(xml: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const videoId = tag(e, "yt:videoId");
    if (!videoId || !/^[\w-]{3,32}$/.test(videoId)) continue;
    const views = e.match(/<media:statistics[^>]*\bviews="(\d+)"/);
    out.push({ videoId, channelId: tag(e, "yt:channelId"), published: tag(e, "published"), views: views ? Number(views[1]) : null });
  }
  return out;
}

export class FeedReadError extends Error {}

export async function readFeed(channelId: string): Promise<FeedEntry[]> {
  const res = await fetch(feedUrl(channelId), { headers: { accept: "application/atom+xml" } });
  if (!res.ok) throw new FeedReadError(`feed ${res.status}`);
  const xml = await res.text();
  if (!xml.includes("<feed")) throw new FeedReadError("feed: not a feed");
  return parseFeed(xml);
}
