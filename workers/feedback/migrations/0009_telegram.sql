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
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_messages_at ON tg_messages(at);
CREATE INDEX IF NOT EXISTS idx_tg_messages_user_at ON tg_messages(user_id, at);
