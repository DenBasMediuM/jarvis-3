-- D1 схема модуля «Улучшения»
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',          -- open | submitted | merged | abandoned
  rounds INTEGER NOT NULL DEFAULT 0,            -- сколько раз ИИ задавал уточнения
  user_messages INTEGER NOT NULL DEFAULT 0,
  context_json TEXT,
  messages_json TEXT NOT NULL DEFAULT '[]',     -- [{role, text, at}]
  last_ai_json TEXT,                            -- последний ответ ИИ (draft + assessment)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conv_login ON conversations(login, created_at);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL,
  conversation_id INTEGER,
  type TEXT NOT NULL DEFAULT 'improvement',
  title TEXT NOT NULL,
  area TEXT,
  problem TEXT,
  proposal TEXT,
  benefit TEXT,
  acceptance_json TEXT,
  original_text TEXT,
  assessment_json TEXT,
  duplicate_hint INTEGER,
  status TEXT NOT NULL DEFAULT 'new',           -- new | approved | in_progress | done | rejected
  admin_comment TEXT,
  priority INTEGER,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_req_login ON requests(login);
CREATE INDEX IF NOT EXISTS idx_req_status ON requests(status);

CREATE TABLE IF NOT EXISTS votes (
  request_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (request_id, login)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);

-- ---------- Аутсорс мастера (раздел витрины «Аутсорс мастера») ----------
-- Кандидаты в аутсорсеры: воронка менеджера.
CREATE TABLE IF NOT EXISTS outsource_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'master_home',     -- master_home | master_sc | service
  name TEXT NOT NULL,
  contact TEXT,                                  -- телефон / телеграм
  source_url TEXT,                               -- ссылка на объявление
  area TEXT,                                     -- город / район
  devices TEXT,                                  -- какую технику берёт
  terms TEXT,                                    -- условия оплаты
  stage TEXT NOT NULL DEFAULT 'found',           -- found | contacted | trial | regular | paused | lost
  stage_at TEXT NOT NULL,
  lost_reason TEXT,
  crm_engineer TEXT,                             -- мастер в Gincore (как в карточке заказа)
  cash_contractor TEXT,                          -- получатель выплат в кассе Gincore
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_out_cand_stage ON outsource_candidates(stage);

-- Пробные (и последующие отслеживаемые) передачи устройств.
CREATE TABLE IF NOT EXISTS outsource_trials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id INTEGER NOT NULL,
  ticket TEXT NOT NULL,                          -- № квитанции Gincore
  source TEXT NOT NULL DEFAULT 'client',         -- donor | client
  device TEXT,
  issue TEXT,
  handed_at TEXT NOT NULL,                       -- YYYY-MM-DD
  due_at TEXT,                                   -- обещанный срок, YYYY-MM-DD
  price REAL,                                    -- согласованная цена работы
  comment TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  result_quality INTEGER,                        -- 1..5
  result_on_time INTEGER,                        -- 1 / 0
  result_decision TEXT,                          -- take | again | reject
  result_comment TEXT,
  result_by TEXT,
  result_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_out_trial_cand ON outsource_trials(candidate_id);

-- Журнал действий менеджера (отчётность по процессу).
CREATE TABLE IF NOT EXISTS outsource_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT,
  action TEXT NOT NULL,                          -- candidate_created | candidate_updated | stage_changed | trial_created | trial_result | note
  candidate_id INTEGER,
  trial_id INTEGER,
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_out_log_at ON outsource_log(at);
CREATE TABLE IF NOT EXISTS clients_clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'person',
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'other',
  stage TEXT NOT NULL DEFAULT 'found',
  stage_at TEXT NOT NULL,
  lost_reason TEXT,
  phones TEXT NOT NULL DEFAULT '[]',
  contacts TEXT NOT NULL DEFAULT '[]',
  legal TEXT NOT NULL DEFAULT '{}',
  conditions TEXT NOT NULL DEFAULT '{}',
  area TEXT,
  devices TEXT,
  notes TEXT,
  next_step TEXT,
  next_step_at TEXT,
  last_touch_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cl_stage ON clients_clients(stage);
CREATE TABLE IF NOT EXISTS clients_contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  number TEXT,
  kind TEXT NOT NULL DEFAULT 'legal',
  status TEXT NOT NULL DEFAULT 'draft',
  signed_at TEXT,
  valid_from TEXT,
  valid_to TEXT,
  file_url TEXT,
  body TEXT,
  notes TEXT,
  subject TEXT,
  price REAL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cl_contract_client ON clients_contracts(client_id);
