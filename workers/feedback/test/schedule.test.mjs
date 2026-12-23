import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  ScheduleInputError,
  changedFields,
  loginTaken,
  nextColor,
  normalizeManager,
  normalizePhoto,
  scheduleRights,
} from "../src/schedule_lib.js";
import { handleSchedule } from "../src/schedule.js";

test("права: lead включает просмотр", () => {
  assert.deepEqual(scheduleRights(["processes.schedule"]), { lead: false, view: true });
  assert.deepEqual(scheduleRights(["processes.schedule_lead"]), { lead: true, view: true });
  assert.deepEqual(scheduleRights(["quality"]), { lead: false, view: false });
});

test("карточка менеджера: проверка полей", () => {
  assert.throws(() => normalizeManager({ name: "  " }), /имя/);
  const m = normalizeManager({ name: "  Аня   Толмачева ", status: "substitute", color: "#ABCDEF" });
  assert.equal(m.name, "Аня Толмачева");
  assert.equal(m.color, "#abcdef");
  assert.equal(m.status, "substitute");
  assert.equal(m.login, null);
  assert.equal(m.photo_shape, "circle");
  assert.throws(() => normalizeManager({ name: "X", status: "boss" }), ScheduleInputError);
  assert.throws(() => normalizeManager({ name: "X", color: "red" }), /#rrggbb/);
  assert.throws(() => normalizeManager({ name: "X", login: "nobody" }, { logins: ["zlatal"] }), /нет среди/);
  assert.equal(normalizeManager({ name: "X", login: "ZlatAL" }, { logins: ["zlatal"] }).login, "zlatal");
  assert.deepEqual(Object.keys(normalizeManager({ status: "inactive" }, { partial: true })), ["status"]);
});

test("фото: только data URL картинки и ограничение размера", () => {
  assert.equal(normalizePhoto(null), null);
  assert.equal(normalizePhoto("data:image/jpeg;base64,AAAA"), "data:image/jpeg;base64,AAAA");
  assert.throws(() => normalizePhoto("http://x/y.jpg"), /JPEG/);
  assert.throws(() => normalizePhoto(`data:image/jpeg;base64,${"A".repeat(300_000)}`), /большое/);
});

test("логин занят, изменения, следующий цвет", () => {
  const ms = [
    { id: 1, login: "zlatal", color: "#0f6e56" },
    { id: 2, login: "old", color: "#1f6fb2", deleted_at: "x" },
  ];
  assert.equal(loginTaken(ms, "ZLATAL"), true);
  assert.equal(loginTaken(ms, "zlatal", 1), false);
  assert.equal(loginTaken(ms, "old"), false);
  assert.deepEqual(changedFields({ name: "A", login: null }, { name: "A", login: "x" }), { login: [null, "x"] });
  assert.equal(nextColor(ms), "#1f6fb2");
});

// ---------- маршруты на фейковом D1 (node:sqlite) ----------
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

const USERS = {
  users: [
    { login: "zlatal", access: ["processes.schedule_lead"] },
    { login: "admin", access: ["processes.schedule_lead"] },
    { login: "vikid1", access: ["processes.schedule"] },
    { login: "margob", access: ["processes.outsource"] },
    { login: "balta", access: ["processes.schedule"] },
  ],
};

function call(env, login, method, path, body) {
  return handleSchedule({
    request: { url: `https://w.test${path}` },
    env,
    path: path.split("?")[0],
    method,
    requireUser: async () => ({ login }),
    requireAdmin: () => {},
    loadUsers: async () => USERS,
    readJson: async () => body || {},
    HttpError,
  });
}

test("маршруты: стартовый справочник, права, правка с историей, фото", async () => {
  const env = { DB: fakeD1() };
  assert.equal(await call(env, "zlatal", "GET", "/tech/state"), undefined);

  const lead = await call(env, "zlatal", "GET", "/schedule/state");
  assert.equal(lead.rights.lead, true);
  assert.deepEqual(
    lead.managers.map((m) => [m.name, m.login, m.status]),
    [
      ["Аля", "zlatal", "active"],
      ["Вика", "vikid1", "active"],
      ["Марго", "margob", "active"],
      ["Инна", "balta", "active"],
      ["Аня Толмачева", null, "substitute"],
    ],
  );
  assert.ok(lead.logins.includes("vikid1"));

  // менеджер видит только свою карточку, без логинов и истории
  const vika = await call(env, "vikid1", "GET", "/schedule/state");
  assert.deepEqual(vika.managers.map((m) => m.name), ["Вика"]);
  assert.equal(vika.logins.length, 0);
  assert.equal(vika.log.length, 0);
  await assert.rejects(call(env, "margob", "GET", "/schedule/state"), (e) => e.status === 403);
  await assert.rejects(call(env, "vikid1", "POST", "/schedule/managers", { name: "X" }), (e) => e.status === 403);

  // новая карточка: свободный цвет, порядок в конце
  const add = await call(env, "admin", "POST", "/schedule/managers", { name: "Новенькая" });
  const neu = add.managers.find((m) => m.id === add.id);
  assert.equal(neu.color, "#a12828");
  assert.equal(neu.sort, 60);
  await assert.rejects(
    call(env, "admin", "PATCH", `/schedule/managers/${add.id}`, { login: "zlatal" }),
    (e) => e.code === "login_taken",
  );

  const anya = lead.managers.find((m) => m.name === "Аня Толмачева");
  await call(env, "admin", "PATCH", `/schedule/managers/${anya.id}`, { status: "inactive", name: "Аня Толмачева" });
  const st = await call(env, "zlatal", "GET", "/schedule/state");
  const edit = st.log.find((l) => l.action === "manager_edit");
  assert.equal(edit.login, "admin");
  assert.deepEqual(JSON.parse(edit.before_json), { status: "substitute" });
  assert.deepEqual(JSON.parse(edit.after_json), { status: "inactive" });

  // фото: сохранить, увидеть версию, менеджер не видит чужие фото
  const alya = lead.managers[0];
  await call(env, "zlatal", "PUT", `/schedule/managers/${alya.id}/photo`, { data: "data:image/jpeg;base64,QUJD", shape: "square" });
  const st2 = await call(env, "zlatal", "GET", "/schedule/state");
  assert.ok(st2.managers[0].photo_at);
  assert.equal(st2.managers[0].photo_shape, "square");
  const ph = await call(env, "zlatal", "GET", `/schedule/photos?ids=${alya.id}`);
  assert.equal(ph.photos[alya.id].data, "data:image/jpeg;base64,QUJD");
  const vph = await call(env, "vikid1", "GET", `/schedule/photos?ids=${alya.id}`);
  assert.deepEqual(Object.keys(vph.photos), []);

  // удалить можно только карточку без смен
  env.DB.raw
    .prepare("INSERT INTO sched_shifts (week_start, date, branch_id, manager_id, created_at, updated_at) VALUES ('2026-12-21','2026-12-21','karetny',?, 'x','x')")
    .run(alya.id);
  await assert.rejects(call(env, "admin", "POST", `/schedule/managers/${alya.id}/delete`), (e) => e.code === "has_shifts");
  const del = await call(env, "admin", "POST", `/schedule/managers/${add.id}/delete`);
  assert.equal(del.managers.some((m) => m.id === add.id), false);
});
