-- Монитор СЦ, шаг 6: звонки Binotel в monitor_events
ALTER TABLE monitor_events ADD COLUMN duration_sec INTEGER;  -- длительность разговора (billsec)
ALTER TABLE monitor_events ADD COLUMN wait_sec INTEGER;      -- сколько звонил до ответа / до сброса (waitsec)
ALTER TABLE monitor_events ADD COLUMN phone TEXT;            -- номер клиента
ALTER TABLE monitor_events ADD COLUMN branch_id TEXT;        -- филиал по линии (902 karetny, 907/911 segedska); NULL — пропущенный или чужая линия
