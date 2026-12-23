-- Монитор СЦ, шаг 3: привязка карточки менеджера (из «Расписания») к его следам.
-- Отдельная таблица: «Расписание» отдаёт карточки целиком, а привязку видит только доступ processes.monitor.
CREATE TABLE IF NOT EXISTS monitor_links (
  manager_id INTEGER PRIMARY KEY,   -- sched_managers.id
  gincore_name TEXT,                -- автор в ленте квитанций Gincore, как он подписан («Інна Балта»)
  tg_user_id INTEGER,               -- tg_users.user_id
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_monitor_links_gincore ON monitor_links(gincore_name) WHERE gincore_name IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_monitor_links_tg ON monitor_links(tg_user_id) WHERE tg_user_id IS NOT NULL;
