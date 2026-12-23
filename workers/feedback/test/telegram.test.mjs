import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { messageKind, parseUpdate } from "../src/telegram_lib.js";
import { handleTelegram, saveUpdate } from "../src/telegram.js";

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
    },
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}

const GROUP = { id: -1001234567890, type: "supergroup", title: "Каретный — работа" };
const VIKA = { id: 111, is_bot: false, first_name: "Вика", last_name: "Д", username: "vika_d" };
const msg = (id, extra = {}) => ({ update_id: id, message: { message_id: id, date: 1766484000 + id, chat: GROUP, from: VIKA, ...extra } });

test("тип сообщения и длина без хранения текста", () => {
  assert.equal(messageKind({ text: "x" }), "text");
  assert.equal(messageKind({ photo: [{}], caption: "y" }), "photo");
  assert.equal(messageKind({ voice: {} }), "voice");
  assert.equal(messageKind({ video_note: {} }), "video_note");
  assert.equal(messageKind({ dice: {} }), "other");
  const p = parseUpdate(msg(1, { text: "Привет 👋" }));
  assert.equal(p.type, "message");
  assert.equal(p.row.length, 8);
  assert.equal(p.row.at, "2025-12-23T10:00:01.000Z");
  assert.equal(JSON.stringify(p).includes("Привет"), false, "текст не попадает в запись");
  assert.equal(parseUpdate(msg(2, { photo: [{}], caption: "чек" })).row.length, 3);
});

test("личка, каналы, служебные и ответы в форуме", () => {
  assert.equal(parseUpdate({ message: { message_id: 1, date: 1, chat: { id: 5, type: "private" }, from: VIKA, text: "hi" } }), null);
  assert.equal(parseUpdate({ channel_post: { message_id: 1, date: 1, chat: { id: -5, type: "channel" } } }), null);
  assert.equal(parseUpdate(msg(3, { new_chat_members: [VIKA] })).type, "service");
  const topic = parseUpdate(msg(4, { text: "a", is_topic_message: true, message_thread_id: 77, reply_to_message: { message_id: 77 } }));
  assert.equal(topic.row.is_reply, 0);
  assert.equal(topic.row.thread_id, 77);
  assert.equal(parseUpdate(msg(5, { text: "a", reply_to_message: { message_id: 2 } })).row.is_reply, 1);
  assert.equal(parseUpdate(msg(6, { text: "a", forward_origin: { type: "user" } })).row.is_forward, 1);
  const anon = parseUpdate(msg(7, { text: "a", sender_chat: GROUP }));
  assert.equal(anon.user, null);
  assert.equal(anon.row.user_id, null);
});

test("запись: сообщение, дубль, правка, бот добавлен и удалён, миграция группы", async () => {
  const env = { DB: fakeD1() };
  assert.equal(await saveUpdate(env, { my_chat_member: { chat: GROUP, from: VIKA, date: 1766484000, new_chat_member: { status: "member" } } }), "added");
  assert.equal(await saveUpdate(env, msg(10, { text: "abc" })), "message");
  assert.equal(await saveUpdate(env, msg(10, { text: "abc" })), "duplicate");
  assert.equal(await saveUpdate(env, msg(11, { voice: {} })), "message");
  assert.equal(await saveUpdate(env, { edited_message: { message_id: 10, date: 1766484010, edit_date: 1766484100, chat: GROUP, from: VIKA, text: "abcd" } }), "edit");
  assert.equal(await saveUpdate(env, { edited_message: { message_id: 999, date: 1, edit_date: 2, chat: GROUP, from: VIKA, text: "x" } }), "skip");
  const db = env.DB.raw;
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tg_messages").get().n, 2);
  const m10 = db.prepare("SELECT * FROM tg_messages WHERE message_id = 10").get();
  assert.equal(m10.edit_count, 1);
  assert.equal(m10.kind, "text");
  const u = db.prepare("SELECT * FROM tg_users").get();
  assert.equal(u.name, "Вика Д");
  assert.equal(u.username, "vika_d");
  let c = db.prepare("SELECT * FROM tg_chats").get();
  assert.equal(c.title, GROUP.title);
  assert.equal(c.active, 1);
  assert.equal(c.added_by, 111);
  assert.ok(c.last_msg_at >= c.first_msg_at);
  assert.equal(await saveUpdate(env, { my_chat_member: { chat: GROUP, from: VIKA, date: 1766490000, new_chat_member: { status: "left" } } }), "removed");
  c = db.prepare("SELECT * FROM tg_chats").get();
  assert.equal(c.active, 0);
  assert.ok(c.removed_at);
  const old = { id: -42, type: "group", title: "Старая" };
  await saveUpdate(env, { message: { message_id: 1, date: 1766484000, chat: old, from: VIKA, migrate_to_chat_id: -100999 } });
  assert.equal(db.prepare("SELECT migrated_to FROM tg_chats WHERE chat_id = -42").get().migrated_to, -100999);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tg_messages WHERE chat_id = -42").get().n, 0, "служебное — не сообщение");
});

function webhook(env, secret, body) {
  const headers = new Map([["x-telegram-bot-api-secret-token", secret]]);
  return handleTelegram({
    request: { url: "https://w.test/tg/webhook", headers: { get: (k) => headers.get(k.toLowerCase()) ?? null }, json: async () => body },
    env,
    path: "/tg/webhook",
    method: "POST",
    requireAdmin: () => {},
    HttpError,
  });
}

test("вебхук: только с секретом; сводка для Jarvis", async () => {
  const env = { DB: fakeD1(), TG_WEBHOOK_SECRET: "s3cret" };
  await assert.rejects(webhook(env, "wrong", msg(1, { text: "a" })), (e) => e.status === 401);
  await assert.rejects(webhook({ DB: env.DB }, "s3cret", msg(1, { text: "a" })), (e) => e.status === 503);
  assert.deepEqual(await webhook(env, "s3cret", msg(1, { text: "a" })), { ok: true, result: "message" });
  assert.deepEqual(await webhook(env, "s3cret", { update_id: 5 }), { ok: true, result: "skip" });
  // сводка считает сообщения за последние дни; переносим время в «сейчас»
  env.DB.raw.prepare("UPDATE tg_messages SET at = ?").run(new Date().toISOString());
  const s = await handleTelegram({
    request: { url: "https://w.test/admin/tg/summary?days=3" },
    env,
    path: "/admin/tg/summary",
    method: "GET",
    requireAdmin: () => {},
    HttpError,
  });
  assert.equal(s.days, 3);
  assert.equal(s.chats[0].messages, 1);
  assert.equal(s.users[0].messages, 1);
  assert.equal(s.users[0].chats, 1);
  let denied = false;
  await handleTelegram({
    request: { url: "https://w.test/admin/tg/summary" }, env, path: "/admin/tg/summary", method: "GET",
    requireAdmin: () => { denied = true; throw new HttpError(401, "unauthorized"); }, HttpError,
  }).catch(() => {});
  assert.equal(denied, true);
  assert.equal(await handleTelegram({ request: {}, env, path: "/other", method: "GET", requireAdmin: () => {}, HttpError }), undefined);
});
