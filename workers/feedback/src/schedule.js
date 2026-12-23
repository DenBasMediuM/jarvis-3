/**
 * Маршруты раздела «Расписание менеджеров» (D1). Подключаются из index.js.
 *
 * Пользователь витрины (токен входа; processes.schedule — своё расписание, processes.schedule_lead — Аля и admin):
 *   GET   /schedule/state                   — менеджеры (полный доступ — все, иначе только своя карточка), права
 *   GET   /schedule/photos?ids=1,2          — фото карточек (data URL), отдельно от списка
 *   POST  /schedule/managers                — новая карточка (полный доступ)
 *   PATCH /schedule/managers/:id            — правка карточки (полный доступ)
 *   PUT   /schedule/managers/:id/photo      — фото {data, shape}; data = null — удалить (полный доступ)
 *   POST  /schedule/managers/:id/delete     — удалить карточку без смен (полный доступ)
 *   ?week=ГГГГ-ММ-ДД у любого запроса — какую неделю вернуть в ответе (смены, статус недели)
 *   POST  /schedule/shifts                  — поставить менеджера в ячейку {date, branch_id, manager_id, start_time?, end_time?}
 *   PATCH /schedule/shifts/:id              — перенести (date, branch_id) или сменить время (start_time, end_time)
 *   POST  /schedule/shifts/:id/delete       — убрать из ячейки
 *   PUT   /schedule/settings                — филиалы и часы работы по дням недели
 *   POST  /schedule/weeks/:week/copy        — скопировать прошлую неделю {mode: replace | add}; без mode и с непустой неделей — 409
 *   POST  /schedule/weeks/:week/approve     — «Утверждено»
 *   POST  /schedule/weeks/:week/draft       — вернуть в «Черновик»
 *   GET   /schedule/shifts?from=&to=&include_draft=1 — расписание за период (формат getSchedule); менеджер — только своё
 *   GET   /schedule/log?week=&manager_id=&action=&before_id= — история изменений (полный доступ)
 * Jarvis (ADMIN_KEY):
 *   GET   /admin/schedule/shifts?from=&to=&include_draft=1 — то же расписание за период, все менеджеры
 * Каждое изменение пишется в sched_log (кто, когда, было → стало).
 */
import {
  MANAGER_STATUSES,
  PALETTE,
  PHOTO_SHAPES,
  ScheduleInputError,
  changedFields,
  loginTaken,
  nextColor,
  normalizeManager,
  normalizePhoto,
  scheduleRights,
  DEFAULT_SETTINGS,
  addDays,
    WEEKDAYS,
  describeShift,
  isoDay,
  mondayOf,
  normalizeSettings,
  normalizeShift,
  rowsFor,
  weekDates,
  normalizeRangeDays,
  scheduleEntries,
} from "./schedule_lib.js";

const LOG_LIMIT = 300;
const nowIso = () => new Date().toISOString();
const MANAGER_COLS = ["name", "color", "status", "login", "photo_shape", "sort"];

function wrapInput(HttpError, fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ScheduleInputError) throw new HttpError(400, err.code, err.message);
    throw err;
  }
}

