-- Phase 3 / S2: which store products count as a shopping-list item ("potato" = russet potatoes, not potato chips).
-- One verdict per (item, product as a store names it). Claude decides once; the owner's "Not this" / "Yes" wins.
CREATE TABLE match_verdicts (
  item_key    TEXT NOT NULL,                  -- the app's normalized item name: 'potato', 'green chili'
  cand_key    TEXT NOT NULL,                  -- store|normalized product name|normalized size
  verdict     TEXT NOT NULL CHECK (verdict IN ('yes', 'no')),
  source      TEXT NOT NULL CHECK (source IN ('claude', 'owner')),
  decided_at  TEXT NOT NULL,
  PRIMARY KEY (item_key, cand_key)
);
