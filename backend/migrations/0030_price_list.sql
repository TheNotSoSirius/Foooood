-- 2026-12-23, round 1 of using the database less (src/pricelist.ts, src/items.ts).
-- One row. `changes` goes up in the same batch as every change to prices, deals or product names; `built` is the version
-- of the finished price list in KV. Same version: a load reads this one row instead of every product.
CREATE TABLE price_list (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  changes        INTEGER NOT NULL DEFAULT 0,
  built          TEXT,
  names_checked  TEXT                          -- UTC day of the last full look for products missing from name_queue
);
INSERT INTO price_list (id) VALUES (1);

-- Product names waiting for Claude (naming + meat check), so the 30-minute run doesn't read every product to find none.
CREATE TABLE name_queue (
  name_norm  TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  again      INTEGER NOT NULL DEFAULT 0,        -- 1: already named, only the meat check is missing (goes last)
  try_after  TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;
