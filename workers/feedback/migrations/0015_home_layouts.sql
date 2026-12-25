-- Главная витрины: своя раскладка (блоки, карточки, графики) — только с правом home.custom
CREATE TABLE IF NOT EXISTS home_layouts (
  login TEXT PRIMARY KEY,         -- логин витрины (нижний регистр)
  layout_json TEXT NOT NULL,      -- {v, blocks: [{t, items: [{id, s}]}], known: [id]}
  updated_at TEXT NOT NULL
);
