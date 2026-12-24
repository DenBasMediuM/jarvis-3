/**
 * Монитор СЦ, шаг 1 — бот Telegram в рабочих чатах.
 * POST /tg/webhook — Telegram присылает обновления (проверка заголовка X-Telegram-Bot-Api-Secret-Token
 *   = секрет TG_WEBHOOK_SECRET). Метаданные (чат, автор, время, тип, длина) — tg_messages; текст, подпись и
 *   file_id медиа — tg_texts (при правке: text — последняя версия, original_text — первая).
 * GET /admin/tg/summary?days=7 — для Jarvis (ADMIN_KEY): чаты и авторы с числом сообщений.
 * GET /admin/tg/messages?chat_id=…&since=ISO — для Jarvis (ADMIN_KEY): сообщения одного чата с текстом,
 *   автором и ответом: reply_to и reply_text — начало текста того сообщения (модуль «Зарплаты мастеров»
 *   читает отчёты Али; по reply_text виден период, даже если отчёт отправлен до подключения бота).
 */
import { timingSafeEqual } from "./lib.js";
import { parseUpdate } from "./telegram_lib.js";

const now = () => new Date().toISOString();

async function upsertChat(env, chat, msgAt = null) {
  await env.DB.prepare(
    `INSERT INTO tg_chats (chat_id, title, type, active, first_msg_at, last_msg_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       title = COALESCE(excluded.title, tg_chats.title),
       type = excluded.type,
       first_msg_at = COALESCE(tg_chats.first_msg_at, excluded.first_msg_at),
       last_msg_at = CASE WHEN excluded.last_msg_at IS NOT NULL AND (tg_chats.last_msg_at IS NULL OR excluded.last_msg_at > tg_chats.last_msg_at)
                          THEN excluded.last_msg_at ELSE tg_chats.last_msg_at END,
       updated_at = excluded.updated_at`,
  )
    .bind(chat.chat_id, chat.title, chat.type, msgAt, msgAt, now())
    .run();
}

async function upsertUser(env, user, at) {
  await env.DB.prepare(
    `INSERT INTO tg_users (user_id, name, username, is_bot, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       name = COALESCE(excluded.name, tg_users.name),
       username = excluded.username,
       is_bot = excluded.is_bot,
       first_at = COALESCE(tg_users.first_at, excluded.first_at),
       last_at = CASE WHEN tg_users.last_at IS NULL OR excluded.last_at > tg_users.last_at THEN excluded.last_at ELSE tg_users.last_at END`,
  )
    .bind(user.user_id, user.name, user.username, user.is_bot, at, at)
    .run();
}

