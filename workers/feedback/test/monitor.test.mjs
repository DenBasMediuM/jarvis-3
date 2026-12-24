import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleMonitor, kyivDayRange, monitorAllowed, normalizeAuthors, normalizeEvent } from "../src/monitor.js";

class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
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
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((x) => x.run())), raw: db };
}
const USERS = { users: [{ login: "admin", access: ["processes.schedule_lead", "processes.monitor"] }, { login: "zlatal", access: ["processes.schedule_lead"] }] };
function call(env, login, method, path, body) {
  return handleMonitor({
    request: { url: `https://w.test${path}` },
    env,
    path: path.split("?")[0],
    method,
    requireUser: async () => ({ login }),
    requireAdmin: () => {
      if (login !== "JARVIS") throw new HttpError(401, "unauthorized");
    },
    loadUsers: async () => USERS,
    readJson: async () => body || {},
    HttpError,
  });
}

test("доступ и авторы Gincore", () => {
  assert.equal(monitorAllowed(["processes.monitor"]), true);
  assert.equal(monitorAllowed(["processes.schedule_lead"]), false);
  const a = normalizeAuthors([{ name: " Інна  Балта ", events: 5, last_day: "2026-12-22" }, { name: "", events: 9 }, { name: "Златіна Аля", events: "12", last_day: "x" }]);
  assert.deepEqual(a, [{ name: "Златіна Аля", events: 12, last_day: null }, { name: "Інна Балта", events: 5, last_day: "2026-12-22" }]);
});

test("привязка: только монитор, проверка автора Telegram, занятость, сброс", async () => {
  const env = { DB: fakeD1() };
  const db = env.DB.raw;
  db.exec(`INSERT INTO sched_managers (id, name, color, status, sort, created_at, updated_at) VALUES (101,'Вика','#1f6fb2','active',1,'x','x'), (102,'Аля','#0f6e56','active',2,'x','x')`);
  db.exec(`INSERT INTO tg_users (user_id, name, username) VALUES (111,'Vikki','Vikkirikkitikki'), (222,'Аля','Alya_Zlatina')`);
  db.exec(`INSERT INTO tg_users (user_id, name, is_bot) VALUES (999,'Какой-то бот',1)`);
  await assert.rejects(call(env, "zlatal", "GET", "/monitor/links"), (e) => e.status === 403);
  await call(env, "JARVIS", "PUT", "/admin/monitor/gincore-authors", { authors: [{ name: "Демина Виктория", events: 444 }] });
  let s = await call(env, "admin", "GET", "/monitor/links");
  assert.deepEqual(s.gincore_authors.map((a) => a.name), ["Демина Виктория"]);
  assert.deepEqual(s.tg_users.map((u) => u.user_id).sort(), [111, 222], "боты не предлагаются");
  assert.equal(s.managers.filter((m) => m.id >= 101).every((m) => m.gincore_name == null), true);

  await assert.rejects(call(env, "admin", "PUT", "/monitor/links/101", { tg_user_id: 555 }), (e) => e.code === "bad_tg_user");
  s = await call(env, "admin", "PUT", "/monitor/links/101", { gincore_name: " Демина  Виктория ", tg_user_id: "111" });
  const vika = s.managers.find((m) => m.id === 101);
  assert.deepEqual([vika.gincore_name, vika.tg_user_id, vika.updated_by], ["Демина Виктория", 111, "admin"]);
  await assert.rejects(call(env, "admin", "PUT", "/monitor/links/102", { gincore_name: "Демина Виктория" }), (e) => e.status === 409 && /Вика/.test(e.message));
  await assert.rejects(call(env, "admin", "PUT", "/monitor/links/102", { tg_user_id: 111 }), (e) => e.status === 409);
  await call(env, "admin", "PUT", "/monitor/links/102", { gincore_name: "Златіна Аля", tg_user_id: 222 });
  await call(env, "admin", "PUT", "/monitor/links/101", { gincore_name: "", tg_user_id: null });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM monitor_links WHERE manager_id = 101").get().n, 0, "пустая привязка удаляется");
  await assert.rejects(call(env, "admin", "PUT", "/monitor/links/777", {}), (e) => e.status === 404);
  const adm = await call(env, "JARVIS", "GET", "/admin/monitor/links");
  assert.equal(adm.links.find((m) => m.id === 102).tg_user_id, 222);
  await assert.rejects(call(env, "admin", "GET", "/admin/monitor/links"), (e) => e.status === 401);
  assert.equal(await call(env, "admin", "GET", "/schedule/state"), undefined);
});

