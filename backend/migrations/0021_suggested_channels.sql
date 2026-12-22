-- Suggested channels (2026-12-22): big vegetarian-friendly cooking channels the owner can subscribe to from the
-- app's channel list. They sit in channels with suggested = 1 and approved = 0 (no videos fetched) until he taps
-- Subscribe; channel_suggestions remembers which seed names were looked up (seed/suggested.json, by @handle).
ALTER TABLE channels ADD COLUMN suggested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN view_count INTEGER;
CREATE TABLE channel_suggestions (
  name TEXT PRIMARY KEY,        -- seed name
  region TEXT NOT NULL,         -- 'indian' | 'international'
  channel_id TEXT,              -- the resolved channel, or NULL when no handle matched
  checked_at TEXT NOT NULL
);
