/**
 * Распределение задач (только доступ processes.tasks): кто что делает и насколько операционка идёт через витрину.
 *   GET    /tasks       — {users: [{login, access, name, color, gincore_name, card}], tasks, usage, tracking_since}
 *                         users — все пользователи витрины (users.json) с именами из карточек «Расписания»;
 *                         usage — когда человек последний раз открывал или менял раздел (монитор Jarvis, 14 дней)
 *   POST   /tasks       — {title, note, module, need, freq, logins} → новая задача
 *   PUT    /tasks/:id   — то же, изменить
 *   DELETE /tasks/:id   — удалить
 *   GET    /tasks/activity?days=14|28 — для календаря «Кто что делал по задачам»: по дням (Киев) открытия разделов
 *                         {login, area, day, n, first, last} и изменения {login, area, day, at, action, detail}
 * Статус задачи витрина считает сама: раздел есть / право у исполнителей / пользуется.
 */
import { actionLabel, logActivity } from "./activity.js";
import { LOG_TABLES, kyivDay, kyivDayRange } from "./monitor.js";

export const TASKS_ACCESS = "processes.tasks";
export const FREQS = new Set(["day", "week", "month", "event"]);
const ID_RE = /^[a-z0-9_.]{1,40}$/;
const USAGE_DAYS = 14;
const clean = (v, n) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  return s || null;
};

export function tasksAllowed(access) {
  return Array.isArray(access) && access.includes(TASKS_ACCESS);
}

/** Проверить задачу от витрины: название обязательно, раздел и право — id, исполнители — пользователи витрины. */
export function normalizeTask(raw, logins, HttpError) {
  const title = clean(raw?.title, 120);
  if (!title) throw new HttpError(400, "bad_task", "Напишите название задачи");
  const module = raw?.module ? String(raw.module) : null;
  if (module && !ID_RE.test(module)) throw new HttpError(400, "bad_task", "Неверный раздел");
  const need = module && raw?.need ? String(raw.need) : module;
  if (need && !ID_RE.test(need)) throw new HttpError(400, "bad_task", "Неверное право");
  const known = new Set(logins);
  const users = [...new Set((Array.isArray(raw?.logins) ? raw.logins : []).map((x) => String(x).toLowerCase()))];
  const bad = users.filter((x) => !known.has(x));
  if (bad.length) throw new HttpError(400, "bad_task", `Нет такого пользователя витрины: ${bad.join(", ")}`);
  return {
    title,
    note: raw?.note ? String(raw.note).trim().slice(0, 500) || null : null,
    module,
    need,
    freq: FREQS.has(raw?.freq) ? raw.freq : "event",
    sort: Number.isFinite(Number(raw?.sort)) ? Math.max(0, Math.floor(Number(raw.sort))) : 100,
    logins: users.slice(0, 20),
  };
}

async function readTasks(env) {
  const t = await env.DB.prepare("SELECT id, title, note, module, need, freq, sort, updated_by, updated_at FROM ops_tasks WHERE deleted_at IS NULL ORDER BY sort, id").all();
  const u = await env.DB.prepare("SELECT task_id, login FROM ops_task_users ORDER BY login").all();
  const by = new Map();
  for (const r of u.results || []) {
    if (!by.has(r.task_id)) by.set(r.task_id, []);
    by.get(r.task_id).push(r.login);
  }
  return (t.results || []).map((x) => ({ ...x, logins: by.get(x.id) || [] }));
}

/** Последнее открытие или изменение раздела каждым человеком за 14 дней: {login: {раздел: at}}. */
async function readUsage(env) {
  const since = new Date(Date.now() - USAGE_DAYS * 86400_000).toISOString();
  const usage = {};
  const put = (login, area, at) => {
    const k = String(login || "").toLowerCase();
    if (!k || !area) return;
    usage[k] ||= {};
    if (!usage[k][area] || usage[k][area] < at) usage[k][area] = at;
  };
  const own = await env.DB.prepare("SELECT login, area, MAX(at) AS at FROM jv_activity WHERE at >= ? AND kind IN ('view', 'change') GROUP BY login, area").bind(since).all();
  for (const r of own.results || []) put(r.login, r.area, r.at);
  for (const { table, area } of LOG_TABLES) {
    const r = await env.DB.prepare(`SELECT login, MAX(at) AS at FROM ${table} WHERE at >= ? GROUP BY login`).bind(since).all();
    for (const x of r.results || []) put(x.login, area, x.at);
  }
  const first = await env.DB.prepare("SELECT MIN(at) AS at FROM jv_activity").first();
  return { usage, tracking_since: first?.at || null };
}

async function readPeople(env, users) {
  const cards = await env.DB.prepare(
    `SELECT m.name, m.color, m.status, m.login, m.sort, l.gincore_name
       FROM sched_managers m LEFT JOIN monitor_links l ON l.manager_id = m.id
      WHERE m.deleted_at IS NULL AND m.login IS NOT NULL`,
  ).all();
  const byLogin = new Map((cards.results || []).map((c) => [String(c.login).toLowerCase(), c]));
  return (users?.users || [])
    .filter((u) => u.login)
    .map((u) => {
      const c = byLogin.get(String(u.login).toLowerCase());
      return {
        login: String(u.login).toLowerCase(),
        access: Array.isArray(u.access) ? u.access : [],
        name: c?.name || null,
        color: c?.color || null,
        status: c?.status || null,
        gincore_name: c?.gincore_name || null,
        card: !!c,
        sort: c ? Number(c.sort) || 100 : 10_000,
      };
    })
    .sort((a, b) => a.sort - b.sort || a.login.localeCompare(b.login));
}

