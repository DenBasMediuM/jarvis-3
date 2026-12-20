-- Техотдел: вопросы консультанту из «Платной диагностики». Только новая таблица.
CREATE TABLE IF NOT EXISTS tech_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket TEXT NOT NULL,
  device TEXT,
  question TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  asked_at TEXT NOT NULL,
  answer TEXT,
  topic TEXT,
  answered_by TEXT,
  answered_at TEXT,
  entry_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tech_q_ticket ON tech_questions(ticket);
CREATE INDEX IF NOT EXISTS idx_tech_q_open ON tech_questions(answered_at);
