-- Shopping tab, one row per item: each product name → the plain item a shopper means ("Fresh Whole Sweet Onion,
-- Each" → "sweet onion"), decided once by Claude and kept. Keyed by the normalized product name, so the same name
-- at two stores (or in a flyer) is named once.
CREATE TABLE item_names (
  name_norm   TEXT PRIMARY KEY,
  item        TEXT NOT NULL,
  organic     INTEGER NOT NULL DEFAULT 0,
  decided_at  TEXT NOT NULL
);