async function logAction(env, e) {
  await env.DB.prepare(
    `INSERT INTO sched_log (at, login, action, week_start, shift_id, manager_id, after_approval, before_json, after_json, text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      nowIso(),
      e.login || null,
      e.action,
      e.week_start || null,
      e.shift_id ?? null,
      e.manager_id ?? null,
      e.after_approval ? 1 : 0,
      e.before ? JSON.stringify(e.before) : null,
      e.after ? JSON.stringify(e.after) : null,
      e.text ? String(e.text).slice(0, 1000) : null,
    )
    .run();
}

async function allManagers(env) {
  const r = await env.DB.prepare(
    `SELECT m.*, p.updated_at AS photo_at
       FROM sched_managers m LEFT JOIN sched_photos p ON p.manager_id = m.id
      WHERE m.deleted_at IS NULL
      ORDER BY m.sort, m.id`,
  ).all();
  return r.results || [];
}

/** Карточки, которые видит пользователь: полный доступ — все, иначе только привязанная к его логину. */
function visibleManagers(managers, { login, lead }) {
  if (lead) return managers;
  const l = String(login || "").toLowerCase();
  return managers.filter((m) => String(m.login || "").toLowerCase() === l);
}

async function readSettings(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'schedule_settings'").first();
  if (row?.value) {
    try {
      const v = JSON.parse(row.value);
      if (Array.isArray(v?.branches) && v.branches.length) return v;
    } catch {
      /* битое значение — по умолчанию */
    }
  }
  return DEFAULT_SETTINGS;
}

async function weekRow(env, weekStart) {
  const w = await env.DB.prepare("SELECT * FROM sched_weeks WHERE week_start = ?").bind(weekStart).first();
  return w || { week_start: weekStart, status: "draft", approved_by: null, approved_at: null };
}

async function ensureWeek(env, weekStart) {
  await env.DB.prepare("INSERT INTO sched_weeks (week_start, status, updated_at) VALUES (?, 'draft', ?) ON CONFLICT(week_start) DO NOTHING")
    .bind(weekStart, nowIso())
    .run();
  return weekRow(env, weekStart);
}

/** Расписание за период: полный доступ — все, иначе только смены своей карточки. */
export async function readEntries(env, { from, to, includeDraft = false, login = null, lead = true }) {
  const managers = await allManagers(env);
  const mine = lead ? null : visibleManagers(managers, { login, lead }).map((m) => Number(m.id));
  if (mine && !mine.length) return { from, to, include_draft: includeDraft, entries: [] };
  const r = await env.DB.prepare(
    `SELECT * FROM sched_shifts WHERE deleted_at IS NULL AND date >= ? AND date <= ?${mine ? ` AND manager_id IN (${mine.map(() => "?").join(",")})` : ""}`,
  )
    .bind(from, to, ...(mine || []))
    .all();
  const w = await env.DB.prepare("SELECT week_start, status FROM sched_weeks WHERE week_start >= ? AND week_start <= ?")
    .bind(mondayOf(from), to)
    .all();
  const weeks = Object.fromEntries((w.results || []).map((x) => [x.week_start, x.status]));
  // дежурные по умолчанию — только для полного доступа (менеджер получает только свои смены)
  let entries = scheduleEntries(r.results || [], { managers, settings: await readSettings(env), weeks, ...(mine ? {} : { from, to }) });
  if (!includeDraft) entries = entries.filter((e) => e.week_status === "approved");
  return { from, to, include_draft: includeDraft, entries };
}

async function readState(env, { login, lead, users, week }) {
  const managers = await allManagers(env);
  const visible = visibleManagers(managers, { login, lead });
  const log = lead
    ? (await env.DB.prepare("SELECT * FROM sched_log ORDER BY id DESC LIMIT ?").bind(LOG_LIMIT).all()).results || []
    : [];
  const settings = await readSettings(env);
  const weekStart = mondayOf(week || new Date().toISOString().slice(0, 10));
  const dates = weekDates(weekStart);
  // смены недели: полный доступ — все, иначе только своей карточки
  const myIds = visible.map((m) => Number(m.id));
  let shifts = [];
  if (lead || myIds.length) {
    const r = await env.DB.prepare(
      `SELECT * FROM sched_shifts WHERE deleted_at IS NULL AND date >= ? AND date <= ?${lead ? "" : ` AND manager_id IN (${myIds.map(() => "?").join(",")})`}
       ORDER BY date, branch_id, id`,
    )
      .bind(dates[0], dates[6], ...(lead ? [] : myIds))
      .all();
    shifts = r.results || [];
  }
  return {
    settings,
    rows: rowsFor(settings),
    weekdays: WEEKDAYS,
    week: { ...(await weekRow(env, weekStart)), dates },
    shifts,
    managers: visible,
    me: managers.find((m) => String(m.login || "").toLowerCase() === String(login || "").toLowerCase())?.id ?? null,
    statuses: MANAGER_STATUSES,
    shapes: PHOTO_SHAPES,
    palette: PALETTE,
    // к каким логинам витрины можно привязать карточку — только для полного доступа
    logins: lead ? (users?.users || []).map((u) => u.login).filter(Boolean) : [],
    log,
    now: nowIso(),
  };
}

export async function handleSchedule(ctx) {
  const { request, env, path, method, requireUser, requireAdmin, loadUsers, readJson, HttpError } = ctx;
  if (method === "GET" && path === "/admin/schedule/shifts") {
    requireAdmin(request, env);
    const q = new URL(request.url).searchParams;
    const [from, to] = wrapInput(HttpError, () => normalizeRangeDays(q.get("from") || new Date().toISOString().slice(0, 10), q.get("to")));
    return { ok: true, ...(await readEntries(env, { from, to, includeDraft: q.get("include_draft") === "1", lead: true })) };
  }
  if (!path.startsWith("/schedule/")) return undefined;

  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find(
    (u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase(),
  );
  const rights = scheduleRights(record?.access);
  if (!rights.view) throw new HttpError(403, "forbidden", "Нет доступа к разделу «Расписание менеджеров»");
  const login = String(record?.login || tokenUser.login);
  const weekParam = new URL(request.url).searchParams.get("week");
  const week = weekParam ? wrapInput(HttpError, () => isoDay(weekParam)) : null;
  const ok = async (extra = {}) => ({ ok: true, rights, login, ...extra, ...(await readState(env, { login, lead: rights.lead, users, week })) });
  const needLead = () => {
    if (!rights.lead) throw new HttpError(403, "forbidden", "Менять расписание и карточки могут Аля и admin");
  };
  const logins = (users?.users || []).map((u) => u.login).filter(Boolean);
  const getManager = async (id) => {
    const row = await env.DB.prepare("SELECT * FROM sched_managers WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!row) throw new HttpError(404, "not_found", "Карточка менеджера не найдена");
    return row;
  };
  let m;

  if (method === "GET" && path === "/schedule/state") return ok();

  if (method === "GET" && path === "/schedule/photos") {
    const visible = new Set(visibleManagers(await allManagers(env), { login, lead: rights.lead }).map((x) => Number(x.id)));
    const asked = (new URL(request.url).searchParams.get("ids") || "")
      .split(",")
      .map((x) => Number(x))
      .filter((x) => Number.isInteger(x) && visible.has(x))
      .slice(0, 50);
    const ids = asked.length ? asked : [...visible];
    const photos = {};
    if (ids.length) {
      const r = await env.DB.prepare(
        `SELECT manager_id, data, updated_at FROM sched_photos WHERE manager_id IN (${ids.map(() => "?").join(",")})`,
      )
        .bind(...ids)
        .all();
      for (const p of r.results || []) photos[p.manager_id] = { data: p.data, at: p.updated_at };
    }
    return { ok: true, photos };
  }

  if (method === "POST" && path === "/schedule/managers") {
    needLead();
    const body = await readJson(request);
    const managers = await allManagers(env);
    const e = wrapInput(HttpError, () => normalizeManager({ ...body, color: body.color || nextColor(managers) }, { logins }));
    if (loginTaken(managers, e.login)) throw new HttpError(409, "login_taken", `Логин ${e.login} уже привязан к другой карточке`);
    if (body.sort === undefined) e.sort = (managers.reduce((mx, x) => Math.max(mx, Number(x.sort) || 0), 0) || 0) + 10;
    const at = nowIso();
    const res = await env.DB.prepare(
      `INSERT INTO sched_managers (${MANAGER_COLS.join(", ")}, created_by, created_at, updated_at)
       VALUES (${MANAGER_COLS.map(() => "?").join(", ")}, ?, ?, ?)`,
    )
      .bind(...MANAGER_COLS.map((k) => e[k] ?? null), login, at, at)
      .run();
    const id = res.meta?.last_row_id;
    await logAction(env, { login, action: "manager_add", manager_id: id, after: e, text: e.name });
    return ok({ id });
  }

  if (method === "PATCH" && (m = path.match(/^\/schedule\/managers\/(\d+)$/))) {
    needLead();
    const id = Number(m[1]);
    const before = await getManager(id);
    const body = await readJson(request);
    const patch = wrapInput(HttpError, () => normalizeManager(body, { partial: true, logins }));
    if (patch.login !== undefined && loginTaken(await allManagers(env), patch.login, id)) {
      throw new HttpError(409, "login_taken", `Логин ${patch.login} уже привязан к другой карточке`);
    }
    const diff = changedFields(before, patch);
    const keys = Object.keys(diff);
    if (!keys.length) return ok();
    await env.DB.prepare(`UPDATE sched_managers SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .bind(...keys.map((k) => patch[k]), nowIso(), id)
      .run();
    await logAction(env, {
      login,
      action: "manager_edit",
      manager_id: id,
      before: Object.fromEntries(keys.map((k) => [k, diff[k][0]])),
      after: Object.fromEntries(keys.map((k) => [k, diff[k][1]])),
      text: before.name,
    });
    return ok();
  }

  if (method === "PUT" && (m = path.match(/^\/schedule\/managers\/(\d+)\/photo$/))) {
    needLead();
    const id = Number(m[1]);
    const before = await getManager(id);
    const body = await readJson(request);
    const data = wrapInput(HttpError, () => normalizePhoto(body.data));
    const at = nowIso();
    if (data) {
      await env.DB.prepare(
        "INSERT INTO sched_photos (manager_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(manager_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
      )
        .bind(id, data, at)
        .run();
    } else {
      await env.DB.prepare("DELETE FROM sched_photos WHERE manager_id = ?").bind(id).run();
    }
    const shape = body.shape ? wrapInput(HttpError, () => normalizeManager({ photo_shape: body.shape }, { partial: true }).photo_shape) : null;
    if (shape && shape !== before.photo_shape) {
      await env.DB.prepare("UPDATE sched_managers SET photo_shape = ?, updated_at = ? WHERE id = ?").bind(shape, at, id).run();
    }
    await logAction(env, {
      login,
      action: "manager_photo",
      manager_id: id,
      text: `${before.name}: ${data ? "новое фото" : "фото удалено"}${shape ? ` (${PHOTO_SHAPES[shape].toLowerCase()})` : ""}`,
    });
    return ok();
  }

  if (method === "POST" && (m = path.match(/^\/schedule\/managers\/(\d+)\/delete$/))) {
    needLead();
    const id = Number(m[1]);
    const before = await getManager(id);
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM sched_shifts WHERE manager_id = ? AND deleted_at IS NULL").bind(id).first();
    if (Number(used?.n) > 0) {
      throw new HttpError(409, "has_shifts", "У менеджера есть смены в расписании — поставьте статус «Не работает» вместо удаления");
    }
    const at = nowIso();
    await env.DB.prepare("UPDATE sched_managers SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(at, at, id).run();
    await env.DB.prepare("DELETE FROM sched_photos WHERE manager_id = ?").bind(id).run();
    await logAction(env, { login, action: "manager_delete", manager_id: id, before: { name: before.name }, text: before.name });
    return ok();
  }

  // ---------- расписание за период (для «Сегодня», «По менеджеру» и других модулей) ----------
  if (method === "GET" && path === "/schedule/shifts") {
    const q = new URL(request.url).searchParams;
    const [from, to] = wrapInput(HttpError, () => normalizeRangeDays(q.get("from") || new Date().toISOString().slice(0, 10), q.get("to")));
    return { ok: true, rights, login, ...(await readEntries(env, { from, to, includeDraft: q.get("include_draft") === "1", login, lead: rights.lead })) };
  }

  // ---------- история ----------
  if (method === "GET" && path === "/schedule/log") {
    needLead();
    const q = new URL(request.url).searchParams;
    const where = [];
    const args = [];
    if (q.get("week")) {
      where.push("week_start = ?");
      args.push(mondayOf(wrapInput(HttpError, () => isoDay(q.get("week")))));
    }
    if (q.get("manager_id")) {
      where.push("manager_id = ?");
      args.push(Number(q.get("manager_id")) || 0);
    }
    if (q.get("action")) {
      where.push("action LIKE ?");
      args.push(`${String(q.get("action")).replace(/[^a-z_]/g, "")}%`);
    }
    if (q.get("before_id")) {
      where.push("id < ?");
      args.push(Number(q.get("before_id")) || 0);
    }
    const limit = Math.min(500, Math.max(1, Number(q.get("limit")) || 200));
    const r = await env.DB.prepare(`SELECT * FROM sched_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`)
      .bind(...args, limit + 1)
      .all();
    const items = r.results || [];
    return { ok: true, items: items.slice(0, limit), more: items.length > limit };
  }

  // ---------- смены ----------
  const shiftCtx = async () => ({ managers: await allManagers(env), settings: await readSettings(env) });
  const getShift = async (id) => {
    const row = await env.DB.prepare("SELECT * FROM sched_shifts WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!row) throw new HttpError(404, "not_found", "Смена не найдена — обновите страницу");
    return row;
  };
  const duplicate = async ({ date, branch_id, manager_id }, exceptId = 0) =>
    env.DB.prepare(
      "SELECT id FROM sched_shifts WHERE deleted_at IS NULL AND date = ? AND branch_id = ? AND manager_id = ? AND id != ?",
    )
      .bind(date, branch_id, manager_id, exceptId)
      .first();

  if (method === "POST" && path === "/schedule/shifts") {
    needLead();
    const body = await readJson(request);
    const c = await shiftCtx();
    const e = wrapInput(HttpError, () => normalizeShift(body, { branchIds: c.settings.branches.map((b) => b.id) }));
    const mgr = c.managers.find((x) => Number(x.id) === e.manager_id);
    if (!mgr) throw new HttpError(400, "bad_manager", "Карточка менеджера не найдена");
    if (await duplicate(e)) throw new HttpError(409, "duplicate", `${mgr.name} уже стоит в этой ячейке`);
    const weekStart = mondayOf(e.date);
    const w = await ensureWeek(env, weekStart);
    const at = nowIso();
    const res = await env.DB.prepare(
      `INSERT INTO sched_shifts (week_start, date, branch_id, manager_id, start_time, end_time, note, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(weekStart, e.date, e.branch_id, e.manager_id, e.start_time ?? null, e.end_time ?? null, e.note ?? null, login, at, at)
      .run();
    const id = res.meta?.last_row_id;
    await logAction(env, {
      login,
      action: "shift_add",
      week_start: weekStart,
      shift_id: id,
      manager_id: e.manager_id,
      after_approval: w.status === "approved",
      after: e,
      text: describeShift(e, c),
    });
    return ok({ id });
  }

  if (method === "PATCH" && (m = path.match(/^\/schedule\/shifts\/(\d+)$/))) {
    needLead();
    const id = Number(m[1]);
    const before = await getShift(id);
    const body = await readJson(request);
    const c = await shiftCtx();
    const patch = wrapInput(HttpError, () => normalizeShift(body, { branchIds: c.settings.branches.map((b) => b.id), partial: true }));
    const next = { ...before, ...patch };
    const moved = next.date !== before.date || next.branch_id !== before.branch_id;
    if (moved && (await duplicate(next, id))) {
      const mgr = c.managers.find((x) => Number(x.id) === Number(before.manager_id));
      throw new HttpError(409, "duplicate", `${mgr?.name || "Менеджер"} уже стоит в этой ячейке`);
    }
    const diff = changedFields(before, patch);
    const keys = Object.keys(diff);
    if (!keys.length) return ok();
    const weekStart = mondayOf(next.date);
    const wBefore = await weekRow(env, before.week_start);
    const wAfter = await ensureWeek(env, weekStart);
    await env.DB.prepare(`UPDATE sched_shifts SET ${keys.map((k) => `${k} = ?`).join(", ")}, week_start = ?, updated_at = ? WHERE id = ?`)
      .bind(...keys.map((k) => patch[k]), weekStart, nowIso(), id)
      .run();
    const pick = (row) => ({ date: row.date, branch_id: row.branch_id, start_time: row.start_time, end_time: row.end_time });
    await logAction(env, {
      login,
      action: moved ? "shift_move" : "shift_time",
      week_start: weekStart,
      shift_id: id,
      manager_id: before.manager_id,
      after_approval: wBefore.status === "approved" || wAfter.status === "approved",
      before: pick(before),
      after: pick(next),
      text: `${describeShift(before, c)} → ${describeShift(next, c)}`,
    });
    return ok();
  }

  if (method === "POST" && (m = path.match(/^\/schedule\/shifts\/(\d+)\/delete$/))) {
    needLead();
    const id = Number(m[1]);
    const before = await getShift(id);
    const c = await shiftCtx();
    const w = await weekRow(env, before.week_start);
    const at = nowIso();
    await env.DB.prepare("UPDATE sched_shifts SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(at, at, id).run();
    await logAction(env, {
      login,
      action: "shift_remove",
      week_start: before.week_start,
      shift_id: id,
      manager_id: before.manager_id,
      after_approval: w.status === "approved",
      before: { date: before.date, branch_id: before.branch_id, start_time: before.start_time, end_time: before.end_time },
      text: describeShift(before, c),
    });
    return ok();
  }

  // ---------- недели: копирование и статус ----------
  if (method === "POST" && (m = path.match(/^\/schedule\/weeks\/(\d{4}-\d{2}-\d{2})\/(copy|approve|draft)$/))) {
    needLead();
    const weekStart = mondayOf(wrapInput(HttpError, () => isoDay(m[1])));
    const action = m[2];
    const w = await ensureWeek(env, weekStart);
    const at = nowIso();

    if (action === "approve" || action === "draft") {
      const status = action === "approve" ? "approved" : "draft";
      if (w.status === status) return ok();
      await env.DB.prepare("UPDATE sched_weeks SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE week_start = ?")
        .bind(status, status === "approved" ? login : null, status === "approved" ? at : null, at, weekStart)
        .run();
      await logAction(env, {
        login,
        action: status === "approved" ? "week_approve" : "week_draft",
        week_start: weekStart,
        after_approval: w.status === "approved",
        before: { status: w.status },
        after: { status },
        text: status === "approved" ? "Неделя утверждена" : "Неделя возвращена в черновик",
      });
      return ok();
    }

    // copy: смены прошлой недели → эта неделя (тот же день недели), карточки «Не работает» пропускаем
    const body = await readJson(request).catch(() => ({}));
    const mode = body?.mode === "replace" || body?.mode === "add" ? body.mode : null;
    const prevStart = addDays(weekStart, -7);
    const prevDates = weekDates(prevStart);
    const thisDates = weekDates(weekStart);
    const src =
      (
        await env.DB.prepare("SELECT * FROM sched_shifts WHERE deleted_at IS NULL AND date >= ? AND date <= ? ORDER BY date, branch_id, id")
          .bind(prevDates[0], prevDates[6])
          .all()
      ).results || [];
    if (!src.length) throw new HttpError(409, "prev_empty", "В прошлой неделе нет смен — копировать нечего");
    const cur =
      (
        await env.DB.prepare("SELECT * FROM sched_shifts WHERE deleted_at IS NULL AND date >= ? AND date <= ?")
          .bind(thisDates[0], thisDates[6])
          .all()
      ).results || [];
    if (cur.length && !mode) {
      throw new HttpError(409, "not_empty", `В этой неделе уже ${cur.length} смен — заменить их или добавить к ним?`);
    }
    const c = await shiftCtx();
    const branchIds = new Set([...c.settings.branches.map((b) => b.id), "remote"]);
    const active = new Map(c.managers.filter((x) => x.status !== "inactive").map((x) => [Number(x.id), x]));
    let removed = 0;
    if (cur.length && mode === "replace") {
      await env.DB.prepare("UPDATE sched_shifts SET deleted_at = ?, updated_at = ? WHERE deleted_at IS NULL AND date >= ? AND date <= ?")
        .bind(at, at, thisDates[0], thisDates[6])
        .run();
      removed = cur.length;
    }
    const keep = mode === "replace" ? [] : cur;
    const has = new Set(keep.map((x) => `${x.date}|${x.branch_id}|${x.manager_id}`));
    let added = 0;
    let skipped = 0;
    for (const sh of src) {
      const date = thisDates[prevDates.indexOf(sh.date)];
      const key = `${date}|${sh.branch_id}|${sh.manager_id}`;
      if (!active.has(Number(sh.manager_id)) || !branchIds.has(sh.branch_id) || has.has(key)) {
        skipped++;
        continue;
      }
      has.add(key);
      await env.DB.prepare(
        `INSERT INTO sched_shifts (week_start, date, branch_id, manager_id, start_time, end_time, note, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(weekStart, date, sh.branch_id, sh.manager_id, sh.start_time, sh.end_time, sh.note, login, at, at)
        .run();
      added++;
    }
    const [py, pm, pd] = prevStart.split("-");
    await logAction(env, {
      login,
      action: "week_copy",
      week_start: weekStart,
      after_approval: w.status === "approved",
      before: removed ? { shifts: cur.map((x) => describeShift(x, c)) } : null,
      after: { from: prevStart, mode: mode || "empty", added, removed, skipped },
      text: `Скопирована неделя с ${pd}.${pm}.${py}: добавлено ${added}${removed ? `, заменено ${removed}` : ""}${skipped ? `, пропущено ${skipped}` : ""}`,
    });
    return ok({ copied: { added, removed, skipped } });
  }

  // ---------- настройки: филиалы и часы ----------
  if (method === "PUT" && path === "/schedule/settings") {
    needLead();
    const body = await readJson(request);
    const before = await readSettings(env);
    const next = wrapInput(HttpError, () => normalizeSettings(body));
    // филиал, в котором есть смены, убрать нельзя — иначе смены пропадут из сетки
    for (const b of before.branches) {
      if (next.branches.some((x) => x.id === b.id)) continue;
      const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM sched_shifts WHERE branch_id = ? AND deleted_at IS NULL").bind(b.id).first();
      if (Number(used?.n) > 0) throw new HttpError(409, "branch_used", `В филиале «${b.name}» есть смены — его нельзя убрать`);
    }
    await env.DB.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES ('schedule_settings', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(JSON.stringify(next), nowIso())
      .run();
    await logAction(env, { login, action: "settings", before, after: next, text: "Филиалы и часы работы" });
    return ok();
  }

  throw new HttpError(404, "not_found");
}
