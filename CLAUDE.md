# Jarvis — заметки для разработки

Карта и функциональность: `README.md` (запуск), `PRODUCT.md` (что умеет система — **обновлять
при любом изменении функциональности витрины/админки в том же коммите**; его читает ИИ модуля
«Улучшения»).

## Устройство
- `core/` — FastAPI (`core/main.py` — все эндпоинты), SQLite (`core/db.py`, миграции `_migrate_*`).
- `modules/<name>/` — бизнес-логика блоков (gincore, vyrobotka, reviews, buffer_quality, feedback…).
- `web/` — админка (один `static/app.js`). `docs/` — витрина GitHub Pages (статичная, данные — `data.json`).
- `workers/` — Cloudflare Workers: `debt-inbox`, `reviews-inbox` (KV), `feedback` (D1 + OpenAI).

## Правила
- Jarvis запускается без reload: после правок Python — перезапуск `python run.py`.
- При правке `web/static/app.js` / `docs/*/app.js` поднимать `?v=` в соответствующем `index.html`.
- В `docs/` нельзя класть секреты (репозиторий и Pages публичные). Персональные данные — минимум.
- Справка витрины — `docs/shared/help-content.js`. При добавлении или переделке раздела витрины в том же коммите:
  1. обновить статью (`need` = id пункта меню; структура: зачем → скриншот с метками → что делать → цифры и цвета → вопросы);
  2. переснять скриншоты на демо-данных: `cd scripts/help-shots && node shoot.mjs <имя>` (список и метки — `shots.mjs`,
     облачные демо-ответы — `mocks/`); проверить глазами, что нет настоящих фамилий, телефонов и сумм зарплат;
  3. поднять `IMG_V` в help-content.js и `FEEDBACK_V` в `docs/shared/auth.js`;
  4. обновить PRODUCT.md; прогнать `tests/test_help_content.py`.
  Хук `.claude/hooks/help-check.sh` не даст закоммитить docs/<раздел> без help-content.js; `[help-ok]` в сообщении — осознанный обход.
- Главная витрины («Своя главная», право `home.custom`): каждый новый график, плашки или блок со шкалой/сводкой
  в разделе витрины в том же коммите добавлять в каталог `CATALOG` в `docs/home.js` (`need` — право раздела,
  `embed` — id элемента; блок должен открываться встроенным `?embed=<id>`: проверить на главной, что он рисуется).
  Новый раздел с данными — ещё и цифры на его карточке. Обновить список графиков в статье `home-custom` справки.
  «КПД мастеров» не входит.
- Тесты: `pytest tests`, воркер feedback: `cd workers/feedback && npm test`.
- Публикация витрины: экспорт пишет `docs/*/data.json`; push — `POST /api/vyrobotka/publish-pages`
  (коммитит всё застейдженное).
