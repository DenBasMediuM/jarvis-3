/**
 * Монитор СЦ (только доступ processes.monitor — по умолчанию у admin).
 * Шаг 3 — привязка карточек менеджеров к следам: имя автора в Gincore и автор Telegram.
 *   GET  /monitor/links            — карточки с привязкой, авторы Telegram (бот), авторы Gincore (из Jarvis)
 *   PUT  /monitor/links/:id        — {gincore_name, tg_user_id}; занято другим → 409
 *   PUT  /admin/monitor/gincore-authors — Jarvis (ADMIN_KEY): авторы лент Gincore {authors: [{name, events, last_day}]}
 *   GET  /admin/monitor/links      — Jarvis (ADMIN_KEY): привязки для сборки событий
 * Шаг 4 — события.
 *   PUT  /admin/monitor/events     — Jarvis (ADMIN_KEY): {events: [...]} из лент Gincore и «Сбора отзывов»
 *   GET  /monitor/day?date=        — день по менеджерам: смены, события (Gincore, Telegram, витрина), сводка;
 *                                    за сегодня в фоне подтягивает звонки Binotel и «Сбора отзывов» (monitor_live.js)
 */
import { readEntries } from "./schedule.js";
import { liveDue, readLive, refreshLive } from "./monitor_live.js";
import { logActivity } from "./activity.js";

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

export const EVENT_KINDS = new Set(["accepted", "issued", "status", "master", "comment", "comment_private", "sms", "review_call", "call_in", "call_out", "call_missed"]);
const SOURCES = new Set(["gincore", "jarvis", "binotel"]);
const BRANCH_RE = /^[a-z0-9_-]{1,30}$/;
const intOrNull = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.floor(Number(v))));
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const str = (v, n) => (v == null ? null : String(v).slice(0, n) || null);

export function normalizeEvent(e) {
  const key = str(e?.key, 60);
  const source = SOURCES.has(e?.source) ? e.source : null;
  if (!key || !source || !DAY_RE.test(String(e?.day || "")) || !ISO_RE.test(String(e?.at || "")) || !EVENT_KINDS.has(e?.kind)) return null;
  const actor = cleanName(e?.actor);
  if (!actor) return null;
  const out = { key, source, day: e.day, at: e.at, actor, kind: e.kind, order_id: str(e.order_id, 20), detail: str(e.detail, 120), text: str(e.text, 300) };
  out.duration_sec = intOrNull(e?.duration_sec);
  out.wait_sec = intOrNull(e?.wait_sec);
  out.phone = str(e?.phone, 20);
  out.branch_id = BRANCH_RE.test(String(e?.branch_id || "")) ? e.branch_id : null;
  return out;
}

/** Смещение Киева от UTC (мин) в момент ts. */
export function kyivOffsetMin(ts) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(ts))
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return Math.round((local - Math.floor(ts / 60000) * 60000) / 60000);
}

/** Местная дата (Киев) для UTC ISO. */
export function kyivDay(iso) {
  const ts = Date.parse(iso);
  return new Date(ts + kyivOffsetMin(ts) * 60000).toISOString().slice(0, 10);
}

