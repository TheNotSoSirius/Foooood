-- Channel logos (2026-12-22): each approved channel's own YouTube picture, shown beside its videos in the app
-- instead of initials. Read with channels.list (1 unit per 50 channels) and re-read weekly.
ALTER TABLE channels ADD COLUMN logo_url TEXT;
ALTER TABLE channels ADD COLUMN logo_checked_at TEXT;
