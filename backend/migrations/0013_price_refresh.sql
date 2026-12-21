-- Price refreshes asked for from the app ("Update Prices"), done by our Chrome extension on the owner's always-on Mac.
-- One row per store per request. The extension reads that store's fruits & vegetables pages in the owner's own
-- browser and sends the prices back. Nothing runs on a timer: a row only exists because the owner tapped the button.
CREATE TABLE price_refreshes (
  id            TEXT PRIMARY KEY,
  store_id      TEXT NOT NULL REFERENCES stores(id),
  requested_at  TEXT NOT NULL,
  started_at    TEXT,
  finished_at   TEXT,
  status        TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ok', 'blocked', 'error', 'expired')),
  accepted      INTEGER,
  pages         INTEGER,
  error         TEXT
);
CREATE INDEX idx_refresh_store ON price_refreshes(store_id, requested_at DESC);
CREATE INDEX idx_refresh_status ON price_refreshes(status, requested_at);
