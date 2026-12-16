-- M1: channel registry review + quota tracking.
ALTER TABLE channels ADD COLUMN seed_name TEXT;            -- name from seed/channels.json
ALTER TABLE channels ADD COLUMN match_method TEXT;         -- 'handle' | 'search' | 'override'
ALTER TABLE channels ADD COLUMN approved INTEGER NOT NULL DEFAULT 0; -- owner confirmed the match
ALTER TABLE channels ADD COLUMN expires_at TEXT;           -- YouTube data must be refreshed within 30 days
CREATE INDEX idx_channels_seed ON channels(seed_name);

-- Counts YouTube calls per Pacific-time day (quota resets at midnight PT).
CREATE TABLE quota_log (
  day    TEXT NOT NULL,       -- YYYY-MM-DD, America/Los_Angeles
  kind   TEXT NOT NULL,       -- 'search' (100/day bucket) | 'units' (10,000/day bucket)
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
