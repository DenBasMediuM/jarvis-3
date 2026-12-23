-- Расписание менеджеров. Только новые таблицы — существующие не трогаем.
-- Справочник менеджеров (фото — отдельной таблицей, чтобы список грузился быстро).
CREATE TABLE IF NOT EXISTS sched_managers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  color TEXT NOT NULL,             -- #rrggbb
  status TEXT NOT NULL,            -- active | substitute | inactive
  login TEXT,                      -- логин витрины (users.json), если есть
  photo_shape TEXT NOT NULL DEFAULT 'circle', -- circle | square
  sort INTEGER NOT NULL DEFAULT 100,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sched_photos (
  manager_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,              -- data:image/jpeg;base64,… (256×256, сжато в браузере)
  updated_at TEXT NOT NULL
);

-- Неделя: дата понедельника и статус
CREATE TABLE IF NOT EXISTS sched_weeks (
  week_start TEXT PRIMARY KEY,     -- ГГГГ-ММ-ДД (понедельник)
  status TEXT NOT NULL DEFAULT 'draft', -- draft | approved
  approved_by TEXT,
  approved_at TEXT,
  updated_at TEXT NOT NULL
);

-- Смена: менеджер × день × филиал (branch_id = 'remote' — удалённо / задачи без филиала)
CREATE TABLE IF NOT EXISTS sched_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL,
  date TEXT NOT NULL,              -- ГГГГ-ММ-ДД
  branch_id TEXT NOT NULL,
  manager_id INTEGER NOT NULL,
  start_time TEXT,                 -- ЧЧ:ММ; пусто — часы филиала
  end_time TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_shifts_date ON sched_shifts(date);
CREATE INDEX IF NOT EXISTS idx_sched_shifts_week ON sched_shifts(week_start);
CREATE INDEX IF NOT EXISTS idx_sched_shifts_manager ON sched_shifts(manager_id);

-- История изменений: кто, когда, что (было → стало)
CREATE TABLE IF NOT EXISTS sched_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT,
  action TEXT NOT NULL,            -- manager_add | manager_edit | manager_photo | manager_delete | shift_add | shift_move | …
  week_start TEXT,
  shift_id INTEGER,
  manager_id INTEGER,
  after_approval INTEGER NOT NULL DEFAULT 0,
  before_json TEXT,
  after_json TEXT,
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_log_at ON sched_log(at);
CREATE INDEX IF NOT EXISTS idx_sched_log_week ON sched_log(week_start);

-- Стартовый справочник (только если пустой)
INSERT INTO sched_managers (name, color, status, login, sort, created_by, created_at, updated_at)
SELECT 'Аля', '#0f6e56', 'active', 'zlatal', 10, 'system', '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z'
WHERE NOT EXISTS (SELECT 1 FROM sched_managers);
INSERT INTO sched_managers (name, color, status, login, sort, created_by, created_at, updated_at)
SELECT 'Вика', '#1f6fb2', 'active', 'vikid1', 20, 'system', '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z'
WHERE (SELECT COUNT(*) FROM sched_managers) = 1;
INSERT INTO sched_managers (name, color, status, login, sort, created_by, created_at, updated_at)
SELECT 'Марго', '#c45c26', 'active', 'margob', 30, 'system', '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z'
WHERE (SELECT COUNT(*) FROM sched_managers) = 2;
INSERT INTO sched_managers (name, color, status, login, sort, created_by, created_at, updated_at)
SELECT 'Инна', '#6b4fa0', 'active', 'balta', 40, 'system', '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z'
WHERE (SELECT COUNT(*) FROM sched_managers) = 3;
INSERT INTO sched_managers (name, color, status, login, sort, created_by, created_at, updated_at)
SELECT 'Аня Толмачева', '#b8860b', 'substitute', NULL, 50, 'system', '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z'
WHERE (SELECT COUNT(*) FROM sched_managers) = 4;
