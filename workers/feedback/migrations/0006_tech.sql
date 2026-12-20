-- Техотдел (технический консультант). Только новые таблицы — существующие не трогаем.
CREATE TABLE IF NOT EXISTS tech_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,              -- hung | refusal | parts | consult | candidate | idea | rework
  ticket TEXT,
  device TEXT,
  amount REAL,                     -- экономия на запчастях, грн
  topic TEXT,                      -- вид экономии / тема консультации
  rating INTEGER,                  -- оценка кандидата 1–5
  candidate_id INTEGER,
  candidate_name TEXT,
  title TEXT,                      -- идея недели
  idea_status TEXT,                -- new | discuss | accepted | rejected
  comment TEXT,
  entry_date TEXT NOT NULL,        -- ГГГГ-ММ-ДД
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tech_entries_date ON tech_entries(entry_date);
CREATE INDEX IF NOT EXISTS idx_tech_entries_kind ON tech_entries(kind);

CREATE TABLE IF NOT EXISTS tech_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  effective_from TEXT NOT NULL,    -- ГГГГ-ММ: действует с этого месяца
  tiers TEXT NOT NULL,             -- JSON [{from, pct}]
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
INSERT INTO tech_tiers (effective_from, tiers, note, created_by, created_at)
SELECT '2000-01', '[{"from":0,"pct":0.5},{"from":550000,"pct":1},{"from":600000,"pct":1.5}]', 'стартовые ступени', 'system', '2026-12-20T00:00:00Z'
WHERE NOT EXISTS (SELECT 1 FROM tech_tiers);

CREATE TABLE IF NOT EXISTS tech_claims (
  ticket TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tech_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT,
  action TEXT NOT NULL,
  entry_id INTEGER,
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_tech_log_at ON tech_log(at);

CREATE TABLE IF NOT EXISTS tech_snapshot (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
