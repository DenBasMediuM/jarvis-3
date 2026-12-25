/**
 * Монитор СЦ «почти в реальном времени»: при открытии дня (сегодня) облако само подтягивает
 * звонки Binotel и звонки «Сбора отзывов» — не чаще раза в 5 минут, в фоне (страница не ждёт).
 * Gincore по-прежнему приходит из утренней сборки Jarvis.
 *
 * Секреты: BINOTEL_API_KEY, BINOTEL_API_SECRET; REVIEWS_INBOX_READ_KEY + сервис REVIEWS_INBOX (jarvis-reviews-inbox).
 * Звонки Binotel пишутся в monitor_events с теми же ключами, что у Jarvis (bt<id>i|o) — дублей нет.
 * Звонки отзывов не сохраняются: снимок inbox лежит в meta и подмешивается к дню, пока Jarvis их не заберёт.
 */
export const LIVE_KEY = "monitor_live";
export const LIVE_EVERY_MS = 5 * 60_000;
const BINOTEL_URL = "https://api.binotel.com/api/4.0";
export const GROUP_LINE = "822";
// линия → филиал расписания (как в modules/monitor/binotel.py)
export const LINES = { 902: "karetny", 907: "segedska", 911: "segedska" };
const TOO_FREQUENT_RE = /too frequent.*?after (\d+) sec/i;

const int = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Звонок Binotel → событие монитора (повтор call_event из modules/monitor/binotel.py). */
export function binotelEvent(c, dayOf) {
  const ts = int(c?.startTime);
  if (!ts) return null;
  const callId = String(c?.generalCallID || c?.callID || "").trim();
  if (!callId) return null;
  const line = String(c?.internalNumber || "").trim();
  const disposition = String(c?.disposition || "").trim().toUpperCase();
  const outgoing = String(c?.callType) === "1";
  const answered = disposition === "ANSWER";
  const kind = outgoing ? "call_out" : answered && line && line !== GROUP_LINE ? "call_in" : "call_missed";
  const pbx = c?.pbxNumberData && typeof c.pbxNumberData === "object" ? c.pbxNumberData : {};
  const at = new Date(ts * 1000).toISOString();
  return {
    key: `bt${callId}${outgoing ? "o" : "i"}`,
    source: "binotel",
    order_id: null,
    at,
    day: dayOf(at),
    actor: line || GROUP_LINE,
    kind,
    detail: disposition || null,
    text: String(pbx.number || "").slice(0, 20) || null,
    duration_sec: int(c?.billsec),
    wait_sec: int(c?.waitsec),
    phone: String(c?.externalNumber || "").trim().slice(0, 20) || null,
    branch_id: kind === "call_missed" ? null : LINES[line] || null,
  };
}

async function binotelCall(env, method, params, { fetchFn, sleep }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetchFn(`${BINOTEL_URL}/${method}.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: env.BINOTEL_API_KEY, secret: env.BINOTEL_API_SECRET, ...params }),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      throw new Error(`Binotel ${method}: HTTP ${res.status}`);
    }
    if (data?.status === "success") return data;
    const msg = String(data?.message || data?.code || res.status).slice(0, 200);
    const wait = TOO_FREQUENT_RE.exec(msg);
    if (!wait || attempt === 2) throw new Error(`Binotel ${method}: ${msg}`);
    await sleep(Math.min(15, Number(wait[1]) + 1) * 1000);
  }
  throw new Error(`Binotel ${method}: не ответил`);
}

/** Входящие и исходящие за местный день [fromIso, toIso). */
export async function binotelCalls(env, fromIso, toIso, opts) {
  const a = Math.floor(Date.parse(fromIso) / 1000);
  const b = Math.floor(Date.parse(toIso) / 1000) - 1;
  const out = [];
  for (const method of ["stats/incoming-calls-for-period", "stats/outgoing-calls-for-period"]) {
    const data = await binotelCall(env, method, { startTime: a, stopTime: b }, opts);
    const d = data.callDetails || {};
    out.push(...(Array.isArray(d) ? d : Object.values(d)));
  }
  return out;
}

/** Сегодняшние звонки «Сбора отзывов» из inbox (ещё не забранные Jarvis). */
export async function reviewCalls(env, fromIso, toIso) {
  const res = await env.REVIEWS_INBOX.fetch("https://reviews-inbox/inbox", { headers: { Authorization: `Bearer ${env.REVIEWS_INBOX_READ_KEY}` } });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new Error(`inbox отзывов: HTTP ${res.status}`);
  return (data.items || [])
    .filter((x) => x?.type === "call" && x.manager && x.at >= fromIso && x.at < toIso)
    .map((x) => ({ id: String(x.id), at: String(x.at), manager: String(x.manager).slice(0, 80), ticket: String(x.ticket || ""), outcome: String(x.outcome || "") }));
}

export async function readLive(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(LIVE_KEY).first();
  try {
    return row ? JSON.parse(row.value) || {} : {};
  } catch {
    return {};
  }
}
async function writeLive(env, value) {
  await env.DB.prepare(
    "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(LIVE_KEY, JSON.stringify(value), new Date().toISOString())
    .run();
}

/** Пора ли подтягивать (раз в 5 минут; попытка тоже считается, чтобы не долбить Binotel при ошибке). */
export function liveDue(live, day, nowMs) {
  if (live?.day !== day) return true;
  const last = Date.parse(live?.tried_at || "");
  return !Number.isFinite(last) || nowMs - last >= LIVE_EVERY_MS;
}

/**
 * Подтянуть звонки за день. saveEvents(events) — запись в monitor_events (INSERT OR IGNORE).
 * Ошибка одного источника не мешает другому; результат — в meta (видно на странице).
 */
export async function refreshLive(env, { day, from, to, dayOf, saveEvents, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), nowMs = Date.now() }) {
  const prev = await readLive(env);
  const live = { ...prev, day, tried_at: new Date(nowMs).toISOString() };
  if (prev.day !== day) {
    delete live.calls_at;
    delete live.reviews;
  }
  await writeLive(env, live); // сразу: параллельный запрос не начнёт вторую загрузку
  if (env.BINOTEL_API_KEY && env.BINOTEL_API_SECRET) {
    try {
      const events = (await binotelCalls(env, from, to, { fetchFn, sleep })).map((c) => binotelEvent(c, dayOf)).filter((e) => e && e.day === day);
      const saved = await saveEvents(events);
      Object.assign(live, { calls_at: new Date().toISOString(), calls_count: events.length, calls_new: saved, calls_error: null });
    } catch (e) {
      live.calls_error = String(e?.message || e).slice(0, 200);
    }
  }
  if (env.REVIEWS_INBOX && env.REVIEWS_INBOX_READ_KEY) {
    try {
      live.reviews = await reviewCalls(env, from, to);
      live.reviews_error = null;
    } catch (e) {
      live.reviews_error = String(e?.message || e).slice(0, 200);
    }
  }
  await writeLive(env, live);
  return live;
}
