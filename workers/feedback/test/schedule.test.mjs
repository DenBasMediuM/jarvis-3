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
  mondayOf,
  weekDates,
  isoWeekday,
  normalizeTime,
  normalizeRange,
  normalizeSettings,
  normalizeShift,
  effectiveHours,
  describeShift,
  fallbackEntries,
  isWorkday,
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
    requireAdmin: () => {
      if (login !== "JARVIS") throw new HttpError(401, "unauthorized");
    },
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

test("недели и время", () => {
  assert.equal(mondayOf("2026-12-23"), "2026-12-21");
  assert.equal(mondayOf("2026-12-27"), "2026-12-21");
  assert.equal(mondayOf("2026-12-28"), "2026-12-28");
  assert.equal(mondayOf("2027-01-01"), "2026-12-28");
  assert.deepEqual(weekDates("2026-12-28").slice(-2), ["2027-01-02", "2027-01-03"]);
  assert.equal(isoWeekday("2026-12-27"), 7);
  assert.equal(normalizeTime("9:00"), "09:00");
  assert.equal(normalizeTime("1930"), "19:30");
  assert.throws(() => normalizeTime("25:00"), /ЧЧ:ММ/);
  assert.deepEqual(normalizeRange("", ""), [null, null]);
  assert.throws(() => normalizeRange("10:00", ""), /«с» и «до»/);
  assert.throws(() => normalizeRange("19:00", "10:00"), /позже/);
});

test("настройки филиалов и часы смены", () => {
  const st = normalizeSettings({
    branches: [
      { id: "karetny", name: "Каретный", hours: { 1: ["10:00", "19:00"], 7: null } },
      { id: "segedska", name: "Сегедская", hours: { 6: ["", ""] } },
    ],
  });
  assert.deepEqual(st.branches[0].hours, { 1: ["10:00", "19:00"] });
  assert.deepEqual(st.branches[1].hours, {});
  assert.throws(() => normalizeSettings({ branches: [{ id: "remote", name: "x" }] }), ScheduleInputError);
  assert.throws(() => normalizeSettings({ branches: [] }), /хотя бы один/);
  assert.deepEqual(effectiveHours({ date: "2026-12-21", branch_id: "karetny" }, st), { start: "10:00", end: "19:00", custom: false });
  assert.deepEqual(effectiveHours({ date: "2026-12-22", branch_id: "karetny" }, st), { start: null, end: null, custom: false });
  assert.deepEqual(effectiveHours({ date: "2026-12-22", branch_id: "remote", start_time: "12:00", end_time: "15:00" }, st).custom, true);
  const e = normalizeShift({ date: "2026-12-21", branch_id: "Karetny", manager_id: "3" }, { branchIds: ["karetny"] });
  assert.deepEqual(e, { date: "2026-12-21", branch_id: "karetny", manager_id: 3, start_time: null, end_time: null, note: null });
  assert.throws(() => normalizeShift({ date: "2026-12-21", branch_id: "x", manager_id: 1 }, { branchIds: ["karetny"] }), /филиала/);
  assert.equal(normalizeShift({ date: "2026-12-21", branch_id: "remote", manager_id: 1 }, { branchIds: [] }).branch_id, "remote");
  assert.deepEqual(Object.keys(normalizeShift({ branch_id: "remote" }, { partial: true })), ["branch_id"]);
  assert.equal(
    describeShift({ manager_id: 1, branch_id: "karetny", date: "2026-12-21", start_time: "10:00", end_time: "14:00" }, { managers: [{ id: 1, name: "Вика" }], settings: st }),
    "Вика · Каретный · 21.12.2026 · 10:00–14:00",
  );
});

