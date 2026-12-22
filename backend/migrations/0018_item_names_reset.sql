-- 2026-12-21: start item naming over. Earlier runs mostly failed (replies cut off at 150 names), and names Claude
-- skipped were saved with an old stopgap rule ("Roastable Brussel Sprouts Ha Ame" → "ame") and never retried.
-- source: 'claude' = Claude named it; 'fallback' = stopgap, recomputed on read and retried (attempts) later.
DELETE FROM item_names;
ALTER TABLE item_names ADD COLUMN source TEXT NOT NULL DEFAULT 'claude';
ALTER TABLE item_names ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
