-- Распределение задач: кто что делает и через какой раздел витрины (право processes.tasks)
CREATE TABLE IF NOT EXISTS ops_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  note TEXT,
  module TEXT,                                   -- id раздела витрины (пункт меню) или NULL — вне витрины
  need TEXT,                                     -- нужное право (раздел или его «полный доступ»)
  freq TEXT NOT NULL DEFAULT 'event',            -- day | week | month | event
  sort INTEGER NOT NULL DEFAULT 100,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS ops_task_users (
  task_id INTEGER NOT NULL,
  login TEXT NOT NULL,                           -- логин витрины (нижний регистр)
  PRIMARY KEY (task_id, login)
);
