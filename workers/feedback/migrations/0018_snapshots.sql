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
