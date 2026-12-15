-- Foooood schema v1 (Phase 1: YouTube recipes). Ingredients are normalized so
-- Shopping (Phase 2) and Inventory (Phase 3) can reuse them.

CREATE TABLE channels (
  id                   TEXT PRIMARY KEY,          -- YouTube channel ID (UC...)
  name                 TEXT NOT NULL,
  handle               TEXT,                      -- @handle
  uploads_playlist_id  TEXT,                      -- UU... playlist used for ingestion
  language             TEXT NOT NULL DEFAULT 'en',-- 'en' | 'hi' | 'mixed'
  subscriber_count     INTEGER,
  typical_views        INTEGER,                   -- median views of recent videos, for ranking
  enabled              INTEGER NOT NULL DEFAULT 1,
  last_fetched_at      TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE videos (
  id                 TEXT PRIMARY KEY,            -- YouTube video ID
  channel_id         TEXT NOT NULL REFERENCES channels(id),
  title              TEXT NOT NULL,
  description        TEXT,
  thumbnail_url      TEXT,
  duration_seconds   INTEGER,
  is_short           INTEGER NOT NULL DEFAULT 0,
  view_count         INTEGER,
  like_count         INTEGER,
  published_at       TEXT NOT NULL,
  fetched_at         TEXT NOT NULL DEFAULT (datetime('now')),
  extraction_status  TEXT NOT NULL DEFAULT 'pending'
                     CHECK (extraction_status IN ('pending','done','not_recipe','non_veg','failed'))
);
CREATE INDEX idx_videos_channel_published ON videos(channel_id, published_at DESC);
CREATE INDEX idx_videos_extraction ON videos(extraction_status);

CREATE TABLE recipes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id        TEXT NOT NULL UNIQUE REFERENCES videos(id),
  title           TEXT NOT NULL,                  -- English
  cuisine         TEXT NOT NULL DEFAULT 'Indian',
  region          TEXT,                           -- e.g. Punjabi, South Indian, Gujarati
  diet            TEXT NOT NULL CHECK (diet IN ('vegetarian','egg','vegan')),
  total_minutes   INTEGER,
  servings        INTEGER,
  steps_json      TEXT,                           -- JSON array of strings (English)
  watch_only      INTEGER NOT NULL DEFAULT 0,     -- 1 = no usable recipe text; link to video
  confidence      REAL,                           -- 0..1 from extraction
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_recipes_diet_region ON recipes(diet, region);

CREATE TABLE ingredients (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  normalized_name  TEXT NOT NULL UNIQUE,          -- English, singular, lowercase: 'paneer', 'green chili'
  category         TEXT                           -- produce, dairy, spice, grain, pulse, ...
);

CREATE TABLE recipe_ingredients (
  recipe_id      INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  ingredient_id  INTEGER REFERENCES ingredients(id),
  raw_text       TEXT NOT NULL,                   -- as written, translated to English
  quantity       REAL,
  unit           TEXT,
  optional       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (recipe_id, position)
);
