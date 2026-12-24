/**
 * Монитор СЦ — разбор обновлений Telegram. Метаданные (row) и содержимое (content: текст, файл) — раздельно.
 * Учитываем только группы; личные сообщения боту и каналы игнорируются.
 */

export const GROUP_TYPES = new Set(["group", "supergroup"]);

const MEDIA_KINDS = ["photo", "voice", "video_note", "video", "document", "sticker", "audio", "animation", "poll", "location", "contact"];
/** Служебные сообщения (вошёл, вышел, закрепил, сменили название…) — не активность. */
const SERVICE_KEYS = [
  "new_chat_members", "left_chat_member", "new_chat_title", "new_chat_photo", "delete_chat_photo",
  "group_chat_created", "supergroup_chat_created", "migrate_to_chat_id", "migrate_from_chat_id",
  "pinned_message", "forum_topic_created", "forum_topic_edited", "forum_topic_closed", "forum_topic_reopened",
  "video_chat_started", "video_chat_ended", "video_chat_scheduled", "message_auto_delete_timer_changed",
];

export const isoFromUnix = (sec) => new Date(Number(sec) * 1000).toISOString();

export function messageKind(msg) {
  if (typeof msg?.text === "string") return "text";
  for (const k of MEDIA_KINDS) if (msg?.[k] != null) return k;
  return "other";
}

export function isServiceMessage(msg) {
  return SERVICE_KEYS.some((k) => msg?.[k] != null);
}

export function userName(u) {
  return [u?.first_name, u?.last_name].filter(Boolean).join(" ").trim().slice(0, 120) || null;
}

/** Текст/подпись и файл медиа (сами файлы не храним — только file_id, бот может скачать позже). */
export function messageContent(msg) {
  const text = typeof msg?.text === "string" ? msg.text : typeof msg?.caption === "string" ? msg.caption : msg?.poll?.question || null;
  let f = null;
  if (Array.isArray(msg?.photo) && msg.photo.length) f = msg.photo[msg.photo.length - 1]; // самый крупный размер
  else for (const k of ["voice", "video_note", "video", "document", "audio", "animation", "sticker"]) if (msg?.[k]?.file_id) { f = msg[k]; break; }
  if (!text && !f) return null;
  const r = msg?.reply_to_message;
  const rt = isReply(msg) ? (typeof r?.text === "string" ? r.text : typeof r?.caption === "string" ? r.caption : "") : "";
  return {
    text: text || null,
    reply_text: rt ? [...rt].slice(0, 500).join("") : null,
    file_id: f?.file_id || null,
    file_unique_id: f?.file_unique_id || null,
    file_name: f?.file_name ? String(f.file_name).slice(0, 200) : null,
    mime_type: f?.mime_type || null,
    file_size: Number.isFinite(f?.file_size) ? f.file_size : null,
  };
}

/** Ответ на сообщение (в форуме Telegram сам ставит «ответ» на начало темы — это не ответ). */
function isReply(msg) {
  const r = msg?.reply_to_message;
  if (!r) return false;
  if (msg.is_topic_message && r.message_id === msg.message_thread_id) return false;
  return true;
}

/**
 * Обновление Telegram → что записать. null — пропустить.
 * { type: "message" | "edit" | "member" | "service", chat, user, row, ... }
 */
export function parseUpdate(update) {
  if (!update || typeof update !== "object") return null;

  if (update.my_chat_member) {
    const m = update.my_chat_member;
    if (!GROUP_TYPES.has(m.chat?.type)) return null;
    const status = m.new_chat_member?.status;
    return {
      type: "member",
      chat: { chat_id: m.chat.id, title: m.chat.title || null, type: m.chat.type },
      active: status === "member" || status === "administrator" || status === "restricted",
      at: isoFromUnix(m.date),
      by: m.from?.id ?? null,
    };
  }

  const edit = update.edited_message;
  const msg = update.message || edit;
  if (!msg || !GROUP_TYPES.has(msg.chat?.type)) return null;
  const chat = { chat_id: msg.chat.id, title: msg.chat.title || null, type: msg.chat.type };
  const anon = !!msg.sender_chat; // от имени группы/канала
  const user = !anon && msg.from ? { user_id: msg.from.id, name: userName(msg.from), username: msg.from.username || null, is_bot: msg.from.is_bot ? 1 : 0 } : null;

  if (edit) {
    return { type: "edit", chat, chat_id: chat.chat_id, message_id: msg.message_id, at: isoFromUnix(msg.edit_date || msg.date), content: messageContent(msg) };
  }
  if (isServiceMessage(msg)) {
    return { type: "service", chat, migrated_to: msg.migrate_to_chat_id ?? null, at: isoFromUnix(msg.date) };
  }
  const text = typeof msg.text === "string" ? msg.text : typeof msg.caption === "string" ? msg.caption : "";
  return {
    type: "message",
    chat,
    user,
    content: messageContent(msg),
    row: {
      chat_id: chat.chat_id,
      message_id: msg.message_id,
      at: isoFromUnix(msg.date),
      user_id: user?.user_id ?? null,
      kind: messageKind(msg),
      length: [...text].length,
      is_reply: isReply(msg) ? 1 : 0,
      reply_to: isReply(msg) ? msg.reply_to_message.message_id ?? null : null,
      is_forward: msg.forward_origin || msg.forward_date ? 1 : 0,
      media_group_id: msg.media_group_id ? String(msg.media_group_id) : null,
      thread_id: msg.is_topic_message ? msg.message_thread_id ?? null : null,
    },
  };
}
