-- Монитор СЦ, шаг 4: события из Jarvis-сборки (ленты Gincore, звонки «Сбора отзывов»).
-- Сообщения бота и действия на витрине Worker берёт из своих таблиц (tg_*, *_log).
CREATE TABLE IF NOT EXISTS monitor_events (
  key TEXT PRIMARY KEY,           -- хэш (квитанция, время, автор, тип, текст) — повтор не создаёт дубль
  source TEXT NOT NULL,           -- gincore | jarvis
  day TEXT NOT NULL,              -- местный день (Киев), ГГГГ-ММ-ДД
  at TEXT NOT NULL,               -- UTC ISO (Gincore — до минуты)
  actor TEXT NOT NULL,            -- gincore: имя автора в ленте; jarvis: логин витрины
  kind TEXT NOT NULL,             -- accepted | issued | status | master | comment | comment_private | sms | review_call
  order_id TEXT,
  detail TEXT,                    -- новый статус, мастер, исход звонка
  text TEXT,                      -- текст строки ленты (≤ 300)
  synced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_monitor_events_day ON monitor_events(day, actor);
