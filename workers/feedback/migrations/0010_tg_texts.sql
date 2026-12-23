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
  PRIMARY KEY (chat_id, message_id)
);
