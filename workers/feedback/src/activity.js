/**
 * Монитор Jarvis — действия пользователей витрины (только витрина, ничего лишнего).
 *   POST /activity             — витрина (любой вошедший): {events: [{at, kind, area, action, detail}], beat: "a" | "b" | null};
 *                                токен — в заголовке или, для sendBeacon при уходе со страницы, полем token
 *                                просмотры разделов и вкладок, справка, выход, изменения в разделах без своего облака;
 *                                beat — «вкладка на экране» (a) или «открыта в фоне» (b) раз в минуту
 *   GET  /monitor/jarvis?date= — день по пользователям витрины (только доступ processes.monitor_jarvis)
 * Облако само пишет: вход, заявки «Предложить улучшение», сохранение своей главной, привязки монитора.
 * Журналы облачных разделов (аутсорс, клиенты, диагностика, техотдел, расписание) подмешиваются как есть.
 * Хранится 90 дней: старое удаляется раз в сутки при первой записи нового дня.
 */
import { LOG_TABLES, kyivDay, kyivDayRange } from "./monitor.js";

export const ACT_ACCESS = "processes.monitor_jarvis";
export const KEEP_DAYS = 90;
const CLEANUP_KEY = "jv_cleanup_day";
const CLIENT_KINDS = new Set(["view", "change", "logout"]);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const MAX_EVENTS = 50;
const clean = (v, n) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  return s || null;
};

export function activityAllowed(access) {
  return Array.isArray(access) && access.includes(ACT_ACCESS);
}

// Коды журналов облачных разделов → по-русски (неизвестный код показывается как есть)
export const ACTION_LABELS = {
  candidate_created: "новый кандидат",
  candidate_updated: "изменил кандидата",
  candidate_taken: "взял кандидата",
  stage_changed: "сменил этап",
  trial_created: "назначил пробный заказ",
  trial_result: "итог пробного заказа",
  note: "заметка",
  client_created: "новый клиент",
  client_updated: "изменил клиента",
  conditions_saved: "сохранил условия",
  contract_created: "новый договор",
  contract_updated: "изменил договор",
  settings_saved: "сохранил настройки",
  settings: "сохранил настройки",
  template_saved: "сохранил шаблон",
  touch: "касание клиента",
  case_created: "новый случай",
  case_updated: "изменил случай",
  case_deleted: "удалил случай",
  prices_saved: "сохранил цены",
  question: "вопрос мастеру",
  answer: "ответ на вопрос",
  claim: "взял вопрос",
  unclaim: "вернул вопрос",
  entry_updated: "изменил запись",
  entry_deleted: "удалил запись",
  tiers_saved: "сохранил ступени",
  manager_add: "добавил менеджера",
  manager_edit: "изменил менеджера",
  manager_delete: "удалил менеджера",
  manager_photo: "сменил фото менеджера",
  shift_add: "поставил смену",
  shift_remove: "снял смену",
  week_copy: "скопировал неделю",
};
export const actionLabel = (code) => ACTION_LABELS[code] || (String(code).startsWith("entry_") ? "новая запись" : code);

/** Время события от витрины: годное и не дальше 15 минут в прошлое / 1 минуты в будущее, иначе — сейчас. */
function eventAt(raw, nowMs) {
  const s = String(raw || "");
  const t = ISO_RE.test(s) ? Date.parse(s) : NaN;
  return Number.isFinite(t) && t <= nowMs + 60_000 && t >= nowMs - 15 * 60_000 ? new Date(t).toISOString() : new Date(nowMs).toISOString();
}

/** Пачка событий от витрины → годные строки (лишнее отбрасывается). */
export function normalizeClientEvents(list, nowMs = Date.now()) {
  const out = [];
  for (const e of Array.isArray(list) ? list.slice(0, MAX_EVENTS) : []) {
    if (!CLIENT_KINDS.has(e?.kind)) continue;
    const area = clean(e.area, 60);
    const action = clean(e.action, 120);
    if (!area && !action) continue;
    out.push({ at: eventAt(e.at, nowMs), kind: e.kind, area, action, detail: clean(e.detail, 300) });
  }
  return out;
}

