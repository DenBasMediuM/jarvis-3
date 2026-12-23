import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleMonitor, monitorAllowed, normalizeAuthors } from "../src/monitor.js";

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
  return { prepare: (sql) => stmt(sql), raw: db };
}
const USERS = { users: [{ login: "admin", access: ["processes.schedule_lead", "processes.monitor"] }, { login: "zlatal", access: ["processes.schedule_lead"] }] };
function call(env, login, method, path, body) {
  return handleMonitor({
    request: { url: `https://w.test${path}` },
    env,
    path,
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
