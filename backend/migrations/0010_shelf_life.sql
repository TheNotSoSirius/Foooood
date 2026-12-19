-- Phase 4 (brought forward): how many days a bought item stays good, so the app can remind the owner to use it.
-- Claude suggests it once per item (the app's normalized key: 'avocado', 'cilantro'); the owner's own number is kept
-- on the device and wins there.
CREATE TABLE shelf_life (
  item_key    TEXT PRIMARY KEY,
  days        INTEGER NOT NULL CHECK (days BETWEEN 1 AND 730),
  storage     TEXT NOT NULL CHECK (storage IN ('counter', 'fridge', 'freezer', 'pantry')),
  tip         TEXT,                          -- one short line: 'Ripen on the counter, then fridge.'
  decided_at  TEXT NOT NULL
);
