-- Shopping tab, 2026-12-21: one row per basic item ("onion", "apple", "mango"), its varieties ("yellow onion",
-- "red onion") inside. NULL = named before groups existed: named again once by the cron.
ALTER TABLE item_names ADD COLUMN grp TEXT;
