import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleActivity, normalizeClientEvents, presenceSpans, logActivity } from "../src/activity.js";
import { handleHome } from "../src/home.js";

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
    run: async () => db.prepare(sql).run(...args),
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { db, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}
const USERS = { users: [{ login: "Boss", access: ["processes.monitor_jarvis", "home.custom"] }, { login: "anna", access: ["processes.monitor", "quality"] }, { login: "idle", access: ["quality"] }] };
const deps = (login, extra = {}) => ({
  requireUser: async () => ({ login }),
  loadUsers: async () => USERS,
  readJson: async (r) => r.json(),
  HttpError,
  ...extra,
});
const post = (env, login, body) => handleActivity({ request: { json: async () => body }, env, path: "/activity", method: "POST", ...deps(login) });
const day = (env, login, date) =>
  handleActivity({ request: { url: `https://x/monitor/jarvis?date=${date}` }, env, path: "/monitor/jarvis", method: "GET", ...deps(login) });

test("normalizeClientEvents: виды, время, обрезка", () => {
  const now = Date.parse("2026-12-26T10:00:00Z");
  const out = normalizeClientEvents(
    [
      { kind: "view", area: "  Дебиторка ", action: "открыл раздел", at: "2026-12-26T09:58:00Z" },
      { kind: "view", area: "Качество", action: "вкладка", at: "2026-12-25T09:00:00Z" }, // слишком давно → сейчас
      { kind: "login", area: "x", action: "y" }, // вход пишет только облако
      { kind: "change", area: "", action: "" },
      { kind: "change", area: "Сбор отзывов", action: "x".repeat(500) },
    ],
    now,
  );
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { at: "2026-12-26T09:58:00.000Z", kind: "view", area: "Дебиторка", action: "открыл раздел", detail: null });
  assert.equal(out[1].at, "2026-12-26T10:00:00.000Z");
  assert.equal(out[2].action.length, 120);
  assert.equal(normalizeClientEvents(Array(80).fill({ kind: "view", area: "a" }), now).length, 50);
});

test("presenceSpans: склейка минут, разрыв, смена состояния", () => {
  const rows = ["10:00", "10:01", "10:03", "10:10"].map((m) => ({ minute: `2026-12-26T${m}`, state: "a" })).concat({ minute: "2026-12-26T10:04", state: "b" });
  assert.deepEqual(presenceSpans(rows), [
    { s: "a", from: "2026-12-26T10:00:00.000Z", to: "2026-12-26T10:04:00.000Z" },
    { s: "b", from: "2026-12-26T10:04:00.000Z", to: "2026-12-26T10:05:00.000Z" },
    { s: "a", from: "2026-12-26T10:10:00.000Z", to: "2026-12-26T10:11:00.000Z" },
  ]);
});

test("журнал: запись от витрины и облака, день только с правом, журналы разделов подмешиваются", async () => {
  const env = { DB: fakeD1() };
  const now = new Date().toISOString();
  await logActivity(env, { login: "Anna", kind: "login", area: "Вход", action: "вошёл в витрину" });
  assert.deepEqual(await post(env, "anna", { events: [{ kind: "view", area: "Дебиторка", action: "открыл раздел", at: now }], beat: "a" }), { ok: true, saved: 1 });
  await post(env, "anna", { events: [], beat: "b" }); // та же минута: «на экране» не затирается фоном
  env.DB.db.prepare("INSERT INTO outsource_log (at, login, action, text) VALUES (?, ?, ?, ?)").run(now, "anna", "stage_changed", "Иван → проба");
  await handleHome({ request: { json: async () => ({ layout: { blocks: [] } }) }, env, path: "/home/layout", method: "PUT", ...deps("boss") });

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date());
  await assert.rejects(day(env, "anna", today), (e) => e.status === 403);
  await assert.rejects(day(env, "boss", "26.12"), (e) => e.status === 400);
  const d = await day(env, "boss", today);
  assert.deepEqual(d.users.map((u) => u.login), ["Boss", "anna", "idle"]);
  const anna = d.users[1];
  assert.deepEqual(anna.events.map((e) => [e.kind, e.area, e.action]).sort(), [
    ["change", "Аутсорс мастера", "сменил этап"],
    ["login", "Вход", "вошёл в витрину"],
    ["view", "Дебиторка", "открыл раздел"],
  ]);
  assert.equal(anna.presence.length, 1);
  assert.equal(anna.presence[0].s, "a");
  assert.deepEqual(d.users[0].events.map((e) => e.action), ["сохранил свою главную"]);
  assert.equal(d.users[2].events.length, 0);
});

test("журнал: старше 90 дней удаляется раз в сутки", async () => {
  const env = { DB: fakeD1() };
  env.DB.db.prepare("INSERT INTO jv_activity (at, login, kind, area, action) VALUES (?, 'a', 'view', 'x', 'y')").run("2020-01-01T00:00:00Z");
  env.DB.db.prepare("INSERT INTO jv_presence (login, minute, state) VALUES ('a', '2020-01-01T00:00', 'a')").run();
  await post(env, "a", { events: [{ kind: "view", area: "Главная", action: "открыл" }] });
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) n FROM jv_activity").get().n, 1);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) n FROM jv_presence").get().n, 0);
});