async function saveUsers(env, id, logins) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ops_task_users WHERE task_id = ?").bind(id),
    ...logins.map((l) => env.DB.prepare("INSERT INTO ops_task_users (task_id, login) VALUES (?, ?)").bind(id, l)),
  ]);
}

/** Действия всех за последние N дней по дням Киева: открытия разделов (сводно) и изменения (поштучно). */
export async function readActivityDays(env, days) {
  const today = kyivDay(new Date().toISOString());
  const keys = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - i);
    keys.push(d.toISOString().slice(0, 10));
  }
  const { from } = kyivDayRange(keys[0]);
  const views = new Map();
  const changes = [];
  const lc = (x) => String(x || "").toLowerCase();
  const own = await env.DB.prepare("SELECT login, kind, area, action, detail, at FROM jv_activity WHERE at >= ? AND kind IN ('view', 'change') ORDER BY at LIMIT 50000")
    .bind(from)
    .all();
  for (const r of own.results || []) {
    if (!r.login || !r.area) continue;
    const day = kyivDay(r.at);
    if (r.kind === "change") {
      changes.push({ login: lc(r.login), area: r.area, day, at: r.at, action: r.action || null, detail: r.detail || null });
      continue;
    }
    const k = `${lc(r.login)}|${r.area}|${day}`;
    const v = views.get(k) || { login: lc(r.login), area: r.area, day, n: 0, first: r.at, last: r.at };
    v.n += 1;
    if (r.at < v.first) v.first = r.at;
    if (r.at > v.last) v.last = r.at;
    views.set(k, v);
  }
  for (const { table, area } of LOG_TABLES) {
    const r = await env.DB.prepare(`SELECT at, login, action, text FROM ${table} WHERE at >= ? ORDER BY at LIMIT 20000`).bind(from).all();
    for (const x of r.results || []) {
      if (!x.login) continue;
      changes.push({ login: lc(x.login), area, day: kyivDay(x.at), at: x.at, action: actionLabel(x.action), detail: clean(x.text, 300) });
    }
  }
  changes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const first = await env.DB.prepare("SELECT MIN(at) AS at FROM jv_activity").first();
  return { ok: true, days: keys, tracking_since: first?.at || null, tracking_day: first?.at ? kyivDay(first.at) : null, views: [...views.values()], changes };
}

export async function handleTasks({ request, env, path, method, requireUser, loadUsers, readJson, HttpError }) {
  if (path !== "/tasks" && !path.startsWith("/tasks/")) return undefined;
  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find((u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase());
  if (!tasksAllowed(record?.access)) throw new HttpError(403, "forbidden", "Нет доступа к распределению задач");
  const login = String(record.login).toLowerCase();
  const allLogins = (users?.users || []).map((u) => String(u.login || "").toLowerCase()).filter(Boolean);
  const now = new Date().toISOString();
  const list = async () => ({ ok: true, users: await readPeople(env, users), tasks: await readTasks(env), ...(await readUsage(env)), usage_days: USAGE_DAYS });

  if (path === "/tasks" && method === "GET") return list();
  if (path === "/tasks/activity" && method === "GET") {
    const days = request.url && Number(new URL(request.url).searchParams.get("days")) === 28 ? 28 : 14;
    return readActivityDays(env, days);
  }
  if (path === "/tasks" && method === "POST") {
    const t = normalizeTask(await readJson(request), allLogins, HttpError);
    const ins = await env.DB.prepare(
      "INSERT INTO ops_tasks (title, note, module, need, freq, sort, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(t.title, t.note, t.module, t.need, t.freq, t.sort, login, now, login, now)
      .run();
    await saveUsers(env, ins.meta.last_row_id, t.logins);
    await logActivity(env, { login, kind: "change", area: "Распределение задач", action: "новая задача", detail: t.title });
    return list();
  }
  const m = path.match(/^\/tasks\/(\d+)$/);
  if (!m) throw new HttpError(404, "not_found");
  const id = Number(m[1]);
  const row = await env.DB.prepare("SELECT id, title FROM ops_tasks WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!row) throw new HttpError(404, "not_found", "Задача не найдена");
  if (method === "PUT") {
    const t = normalizeTask(await readJson(request), allLogins, HttpError);
    await env.DB.prepare("UPDATE ops_tasks SET title = ?, note = ?, module = ?, need = ?, freq = ?, sort = ?, updated_by = ?, updated_at = ? WHERE id = ?")
      .bind(t.title, t.note, t.module, t.need, t.freq, t.sort, login, now, id)
      .run();
    await saveUsers(env, id, t.logins);
    await logActivity(env, { login, kind: "change", area: "Распределение задач", action: "изменил задачу", detail: t.title });
    return list();
  }
  if (method === "DELETE") {
    await env.DB.batch([
      env.DB.prepare("UPDATE ops_tasks SET deleted_at = ?, updated_by = ?, updated_at = ? WHERE id = ?").bind(now, login, now, id),
      env.DB.prepare("DELETE FROM ops_task_users WHERE task_id = ?").bind(id),
    ]);
    await logActivity(env, { login, kind: "change", area: "Распределение задач", action: "удалил задачу", detail: row.title });
    return list();
  }
  throw new HttpError(405, "method_not_allowed");
}