/** Записать действие от имени облака (вход, заявка, главная, привязки). Ошибка записи не ломает основное действие. */
export async function logActivity(env, { login, kind, area = null, action = null, detail = null }) {
  try {
    await env.DB.prepare("INSERT INTO jv_activity (at, login, kind, area, action, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(new Date().toISOString(), String(login || "").toLowerCase(), kind, clean(area, 60), clean(action, 120), clean(detail, 300))
      .run();
  } catch (e) {
    console.error("activity log", e);
  }
}

/** Раз в сутки — удалить записи старше 90 дней. */
async function cleanupOld(env, nowMs) {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(CLEANUP_KEY).first();
  if (row?.value === today) return;
  const edge = new Date(nowMs - KEEP_DAYS * 86400_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM jv_activity WHERE at < ?").bind(edge),
    env.DB.prepare("DELETE FROM jv_presence WHERE minute < ?").bind(edge.slice(0, 16)),
    env.DB.prepare(
      "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).bind(CLEANUP_KEY, today, new Date(nowMs).toISOString()),
  ]);
}

/** Минуты присутствия → промежутки [from, to) одного состояния; разрыв больше 2 минут — новый промежуток. */
export function presenceSpans(rows) {
  const out = [];
  for (const r of [...rows].sort((a, b) => (a.minute < b.minute ? -1 : 1))) {
    const t = Date.parse(`${r.minute}:00Z`);
    const last = out.at(-1);
    if (last && last.s === r.state && t - last.end <= 2 * 60_000) last.end = t + 60_000;
    else out.push({ s: r.state, start: t, end: t + 60_000 });
  }
  return out.map((x) => ({ s: x.s, from: new Date(x.start).toISOString(), to: new Date(x.end).toISOString() }));
}

async function readJarvisDay(env, day, users) {
  const { from, to } = kyivDayRange(day);
  const people = new Map();
  for (const u of users?.users || []) {
    const login = String(u.login || "").toLowerCase();
    if (login) people.set(login, { login: u.login, events: [], presence: [] });
  }
  const own = await env.DB.prepare("SELECT at, login, kind, area, action, detail FROM jv_activity WHERE at >= ? AND at < ? ORDER BY at")
    .bind(from, to)
    .all();
  for (const r of own.results || []) {
    const p = people.get(String(r.login).toLowerCase());
    if (p) p.events.push({ at: r.at, kind: r.kind, area: r.area, action: r.action, detail: r.detail });
  }
  for (const { table, area } of LOG_TABLES) {
    const r = await env.DB.prepare(`SELECT at, login, action, text FROM ${table} WHERE at >= ? AND at < ? ORDER BY at`).bind(from, to).all();
    for (const x of r.results || []) {
      const p = people.get(String(x.login || "").toLowerCase());
      if (p) p.events.push({ at: x.at, kind: "change", area, action: actionLabel(x.action), detail: clean(x.text, 300) });
    }
  }
  const pres = await env.DB.prepare("SELECT login, minute, state FROM jv_presence WHERE minute >= ? AND minute < ?")
    .bind(from.slice(0, 16), to.slice(0, 16))
    .all();
  const byLogin = new Map();
  for (const r of pres.results || []) {
    const k = String(r.login).toLowerCase();
    if (!byLogin.has(k)) byLogin.set(k, []);
    byLogin.get(k).push(r);
  }
  for (const [k, rows] of byLogin) {
    const p = people.get(k);
    if (p) p.presence = presenceSpans(rows);
  }
  const out = [...people.values()];
  for (const p of out) p.events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { ok: true, date: day, range: { from, to }, keep_days: KEEP_DAYS, users: out };
}

export async function handleActivity({ request, env, path, method, requireUser, loadUsers, readJson, HttpError }) {
  if (path === "/activity" && method === "POST") {
    const body = await readJson(request);
    // при уходе со страницы витрина шлёт sendBeacon (без заголовков) — токен тогда в теле
    const hasHeader = /^Bearer\s+\S/i.test(request.headers?.get?.("Authorization") || "");
    const user = await requireUser(hasHeader ? request : { headers: new Headers({ Authorization: `Bearer ${String(body.token || "")}` }) }, env);
    const nowMs = Date.now();
    const login = String(user.login).toLowerCase();
    const rows = normalizeClientEvents(body.events, nowMs);
    const stmts = rows.map((e) =>
      env.DB.prepare("INSERT INTO jv_activity (at, login, kind, area, action, detail) VALUES (?, ?, ?, ?, ?, ?)").bind(e.at, login, e.kind, e.area, e.action, e.detail),
    );
    if (body.beat === "a" || body.beat === "b") {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO jv_presence (login, minute, state) VALUES (?, ?, ?)
           ON CONFLICT(login, minute) DO UPDATE SET state = CASE WHEN excluded.state = 'a' THEN 'a' ELSE jv_presence.state END`,
        ).bind(login, new Date(nowMs).toISOString().slice(0, 16), body.beat),
      );
    }
    if (stmts.length) await env.DB.batch(stmts);
    await cleanupOld(env, nowMs);
    return { ok: true, saved: rows.length };
  }
  if (path !== "/monitor/jarvis") return undefined;
  if (method !== "GET") throw new HttpError(405, "method_not_allowed");
  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find((u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase());
  if (!activityAllowed(record?.access)) throw new HttpError(403, "forbidden", "Нет доступа к монитору Jarvis");
  const day = new URL(request.url).searchParams.get("date") || kyivDay(new Date().toISOString());
  if (!DAY_RE.test(day)) throw new HttpError(400, "bad_date", "Дата — ГГГГ-ММ-ДД");
  return readJarvisDay(env, day, users);
}
