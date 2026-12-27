# jarvis-feedback (Cloudflare Worker) — модуль «Улучшения»

Заявки пользователей витрины → диалог с ИИ (уточнения, ≤3 раундов) → оформленная заявка →
дорожная карта в админке Jarvis → решение с комментарием, которое видит автор.

- **D1** (`DB`) — диалоги, заявки, голоса «+1», описание продукта (`meta.product`).
- **Авторизация** — Worker сам проверяет пароль по `docs/auth/users.json` (PBKDF2) и выдаёт
  подписанный токен (HMAC, 30 дней). Витрина получает его при входе.
- **ИИ** — OpenAI `gpt-4o-mini`, ключ только в секрете Worker (`OPENAI_BASE_URL` можно переопределить в vars).
- **Описание продукта** — `PRODUCT.md` в корне репо; Jarvis отправляет его в Worker (`PUT /admin/product`).

## Деплой (один раз)

```bash
cd workers/feedback
npx wrangler login
npx wrangler d1 create jarvis-feedback          # скопируйте database_id в wrangler.toml
npx wrangler d1 execute jarvis-feedback --remote --file=schema.sql
npx wrangler secret put OPENAI_API_KEY          # ключ OpenAI
npx wrangler secret put TOKEN_SECRET            # длинная случайная строка (openssl rand -hex 32)
npx wrangler secret put ADMIN_KEY               # длинная случайная строка — её же в .env Jarvis
npx wrangler deploy
```

В `.env` Jarvis:

```bash
JARVIS_FEEDBACK_URL=https://jarvis-feedback.<account>.workers.dev
JARVIS_FEEDBACK_ADMIN_KEY=<тот же ADMIN_KEY>
```

Обновление кода: `npx wrangler deploy`. Схема идемпотентна (`CREATE … IF NOT EXISTS`).

## API

| Метод | Путь | Кто | Что |
|---|---|---|---|
| POST | `/auth/login` | витрина | `{login,password}` → `{token}` |
| POST | `/conversations` | пользователь | новое пожелание `{message, context}` → ответ ИИ |
| POST | `/conversations/:id/messages` | пользователь | ответ на уточнения |
| POST | `/conversations/:id/submit` | пользователь | отправить (возможно поправленный) черновик |
| POST | `/requests/:id/vote` | пользователь | «+1» к похожей заявке вместо новой |
| GET | `/requests/mine` | пользователь | свои и поддержанные заявки со статусами |
| GET | `/admin/requests` | Jarvis | все заявки + оценка ИИ + переписка |
| PATCH | `/admin/requests/:id` | Jarvis | `{status, admin_comment, priority}` |
| PUT | `/admin/product` | Jarvis | `{markdown}` — описание продукта для ИИ |

Лимиты: 10 новых заявок в день на пользователя, 10 сообщений в диалоге, 2000 символов на сообщение.

Тесты чистых функций: `npm test` (Node ≥ 20).

## Раздел «Аутсорс мастера» (`src/outsource.js`)

Тот же Worker хранит воронку аутсорсеров: таблицы `outsource_candidates`, `outsource_trials`,
`outsource_log`, план — `meta.outsource_plan`. Доступ — токен входа витрины + доступ
`processes.outsource` (менеджер) или `processes.outsource_lead` (руководитель, может менять план).

Подключение (один раз, после обновления кода):

```bash
cd workers/feedback
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0002_outsource.sql
npx wrangler deploy
```

| Метод | Путь | Что |
|---|---|---|
| GET | `/outsource/state` | кандидаты, передачи, журнал (180 дн.), план, права, `people` — `{login: {name, color, sort}}` из карточек «Расписания» |
| POST | `/outsource/candidates` | новый кандидат |
| PATCH | `/outsource/candidates/:id` | правка карточки |
| POST | `/outsource/candidates/:id/stage` | смена стадии (`lost` — с причиной) |
| POST | `/outsource/candidates/:id/note` | запись в журнал |
| POST | `/outsource/trials` | передача устройства (первая → стадия «Пробник») |
| POST | `/outsource/trials/:id/result` | оценка пробника (take → «Постоянный», reject → «Отказ») |
| PUT | `/outsource/plan` | недельный план и цель (руководитель) |
| GET | `/admin/outsource/state` | то же для Jarvis (`ADMIN_KEY`) |

