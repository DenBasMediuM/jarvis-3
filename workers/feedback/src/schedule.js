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

async function readState(env, { login, lead, users }) {
  const managers = await allManagers(env);
  const visible = visibleManagers(managers, { login, lead });
  const log = lead
    ? (await env.DB.prepare("SELECT * FROM sched_log ORDER BY id DESC LIMIT ?").bind(LOG_LIMIT).all()).results || []
    : [];
  return {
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
  const { request, env, path, method, requireUser, loadUsers, readJson, HttpError } = ctx;
  if (!path.startsWith("/schedule/")) return undefined;

  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find(
    (u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase(),
  );
  const rights = scheduleRights(record?.access);
  if (!rights.view) throw new HttpError(403, "forbidden", "Нет доступа к разделу «Расписание менеджеров»");
  const login = String(record?.login || tokenUser.login);
  const ok = async (extra = {}) => ({ ok: true, rights, login, ...extra, ...(await readState(env, { login, lead: rights.lead, users })) });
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

  throw new HttpError(404, "not_found");
}
