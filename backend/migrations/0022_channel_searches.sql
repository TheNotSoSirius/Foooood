-- Channel search (2026-12-22): the channel list's search bar. A YouTube channel search costs 1 of the 100 daily
-- searches, so each query's results are kept for a day; channels found are stored as suggestions (suggested = 1,
-- not approved) so the app can Subscribe to them.
CREATE TABLE channel_searches (
  q TEXT PRIMARY KEY,        -- normalized query
  ids_json TEXT NOT NULL,    -- channel ids, best first
  expires_at TEXT NOT NULL
);
