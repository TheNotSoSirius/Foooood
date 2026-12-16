-- Phase 2 (P1): store prices collected by our own collector (and later receipts / official APIs).
-- This is our own data, not YouTube's, so the 30-day YouTube rule doesn't apply; history is kept 180 days.

CREATE TABLE stores (
  id              TEXT PRIMARY KEY,           -- 'aldi', 'patel', 'jewel', 'walmart', 'costco'
  name            TEXT NOT NULL,              -- 'Aldi'
  source          TEXT NOT NULL CHECK (source IN ('collector', 'receipt', 'api')),
  store_ref       TEXT,                       -- the site's own store id, once chosen
  location_label  TEXT,                       -- 'Aldi, 123 Main St, Carol Stream'
  zip             TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  last_run_at     TEXT,
  last_ok_at      TEXT,
  last_status     TEXT,                       -- ok | blocked | error | skipped
  last_error      TEXT
);

INSERT INTO stores (id, name, source, zip) VALUES
  ('aldi',    'Aldi',           'collector', '60188'),
  ('patel',   'Patel Brothers', 'collector', '60188'),
  ('jewel',   'Jewel-Osco',     'collector', '60188'),
  ('walmart', 'Walmart',        'collector', '60188'),
  ('costco',  'Costco',         'receipt',   '60188');

-- What the collector prices: search terms (from the shopping list later; managed by hand for now).
CREATE TABLE watch_terms (
  term      TEXT PRIMARY KEY,                 -- normalized: lowercase, single spaces ('basmati rice')
  added_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A product as one store sells it.
CREATE TABLE products (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id          TEXT NOT NULL REFERENCES stores(id),
  store_product_id  TEXT NOT NULL,            -- the site's id/SKU (or a stable slug)
  name              TEXT NOT NULL,
  brand             TEXT,
  size_text         TEXT,                     -- as shown: '2 lb bag'
  size_qty          REAL,                     -- normalized amount, in size_unit
  size_unit         TEXT CHECK (size_unit IN ('g', 'ml', 'each')),
  url               TEXT,
  updated_at        TEXT NOT NULL,
  UNIQUE (store_id, store_product_id)
);

-- One price seen at one time.
CREATE TABLE price_observations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id      INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_id        TEXT NOT NULL,
  term            TEXT NOT NULL,              -- the search term that found it
  price           REAL NOT NULL,              -- what you pay now (sale price if on sale)
  regular_price   REAL,
  unit_price      REAL,                       -- price per 1 kg, 1 l or 1 each (from size), for comparing
  unit_basis      TEXT CHECK (unit_basis IN ('kg', 'l', 'each')),
  in_stock        INTEGER,
  source          TEXT NOT NULL CHECK (source IN ('collector', 'receipt', 'api')),
  run_id          TEXT,
  observed_at     TEXT NOT NULL
);
CREATE INDEX idx_obs_term_store ON price_observations(term, store_id, observed_at DESC);
CREATE INDEX idx_obs_observed ON price_observations(observed_at);

CREATE TABLE collect_runs (
  id           TEXT PRIMARY KEY,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  summary      TEXT                           -- JSON: per-store status + counts
);