## Раздел «Постоянные клиенты» (`src/clients.js`)

Таблицы `clients_clients`, `clients_contracts`, `clients_log`, `clients_decisions`, `clients_templates`,
`clients_snapshot`; справочник условий, настройки и план — в `meta`. Доступ — токен входа витрины +
`processes.clients` (менеджер) или `processes.clients_lead` (руководитель, может менять план).
CRM-снимок (метрики клиентов, кандидаты из базы) присылает Jarvis через `PUT /admin/clients/snapshot` —
в публичный репозиторий витрины клиентские данные не попадают.

```bash
cd workers/feedback
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0003_clients.sql
npx wrangler deploy
```

## Раздел «Расписание менеджеров» (`src/schedule.js`)

Таблицы `sched_managers`, `sched_photos`, `sched_weeks`, `sched_shifts`, `sched_log`. Доступ —
`processes.schedule_lead` (полный: Аля, admin) или `processes.schedule` (только смены своей карточки — по
логину в карточке). Фото — data URL 256×256, сжимается в браузере, отдаётся отдельно (`/schedule/photos`).

```bash
cd workers/feedback
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0008_schedule.sql
npx wrangler deploy
```

| Метод | Путь | Что |
|---|---|---|
| GET | `/schedule/state` | менеджеры (полный доступ — все, иначе своя карточка), права, история |
| GET | `/schedule/photos?ids=` | фото карточек |
| POST | `/schedule/managers` | новая карточка |
| PATCH | `/schedule/managers/:id` | правка карточки |
| PUT | `/schedule/managers/:id/photo` | фото `{data, shape}`; `data: null` — убрать |
| POST | `/schedule/managers/:id/delete` | удалить карточку без смен |
| POST | `/schedule/shifts` | поставить в ячейку `{date, branch_id, manager_id, start_time?, end_time?}` |
| PATCH | `/schedule/shifts/:id` | перенести (`date`, `branch_id`) или сменить время |
| POST | `/schedule/shifts/:id/delete` | убрать из ячейки |
| PUT | `/schedule/settings` | филиалы, часы по дням недели и дежурный по умолчанию `fallback: {name, role}` (`meta.schedule_settings`) |

| POST | `/schedule/weeks/:week/copy` | скопировать прошлую неделю `{mode: replace \| add}`; непустая неделя без `mode` → 409 `not_empty` |
| POST | `/schedule/weeks/:week/approve` | «Утверждено» (кто, когда) |
| POST | `/schedule/weeks/:week/draft` | вернуть в «Черновик» |

| GET | `/schedule/shifts?from=&to=&include_draft=1` | расписание за период (≤ 62 дней): `entries` — дата, филиал, менеджер, часы, статус недели; без `include_draft` — только утверждённые недели; менеджер — только своё |
| GET | `/schedule/log?week=&manager_id=&action=&before_id=&limit=` | история изменений (полный доступ), `more` — есть ещё |

| GET | `/admin/schedule/shifts?from=&to=&include_draft=1` | то же для Jarvis (`ADMIN_KEY`), все менеджеры |

Формат расписания для других модулей и функции `getSchedule` / `get_schedule` — `modules/schedule/README.md`.

К любому запросу можно добавить `?week=ГГГГ-ММ-ДД` — ответ вернёт эту неделю (смены, статус).

## Монитор СЦ: бот Telegram (`src/telegram.js`)

Бот в рабочих чатах (режим приватности выключен в @BotFather) присылает сообщения на вебхук. Метаданные —
`tg_messages`: чат, автор (Telegram id, имя, @username), время до секунды, тип (текст, фото, голосовое…), длина
текста, ответ/пересылка, правки. Содержимое — `tg_texts`: текст или подпись (после правок — последняя версия,
`original_text` — первая) и `file_id` медиа (сами файлы не храним, бот может скачать их позже). Удаление
сообщения Telegram боту не сообщает. Личные сообщения боту и каналы игнорируются. Таблицы `tg_chats`,
`tg_users`, `tg_messages`, `tg_texts`. Токен бота Worker'у не нужен — только секрет вебхука.

