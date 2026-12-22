-- 2026-12-22 (owner): each household's first device is its primary device. Only the primary device adds devices
-- (device codes, approvals, removals); only the owner household's primary device (the owner's MacBook) invites and
-- manages other households.
ALTER TABLE devices ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
UPDATE devices SET is_primary = 1
 WHERE id IN (SELECT (SELECT d.id FROM devices d WHERE d.household_id = h.id AND d.revoked_at IS NULL
                       ORDER BY d.created_at, d.rowid LIMIT 1)
                FROM households h);