test("маршруты: смены — поставить, перенести, время, убрать, история и права", async () => {
  const env = { DB: fakeD1() };
  const st = await call(env, "zlatal", "GET", "/schedule/state?week=2026-12-23");
  assert.equal(st.week.week_start, "2026-12-21");
  assert.equal(st.week.status, "draft");
  assert.deepEqual(st.rows.map((r) => r.id), ["karetny", "segedska", "levitan", "remote"]);
  const [alya, vika] = st.managers;

  const a = await call(env, "zlatal", "POST", "/schedule/shifts?week=2026-12-21", { date: "2026-12-22", branch_id: "karetny", manager_id: vika.id });
  assert.equal(a.shifts.length, 1);
  await assert.rejects(
    call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-22", branch_id: "karetny", manager_id: vika.id }),
    (e) => e.code === "duplicate",
  );
  // второй человек в той же ячейке — можно
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-22", branch_id: "karetny", manager_id: alya.id });
  const r = await call(env, "admin", "POST", "/schedule/shifts?week=2026-12-21", { date: "2026-12-23", branch_id: "remote", manager_id: alya.id, start_time: "10:00", end_time: "13:00" });
  assert.equal(r.shifts.length, 3);

  // перенос в другую ячейку и в следующую неделю
  await call(env, "zlatal", "PATCH", `/schedule/shifts/${a.id}`, { date: "2026-12-24", branch_id: "levitan" });
  await call(env, "zlatal", "PATCH", `/schedule/shifts/${a.id}`, { start_time: "12:00", end_time: "18:00" });
  const moved = await call(env, "zlatal", "PATCH", `/schedule/shifts/${a.id}?week=2026-12-28`, { date: "2026-12-29" });
  assert.equal(moved.shifts.length, 1);
  assert.equal(moved.shifts[0].week_start, "2026-12-28");
  assert.equal(moved.shifts[0].start_time, "12:00");

  // менеджер видит только свои смены и не может менять
  const v = await call(env, "vikid1", "GET", "/schedule/state?week=2026-12-28");
  assert.equal(v.shifts.length, 1);
  const v2 = await call(env, "vikid1", "GET", "/schedule/state?week=2026-12-21");
  assert.equal(v2.shifts.length, 0);
  await assert.rejects(call(env, "vikid1", "POST", `/schedule/shifts/${a.id}/delete`), (e) => e.status === 403);

  const del = await call(env, "zlatal", "POST", `/schedule/shifts/${a.id}/delete?week=2026-12-28`);
  assert.equal(del.shifts.length, 0);

  const log = (await call(env, "zlatal", "GET", "/schedule/state")).log.map((l) => l.action);
  assert.deepEqual(log.slice(0, 6), ["shift_remove", "shift_move", "shift_time", "shift_move", "shift_add", "shift_add"]);
  const mv = (await call(env, "zlatal", "GET", "/schedule/state")).log.find((l) => l.action === "shift_move");
  assert.equal(mv.text, "Вика · Левитан (Таирова) · 24.12.2026 · 12:00–18:00 → Вика · Левитан (Таирова) · 29.12.2026 · 12:00–18:00");

  // настройки: часы; филиал со сменами убрать нельзя
  const s2 = await call(env, "admin", "PUT", "/schedule/settings", {
    branches: st.settings.branches.map((b) => (b.id === "karetny" ? { ...b, hours: { 1: ["10:00", "19:00"] } } : b)),
  });
  assert.deepEqual(s2.settings.branches[0].hours, { 1: ["10:00", "19:00"] });
  await assert.rejects(
    call(env, "admin", "PUT", "/schedule/settings", { branches: st.settings.branches.filter((b) => b.id !== "karetny") }),
    (e) => e.code === "branch_used",
  );
  await assert.rejects(call(env, "zlatal", "GET", "/schedule/state?week=2026-13-01"), (e) => e.code === "bad_date");
});

