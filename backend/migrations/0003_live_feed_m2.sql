-- M2: live Tonight + Search with a 30-day cache (YouTube policy).
-- `videos` and `recipes` are still empty, so `videos` is rebuilt: search results can come from channels
-- outside the approved list, so the foreign key to `channels` is dropped and the channel title is stored instead.

DROP TABLE videos;

CREATE TABLE videos (
  id                 TEXT PRIMARY KEY,            -- YouTube video ID
  channel_id         TEXT NOT NULL,               -- any channel; approved ones are in `channels`
  channel_title      TEXT,
  title              TEXT NOT NULL,
  description        TEXT,
  thumbnail_url      TEXT,
  duration_seconds   INTEGER,
  is_short           INTEGER NOT NULL DEFAULT 0,
  view_count         INTEGER,
  like_count         INTEGER,
  published_at       TEXT NOT NULL,
  fetched_at         TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at         TEXT NOT NULL,               -- fetched_at + 30 days; purged daily after this
  extraction_status  TEXT NOT NULL DEFAULT 'pending'
                     CHECK (extraction_status IN ('pending','done','not_recipe','non_veg','failed'))
);
CREATE INDEX idx_videos_channel_published ON videos(channel_id, published_at DESC);
CREATE INDEX idx_videos_expires ON videos(expires_at);
CREATE INDEX idx_videos_extraction ON videos(extraction_status);

-- When each approved channel's uploads were last checked (Tonight reuses them for 6 hours).
ALTER TABLE channels ADD COLUMN uploads_checked_at TEXT;

-- Recent searches, so repeating a search doesn't spend another of the 100 daily search calls.
CREATE TABLE search_cache (
  query       TEXT PRIMARY KEY,                   -- normalized: trimmed, lowercase, single spaces
  video_ids   TEXT NOT NULL,                      -- JSON array, YouTube relevance order
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL                       -- created_at + 24 hours
);
CREATE INDEX idx_search_cache_expires ON search_cache(expires_at);