test("границы местного дня Киева и проверка события", () => {
  assert.deepEqual(kyivDayRange("2026-12-23"), { from: "2026-12-22T22:00:00.000Z", to: "2026-12-23T22:00:00.000Z" });
  assert.deepEqual(kyivDayRange("2026-07-01"), { from: "2026-06-30T21:00:00.000Z", to: "2026-07-01T21:00:00.000Z" });
  assert.equal(kyivDayRange("2026-03-29").to, "2026-03-29T21:00:00.000Z", "переход на летнее время");
  const ok = { key: "k1", source: "gincore", day: "2026-12-22", at: "2026-12-22T12:32:00.000Z", actor: " Інна  Балта ", kind: "status", detail: "Готов" };
  assert.equal(normalizeEvent(ok).actor, "Інна Балта");
  assert.equal(normalizeEvent({ ...ok, kind: "call" }), null, "звонки Gincore не принимаются");
  assert.equal(normalizeEvent({ ...ok, at: "22.12 14:32" }), null);
  assert.equal(normalizeEvent({ ...ok, source: "x" }), null);
});

test("день по менеджерам: Gincore, Telegram, витрина, подменные вне смены", async () => {
  const env = { DB: fakeD1() };
  const db = env.DB.raw;
  db.exec("DELETE FROM sched_managers");
  db.exec(`INSERT INTO sched_managers (id, name, color, status, login, sort, created_at, updated_at) VALUES
    (101,'Вика','#1f6fb2','active','vikid1',1,'x','x'), (102,'Аня','#b8860b','substitute',NULL,2,'x','x'), (103,'Инна','#6b4fa0','active','balta',3,'x','x')`);
  db.exec(`INSERT INTO tg_users (user_id, name) VALUES (111,'Vikki'), (333,'Кто-то')`);
  db.exec(`INSERT INTO tg_chats (chat_id, title, type, updated_at) VALUES (-1,'касса каретный','group','x')`);
  db.exec(`INSERT INTO tg_messages (chat_id, message_id, at, user_id, kind, length) VALUES
    (-1, 1, '2026-12-22T15:51:50.000Z', 111, 'text', 24), (-1, 2, '2026-12-22T23:30:00.000Z', 111, 'text', 3), (-1, 3, '2026-12-22T10:00:00.000Z', 333, 'text', 5)`);
  db.exec(`INSERT INTO tg_texts (chat_id, message_id, text) VALUES (-1, 1, '125258 +2000 грн на моно')`);
  db.exec(`INSERT INTO sched_shifts (week_start, date, branch_id, manager_id, created_at, updated_at) VALUES ('2026-12-21','2026-12-22','karetny',101,'x','x')`);
  db.exec(`INSERT INTO sched_log (at, login, action) VALUES ('2026-12-22T09:00:00.000Z', 'vikid1', 'shift_add')`);
  await call(env, "admin", "PUT", "/monitor/links/101", { gincore_name: "Демина Виктория", tg_user_id: 111 });
  await call(env, "admin", "PUT", "/monitor/links/102", { gincore_name: "Толмачева Анна" });
  const ev = (k, at, actor, kind, extra = {}) => ({ key: k, source: "gincore", day: "2026-12-22", at, actor, kind, order_id: "126249", ...extra });
  const up = await call(env, "JARVIS", "PUT", "/admin/monitor/events", {
    events: [
      ev("a", "2026-12-22T08:05:00.000Z", "Демина Виктория", "accepted"),
      ev("b", "2026-12-22T12:32:00.000Z", "Демина Виктория", "issued", { detail: "Выдан" }),
      ev("c", "2026-12-22T13:00:00.000Z", "Толмачева Анна", "comment"),
      ev("d", "2026-12-22T13:10:00.000Z", "Хаустов Сергей", "status"),
      { key: "rv1", source: "jarvis", day: "2026-12-22", at: "2026-12-22T14:00:00.000Z", actor: "vikid1", kind: "review_call", detail: "will_review" },
      { key: "bad", source: "gincore", day: "2026-12-22", at: "x", actor: "A", kind: "status" },
    ],
  });
  assert.deepEqual([up.saved, up.bad], [5, 1]);
  assert.equal((await call(env, "JARVIS", "PUT", "/admin/monitor/events", { events: [ev("a", "2026-12-22T08:05:00.000Z", "Демина Виктория", "accepted")] })).saved, 0, "повтор не дублируется");

  const d = await call(env, "admin", "GET", "/monitor/day?date=2026-12-22");
  const vika = d.managers.find((m) => m.id === 101);
  assert.deepEqual(vika.events.map((e) => e.kind), ["accepted", "vitrine_action", "issued", "review_call", "tg_message"]);
  assert.equal(vika.events.at(-1).text, "125258 +2000 грн на моно");
  assert.equal(vika.events.at(-1).chat, "касса каретный");
  assert.equal(vika.shifts[0].branch_id, "karetny");
  assert.equal(vika.summary.total, 5);
  assert.equal(vika.summary.first_at, "2026-12-22T08:05:00.000Z");
  assert.equal(d.managers.some((m) => m.id === 102), false, "подменная без смены скрыта");
  assert.equal(d.hidden_off_shift, 1);
  assert.match(d.synced_at, /^\d{4}-\d{2}-\d{2}T/, "время последней сборки Gincore");
  assert.equal(d.managers.find((m) => m.id === 103).summary.total, 0);
  assert.deepEqual(d.unlinked.gincore, [{ name: "Хаустов Сергей", events: 1 }]);
  assert.deepEqual(d.unlinked.telegram, [{ user_id: 333, name: "Кто-то", events: 1 }]);
  const next = await call(env, "admin", "GET", "/monitor/day?date=2026-12-23");
  assert.equal(next.managers.find((m) => m.id === 101).events.length, 1, "сообщение 01:30 по Киеву — следующий день");
  await assert.rejects(call(env, "admin", "GET", "/monitor/day?date=22.12"), (e) => e.status === 400);
  await assert.rejects(call(env, "zlatal", "GET", "/monitor/day?date=2026-12-22"), (e) => e.status === 403);
});