CREATE TABLE IF NOT EXISTS clients_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT,
  action TEXT NOT NULL,
  client_id INTEGER,
  contract_id INTEGER,
  channel TEXT,
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_cl_log_at ON clients_log(at);
CREATE TABLE IF NOT EXISTS clients_decisions (
  phone TEXT PRIMARY KEY,
  decision TEXT NOT NULL,
  until TEXT,
  reason TEXT,
  client_id INTEGER,
  login TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clients_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clients_snapshot (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS diag_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'consult',
  source TEXT NOT NULL DEFAULT 'other',
  device TEXT,
  category TEXT,
  master TEXT,
  consult_note TEXT,
  price INTEGER,
  prepay INTEGER NOT NULL DEFAULT 0,
  decline_reason TEXT,
  comment TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diag_ticket ON diag_cases(ticket);
CREATE TABLE IF NOT EXISTS diag_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  login TEXT,
  action TEXT NOT NULL,
  case_id INTEGER,
  ticket TEXT,
  text TEXT
);
CREATE INDEX IF NOT EXISTS idx_diag_log_at ON diag_log(at);
CREATE TABLE IF NOT EXISTS diag_snapshot (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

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

-- Монитор СЦ, шаг 1: бот Telegram в рабочих чатах. Храним только метаданные сообщений, без текста.
CREATE TABLE IF NOT EXISTS tg_chats (
  chat_id INTEGER PRIMARY KEY,
  title TEXT,
  type TEXT,                      -- group | supergroup
  active INTEGER NOT NULL DEFAULT 1,
  added_at TEXT,
  added_by INTEGER,               -- Telegram id того, кто добавил бота
  removed_at TEXT,
  migrated_to INTEGER,            -- группу превратили в супергруппу: новый chat_id
  first_msg_at TEXT,
  last_msg_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tg_users (
  user_id INTEGER PRIMARY KEY,
  name TEXT,
  username TEXT,
  is_bot INTEGER NOT NULL DEFAULT 0,
  first_at TEXT,
  last_at TEXT
);

CREATE TABLE IF NOT EXISTS tg_messages (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  at TEXT NOT NULL,               -- время отправки, UTC (ISO)
  user_id INTEGER,                -- NULL — от имени чата/канала
  kind TEXT NOT NULL,             -- text | photo | voice | video | video_note | document | sticker | audio | animation | poll | location | contact | other
  length INTEGER NOT NULL DEFAULT 0,   -- символов в тексте или подписи
  is_reply INTEGER NOT NULL DEFAULT 0,
  is_forward INTEGER NOT NULL DEFAULT 0,
  media_group_id TEXT,            -- альбом: несколько фото одним действием
  thread_id INTEGER,              -- тема форума
  edited_at TEXT,
  edit_count INTEGER NOT NULL DEFAULT 0,
  reply_to INTEGER,               -- message_id сообщения, на которое ответили (0014)
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_messages_at ON tg_messages(at);
CREATE INDEX IF NOT EXISTS idx_tg_messages_user_at ON tg_messages(user_id, at);

-- Монитор СЦ: текст сообщений рабочих чатов (отдельно от метаданных, чтобы задавать срок хранения отдельно).
CREATE TABLE IF NOT EXISTS tg_texts (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  text TEXT,                      -- текст или подпись к медиа; после правок — последняя версия
  original_text TEXT,             -- первая версия, если сообщение правили (иначе NULL)
  file_id TEXT,                   -- медиа: id файла в Telegram (бот может скачать позже)
  file_unique_id TEXT,
  file_name TEXT,
  mime_type TEXT,
  file_size INTEGER,
  reply_text TEXT,                -- начало текста сообщения, на которое ответили (до 500 символов, 0014)
  PRIMARY KEY (chat_id, message_id)
);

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

-- Монитор СЦ, шаг 4: события из Jarvis-сборки (ленты Gincore, звонки «Сбора отзывов»).
-- Сообщения бота и действия на витрине Worker берёт из своих таблиц (tg_*, *_log).
CREATE TABLE IF NOT EXISTS monitor_events (
  key TEXT PRIMARY KEY,           -- хэш (квитанция, время, автор, тип, текст) — повтор не создаёт дубль
  source TEXT NOT NULL,           -- gincore | jarvis | binotel
  day TEXT NOT NULL,              -- местный день (Киев), ГГГГ-ММ-ДД
  at TEXT NOT NULL,               -- UTC ISO (Gincore — до минуты)
  actor TEXT NOT NULL,            -- gincore: имя автора в ленте; jarvis: логин витрины; binotel: линия
  kind TEXT NOT NULL,             -- accepted | issued | status | master | comment | comment_private | sms | review_call | call_in | call_out | call_missed
  order_id TEXT,
  detail TEXT,                    -- новый статус, мастер, исход звонка
  text TEXT,                      -- текст строки ленты (≤ 300); binotel — городской номер
  synced_at TEXT NOT NULL,
  duration_sec INTEGER,           -- binotel: длительность разговора
  wait_sec INTEGER,               -- binotel: ожидание до ответа / сброса
  phone TEXT,                     -- binotel: номер клиента
  branch_id TEXT                  -- binotel: филиал по линии; NULL — пропущенный (группа 822) или чужая линия
);
CREATE INDEX IF NOT EXISTS idx_monitor_events_day ON monitor_events(day, actor);

-- Главная витрины: своя раскладка (блоки, карточки, графики) — только с правом home.custom
CREATE TABLE IF NOT EXISTS home_layouts (
  login TEXT PRIMARY KEY,         -- логин витрины (нижний регистр)
  layout_json TEXT NOT NULL,      -- {v, blocks: [{t, items: [{id, s}]}], known: [id]}
  updated_at TEXT NOT NULL
);

-- Монитор Jarvis: действия пользователей витрины и присутствие по минутам (90 дней)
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

-- Распределение задач: кто что делает и через какой раздел витрины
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

-- Снимки разделов с личными данными клиентов («Отзывы», «Дебиторка»): вместо открытого data.json на GitHub
-- Jarvis кладёт их сюда (PUT /admin/snapshot/:name), витрина берёт по входу и праву (GET /snapshot/:name)
CREATE TABLE IF NOT EXISTS snapshots (
  name TEXT PRIMARY KEY,          -- reviews | vyrobotka
  json TEXT NOT NULL,             -- снимок целиком, без ключей записи
  etag TEXT NOT NULL,             -- для кэша браузера (If-None-Match)
  size INTEGER NOT NULL,          -- байт
  exported_at TEXT,               -- exported_at из снимка
  updated_at TEXT NOT NULL
);