async function saveText(env, chatId, messageId, c, { edit = false } = {}) {
  if (!c) return;
  const cols = "chat_id, message_id, text, file_id, file_unique_id, file_name, mime_type, file_size, reply_text";
  const vals = [chatId, messageId, c.text, c.file_id, c.file_unique_id, c.file_name, c.mime_type, c.file_size, c.reply_text ?? null];
  if (!edit) {
    await env.DB.prepare(`INSERT OR IGNORE INTO tg_texts (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...vals).run();
    return;
  }
  await env.DB.prepare(
    `INSERT INTO tg_texts (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, message_id) DO UPDATE SET
       original_text = CASE WHEN tg_texts.original_text IS NULL AND COALESCE(tg_texts.text, '') <> COALESCE(excluded.text, '')
                            THEN tg_texts.text ELSE tg_texts.original_text END,
       text = excluded.text,
       file_id = COALESCE(excluded.file_id, tg_texts.file_id),
       file_unique_id = COALESCE(excluded.file_unique_id, tg_texts.file_unique_id),
       file_name = COALESCE(excluded.file_name, tg_texts.file_name),
       mime_type = COALESCE(excluded.mime_type, tg_texts.mime_type),
       file_size = COALESCE(excluded.file_size, tg_texts.file_size),
       reply_text = COALESCE(tg_texts.reply_text, excluded.reply_text)`,
  )
    .bind(...vals)
    .run();
}

export async function saveUpdate(env, update) {
  const p = parseUpdate(update);
  if (!p) return "skip";
  if (p.type === "member") {
    await upsertChat(env, p.chat);
    if (p.active) {
      await env.DB.prepare("UPDATE tg_chats SET active = 1, added_at = ?, added_by = ?, removed_at = NULL WHERE chat_id = ?")
        .bind(p.at, p.by, p.chat.chat_id)
        .run();
    } else {
      await env.DB.prepare("UPDATE tg_chats SET active = 0, removed_at = ? WHERE chat_id = ?").bind(p.at, p.chat.chat_id).run();
    }
    return p.active ? "added" : "removed";
  }
  if (p.type === "service") {
    await upsertChat(env, p.chat);
    if (p.migrated_to) {
      await env.DB.prepare("UPDATE tg_chats SET migrated_to = ?, active = 0 WHERE chat_id = ?").bind(p.migrated_to, p.chat.chat_id).run();
    }
    return "service";
  }
  if (p.type === "edit") {
    // правка сообщения, отправленного до подключения бота, не учитывается
    const r = await env.DB.prepare("UPDATE tg_messages SET edited_at = ?, edit_count = edit_count + 1 WHERE chat_id = ? AND message_id = ?")
      .bind(p.at, p.chat_id, p.message_id)
      .run();
    if (!r.meta?.changes) return "skip";
    await saveText(env, p.chat_id, p.message_id, p.content, { edit: true });
    return "edit";
  }
  const r = p.row;
  await upsertChat(env, p.chat, r.at);
  if (p.user) await upsertUser(env, p.user, r.at);
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO tg_messages (chat_id, message_id, at, user_id, kind, length, is_reply, is_forward, media_group_id, thread_id, reply_to)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(r.chat_id, r.message_id, r.at, r.user_id, r.kind, r.length, r.is_reply, r.is_forward, r.media_group_id, r.thread_id, r.reply_to ?? null)
    .run();
  if (!ins.meta?.changes) return "duplicate";
  await saveText(env, r.chat_id, r.message_id, p.content);
  return "message";
}

async function summary(env, days) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const chats = await env.DB.prepare(
    `SELECT c.chat_id, c.title, c.type, c.active, c.added_at, c.removed_at, c.migrated_to, c.first_msg_at, c.last_msg_at,
            (SELECT COUNT(*) FROM tg_messages m WHERE m.chat_id = c.chat_id AND m.at >= ?) AS messages
     FROM tg_chats c ORDER BY c.active DESC, c.last_msg_at DESC`,
  )
    .bind(since)
    .all();
  const users = await env.DB.prepare(
    `SELECT u.user_id, u.name, u.username, u.is_bot, u.first_at, u.last_at,
            (SELECT COUNT(*) FROM tg_messages m WHERE m.user_id = u.user_id AND m.at >= ?) AS messages,
            (SELECT COUNT(DISTINCT m.chat_id) FROM tg_messages m WHERE m.user_id = u.user_id AND m.at >= ?) AS chats
     FROM tg_users u ORDER BY messages DESC, u.last_at DESC`,
  )
    .bind(since, since)
    .all();
  return { ok: true, days, since, chats: chats.results || [], users: users.results || [] };
}

export const MESSAGES_LIMIT = 5000;

async function chatMessages(env, chatId, since) {
  const rows = await env.DB.prepare(
    `SELECT m.chat_id, m.message_id, m.at, m.user_id, u.name AS user_name, m.kind, m.reply_to, m.edited_at,
            t.text, t.original_text, t.reply_text
     FROM tg_messages m
     LEFT JOIN tg_texts t ON t.chat_id = m.chat_id AND t.message_id = m.message_id
     LEFT JOIN tg_users u ON u.user_id = m.user_id
     WHERE m.chat_id = ? AND m.at >= ?
     ORDER BY m.at, m.message_id
     LIMIT ?`,
  )
    .bind(chatId, since, MESSAGES_LIMIT)
    .all();
  const messages = rows.results || [];
  return { ok: true, chat_id: chatId, since, messages, truncated: messages.length >= MESSAGES_LIMIT };
}

export async function handleTelegram({ request, env, path, method, requireAdmin, HttpError }) {
  if (path === "/tg/webhook") {
    if (method !== "POST") throw new HttpError(405, "method_not_allowed");
    if (!env.TG_WEBHOOK_SECRET) throw new HttpError(503, "tg_not_configured");
    const got = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (!timingSafeEqual(got, env.TG_WEBHOOK_SECRET)) throw new HttpError(401, "unauthorized");
    const update = await request.json().catch(() => null);
    const result = await saveUpdate(env, update);
    return { ok: true, result };
  }
  if (method === "GET" && path === "/admin/tg/summary") {
    requireAdmin(request, env);
    const days = Math.min(Math.max(Number(new URL(request.url).searchParams.get("days")) || 7, 1), 90);
    return summary(env, days);
  }
  if (method === "GET" && path === "/admin/tg/messages") {
    requireAdmin(request, env);
    const q = new URL(request.url).searchParams;
    const chatId = Number(q.get("chat_id"));
    if (!Number.isInteger(chatId) || chatId === 0) throw new HttpError(400, "chat_id_required");
    const since = q.get("since") || "1970-01-01T00:00:00.000Z";
    if (Number.isNaN(Date.parse(since))) throw new HttpError(400, "bad_since");
    return chatMessages(env, chatId, new Date(since).toISOString());
  }
  return undefined;
}