test("звонки Binotel: по филиалу линии менеджеру в смене, пропущенные — общим списком с перезвоном", async () => {
  const env = { DB: fakeD1() };
  const db = env.DB.raw;
  db.exec("DELETE FROM sched_managers");
  db.exec(`INSERT INTO sched_managers (id, name, color, status, login, sort, created_at, updated_at) VALUES (101,'Вика','#1f6fb2','active','vikid1',1,'x','x')`);
  db.exec(`INSERT INTO sched_shifts (week_start, date, branch_id, manager_id, created_at, updated_at) VALUES ('2026-12-21','2026-12-22','karetny',101,'x','x')`);
  const c = (k, at, line, kind, extra = {}) => ({ key: k, source: "binotel", day: "2026-12-22", at, actor: line, kind, detail: "ANSWER", duration_sec: 120, wait_sec: 8, phone: "0931112233", branch_id: { 902: "karetny", 907: "segedska" }[line] || null, ...extra });
  const up = await call(env, "JARVIS", "PUT", "/admin/monitor/events", {
    events: [
      c("i1", "2026-12-22T08:30:00.000Z", "902", "call_in"),
      c("o1", "2026-12-22T09:20:00.000Z", "902", "call_out", { phone: "0501234567", duration_sec: 45 }),
      c("i2", "2026-12-22T10:00:00.000Z", "907", "call_in"),
      c("i3", "2026-12-22T10:05:00.000Z", "903", "call_in"),
      c("m1", "2026-12-22T09:00:00.000Z", "822", "call_missed", { detail: "CANCEL", duration_sec: 0, wait_sec: 37, phone: "0501234567", branch_id: null }),
      c("m2", "2026-12-22T11:00:00.000Z", "822", "call_missed", { detail: "NOANSWER", duration_sec: 0, wait_sec: 60, phone: "0977777777", branch_id: null }),
      c("bad", "2026-12-22T11:00:00.000Z", "822", "call_missed", { branch_id: "Каретный!" }),
    ],
  });
  assert.deepEqual([up.saved, up.bad], [7, 0], "неверный филиал просто обнуляется");
  const d = await call(env, "admin", "GET", "/monitor/day?date=2026-12-22");
  const vika = d.managers.find((m) => m.id === 101);
  assert.deepEqual(vika.events.map((e) => `${e.kind}:${e.line}`), ["call_in:902", "call_out:902"]);
  assert.deepEqual([vika.events[0].duration_sec, vika.events[0].wait_sec, vika.events[0].phone], [120, 8, "0931112233"]);
  assert.equal(vika.summary.by_kind.call_in, 1);
  assert.equal(d.calls.incoming, 6, "входящие всех линий, включая пропущенные");
  assert.deepEqual(d.calls.answered_by_line, { 902: 1, 907: 1, 903: 1 });
  assert.deepEqual(d.calls.unassigned, { segedska: 1 }, "на Сегедской никого в смене");
  const missed = d.calls.missed.filter((x) => x.wait_sec != null);
  assert.equal(missed.length, 3);
  const m1 = missed.find((x) => x.phone === "0501234567");
  assert.deepEqual([m1.callback_at, m1.callback_line, m1.callback_kind], ["2026-12-22T09:20:00.000Z", "902", "call_out"]);
  assert.equal(missed.find((x) => x.phone === "0977777777").callback_at, null);
});

