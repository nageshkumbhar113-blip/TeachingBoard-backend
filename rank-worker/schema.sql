-- 🏆 one row per person per महा-Test (the first score sent is kept)
CREATE TABLE IF NOT EXISTS maha_scores (
  week TEXT NOT NULL,          -- the Sunday, YYYYMMDD
  course TEXT NOT NULL,        -- the course key, e.g. tet1-mr
  code TEXT NOT NULL,          -- the student code
  name TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL,
  total INTEGER NOT NULL,
  sec INTEGER NOT NULL DEFAULT 0,   -- time taken (ties: the faster one first)
  at INTEGER NOT NULL,
  PRIMARY KEY (week, course, code)
);
CREATE INDEX IF NOT EXISTS maha_rank ON maha_scores (week, course, score DESC, sec ASC);

-- 🙋 "मला हा course हवा": one row per phone per wished course
CREATE TABLE IF NOT EXISTS interest (
  grp TEXT NOT NULL,           -- school | exam
  course TEXT NOT NULL,        -- the coming-soon id, e.g. tait
  device TEXT NOT NULL,        -- a random id kept on the phone
  code TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  PRIMARY KEY (grp, course, device)
);
