-- Phase 5 / step 1 (2026-12-22): households and their devices, invite-only.
-- A household is one home. The server keeps its name, ZIP and a rough location (2 decimals ≈ 1 km) and a keyed hash
-- of the verified address so one home can't have two households; the full address stays on the devices.
-- Each device has its own random key (the server keeps only its SHA-256). Lists still sync end to end encrypted
-- with the household's sync key (sync_spaces); sync_space links the household to that space.
CREATE TABLE households (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  zip           TEXT,
  lat           REAL,
  lng           REAL,
  address_hash  TEXT UNIQUE,
  sync_space    TEXT,                          -- SHA-256 of the household's sync token
  is_admin      INTEGER NOT NULL DEFAULT 0,    -- the owner's household: can invite other households
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  invited_by    TEXT,                          -- household id that sent the invite
  created_at    TEXT NOT NULL
);

CREATE TABLE devices (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT,
  revoked_at    TEXT
);
CREATE INDEX idx_devices_household ON devices(household_id);

-- One-time codes. 'household': join as a new household (sent by an admin household, 7 days).
-- 'device': add a device to an existing household (6 digits, 10 minutes); the new device's request waits there for
-- a member's approval, and the approving device leaves the household's sync key sealed for it (end to end).
CREATE TABLE invites (
  id            TEXT PRIMARY KEY,
  code_hash     TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL CHECK (kind IN ('household', 'device')),
  household_id  TEXT NOT NULL,                 -- inviting household (household) / target household (device)
  admin         INTEGER NOT NULL DEFAULT 0,    -- household invite that creates an admin household (bootstrap)
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'approved', 'denied', 'used', 'expired')),
  used_by       TEXT,                          -- household id created / device id added
  req_device_name TEXT,
  req_key_hash  TEXT,
  req_public_key TEXT,                         -- the new device's X25519 public key (base64)
  sealed_key    TEXT,                          -- the sync key sealed for it (base64), handed over once
  ephemeral_key TEXT                           -- the approver's ephemeral X25519 public key (base64)
);
CREATE INDEX idx_invites_household ON invites(household_id, kind, status);

-- Fixed daily caps per household (Pacific day, like quota_log).
CREATE TABLE household_quota (
  day           TEXT NOT NULL,
  household_id  TEXT NOT NULL,
  kind          TEXT NOT NULL,
  count         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, household_id, kind)
);