```bash
cd workers/feedback
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0009_telegram.sql
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0010_tg_texts.sql
openssl rand -hex 32 | npx wrangler secret put TG_WEBHOOK_SECRET   # тот же секрет — в setWebhook
npx wrangler deploy
# подключить бота (токен — из .env Jarvis, JARVIS_TELEGRAM_BOT_TOKEN_2):
curl -s "https://api.telegram.org/bot$TOKEN/setWebhook" \
  -d url=https://jarvis-feedback.isaev-denis-igorevih.workers.dev/tg/webhook \
  -d secret_token=$SECRET -d 'allowed_updates=["message","edited_message","my_chat_member"]'
```

| Метод | Путь | Что |
|---|---|---|
| POST | `/tg/webhook` | обновления Telegram; заголовок `X-Telegram-Bot-Api-Secret-Token` = `TG_WEBHOOK_SECRET` |
| GET | `/admin/tg/summary?days=7` | для Jarvis (`ADMIN_KEY`): чаты и авторы с числом сообщений за N дней (≤ 90) |
| GET | `/admin/tg/messages?chat_id=…&since=ISO` | для Jarvis (`ADMIN_KEY`): сообщения одного чата — текст (последняя версия и первая), автор, `reply_to` и `reply_text` (начало сообщения, на которое ответили; миграция 0014), до 5000 |

## Монитор СЦ: привязки менеджеров (`src/monitor.js`)

Доступ — `processes.monitor` (по умолчанию только admin). Таблица `monitor_links` (карточка «Расписания» →
имя автора в Gincore, Telegram id); отдельно от `sched_managers`, чтобы привязки не уходили в ответы «Расписания».

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0011_monitor_links.sql
```

| Метод | Путь | Что |
|---|---|---|
| GET | `/monitor/links` | карточки с привязкой, авторы Telegram (без ботов, с числом сообщений за 30 дней), авторы Gincore |
| PUT | `/monitor/links/:id` | `{gincore_name, tg_user_id}`; занято другой карточкой → 409 `link_taken`; оба пустые — привязка удаляется |
| PUT | `/admin/monitor/gincore-authors` | Jarvis (`ADMIN_KEY`): `{authors: [{name, events, last_day}]}` → `meta.monitor_gincore_authors` |
| GET | `/admin/monitor/links` | Jarvis (`ADMIN_KEY`): привязки для сборки событий |
| PUT | `/admin/monitor/events` | Jarvis (`ADMIN_KEY`): `{events: [{key, source, day, at, actor, kind, order_id, detail, text}]}` (≤ 2000) → `{saved, bad}`; повтор ключа не дублирует |
| GET | `/monitor/day?date=ГГГГ-ММ-ДД` | день по менеджерам (местный день Киева): смены, события Gincore / «Сбора отзывов» / Telegram / витрины, сводка; подменные без смены скрыты; `unlinked` — непривязанные авторы; `synced_at` — последняя сборка событий Gincore; `calls` — звонки Binotel дня: `incoming`, `answered_by_line`, `missed` (с `callback_at`), `unassigned` |

Миграция событий: `npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0012_monitor_events.sql`.

## Главная витрины: своя раскладка (`src/home.js`)

Доступ — `home.custom` («Настройка главной»). Таблица `home_layouts` (одна строка на логин).

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0015_home_layouts.sql
```

| Метод | Путь | Что |
|---|---|---|
| GET | `/home/layout` | `{layout, updated_at}`; `layout: null` — раскладка по умолчанию (разделы по группам) |
| PUT | `/home/layout` | `{layout: {blocks: [{t, items: [{id, s}]}], known}}` — сохранить (≤ 20 блоков, ≤ 80 карточек, `s` — 1/2/4, повторы отбрасываются); `{layout: null}` — сбросить |

## Монитор Jarvis: действия пользователей витрины (`src/activity.js`)

Чтение — доступ `processes.monitor_jarvis` («Монитор Jarvis»); запись — любой вошедший. Таблицы `jv_activity`
(действия) и `jv_presence` (присутствие по минутам: `a` — на экране, `b` — в фоне), хранение 90 дней.

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0016_jv_activity.sql
```

| Метод | Путь | Что |
|---|---|---|
| POST | `/activity` | `{events: [{at, kind: view/change/logout, area, action, detail}], beat: "a"/"b"/null}` — ≤ 50 событий; токен в заголовке или полем `token` (sendBeacon при уходе со страницы) |
| GET | `/monitor/jarvis?date=` | день: `{users: [{login, events, presence: [{s, from, to}]}]}` — свои записи + журналы облачных разделов |

Облако само пишет `login` (вход), заявки, сохранение своей главной, привязки монитора.

## Распределение задач (`src/tasks.js`)

Доступ — `processes.tasks` («Распределение задач»). Таблицы `ops_tasks` (удаление мягкое, `deleted_at`) и
`ops_task_users` (исполнители — только логины из `users.json`).

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0017_ops_tasks.sql
```

