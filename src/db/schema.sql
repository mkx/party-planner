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
  join_plus_secret TEXT,       -- second invitation link: guests may bring a +1
  location_address TEXT NOT NULL DEFAULT '', -- shown only to guests with a confirmed seat
  location_notes   TEXT NOT NULL DEFAULT '', -- e.g. floor, doorbell, parking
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
  final_at    TEXT,                       -- line-up of this date fixed (NULL = still open)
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
  plus_one      INTEGER NOT NULL DEFAULT 0, -- may bring a +1 (joined via the +1 link or allowed by organizer)
  companion_of  TEXT REFERENCES guest(id) ON DELETE CASCADE, -- this guest is the +1 of another guest
  alone_ok      INTEGER NOT NULL DEFAULT 0, -- with a +1: may be placed alone if only one seat is left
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

-- Web push subscriptions. One device (endpoint) can hold several roles,
-- e.g. guest in two series and organizer: one row per (endpoint, holder).
CREATE TABLE IF NOT EXISTS push_subscription (
  endpoint   TEXT NOT NULL,
  holder     TEXT NOT NULL, -- 'owner' | 'g:<guest id>' | 'c:<cohost id>'
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  guest_id   TEXT REFERENCES guest(id) ON DELETE CASCADE,
  cohost_id  TEXT REFERENCES cohost(id) ON DELETE CASCADE,
  owner      INTEGER NOT NULL DEFAULT 0,
  lang       TEXT NOT NULL DEFAULT 'en',
  created_at TEXT NOT NULL,
  PRIMARY KEY (endpoint, holder),
  CHECK ((guest_id IS NOT NULL) + (cohost_id IS NOT NULL) + (owner = 1) = 1)
);
CREATE INDEX IF NOT EXISTS push_guest ON push_subscription(guest_id);
CREATE INDEX IF NOT EXISTS push_cohost ON push_subscription(cohost_id);

-- Reminders already queued, so each is sent once.
CREATE TABLE IF NOT EXISTS reminder_sent (
  key        TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

-- Messages from organizers to guests ("please bring a dessert").
CREATE TABLE IF NOT EXISTS message (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  sender     TEXT NOT NULL DEFAULT '',  -- 'owner' or co-host label
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS message_recipient (
  message_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  guest_id   TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  devices    INTEGER NOT NULL DEFAULT 0, -- devices the push reached
  PRIMARY KEY (message_id, guest_id)
);
CREATE INDEX IF NOT EXISTS message_recipient_guest ON message_recipient(guest_id);

-- Who brings what. Template per series, copied into each session's own list.
CREATE TABLE IF NOT EXISTS bring_template (
  id         TEXT PRIMARY KEY,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  pos        INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bring_item (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  template_id TEXT REFERENCES bring_template(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  pos         INTEGER NOT NULL,
  added_by    TEXT REFERENCES guest(id) ON DELETE SET NULL, -- NULL = organizer
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bring_item_session ON bring_item(session_id, pos);
CREATE TABLE IF NOT EXISTS bring_claim (
  item_id    TEXT NOT NULL REFERENCES bring_item(id) ON DELETE CASCADE,
  guest_id   TEXT NOT NULL REFERENCES guest(id) ON DELETE CASCADE,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, guest_id)
);

-- Small app-wide settings (e.g. the secret of the organizer's calendar feed).
CREATE TABLE IF NOT EXISTS app_setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Further invitation links of a series (besides the two standard ones), optionally limited
-- to chosen dates. Guests who joined through one remember it (guest.link_id).
CREATE TABLE IF NOT EXISTS join_link (
  id          TEXT PRIMARY KEY,
  series_id   TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  label       TEXT NOT NULL DEFAULT '',
  secret      TEXT NOT NULL UNIQUE, -- readable, like series.join_secret
  plus_one    INTEGER NOT NULL DEFAULT 0,
  limited     INTEGER NOT NULL DEFAULT 0, -- 1 = only the dates in join_link_session
  revoked_at  TEXT,                       -- no new sign-ups; joined guests keep their limit
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS join_link_session (
  link_id     TEXT NOT NULL REFERENCES join_link(id) ON DELETE CASCADE,
  session_id  TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  PRIMARY KEY (link_id, session_id)
);
