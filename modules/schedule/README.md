# Расписание менеджеров — данные для других модулей

Расписание хранится в облаке (Worker `jarvis-feedback`, D1, таблицы `sched_*`), код — `workers/feedback/src/schedule.js`.
Здесь — как его получить из другого модуля (например, «Монитор деятельности») и что приходит.

## Как получить

**Страница витрины** (браузер, вход пользователя):

```html
<script src="../shared/auth.js?v=…"></script>
<script src="../shared/schedule-api.js?v=…"></script>
```

```js
const rows = await JarvisSchedule.getSchedule("2026-12-21", "2026-12-27");          // только утверждённые недели
const today = await JarvisSchedule.getSchedule(new Date(), null, { includeDraft: true });
const map = JarvisSchedule.byDateAndBranch(rows);   // { "2026-12-23": { karetny: [запись, …] } }
```

Доступ — как у раздела: `processes.schedule_lead` видит всех, `processes.schedule` — только свои смены
(по логину в карточке менеджера). Без доступа — ошибка с `code: "forbidden"`. Пользователям Монитора
нужно выдать `processes.schedule_lead` (или отдельный доступ, если Монитору понадобятся свои права).

**Jarvis (Python, ключ `JARVIS_FEEDBACK_ADMIN_KEY`)** — все менеджеры, без входа пользователя:

```python
from modules.feedback.client import FeedbackClient

client = FeedbackClient(settings.feedback_url, settings.feedback_admin_key)
rows = await client.get_schedule(date(2026, 12, 23))                       # один день
rows = await client.get_schedule("2026-12-21", "2026-12-27", include_draft=True)
```

**HTTP напрямую:**

| Кто | Запрос |
|---|---|
| пользователь витрины (токен входа) | `GET /schedule/shifts?from=ГГГГ-ММ-ДД&to=ГГГГ-ММ-ДД[&include_draft=1]` |
| Jarvis (`Authorization: Bearer <ADMIN_KEY>`) | `GET /admin/schedule/shifts?from=…&to=…[&include_draft=1]` |

`to` можно не указывать (= `from`). Период — не больше 62 дней; больше — ошибка `range_too_long`.

## Что приходит

Ответ HTTP: `{ ok, from, to, include_draft, entries: [...] }`. Функции возвращают сразу `entries`.
Одна запись — одна смена (человек × день × место). Отсортировано по дате, затем по порядку филиалов,
затем по времени начала.

| Поле | Тип | Что это |
|---|---|---|
| `date` | `"2026-12-23"` | день смены |
| `weekday` | `"Ср"` | день недели |
| `branch_id` | `"karetny"`, `"segedska"`, `"levitan"`, `"remote"` | место; `remote` — «Удалённо / задачи без филиала» |
| `branch_name` | `"Каретный"` | название из настроек раздела |
| `remote` | `true/false` | смена не на точке |
| `manager_id` | число | id карточки менеджера (не меняется при смене имени) |
| `manager_name` | `"Вика"` | имя из карточки |
| `login` | `"vikid1"` или `null` | логин витрины, если привязан |
| `color` | `"#1f6fb2"` | цвет карточки |
| `start`, `end` | `"10:00"` или `null` | часы смены: своё время смены, иначе часы филиала в этот день; `null` — не заданы (удалённо без времени или у филиала нет часов) |
| `custom_time` | `true/false` | `true` — у смены своё время, `false` — часы филиала |
| `week_start` | `"2026-12-21"` | понедельник недели |
| `week_status` | `"approved"` / `"draft"` | утверждена ли неделя |
| `shift_id` | число | id смены (для ссылок и истории) |

Пример:

```json
{
  "date": "2026-12-23", "weekday": "Ср",
  "branch_id": "karetny", "branch_name": "Каретный", "remote": false,
  "manager_id": 2, "manager_name": "Вика", "login": "vikid1", "color": "#1f6fb2",
  "start": "10:00", "end": "19:00", "custom_time": false,
  "week_start": "2026-12-21", "week_status": "approved", "shift_id": 41
}
```

## На что обратить внимание

- **Только утверждённые по умолчанию.** Черновик может ещё меняться; `include_draft` — когда важно
  «как сейчас стоит», а не «как утверждено».
- **В один день у человека может быть несколько записей** (например, филиал до обеда и удалённо после).
- **Выходной = записей нет.** Отдельных записей «выходной» нет.
- **Часы `null`** — смену считать «весь рабочий день» или «время не известно» на стороне модуля.
- Карточки и филиалы со временем меняются: связывать по `manager_id` / `branch_id`, а не по имени.
