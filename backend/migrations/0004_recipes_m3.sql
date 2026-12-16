-- M3: Claude recipe extraction.
ALTER TABLE videos ADD COLUMN extraction_attempts INTEGER NOT NULL DEFAULT 0;  -- give up after 3 failures
ALTER TABLE videos ADD COLUMN extracted_at TEXT;

ALTER TABLE recipes ADD COLUMN summary TEXT;            -- one English sentence
ALTER TABLE recipes ADD COLUMN model TEXT;              -- which Claude model read it