/** Записать события (INSERT OR IGNORE по key) → сколько новых. */
async function insertEvents(env, list) {
  const at = now();
  const insert = env.DB.prepare(
    `INSERT OR IGNORE INTO monitor_events (key, source, day, at, actor, kind, order_id, detail, text, synced_at, duration_sec, wait_sec, phone, branch_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rows = [];
  let bad = 0;
  for (const raw of list) {
    const e = normalizeEvent(raw);
    if (e) rows.push(insert.bind(e.key, e.source, e.day, e.at, e.actor, e.kind, e.order_id, e.detail, e.text, at, e.duration_sec, e.wait_sec, e.phone, e.branch_id));
    else bad++;
  }
  let saved = 0;
  // Пачками через batch: по одному запросу 500 строк не укладываются в таймаут Jarvis.
  for (let k = 0; k < rows.length; k += 100) {
    const res = await env.DB.batch(rows.slice(k, k + 100));
    for (const r of res) if (r.meta?.changes) saved++;
  }
  return { saved, bad };
}

/** Границы местного дня (Киев) в UTC ISO: [from, to). */
export function kyivDayRange(day) {
  const [y, m, d] = day.split("-").map(Number);
  const startGuess = Date.UTC(y, m - 1, d);
  const endGuess = Date.UTC(y, m - 1, d + 1);
  const from = startGuess - kyivOffsetMin(startGuess) * 60000;
  const to = endGuess - kyivOffsetMin(endGuess) * 60000;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

const hmMin = (s) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
/** Минуты от начала местного дня (Киев) для UTC ISO. */
function localMin(iso) {
  const ts = Date.parse(iso);
  const d = new Date(ts + kyivOffsetMin(ts) * 60000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export const LOG_TABLES = [
  { table: "outsource_log", area: "Аутсорс мастера" },
  { table: "clients_log", area: "Постоянные клиенты" },
  { table: "diag_log", area: "Платная диагностика" },
  { table: "tech_log", area: "Техотдел" },
  { table: "sched_log", area: "Расписание" },
];

async function readDay(env, day) {
  const { from, to } = kyivDayRange(day);
  const managers = (await readLinks(env)).filter((m) => m.status !== "inactive");
  const logins = await env.DB.prepare("SELECT id, login FROM sched_managers WHERE deleted_at IS NULL").all();
  const loginOf = new Map((logins.results || []).map((r) => [r.id, r.login ? String(r.login).toLowerCase() : null]));
  const byGincore = new Map();
  const byTg = new Map();
  const byLogin = new Map();
  for (const m of managers) {
    m.login = loginOf.get(m.id) || null;
    m.events = [];
    if (m.gincore_name) byGincore.set(m.gincore_name, m);
    if (m.tg_user_id != null) byTg.set(Number(m.tg_user_id), m);
    if (m.login) byLogin.set(m.login, m);
  }
  const { entries } = await readEntries(env, { from: day, to: day, includeDraft: true, lead: true });
  const shiftsOf = new Map();
  for (const e of entries) {
    if (e.default || e.manager_id == null) continue;
    if (!shiftsOf.has(e.manager_id)) shiftsOf.set(e.manager_id, []);
    shiftsOf.get(e.manager_id).push({ branch_id: e.branch_id, branch_name: e.branch_name, start: e.start, end: e.end, week_status: e.week_status });
  }

  const unlinked = new Map();
  const ev = await env.DB.prepare("SELECT * FROM monitor_events WHERE day = ? ORDER BY at").bind(day).all();
  const calls = { incoming: 0, answered_by_line: {}, missed: [], unassigned: {} };
  const binotel = [];
  for (const r of ev.results || []) {
    if (r.source === "binotel") {
      binotel.push(r);
      continue;
    }
    const m = r.source === "gincore" ? byGincore.get(r.actor) : byLogin.get(String(r.actor).toLowerCase());
    if (!m) {
      if (r.source === "gincore") unlinked.set(r.actor, (unlinked.get(r.actor) || 0) + 1);
      continue;
    }
    m.events.push({ at: r.at, source: r.source, kind: r.kind, order_id: r.order_id, detail: r.detail, text: r.text });
  }

  // Звонки: отвеченный входящий / исходящий — менеджеру в смене на филиале линии; пропущенные — общим списком.
  const byBranch = new Map();
  for (const m of managers) {
    for (const sh of shiftsOf.get(m.id) || []) {
      if (!byBranch.has(sh.branch_id)) byBranch.set(sh.branch_id, []);
      byBranch.get(sh.branch_id).push({ m, start: hmMin(sh.start), end: hmMin(sh.end) });
    }
  }
  const later = (r) => binotel.find((x) => x.phone && x.phone === r.phone && x.at > r.at && (x.kind === "call_out" || x.kind === "call_in"));
  for (const r of binotel) {
    const call = { at: r.at, source: "binotel", kind: r.kind, detail: r.detail, line: r.actor, duration_sec: r.duration_sec, wait_sec: r.wait_sec, phone: r.phone, text: r.text };
    if (r.kind !== "call_out") calls.incoming++;
    if (r.kind === "call_in") calls.answered_by_line[r.actor] = (calls.answered_by_line[r.actor] || 0) + 1;
    if (r.kind === "call_missed") {
      const back = later(r);
      calls.missed.push({ ...call, callback_at: back?.at || null, callback_line: back?.actor || null, callback_kind: back?.kind || null });
      continue;
    }
    if (!r.branch_id) continue; // линия не отслеживается (903 Сахарова, 912)
    const list = byBranch.get(r.branch_id) || [];
    const t = localMin(r.at);
    const hit = list.length === 1 ? list[0] : list.find((x) => x.start != null && x.end != null && t >= x.start && t < x.end) || null;
    if (hit) hit.m.events.push(call);
    else calls.unassigned[r.branch_id] = (calls.unassigned[r.branch_id] || 0) + 1;
  }

  const tg = await env.DB.prepare(
    `SELECT m.at, m.user_id, m.kind, m.length, m.is_reply, m.is_forward, c.title AS chat, substr(t.text, 1, 200) AS text
       FROM tg_messages m JOIN tg_chats c ON c.chat_id = m.chat_id
       LEFT JOIN tg_texts t ON t.chat_id = m.chat_id AND t.message_id = m.message_id
      WHERE m.at >= ? AND m.at < ? ORDER BY m.at`,
  )
    .bind(from, to)
    .all();
  const tgUnlinked = new Map();
  for (const r of tg.results || []) {
    const m = byTg.get(Number(r.user_id));
    if (!m) {
      tgUnlinked.set(r.user_id, (tgUnlinked.get(r.user_id) || 0) + 1);
      continue;
    }
    m.events.push({ at: r.at, source: "telegram", kind: "tg_message", detail: r.kind, chat: r.chat, text: r.text, length: r.length });
  }

  // Звонки «Сбора отзывов», ещё не забранные Jarvis (снимок inbox); уже присланные Jarvis — не дублируем
  const live = await readLive(env);
  if (live.day === day) {
    for (const x of live.reviews || []) {
      const m = byLogin.get(String(x.manager).toLowerCase());
      if (!m || m.events.some((e) => e.kind === "review_call" && e.order_id === x.ticket)) continue;
      m.events.push({ at: x.at, source: "jarvis", kind: "review_call", order_id: x.ticket, detail: x.outcome, text: null });
    }
  }

  for (const { table, area } of LOG_TABLES) {
    const r = await env.DB.prepare(`SELECT at, login, action, text FROM ${table} WHERE at >= ? AND at < ? ORDER BY at`).bind(from, to).all();
    for (const x of r.results || []) {
      const m = byLogin.get(String(x.login || "").toLowerCase());
      if (m) m.events.push({ at: x.at, source: "vitrine", kind: "vitrine_action", detail: `${area}: ${x.action}`, text: str(x.text, 200) });
    }
  }

  const out = [];
  let hidden = 0;
  for (const m of managers) {
    const shifts = shiftsOf.get(m.id) || [];
    // подменные — только в дни, когда стоят в смене
    if (m.status === "substitute" && !shifts.length) {
      hidden += m.events.length;
      continue;
    }
    m.events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const byKind = {};
    for (const e of m.events) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
    out.push({
      id: m.id,
      name: m.name,
      color: m.color,
      status: m.status,
      login: m.login,
      gincore_name: m.gincore_name || null,
      linked: { gincore: !!m.gincore_name, telegram: m.tg_user_id != null, login: !!m.login },
      shifts,
      events: m.events,
      summary: { total: m.events.length, by_kind: byKind, first_at: m.events[0]?.at || null, last_at: m.events.at(-1)?.at || null },
    });
  }
  const tgNames = new Map(((await tgUsers(env)) || []).map((u) => [Number(u.user_id), u.name]));
  const synced = await env.DB.prepare("SELECT MAX(synced_at) AS at FROM monitor_events WHERE source = 'gincore'").first();
  const callsSynced = await env.DB.prepare("SELECT MAX(synced_at) AS at FROM monitor_events WHERE source = 'binotel' AND day = ?").bind(day).first();
  const liveToday = live.day === day;
  return {
    ok: true,
    date: day,
    range: { from, to },
    synced_at: synced?.at || null,
    calls_at: (liveToday && live.calls_at) || callsSynced?.at || null,
    live: liveToday ? { tried_at: live.tried_at || null, calls_error: live.calls_error || null, reviews_error: live.reviews_error || null } : null,
    managers: out,
    hidden_off_shift: hidden,
    calls,
    unlinked: {
      gincore: [...unlinked].map(([name, events]) => ({ name, events })).sort((a, b) => b.events - a.events),
      telegram: [...tgUnlinked].map(([user_id, events]) => ({ user_id, name: tgNames.get(Number(user_id)) || null, events })),
    },
  };
}

export async function handleMonitor({ request, env, ctx, path, method, requireUser, requireAdmin, loadUsers, readJson, HttpError }) {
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
  if (path === "/admin/monitor/events" && method === "PUT") {
    requireAdmin(request, env);
    const body = await readJson(request);
    const list = Array.isArray(body.events) ? body.events.slice(0, 2000) : [];
    const { saved, bad } = await insertEvents(env, list);
    return { ok: true, received: list.length, saved, bad };
  }
  if (path === "/admin/monitor/links" && method === "GET") {
    requireAdmin(request, env);
    return { ok: true, links: await readLinks(env) };
  }
  // Сводка менеджеров в Telegram (Jarvis): день по менеджерам и дневные итоги для нормы
  if (path === "/admin/monitor/day" && method === "GET") {
    requireAdmin(request, env);
    const day = new URL(request.url).searchParams.get("date") || "";
    if (!DAY_RE.test(day)) throw new HttpError(400, "bad_date", "Дата — ГГГГ-ММ-ДД");
    return readDay(env, day);
  }
  if (path === "/admin/monitor/daily" && method === "GET") {
    requireAdmin(request, env);
    const q = new URL(request.url).searchParams;
    const from = q.get("from") || "";
    const to = q.get("to") || "";
    if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to || Date.parse(to) - Date.parse(from) > 62 * 86400_000) {
      throw new HttpError(400, "bad_range", "from/to — ГГГГ-ММ-ДД, не больше 62 дней");
    }
    const r = await env.DB.prepare(
      `SELECT source, actor, day, kind, COUNT(*) AS n, COALESCE(SUM(duration_sec), 0) AS duration_sec
         FROM monitor_events WHERE day >= ? AND day <= ? AND source IN ('gincore', 'binotel')
        GROUP BY source, actor, day, kind ORDER BY day`,
    )
      .bind(from, to)
      .all();
    return { ok: true, from, to, rows: r.results || [] };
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

  if (method === "GET" && path === "/monitor/day") {
    const today = kyivDay(new Date().toISOString());
    const day = new URL(request.url).searchParams.get("date") || today;
    if (!DAY_RE.test(day)) throw new HttpError(400, "bad_date", "Дата — ГГГГ-ММ-ДД");
    const data = await readDay(env, day);
    // сегодня: звонки подтягиваются в фоне (не чаще раза в 5 минут), страница покажет их при следующем обновлении
    const liveOn = (env.BINOTEL_API_KEY && env.BINOTEL_API_SECRET) || (env.REVIEWS_INBOX && env.REVIEWS_INBOX_READ_KEY);
    if (day === today && liveOn && ctx?.waitUntil && liveDue(await readLive(env), day, Date.now())) {
      const { from, to } = kyivDayRange(day);
      ctx.waitUntil(
        refreshLive(env, { day, from, to, dayOf: kyivDay, saveEvents: async (ev) => (await insertEvents(env, ev)).saved }).catch((e) => console.error("monitor live", e)),
      );
      data.refreshing = true;
    }
    return data;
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
    await logActivity(env, { login, kind: "change", area: "Монитор СЦ", action: "изменил привязку", detail: mgr.name });
    return { ok: true, managers: await readLinks(env) };
  }
  throw new HttpError(404, "not_found");
}