test("сводка менеджеров: день и дневные итоги по ключу Jarvis", async () => {
  const env = { DB: fakeD1() };
  const ev = (k, day, actor, kind, source, extra = {}) => ({ key: k, source, day, at: `${day}T09:00:00.000Z`, actor, kind, ...extra });
  await call(env, "JARVIS", "PUT", "/admin/monitor/events", {
    events: [
      ev("a", "2026-12-21", "Автор А", "accepted", "gincore"),
      ev("b", "2026-12-21", "Автор А", "accepted", "gincore", { at: "2026-12-21T10:00:00.000Z" }),
      ev("c", "2026-12-22", "902", "call_in", "binotel", { duration_sec: 60 }),
      ev("d", "2026-12-22", "902", "call_in", "binotel", { duration_sec: 30, at: "2026-12-22T10:00:00.000Z" }),
      ev("e", "2026-12-25", "902", "call_out", "binotel", { duration_sec: 10 }),
    ],
  });
  await assert.rejects(call(env, "admin", "GET", "/admin/monitor/daily?from=2026-12-01&to=2026-12-31"), (e) => e.status === 401);
  const d = await call(env, "JARVIS", "GET", "/admin/monitor/daily?from=2026-12-20&to=2026-12-24");
  assert.deepEqual(
    d.rows.map((r) => `${r.day} ${r.actor} ${r.kind} ${r.n} ${r.duration_sec}`),
    ["2026-12-21 Автор А accepted 2 0", "2026-12-22 902 call_in 2 90"],
  );
  await assert.rejects(call(env, "JARVIS", "GET", "/admin/monitor/daily?from=2026-10-01&to=2026-12-24"), (e) => e.status === 400);
  const day = await call(env, "JARVIS", "GET", "/admin/monitor/day?date=2026-12-22");
  assert.equal(day.date, "2026-12-22");
  assert.ok(Array.isArray(day.managers));
  await assert.rejects(call(env, "JARVIS", "GET", "/admin/monitor/day?date=x"), (e) => e.status === 400);
});
