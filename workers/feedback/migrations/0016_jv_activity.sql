-- Монитор Jarvis: действия пользователей витрины (входы, просмотры, изменения) и присутствие по минутам.
-- Хранится 90 дней: старое удаляется раз в сутки при первой записи нового дня.
CREATE TABLE IF NOT EXISTS jv_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT NOT NULL,
  kind TEXT NOT NULL,                            -- login | logout | view | change
  area TEXT,                                     -- раздел витрины
  action TEXT,                                   -- что сделал
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_jv_act_at ON jv_activity(at);

CREATE TABLE IF NOT EXISTS jv_presence (
  login TEXT NOT NULL,
  minute TEXT NOT NULL,                          -- UTC ГГГГ-ММ-ДДTЧЧ:ММ
  state TEXT NOT NULL,                           -- a — вкладка на экране, b — открыта в фоне
  PRIMARY KEY (login, minute)
);
