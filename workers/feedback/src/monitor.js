/**
 * Монитор СЦ (только доступ processes.monitor — по умолчанию у admin).
 * Шаг 3 — привязка карточек менеджеров к следам: имя автора в Gincore и автор Telegram.
 *   GET  /monitor/links            — карточки с привязкой, авторы Telegram (бот), авторы Gincore (из Jarvis)
 *   PUT  /monitor/links/:id        — {gincore_name, tg_user_id}; занято другим → 409
 *   PUT  /admin/monitor/gincore-authors — Jarvis (ADMIN_KEY): авторы лент Gincore {authors: [{name, events, last_day}]}
 *   GET  /admin/monitor/links      — Jarvis (ADMIN_KEY): привязки для сборки событий
 */
export const MONITOR_ACCESS = "processes.monitor";
const AUTHORS_KEY = "monitor_gincore_authors";
const now = () => new Date().toISOString();

export function monitorAllowed(access) {
  return Array.isArray(access) && access.includes(MONITOR_ACCESS);
}

const cleanName = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120);

export function normalizeAuthors(list) {
  const out = new Map();
  for (const a of Array.isArray(list) ? list : []) {
    const name = cleanName(a?.name);
    if (!name) continue;
    out.set(name, {
      name,
      events: Math.max(0, Math.floor(Number(a?.events) || 0)),
      last_day: /^\d{4}-\d{2}-\d{2}$/.test(String(a?.last_day || "")) ? a.last_day : null,
    });
  }
  return [...out.values()].sort((x, y) => y.events - x.events).slice(0, 500);
}

async function readAuthors(env) {
  const row = await env.DB.prepare("SELECT value, updated_at FROM meta WHERE key = ?").bind(AUTHORS_KEY).first();
  if (!row) return { authors: [], updated_at: null };
  try {
    return { authors: JSON.parse(row.value) || [], updated_at: row.updated_at };
  } catch {
    return { authors: [], updated_at: row.updated_at };
  }
}

async function readLinks(env) {
  const r = await env.DB.prepare(
    `SELECT m.id, m.name, m.color, m.status, l.gincore_name, l.tg_user_id, l.updated_by, l.updated_at
       FROM sched_managers m LEFT JOIN monitor_links l ON l.manager_id = m.id
      WHERE m.deleted_at IS NULL ORDER BY m.sort, m.id`,
  ).all();
  return r.results || [];
}

async function tgUsers(env) {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const r = await env.DB.prepare(
    `SELECT u.user_id, u.name, u.username, u.is_bot, u.last_at,
            (SELECT COUNT(*) FROM tg_messages x WHERE x.user_id = u.user_id AND x.at >= ?) AS messages_30d
       FROM tg_users u ORDER BY messages_30d DESC, u.last_at DESC`,
  )
    .bind(since)
    .all();
  return (r.results || []).filter((u) => !u.is_bot);
}

export async function handleMonitor({ request, env, path, method, requireUser, requireAdmin, loadUsers, readJson, HttpError }) {
  let m;
  if (path === "/admin/monitor/gincore-authors" && method === "PUT") {
    requireAdmin(request, env);
    const body = await readJson(request);
    const authors = normalizeAuthors(body.authors);
    await env.DB.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(AUTHORS_KEY, JSON.stringify(authors), now())
      .run();
    return { ok: true, authors: authors.length };
  }
  if (path === "/admin/monitor/links" && method === "GET") {
    requireAdmin(request, env);
    return { ok: true, links: await readLinks(env) };
  }
  if (!path.startsWith("/monitor/")) return undefined;

  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find((u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase());
  if (!monitorAllowed(record?.access)) throw new HttpError(403, "forbidden", "Нет доступа к монитору СЦ");
  const login = String(record?.login || tokenUser.login);

  if (method === "GET" && path === "/monitor/links") {
    const { authors, updated_at } = await readAuthors(env);
    return { ok: true, managers: await readLinks(env), tg_users: await tgUsers(env), gincore_authors: authors, gincore_authors_at: updated_at };
  }

  if (method === "PUT" && (m = path.match(/^\/monitor\/links\/(\d+)$/))) {
    const id = Number(m[1]);
    const mgr = await env.DB.prepare("SELECT id, name FROM sched_managers WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!mgr) throw new HttpError(404, "not_found", "Карточка не найдена");
    const body = await readJson(request);
    const gincore = cleanName(body.gincore_name) || null;
    let tg = body.tg_user_id === null || body.tg_user_id === "" || body.tg_user_id === undefined ? null : Number(body.tg_user_id);
    if (tg !== null) {
      if (!Number.isSafeInteger(tg)) throw new HttpError(400, "bad_tg_user", "Неверный автор Telegram");
      const u = await env.DB.prepare("SELECT user_id FROM tg_users WHERE user_id = ?").bind(tg).first();
      if (!u) throw new HttpError(400, "bad_tg_user", "Такого автора бот ещё не видел");
    }
    const clash = await env.DB.prepare(
      `SELECT l.manager_id, s.name, l.gincore_name, l.tg_user_id FROM monitor_links l JOIN sched_managers s ON s.id = l.manager_id
        WHERE l.manager_id <> ? AND ((? IS NOT NULL AND l.gincore_name = ?) OR (? IS NOT NULL AND l.tg_user_id = ?))`,
    )
      .bind(id, gincore, gincore, tg, tg)
      .first();
    if (clash) {
      const what = gincore && clash.gincore_name === gincore ? `Имя «${gincore}» в Gincore` : "Этот автор Telegram";
      throw new HttpError(409, "link_taken", `${what} уже привязан к карточке «${clash.name}»`);
    }
    if (!gincore && tg === null) {
      await env.DB.prepare("DELETE FROM monitor_links WHERE manager_id = ?").bind(id).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO monitor_links (manager_id, gincore_name, tg_user_id, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(manager_id) DO UPDATE SET gincore_name = excluded.gincore_name, tg_user_id = excluded.tg_user_id,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
        .bind(id, gincore, tg, login, now())
        .run();
    }
    return { ok: true, managers: await readLinks(env) };
  }
  throw new HttpError(404, "not_found");
}
