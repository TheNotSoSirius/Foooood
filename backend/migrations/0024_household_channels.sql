-- Phase 5 step 2 (H3, 2026-12-22): each household has its own channel list.
-- channels.approved now means "at least one household subscribes" (what the server fetches and reads);
-- which channels a request sees comes from household_channels.
CREATE TABLE household_channels (
  household_id TEXT NOT NULL,
  channel_id   TEXT NOT NULL,
  added_at     TEXT NOT NULL,
  PRIMARY KEY (household_id, channel_id)
);
CREATE INDEX household_channels_channel ON household_channels (channel_id);

-- Full Refresh at most every 5 minutes per invited household.
ALTER TABLE households ADD COLUMN last_refresh_at TEXT;

-- The owner's household keeps the channels it has today.
INSERT OR IGNORE INTO household_channels (household_id, channel_id, added_at)
  SELECT h.id, c.id, datetime('now') FROM households h, channels c
   WHERE h.is_admin = 1 AND c.approved = 1 AND c.enabled = 1;