| Метод | Путь | Что |
|---|---|---|
| GET | `/tasks` | `{users, tasks, usage, tracking_since, usage_days: 14}`: `users` — логины витрины с правами и именем/цветом/Gincore из карточки «Расписания»; `usage` — `{login: {раздел: последнее время}}` по журналу монитора Jarvis и журналам облачных разделов за 14 дней |
| POST | `/tasks` | `{title, note, module, need, freq: day/week/month/event, logins}` — новая задача |
| PUT | `/tasks/:id` | то же — изменить |
| DELETE | `/tasks/:id` | удалить |
| GET | `/tasks/activity?days=14\|28` | календарь: `{days, tracking_day, views: [{login, area, day, n, first, last}], changes: [{login, area, day, at, action, detail}]}` — открытия разделов сводно по дням (Киев) и изменения из журнала витрины и журналов разделов |

Каждый ответ возвращает весь список (как GET). Изменения пишутся в `jv_activity` (раздел «Распределение задач»).

## Снимки «Отзывы» / «Дебиторка» и запись в их ящики (`src/snapshots.js`)

Снимки с личными данными клиентов (телефоны, имена) хранятся здесь, а не в открытом `data.json` на GitHub;
витрина пишет в ящики `jarvis-reviews-inbox` / `jarvis-debt-inbox` через это облако — ключ записи в браузер не попадает.
Таблица `snapshots`; привязки `REVIEWS_INBOX`, `DEBT_INBOX`; секреты `REVIEWS_INBOX_WRITE_KEY`, `DEBT_INBOX_WRITE_KEY`
(те же, что `WRITE_KEY` ящиков).

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0018_snapshots.sql
npx wrangler secret put REVIEWS_INBOX_WRITE_KEY
npx wrangler secret put DEBT_INBOX_WRITE_KEY
```

| Метод | Путь | Что |
|---|---|---|
| PUT | `/admin/snapshot/:name` | Jarvis (`ADMIN_KEY`): `reviews` или `vyrobotka` — снимок целиком (до 1,9 МБ); `write_key`/`read_key` вырезаются |
| GET | `/snapshot/reviews` | снимок «Отзывов» — право `processes.reviews` или `processes.reviews_stats`; `ETag`, 304 если не менялся |
| GET | `/snapshot/vyrobotka` | снимок «Выработки» (дебиторка, досогласования) — право `processes.debt` или `processes.upsell` |
| POST | `/reviews-inbox/result`, `/reviews-inbox/google-stats` | → ящик отзывов (`processes.reviews`); `manager` — логин входа |
| GET / POST | `/reviews-inbox/queue-state` | общая очередь прозвона (`processes.reviews`); `by` — логин входа |
| POST | `/debt-inbox/decision` | → ящик дебиторки (`processes.debt`); `decision_by` — логин входа |

Ответ ящика (код и тело, например 409 «звонит другой») отдаётся витрине как есть.

## Раздел «Платная диагностика» (`src/diag.js`)

Состояние (`/diag/state`), как и у «Аутсорса» и «Постоянных клиентов», содержит `people` — имена и цвета сотрудников
по логину из карточек «Расписания» (`src/people.js`).

Таблицы `diag_cases`, `diag_log`, `diag_snapshot`; план и цены — в `meta`. Доступ — `processes.diag`
(менеджер) или `processes.diag_lead` (руководитель, план). Кандидаты и статусы квитанций присылает Jarvis
через `PUT /admin/diag/snapshot`.

```bash
cd workers/feedback
npx wrangler d1 execute jarvis-feedback --remote --file=migrations/0004_diag.sql
npx wrangler deploy
```

Реквизиты сервиса для договоров в коде не хранятся (репозиторий публичный). Их задают в «Настройках»
раздела или один раз заливают из локального файла (каталог `data/` не попадает в git):

```bash
npx wrangler d1 execute jarvis-feedback --remote --file=../../data/clients_requisites.sql
```
