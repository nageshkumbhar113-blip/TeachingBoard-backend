-- 📨 nks-tg: the Telegram funnel's own D1 (owner 2026-12-09). Render / Atlas never see this.
-- one row per Telegram user (tg > 0) — or an app-only sharer (tg < 0, a made-up id, never messaged)
CREATE TABLE IF NOT EXISTS users (
  tg INTEGER PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  course TEXT NOT NULL DEFAULT '',        -- the course key, e.g. tet1-mr (its language = the message language)
  ref_code TEXT NOT NULL UNIQUE,          -- this person's share code (t.me/<bot>?start=r_<ref_code>)
  ref_by INTEGER NOT NULL DEFAULT 0,      -- who brought them (a tg), 0 = nobody
  grp TEXT NOT NULL DEFAULT '',           -- the group they came from (chat id)
  src TEXT NOT NULL DEFAULT '',           -- r | g | ch | '' (direct)
  is_new INTEGER NOT NULL DEFAULT 0,      -- 1 = first seen with that /start (only such a friend can earn a reward)
  started_at INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL DEFAULT 0,
  intro_q TEXT NOT NULL DEFAULT '',       -- the 5 intro questions (a copy), JSON
  intro_i INTEGER NOT NULL DEFAULT -1,    -- -1 = not started, 0..4 = the question asked, 5 = done
  intro_res TEXT NOT NULL DEFAULT '',     -- JSON [0|1 …]
  weak TEXT NOT NULL DEFAULT '',          -- "subject — lesson" (the weak part)
  daily_opt INTEGER NOT NULL DEFAULT 0,
  stopped INTEGER NOT NULL DEFAULT 0,     -- "थांबवा" / stop
  blocked INTEGER NOT NULL DEFAULT 0,     -- 403: the user blocked the bot
  code TEXT NOT NULL DEFAULT '',          -- the app account (student code), from the app's install report
  installed_at INTEGER NOT NULL DEFAULT 0,
  test_at INTEGER NOT NULL DEFAULT 0,     -- first test in the app
  paid_at INTEGER NOT NULL DEFAULT 0,
  maha_at INTEGER NOT NULL DEFAULT 0,
  maha_week TEXT NOT NULL DEFAULT '', maha_score INTEGER NOT NULL DEFAULT 0, maha_total INTEGER NOT NULL DEFAULT 0,
  maha_rank INTEGER NOT NULL DEFAULT 0, maha_of INTEGER NOT NULL DEFAULT 0,
  free_until INTEGER NOT NULL DEFAULT 0,
  remind_at INTEGER NOT NULL DEFAULT 0, winback_at INTEGER NOT NULL DEFAULT 0, freeend_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS users_code ON users (code);
CREATE INDEX IF NOT EXISTS users_ref ON users (ref_by);
CREATE INDEX IF NOT EXISTS users_grp ON users (grp);

-- groups the bot was added to (and channels it saw)
CREATE TABLE IF NOT EXISTS groups (
  chat TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'group', title TEXT NOT NULL DEFAULT '',
  admin_tg INTEGER NOT NULL DEFAULT 0, course TEXT NOT NULL DEFAULT 'tet1-mr', hour INTEGER NOT NULL DEFAULT 8,
  active INTEGER NOT NULL DEFAULT 1, added_at INTEGER NOT NULL DEFAULT 0, posts INTEGER NOT NULL DEFAULT 0, last_day TEXT NOT NULL DEFAULT '',
  inv TEXT NOT NULL DEFAULT '',            -- a group: its own invite link to its course's channel (createChatInviteLink, name g<chat>)
  ch_joins INTEGER NOT NULL DEFAULT 0      -- a group: channel joins through its link · a channel: all joins seen
);

-- the courses the bot offers (from the server's course registry, written by tools/engine-pack/tg-week.cjs --upload)
CREATE TABLE IF NOT EXISTS courses (key TEXT PRIMARY KEY, label TEXT NOT NULL, lang TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
-- the day's 3 questions per course (engine pack only), and the week's 5 intro questions
CREATE TABLE IF NOT EXISTS daily (course TEXT NOT NULL, day TEXT NOT NULL, qs TEXT NOT NULL, PRIMARY KEY (course, day));
CREATE TABLE IF NOT EXISTS intro (course TEXT NOT NULL, week TEXT NOT NULL, qs TEXT NOT NULL, PRIMARY KEY (course, week));
-- 📝 the free 20-mark test (Mini App): one paper per course per day (tg-week.cjs), one take per person per course per day
CREATE TABLE IF NOT EXISTS papers (course TEXT NOT NULL, day TEXT NOT NULL, qs TEXT NOT NULL, PRIMARY KEY (course, day));
CREATE TABLE IF NOT EXISTS takes (
  tg INTEGER NOT NULL, course TEXT NOT NULL, day TEXT NOT NULL, paper_day TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
  sec INTEGER NOT NULL, parts TEXT NOT NULL DEFAULT '[]', weak TEXT NOT NULL DEFAULT '', ans TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
  PRIMARY KEY (tg, course, day)
);
CREATE INDEX IF NOT EXISTS takes_rank ON takes (course, day, score, sec);
-- a picture once uploaded to Telegram is sent again by its file_id
CREATE TABLE IF NOT EXISTS card_ids (key TEXT PRIMARY KEY, file_id TEXT NOT NULL);

-- the send queue (the cron sends a few each minute: the free plan's 50 calls a run)
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, tg INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL,
  capped INTEGER NOT NULL DEFAULT 0, prio INTEGER NOT NULL DEFAULT 5, data TEXT NOT NULL DEFAULT '{}', due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS outbox_due ON outbox (prio, id);
-- what was sent to a person (the weekly cap counts the capped ones)
CREATE TABLE IF NOT EXISTS sent (tg INTEGER NOT NULL, kind TEXT NOT NULL, capped INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sent_tg ON sent (tg, at);
-- each planned hour once (the cron runs every minute)
CREATE TABLE IF NOT EXISTS ticks (k TEXT PRIMARY KEY, at INTEGER NOT NULL);

-- 🎁 rewards: one row per reward id; granted on Render only through POST /api/tg/reward (idempotent there too)
CREATE TABLE IF NOT EXISTS rewards (
  rid TEXT PRIMARY KEY, ben_tg INTEGER NOT NULL, kind TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL,
  via TEXT NOT NULL DEFAULT 'r', friend_tg INTEGER NOT NULL DEFAULT 0, friend_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, done_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS rewards_ben ON rewards (ben_tg, status);
CREATE INDEX IF NOT EXISTS rewards_at ON rewards (why, at);
