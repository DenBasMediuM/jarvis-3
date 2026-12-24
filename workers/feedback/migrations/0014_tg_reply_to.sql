-- Зарплаты мастеров: досылки и исправления отчётов Али идут ответом на её отчёт
ALTER TABLE tg_messages ADD COLUMN reply_to INTEGER;  -- message_id сообщения, на которое ответили; NULL — не ответ
ALTER TABLE tg_texts ADD COLUMN reply_text TEXT;      -- начало текста того сообщения (до 500 символов): период отчёта, даже если сообщение старше бота
