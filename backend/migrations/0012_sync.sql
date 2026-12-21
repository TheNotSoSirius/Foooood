-- Sync between the owner's iPhone and Mac (instead of iCloud, which needs the paid developer program).
-- Each device holds a sync key; the server only ever sees a hash of a token derived from it (`space`) and
-- records that were encrypted on the device (AES-GCM). It can't read the shopping list, inventory or anything else.
CREATE TABLE sync_spaces (
  space       TEXT PRIMARY KEY,            -- SHA-256 (hex) of the device's sync token
  seq         INTEGER NOT NULL DEFAULT 0,  -- change counter: every stored change gets the next number
  records     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  last_seen   TEXT NOT NULL
);

CREATE TABLE sync_records (
  space       TEXT NOT NULL REFERENCES sync_spaces(space) ON DELETE CASCADE,
  kind        TEXT NOT NULL,               -- 'shopping' | 'inventory' | 'kept' | 'setting'
  id          TEXT NOT NULL,               -- opaque id from the device (an HMAC, not the item's name)
  updated_at  INTEGER NOT NULL,            -- device time of the change (ms): the newer change wins
  deleted     INTEGER NOT NULL DEFAULT 0,
  payload     TEXT,                        -- base64 sealed box; NULL once deleted
  seq         INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
CREATE INDEX idx_sync_records_seq ON sync_records(space, seq);