test("маршруты: копирование прошлой недели и статус недели", async () => {
  const env = { DB: fakeD1() };
  const st = await call(env, "zlatal", "GET", "/schedule/state?week=2026-12-14");
  const [alya, vika, margo] = st.managers;
  await assert.rejects(call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/copy"), (e) => e.code === "prev_empty");
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-14", branch_id: "karetny", manager_id: alya.id });
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-15", branch_id: "remote", manager_id: alya.id, start_time: "10:00", end_time: "14:00" });
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-20", branch_id: "segedska", manager_id: vika.id });
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-16", branch_id: "levitan", manager_id: margo.id });
  // Марго больше не работает — её смену не копируем
  await call(env, "zlatal", "PATCH", `/schedule/managers/${margo.id}`, { status: "inactive" });

  const c1 = await call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/copy?week=2026-12-21", {});
  assert.deepEqual(c1.copied, { added: 3, removed: 0, skipped: 1 });
  assert.deepEqual(
    c1.shifts.map((x) => [x.date, x.branch_id, x.start_time]),
    [["2026-12-21", "karetny", null], ["2026-12-22", "remote", "10:00"], ["2026-12-27", "segedska", null]],
  );
  // неделя не пустая: без mode — вопрос, add — без дублей, replace — заново
  await assert.rejects(call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/copy", {}), (e) => e.code === "not_empty");
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-23", branch_id: "levitan", manager_id: vika.id });
  const c2 = await call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/copy?week=2026-12-21", { mode: "add" });
  assert.deepEqual(c2.copied, { added: 0, removed: 0, skipped: 4 });
  assert.equal(c2.shifts.length, 4);
  const c3 = await call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/copy?week=2026-12-21", { mode: "replace" });
  assert.deepEqual(c3.copied, { added: 3, removed: 4, skipped: 1 });
  assert.equal(c3.shifts.length, 3);

  // утверждение: статус, кто, правки после — с пометкой в истории
  await assert.rejects(call(env, "vikid1", "POST", "/schedule/weeks/2026-12-21/approve"), (e) => e.status === 403);
  const ap = await call(env, "admin", "POST", "/schedule/weeks/2026-12-21/approve?week=2026-12-21");
  assert.equal(ap.week.status, "approved");
  assert.equal(ap.week.approved_by, "admin");
  await call(env, "zlatal", "POST", `/schedule/shifts/${c3.shifts[0].id}/delete`);
  const log = (await call(env, "zlatal", "GET", "/schedule/state")).log;
  assert.equal(log[0].action, "shift_remove");
  assert.equal(log[0].after_approval, 1);
  assert.equal(log[1].action, "week_approve");
  assert.match(log.find((l) => l.action === "week_copy").text, /^Скопирована неделя с 14\.12\.2026: добавлено 3, заменено 4, пропущено 1$/);
  const dr = await call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/draft?week=2026-12-21");
  assert.equal(dr.week.status, "draft");
  assert.equal(dr.week.approved_by, null);
});

test("расписание за период и история", async () => {
  const env = { DB: fakeD1() };
  const st = await call(env, "zlatal", "GET", "/schedule/state");
  const [alya, vika] = st.managers;
  await call(env, "admin", "PUT", "/schedule/settings", {
    branches: st.settings.branches.map((b) => (b.id === "karetny" ? { ...b, hours: { 1: ["10:00", "19:00"] } } : b)),
  });
  const s1 = await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-21", branch_id: "karetny", manager_id: vika.id });
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-21", branch_id: "remote", manager_id: alya.id, start_time: "09:00", end_time: "12:00" });
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-28", branch_id: "segedska", manager_id: vika.id });

  // по умолчанию — только утверждённые недели
  const none = await call(env, "admin", "GET", "/schedule/shifts?from=2026-12-21&to=2027-01-03");
  assert.equal(none.entries.length, 0);
  await call(env, "zlatal", "POST", "/schedule/weeks/2026-12-21/approve");
  const appr = await call(env, "admin", "GET", "/schedule/shifts?from=2026-12-21&to=2027-01-03");
  // дежурный по умолчанию на Левитане: утверждённая неделя, пн–сб (часы Левитана не заданы)
  assert.deepEqual(
    appr.entries.filter((e) => e.default).map((e) => [e.date, e.branch_id, e.manager_name, e.role, e.manager_id]),
    ["21", "22", "23", "24", "25", "26"].map((d) => [`2026-12-${d}`, "levitan", "Юра", "мастер", null]),
  );
  appr.entries = appr.entries.filter((e) => !e.default);
  assert.deepEqual(
    appr.entries.map((e) => [e.date, e.branch_name, e.manager_name, e.start, e.end, e.custom_time, e.week_status]),
    [
      ["2026-12-21", "Каретный", "Вика", "10:00", "19:00", false, "approved"],
      ["2026-12-21", "Удалённо / задачи без филиала", "Аля", "09:00", "12:00", true, "approved"],
    ],
  );
  assert.equal(appr.entries[0].login, "vikid1");
  assert.equal(appr.entries[0].weekday, "Пн");
  const all = await call(env, "admin", "GET", "/schedule/shifts?from=2026-12-21&to=2027-01-03&include_draft=1");
  const real = all.entries.filter((e) => !e.default);
  assert.equal(real.length, 3);
  assert.equal(real[2].week_status, "draft");
  assert.equal(all.entries.filter((e) => e.default).length, 12);
  // менеджер — только свои; без карточки — пусто
  const mine = await call(env, "vikid1", "GET", "/schedule/shifts?from=2026-12-21&to=2026-12-31&include_draft=1");
  assert.deepEqual(mine.entries.map((e) => e.manager_name), ["Вика", "Вика"]);
  await assert.rejects(call(env, "admin", "GET", "/schedule/shifts?from=2026-01-01&to=2026-12-31"), (e) => e.code === "range_too_long");

  // история: фильтры и права
  await assert.rejects(call(env, "vikid1", "GET", "/schedule/log"), (e) => e.status === 403);
  const lw = await call(env, "zlatal", "GET", "/schedule/log?week=2026-12-23");
  assert.deepEqual(lw.items.map((l) => l.action), ["week_approve", "shift_add", "shift_add"]);
  const lm = await call(env, "zlatal", "GET", `/schedule/log?manager_id=${vika.id}&action=shift`);
  assert.equal(lm.items.length, 2);
  const page = await call(env, "zlatal", "GET", "/schedule/log?limit=2");
  assert.equal(page.more, true);
  const page2 = await call(env, "zlatal", "GET", `/schedule/log?limit=2&before_id=${page.items[1].id}`);
  assert.ok(page2.items.every((l) => l.id < page.items[1].id));
  assert.ok(s1.id);
});

test("Jarvis (ADMIN_KEY): расписание за период без входа пользователя", async () => {
  const env = { DB: fakeD1() };
  const st = await call(env, "zlatal", "GET", "/schedule/state");
  await call(env, "zlatal", "POST", "/schedule/shifts", { date: "2026-12-22", branch_id: "levitan", manager_id: st.managers[3].id });
  await assert.rejects(call(env, "zlatal", "GET", "/admin/schedule/shifts?from=2026-12-21"), (e) => e.status === 401);
  const r = await call(env, "JARVIS", "GET", "/admin/schedule/shifts?from=2026-12-21&to=2026-12-27&include_draft=1");
  // Инна во вторник на Левитане — в этот день Юры нет, в остальные рабочие дни (пн, ср–сб) — Юра
  const real = r.entries.filter((e) => !e.default);
  assert.equal(real.length, 1);
  assert.equal(real[0].manager_name, "Инна");
  assert.equal(real[0].login, "balta");
  assert.deepEqual(r.entries.filter((e) => e.default).map((e) => e.date), ["2026-12-21", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
  assert.equal((await call(env, "JARVIS", "GET", "/admin/schedule/shifts?from=2026-12-21&to=2026-12-27")).entries.length, 0);
  assert.equal(await call(env, "JARVIS", "GET", "/admin/tech/snapshot"), undefined);
});

test("дежурный по умолчанию: настройки, рабочие дни по часам", async () => {
  const st = normalizeSettings({
    branches: [
      { id: "levitan", name: "Левитан", hours: { 1: ["10:00", "19:00"], 3: ["10:00", "19:00"] }, fallback: { name: " Юра ", role: "мастер" } },
      { id: "karetny", name: "Каретный", fallback: { name: "", role: "x" } },
    ],
  });
  assert.deepEqual(st.branches[0].fallback, { name: "Юра", role: "мастер" });
  assert.equal(st.branches[1].fallback, null);
  const e = fallbackEntries([{ date: "2026-12-23", branch_id: "levitan" }], { settings: st, from: "2026-12-21", to: "2026-12-27" });
  // часы только пн и ср; в среду стоит менеджер → Юра только в понедельник, с часами филиала
  assert.deepEqual(e.map((x) => [x.date, x.start, x.end, x.default]), [["2026-12-21", "10:00", "19:00", true]]);
  assert.equal(isWorkday({ hours: {} }, "2026-12-27"), false);
  assert.equal(isWorkday({ hours: {} }, "2026-12-26"), true);
  // менеджер (своё расписание) дежурных не получает
  const env = { DB: fakeD1() };
  const v = await call(env, "vikid1", "GET", "/schedule/shifts?from=2026-12-21&to=2026-12-27&include_draft=1");
  assert.equal(v.entries.length, 0);
});
