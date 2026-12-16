-- Phase 2 (P3): weekly sale flyers (Patel Brothers has no product catalog online, only flyer images).
-- The collector downloads the flyer images for the owner's region, Claude reads each piece, and the deals
-- land here with the flyer's own end date, so they drop off by themselves when the sale ends.

-- Every flyer image read (including ones with no prices, like ads), so the next run doesn't pay to read it again.
CREATE TABLE flyers (
  url         TEXT PRIMARY KEY,
  store_id    TEXT NOT NULL REFERENCES stores(id),
  region      TEXT,                         -- 'Chicagoland Weekly Sale Produce Sale'
  valid_from  TEXT,                         -- YYYY-MM-DD, as printed on the flyer
  valid_to    TEXT,
  items       INTEGER NOT NULL DEFAULT 0,   -- deals read from it (0 for ads)
  run_id      TEXT,
  read_at     TEXT NOT NULL
);

-- One sale item from a flyer. Prices are for `quantity` of `per`: "3 bunches for $1" = price 1, quantity 3, per bunch.
CREATE TABLE deals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id     TEXT NOT NULL REFERENCES stores(id),
  flyer_url    TEXT NOT NULL,
  name         TEXT NOT NULL,               -- 'Swad Sona Masoori Rice'
  variants     TEXT,                        -- 'Methi, Masala, Plain' (flavors the deal covers)
  size_text    TEXT NOT NULL DEFAULT '',    -- '20 lb'; '' for loose produce priced per lb/each
  price        REAL NOT NULL,
  quantity     REAL NOT NULL DEFAULT 1,
  per          TEXT NOT NULL CHECK (per IN ('lb', 'kg', 'each', 'bunch', 'pack')),
  was_price    REAL,                        -- regular price for the same quantity, when printed
  unit_price   REAL,                        -- per 1 kg / 1 l / 1 each, for comparing with other stores
  unit_basis   TEXT CHECK (unit_basis IN ('kg', 'l', 'each')),
  category     TEXT,                        -- produce | grocery | other
  valid_from   TEXT,
  valid_to     TEXT NOT NULL,               -- YYYY-MM-DD, last day of the sale
  run_id       TEXT,
  observed_at  TEXT NOT NULL,
  UNIQUE (store_id, flyer_url, name, size_text, price, quantity)
);
CREATE INDEX idx_deals_store_valid ON deals(store_id, valid_to);
