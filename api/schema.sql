-- Second Helpings D1 schema.
-- Part 1 is core/schema.sql, copied exactly (users, identities, sessions): do not edit it here. If the core needs a
-- change, the SplitTrip chat makes it and every app copies it again.
-- Part 2 is this app's own tables.

-- ===== Part 1: core/schema.sql =====
-- Tables the core reads and writes. Copy these into the app's first migration; the app adds its own tables after them.
-- Timestamps are ISO-8601 UTC text with 6 fractional digits (the core writes them with nowIso()).
-- The display-name column of `users` can be called anything (createApp's `naming.column`); it is `name` here.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,          -- stored lowercase
  name        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

CREATE TABLE identities (
  provider    TEXT NOT NULL,                 -- 'google' | 'microsoft'
  subject     TEXT NOT NULL,                 -- the provider's stable `sub`
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX idx_identities_user ON identities(user_id);

CREATE TABLE sessions (
  token_hash     TEXT PRIMARY KEY,           -- SHA-256 hex of the bearer token; the token itself is never stored
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verified_email INTEGER NOT NULL DEFAULT 0, -- 1 only when the provider reported the email as verified (Google)
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- ===== Part 2: Second Helpings' own tables =====
-- Every table that holds household data is reached through household_id (or the member's email), so every filter is an
-- index search, never a table scan.

-- The profile version (stale-edit check for PATCH /me). Added after the core's `users` table, which never reads it.
ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE households (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- One row per person in a household: either someone who has signed in (user_id set) or an invitation by email that is
-- claimed at that person's next sign-in with a Google-verified address (user_id NULL until then). Like SplitTrip's
-- trip_members. `email` is stored lowercase. user_id has no foreign key on purpose: a foreign key to users would need an
-- index on user_id (a table scan on every user delete otherwise); DELETE /me removes these rows itself.
-- is_creator marks the person who made the household (only they can remove another signed-in member).
CREATE TABLE household_members (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  user_id      TEXT,
  is_creator   INTEGER NOT NULL DEFAULT 0 CHECK (is_creator IN (0, 1)),
  created_at   TEXT NOT NULL,
  PRIMARY KEY (household_id, email)
) WITHOUT ROWID;
-- "my households", claiming invitations and the per-email cap all filter on the person's email.
CREATE INDEX idx_members_email ON household_members(email);

-- One row per leftover. Dates are YYYY-MM-DD text (the person's own local date, chosen in the page). made_by and
-- finished_by are user ids with no foreign key (see above); a person who left shows as "someone who left".
-- done = 1 means eaten or binned; those rows are kept for a short history, then purged (see routes.js).
CREATE TABLE leftovers (
  id          TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  portions    INTEGER NOT NULL CHECK (portions BETWEEN 1 AND 99),
  location    TEXT NOT NULL CHECK (location IN ('fridge', 'freezer', 'other')),
  made_on     TEXT NOT NULL,
  eat_by      TEXT,
  notes       TEXT NOT NULL DEFAULT '',
  made_by     TEXT,
  done        INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  outcome     TEXT CHECK (outcome IN ('eaten', 'binned')),
  finished_on TEXT,
  finished_by TEXT,
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  CHECK ((done = 0 AND outcome IS NULL) OR (done = 1 AND outcome IS NOT NULL))
);
-- The page loads a household's active list (done = 0) or recent history (done = 1) by this index, in eat-by order.
CREATE INDEX idx_leftovers_household ON leftovers(household_id, done, eat_by);
