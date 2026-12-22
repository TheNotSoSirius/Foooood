-- 2026-12-22: far fewer YouTube reads. New uploads arrive by push (YouTube's PubSubHubbub hub) and the channel's
-- free public feed; the paid uploads list is only for a channel's first read (or when the feed fails).
ALTER TABLE channels ADD COLUMN push_requested_at TEXT;  -- last subscribe request sent to the hub
ALTER TABLE channels ADD COLUMN push_expires_at TEXT;    -- the hub confirmed: pushes arrive until then
