-- All timestamps are UTC ISO-8601 strings. Display time zone: Europe/Zurich.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS series (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  mode          TEXT NOT NULL DEFAULT 'fair' CHECK (mode IN ('fair')), -- 'simple' later
  capacity      INTEGER NOT NULL DEFAULT 6 CHECK (capacity > 0),
  min_to_run    INTEGER NOT NULL DEFAULT 1 CHECK (min_to_run >= 0),
  max_per_guest INTEGER NOT NULL DEFAULT 2 CHECK (max_per_guest > 0),
  deadline      TEXT,
  offer_hours   INTEGER NOT NULL DEFAULT 24,
  status        TEXT NOT NULL DEFAULT 'preferences'
                CHECK (status IN ('preferences', 'review', 'open', 'finished')),
  join_secret   TEXT NOT NULL, -- shareable link secret, kept readable so organizers can re-copy it
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cohost (
  id          TEXT PRIMARY KEY,
  series_id   TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  label       TEXT NOT NULL DEFAULT '',
  token_hash  TEXT NOT NULL UNIQUE,
  revoked_at  TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id          TEXT PRIMARY KEY,
  series_id   TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  starts_at   TEXT NOT NULL,
  ends_at     TEXT NOT NULL,
  capacity    INTEGER CHECK (capacity IS NULL OR capacity > 0), -- NULL = series default
  status      TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'dropped', 'cancelled')),
  keep        INTEGER NOT NULL DEFAULT 0, -- organizer: never drop for minimum
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guest (
  id            TEXT PRIMARY KEY,
  series_id     TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  lang          TEXT NOT NULL DEFAULT 'en',
  token_hash    TEXT NOT NULL UNIQUE,
  manual        INTEGER NOT NULL DEFAULT 0, -- added by organizer
  claimed_at    TEXT,                        -- manual guest took over via private link
  desired       INTEGER NOT NULL DEFAULT 1,
  above_divider INTEGER NOT NULL DEFAULT 0,
  push_sub      TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ranking (
  guest_id   TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  pos        INTEGER NOT NULL,
  comment    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (guest_id, session_id)
);

CREATE TABLE IF NOT EXISTS wish (
  guest_id       TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  other_guest_id TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  PRIMARY KEY (guest_id, other_guest_id)
);

CREATE TABLE IF NOT EXISTS reservation (
  guest_id   TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  PRIMARY KEY (guest_id, session_id)
);

-- Live seats after publishing: confirmed, waitlisted, or offered (awaiting confirmation).
CREATE TABLE IF NOT EXISTS seat (
  guest_id      TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  session_id    TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  state         TEXT NOT NULL CHECK (state IN ('confirmed', 'waitlist', 'offered')),
  wait_pos      INTEGER,
  offer_expires TEXT,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (guest_id, session_id)
);
CREATE INDEX IF NOT EXISTS seat_session ON seat(session_id, state, wait_pos);
CREATE INDEX IF NOT EXISTS seat_offer ON seat(state, offer_expires);

-- Allocation proposal under organizer review.
CREATE TABLE IF NOT EXISTS proposal (
  series_id   TEXT PRIMARY KEY REFERENCES series(id) ON DELETE CASCADE,
  seed        INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- Outbox consumed by the push sender (step 5).
CREATE TABLE IF NOT EXISTS outbox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  recipient  TEXT NOT NULL CHECK (recipient IN ('guest', 'organizers')),
  guest_id   TEXT REFERENCES guest(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  sent_at    TEXT
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(sent_at);
