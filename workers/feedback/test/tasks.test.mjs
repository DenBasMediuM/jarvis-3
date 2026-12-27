import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleTasks, normalizeTask } from "../src/tasks.js";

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
  return { db, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}
const USERS = {
  users: [
    { login: "Boss", access: ["processes.tasks", "processes.debt"] },
    { login: "anna", access: ["processes.reviews"], hash: "секрет" },
    { login: "other", access: ["quality"] },
  ],
};
const call = (env, login, method, path, body) =>
  handleTasks({
    request: { json: async () => body },
    env,
    path,
    method,
    requireUser: async () => ({ login }),
    loadUsers: async () => USERS,
    readJson: async (r) => r.json(),
    HttpError,
  });

test("normalizeTask: название, раздел, право, исполнители", () => {
  const all = ["boss", "anna"];
  const t = normalizeTask({ title: "  Прозвон   после выдачи ", module: "processes.reviews", freq: "day", logins: ["Anna", "anna"] }, all, HttpError);
  assert.deepEqual(t, { title: "Прозвон после выдачи", note: null, module: "processes.reviews", need: "processes.reviews", freq: "day", sort: 100, logins: ["anna"] });
  assert.equal(normalizeTask({ title: "Запчасти", module: "", need: "x", freq: "zzz" }, all, HttpError).need, null);
  assert.equal(normalizeTask({ title: "a", module: "processes.schedule", need: "processes.schedule_lead" }, all, HttpError).need, "processes.schedule_lead");
  assert.throws(() => normalizeTask({ title: " " }, all, HttpError), /название/);
  assert.throws(() => normalizeTask({ title: "a", module: "<b>" }, all, HttpError), /раздел/);
  assert.throws(() => normalizeTask({ title: "a", logins: ["nobody"] }, all, HttpError), /nobody/);
});

test("задачи: только с правом; добавить, изменить, удалить; люди с именами из «Расписания»; пользование", async () => {
  const env = { DB: fakeD1() };
  const now = new Date().toISOString();
  env.DB.db.prepare("INSERT INTO sched_managers (name, color, status, login, sort, created_at, updated_at) VALUES ('Анна Тест', '#123456', 'active', 'ANNA', 5, ?, ?)").run(now, now);
  env.DB.db.prepare("INSERT INTO jv_activity (at, login, kind, area, action) VALUES (?, 'anna', 'view', 'Сбор отзывов', 'открыл раздел')").run(now);
  await assert.rejects(call(env, "anna", "GET", "/tasks"), (e) => e.status === 403);

  let d = await call(env, "boss", "POST", "/tasks", { title: "Прозвон после выдачи", module: "processes.reviews", freq: "day", logins: ["anna"] });
  assert.equal(d.tasks.length, 1);
  assert.deepEqual(d.tasks[0].logins, ["anna"]);
  assert.deepEqual(d.users.map((u) => [u.login, u.name, u.card]), [["anna", "Анна Тест", true], ["boss", null, false], ["other", null, false]]);
  assert.equal(d.users[0].hash, undefined, "хеши паролей не отдаём");
  assert.ok(d.usage.anna["Сбор отзывов"]);
  assert.ok(d.tracking_since);

  const id = d.tasks[0].id;
  d = await call(env, "boss", "PUT", `/tasks/${id}`, { title: "Прозвон", module: null, logins: ["anna", "boss"] });
  assert.equal(d.tasks[0].module, null);
  assert.deepEqual(d.tasks[0].logins, ["anna", "boss"]);
  d = await call(env, "boss", "DELETE", `/tasks/${id}`);
  assert.equal(d.tasks.length, 0);
  await assert.rejects(call(env, "boss", "DELETE", `/tasks/${id}`), (e) => e.status === 404);
  const log = env.DB.db.prepare("SELECT action FROM jv_activity WHERE area = 'Распределение задач' ORDER BY id").all().map((r) => r.action);
  assert.deepEqual(log, ["новая задача", "изменил задачу", "удалил задачу"]);
});

test("календарь: открытия сводно по дням, изменения из журнала витрины и журналов разделов", async () => {
  const env = { DB: fakeD1() };
  const now = new Date().toISOString();
  const ins = env.DB.db.prepare("INSERT INTO jv_activity (at, login, kind, area, action, detail) VALUES (?, ?, ?, ?, ?, ?)");
  ins.run(now, "Anna", "view", "Сбор отзывов", "открыл раздел", null);
  ins.run(now, "anna", "view", "Сбор отзывов", "вкладка «Пул»", null);
  ins.run(now, "anna", "change", "Сбор отзывов", "звонок", "оставит отзыв");
  ins.run("2020-01-01T10:00:00Z", "anna", "change", "Сбор отзывов", "звонок", "старое");
  env.DB.db.prepare("INSERT INTO outsource_log (at, login, action, text) VALUES (?, 'boss', 'note', 'созвонились')").run(now);
  await assert.rejects(call(env, "anna", "GET", "/tasks/activity"), (e) => e.status === 403);
  const d = await call(env, "boss", "GET", "/tasks/activity");
  assert.equal(d.days.length, 14);
  assert.equal(d.views.length, 1);
  assert.equal(d.views[0].login, "anna");
  assert.equal(d.views[0].n, 2);
  assert.equal(d.views[0].day, d.days[13]);
  assert.deepEqual(d.changes.map((c) => [c.login, c.area, c.detail]), [["anna", "Сбор отзывов", "оставит отзыв"], ["boss", "Аутсорс мастера", "созвонились"]]);
  assert.ok(d.tracking_day);
});
