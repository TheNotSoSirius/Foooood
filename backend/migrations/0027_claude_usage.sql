-- 2026-12-22: the owner view's estimated Claude cost. Text sent to and from Claude, per Pacific day and kind.
CREATE TABLE claude_usage (
  day            TEXT NOT NULL,             -- YYYY-MM-DD, America/Los_Angeles (like quota_log)
  kind           TEXT NOT NULL,             -- 'recipe' or the tool's name (read_flyer, judge_matches, …)
  model          TEXT NOT NULL,
  calls          INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, model)
);
