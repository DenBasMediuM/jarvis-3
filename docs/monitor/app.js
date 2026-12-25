/* Монитор СЦ — день по менеджерам (только processes.monitor). Данные — GET /monitor/day Worker'а. */
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const GAP_MIN = 45; // «без следов» внутри смены
const KINDS = {
  accepted: { label: "Приёмка", color: "#0f6e56" },
  issued: { label: "Выдача", color: "#1f6fd1" },
  status: { label: "Статус", color: "#7a5af8" },
  master: { label: "Мастер", color: "#c45c26" },
  comment: { label: "Комментарий", color: "#5d6b7c" },
  comment_private: { label: "Внутр. комментарий", color: "#a3afbd" },
  sms: { label: "SMS", color: "#0e9f9a" },
  review_call: { label: "Звонок по отзыву", color: "#c99700" },
  call_in: { label: "Входящий", color: "#15803d" },
  call_out: { label: "Исходящий", color: "#65a30d" },
  call_missed: { label: "Не отвечено", color: "#dc2626" },
  tg_message: { label: "Telegram", color: "#229ed9" },
  vitrine_action: { label: "Витрина", color: "#b0307a" },
};
const SUMMARY_COLS = [
  ["call_in", "Вх."],
  ["call_out", "Исх."],
  ["accepted", "Приём."],
  ["issued", "Выдачи"],
  ["status", "Статусы"],
  ["master", "Мастер"],
  ["comment+comment_private", "Коммент."],
  ["sms", "SMS"],
  ["review_call", "Отзывы"],
  ["tg_message", "TG"],
  ["vitrine_action", "Витрина"],
];
const TG_KIND = { text: "текст", photo: "фото", video: "видео", voice: "голосовое", video_note: "кружок", document: "файл", audio: "аудио", sticker: "стикер", animation: "GIF", poll: "опрос" };

let DAY = null;
let DATA = null;
let SELECTED = null; // id менеджера (строкой) или "missed"
const MISSED_ID = "missed";
const LINE_NAMES = { 902: "Каретный 902", 907: "Сегедская 907", 911: "Сегедская 911", 903: "Сахарова 903", 912: "912", 822: "группа 822" };
const BRANCH_NAMES = { karetny: "Каретный", segedska: "Сегедская", levitan: "Левитан" };
const isCall = (e) => String(e.kind || "").startsWith("call_");
const fmtSec = (n) => {
  const v = Math.max(0, Math.round(Number(n) || 0));
  return v >= 60 ? `${Math.floor(v / 60)} мин${v % 60 ? ` ${v % 60} с` : ""}` : `${v} с`;
};
const callMin = (e) => Math.ceil((Number(e.duration_sec) || 0) / 60);
let FILTER = ""; // вид события в списке

// ---------- время (Киев) ----------
const kyivFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hour12: false });
const kyivDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });
function minutesOf(iso) {
  const [h, m] = kyivFmt.format(new Date(iso)).split(":").map(Number);
  return (h % 24) * 60 + m;
}
const hhmm = (iso) => kyivFmt.format(new Date(iso));
const parseHm = (s) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const fmtMin = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const fmtDur = (n) => (n >= 60 ? `${Math.floor(n / 60)} ч${n % 60 ? ` ${n % 60} мин` : ""}` : `${n} мин`);
const todayKyiv = () => kyivDayFmt.format(new Date());
function addDays(key, n) {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function dayTitle(key) {
  const d = new Date(`${key}T12:00:00Z`);
  return d.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

// ---------- данные ----------
const auth = () => window.JarvisVitrineAuth;
async function api(path) {
  const base = auth()?.feedbackUrl?.() || "";
  const token = auth()?.feedbackToken?.() || "";
  if (!base) throw new Error("облако не настроено");
  if (!token) throw new Error("Нет токена облака — выйдите и войдите на витрину заново");
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.message || data.error || `HTTP ${res.status}`);
  return data;
}
function showError(e) {
  const b = $("#mn-banner");
  b.hidden = !e;
  b.textContent = e ? e.message || String(e) : "";
}

/** Строки шкалы: менеджеры + «Не отвечено» (общие пропущенные звонки группы 822). */
function rowsOf() {
  const list = DATA.managers.map((m) => ({ ...m, id: String(m.id) }));
  const missed = DATA.calls?.missed || [];
  if (missed.length) {
    list.push({
      id: MISSED_ID,
      name: "Не отвечено",
      color: "#dc2626",
      pseudo: true,
      shifts: [],
      events: missed,
      summary: { total: missed.length, by_kind: { call_missed: missed.length } },
    });
  }
  return list;
}

/** Промежутки внутри смен длиннее GAP_MIN без единого события (только до текущего момента); разговор — занят. */
function gapsOf(m) {
  const busy = m.events.map((e) => {
    const a = minutesOf(e.at);
    return [a, a + (isCall(e) ? callMin(e) : 0)];
  });
  const nowMin = DAY === todayKyiv() ? minutesOf(new Date().toISOString()) : 24 * 60;
  const out = [];
  for (const sh of m.shifts) {
    const a = parseHm(sh.start);
    let b = parseHm(sh.end);
    if (a == null || b == null) continue;
    b = Math.min(b, nowMin);
    if (b <= a) continue;
    let cur = a; // свободно с cur
    for (const [x, y] of busy.filter(([x, y]) => y >= a && x <= b).sort((p, q) => p[0] - q[0])) {
      if (x - cur > GAP_MIN) out.push([cur, Math.min(x, b)]);
      cur = Math.max(cur, y);
    }
    if (b - cur > GAP_MIN) out.push([cur, b]);
  }
  return out;
}

function axisRange(managers) {
  let lo = 9 * 60;
  let hi = 19 * 60;
  for (const m of managers) {
    for (const sh of m.shifts) {
      const a = parseHm(sh.start);
      const b = parseHm(sh.end);
      if (a != null) lo = Math.min(lo, a);
      if (b != null) hi = Math.max(hi, b);
    }
    for (const e of m.events) {
      const x = minutesOf(e.at);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x + 1 + (isCall(e) ? callMin(e) : 0));
    }
  }
  return [Math.floor(lo / 60) * 60, Math.min(24 * 60, Math.ceil(hi / 60) * 60)];
}

const shiftText = (sh) => (sh.start && sh.end ? `${sh.branch_name} ${sh.start}–${sh.end}` : sh.branch_name);

function eventTitle(e) {
  const k = KINDS[e.kind]?.label || e.kind;
  const parts = [`${hhmm(e.at)} · ${k}`];
  if (e.order_id) parts.push(`№${e.order_id}`);
  if (e.kind === "status" && e.detail) parts.push(`→ ${e.detail}`);
  if (e.kind === "tg_message") parts.push(`${e.chat || "чат"}${e.detail && e.detail !== "text" ? ` (${TG_KIND[e.detail] || e.detail})` : ""}`);
  if (e.kind === "vitrine_action" && e.detail) parts.push(e.detail);
  if (isCall(e)) {
    parts.push(...callParts(e));
    return parts.join(" · ");
  }
  if (e.text) parts.push(e.text);
  return parts.join(" · ");
}

function callParts(e) {
  const p = [];
  if (e.kind !== "call_missed") p.push(LINE_NAMES[e.line] || e.line || "");
  if (e.kind === "call_missed") p.push(`звонил ${fmtSec(e.wait_sec)}${e.detail === "VM" ? ", нерабочее время — голосовая почта" : ""}`);
  else if (e.detail && e.detail !== "ANSWER") p.push(e.kind === "call_out" ? "не дозвонились" : e.detail);
  else p.push(`разговор ${fmtSec(e.duration_sec)}`, `ответили через ${fmtSec(e.wait_sec)}`);
  if (e.phone) p.push(e.phone);
  if (e.kind === "call_missed") {
    p.push(e.callback_at ? `${e.callback_kind === "call_out" ? "перезвонили" : "дозвонился сам"} в ${hhmm(e.callback_at)} (${LINE_NAMES[e.callback_line] || e.callback_line})` : "не перезвонили");
  }
  return p.filter(Boolean);
}

// ---------- отрисовка ----------
function renderLegend() {
  $("#mn-legend").innerHTML = Object.entries(KINDS)
    .map(([, k]) => `<span class="mn-chip"><i style="background:${k.color}"></i>${esc(k.label)}</span>`)
    .join("");
  $("#mn-gap-min").textContent = GAP_MIN;
}

function renderTimeline() {
  const box = $("#mn-timeline");
  const managers = rowsOf();
  if (!managers.length) {
    box.innerHTML = `<p class="mn-muted">Нет карточек менеджеров для этого дня.</p>`;
    return;
  }
  const [lo, hi] = axisRange(managers);
  const span = hi - lo;
  const pct = (x) => `${(((x - lo) / span) * 100).toFixed(3)}%`;
  const hours = [];
  for (let h = lo; h <= hi; h += 60) hours.push(h);
  const ticksHead = hours.map((h) => `<span class="mn-hour${h === lo ? " is-first" : h === hi ? " is-last" : ""}" style="left:${pct(h)}">${fmtMin(h).slice(0, 2)}</span>`).join("");
  const grid = hours.map((h) => `<span class="mn-gridline" style="left:${pct(h)}"></span>`).join("");
  const nowLine =
    DAY === todayKyiv()
      ? (() => {
          const n = minutesOf(new Date().toISOString());
          return n >= lo && n <= hi ? `<span class="mn-now" style="left:${pct(n)}" title="Сейчас ${fmtMin(n)}"></span>` : "";
        })()
      : "";

  const rows = managers.map((m) => {
    const color = m.color || "#5d6b7c";
    const shifts = m.shifts
      .map((sh) => {
        const a = parseHm(sh.start);
        const b = parseHm(sh.end);
        if (a == null || b == null) {
          return `<span class="mn-shift is-nohours" style="left:0;width:100%" title="${esc(`${sh.branch_name}: часы филиала не заданы`)}">${esc(sh.branch_name)} · часы не заданы</span>`;
        }
        return `<span class="mn-shift" style="left:${pct(a)};width:${(((b - a) / span) * 100).toFixed(3)}%" title="${esc(`${sh.branch_name}: ${sh.start}–${sh.end}`)}">${esc(sh.branch_name)}</span>`;
      })
      .join("");
    const gaps = gapsOf(m)
      .map(([a, b]) => `<span class="mn-gap" style="left:${pct(a)};width:${(((b - a) / span) * 100).toFixed(3)}%" title="${esc(`Без следов ${fmtMin(a)}–${fmtMin(b)} (${fmtDur(b - a)})`)}"></span>`)
      .join("");
    const evs = m.events
      .map((e, i) => {
        const k = KINDS[e.kind] || { color: "#888" };
        const lane = isCall(e) ? "is-call" : e.source === "telegram" || e.source === "vitrine" ? "is-low" : "is-high";
        const w = isCall(e) && callMin(e) > 1 ? `;width:calc(${((callMin(e) / span) * 100).toFixed(3)}% + 2px)` : "";
        return `<button type="button" class="mn-ev ${lane}${e.callback_at === null ? " is-nocb" : ""}" style="left:${pct(minutesOf(e.at))};background:${k.color}${w}" data-m="${m.id}" data-i="${i}" title="${esc(eventTitle(e))}"></button>`;
      })
      .join("");
    const sub = m.pseudo
      ? `все филиалы · ${m.events.length}`
      : m.shifts.length
        ? m.shifts.map(shiftText).join(", ")
        : "нет смены";
    return `<div class="mn-row ${SELECTED === m.id ? "is-selected" : ""}${m.pseudo ? " is-pseudo" : ""}" data-row="${m.id}" style="--mc:${color}">
      <button type="button" class="mn-name" data-pick="${m.id}"><b>${esc(m.name)}</b><small>${esc(sub)}</small></button>
      <div class="mn-track">${grid}${shifts}${gaps}${nowLine}${evs}</div>
    </div>`;
  });
  box.innerHTML = `<div class="mn-row mn-axis"><span></span><div class="mn-track mn-track-head">${ticksHead}</div></div>${rows.join("")}`;
  const hidden = $("#mn-hidden");
  hidden.hidden = !DATA.hidden_off_shift;
  hidden.textContent = DATA.hidden_off_shift ? `Подменные без смены в этот день не показаны (событий: ${DATA.hidden_off_shift}).` : "";
}

function count(m, key) {
  return key.split("+").reduce((s, k) => s + (m.summary.by_kind[k] || 0), 0);
}
function renderSummary() {
  const head = `<thead><tr><th>Менеджер</th><th>Смена</th><th>Первое – последнее</th><th>Всего</th>${SUMMARY_COLS.map(([, l]) => `<th>${l}</th>`).join("")}<th title="Сумма разговоров по телефону">Разговор</th><th title="Промежутки в смене больше ${GAP_MIN} мин без событий (разговор по телефону считается занятостью)">Без следов</th></tr></thead>`;
  const body = rowsOf()
    .filter((m) => !m.pseudo)
    .map((m) => {
      const talk = m.events.filter(isCall).reduce((x, e) => x + (Number(e.duration_sec) || 0), 0);
      const gaps = gapsOf(m);
      const gapMin = gaps.reduce((s, [a, b]) => s + (b - a), 0);
      const shift = m.shifts.length ? m.shifts.map((sh) => esc(shiftText(sh))).join("<br>") : `<span class="mn-muted">—</span>`;
      const span = m.summary.first_at ? `${hhmm(m.summary.first_at)} – ${hhmm(m.summary.last_at)}` : "—";
      const warn = [];
      if (!m.linked.gincore) warn.push("нет привязки Gincore");
      if (!m.linked.telegram) warn.push("нет привязки Telegram");
      return `<tr class="${SELECTED === m.id ? "is-selected" : ""}" data-pick="${m.id}">
        <td><span class="mn-dot" style="background:${m.color || "#5d6b7c"}"></span><b>${esc(m.name)}</b>${warn.length ? `<br><small class="mn-muted">${esc(warn.join(", "))}</small>` : ""}</td>
        <td>${shift}</td><td>${span}</td><td><b>${m.summary.total}</b></td>
        ${SUMMARY_COLS.map(([k]) => `<td>${count(m, k) || `<span class="mn-muted">·</span>`}</td>`).join("")}
        <td>${talk ? fmtDur(Math.round(talk / 60)) : `<span class="mn-muted">·</span>`}</td>
        <td>${gaps.length ? `${gaps.length} · ${fmtDur(gapMin)}` : `<span class="mn-muted">—</span>`}</td>
      </tr>`;
    })
    .join("");
  $("#mn-summary").innerHTML = head + `<tbody>${body}</tbody>`;
  renderCalls();
}

/** Итог по звонкам дня: входящие по линиям, пропущенные, перезвоны, звонки без менеджера в смене. */
function renderCalls() {
  const box = $("#mn-calls");
  const c = DATA.calls;
  box.hidden = !c || !c.incoming;
  if (box.hidden) return;
  const missed = c.missed || [];
  const noCb = missed.filter((e) => !e.callback_at).length;
  const byLine = Object.entries(c.answered_by_line || {})
    .sort((a, b) => b[1] - a[1])
    .map(([l, n]) => `${esc(LINE_NAMES[l] || l)} ${n}`)
    .join(", ");
  const pctMissed = Math.round((missed.length / c.incoming) * 100);
  const un = Object.entries(c.unassigned || {}).map(([b, n]) => `${esc(BRANCH_NAMES[b] || b)} ${n}`);
  box.innerHTML = `<b>Звонки:</b> входящих ${c.incoming}; ответили — ${byLine || "никто"}; <b class="${pctMissed >= 15 ? "mn-bad" : ""}">не отвечено ${missed.length} (${pctMissed}%)</b>${missed.length ? `, из них не перезвонили ${noCb}` : ""}.${un.length ? ` Без менеджера в смене: ${un.join(", ")}.` : ""}`;
}

function renderDetail(focus) {
  const card = $("#mn-detail-card");
  const m = rowsOf().find((x) => x.id === SELECTED);
  card.hidden = !m;
  if (!m) return;
  $("#mn-detail-title").textContent = m.pseudo ? `Не отвечено за день: ${m.events.length} — звонок шёл на все телефоны, никто не взял` : `${m.name}: события за день (${m.events.length})`;
  const kinds = [...new Set(m.events.map((e) => e.kind))];
  if (FILTER && !kinds.includes(FILTER)) FILTER = "";
  $("#mn-filters").innerHTML = [`<button type="button" class="mn-chip ${!FILTER ? "is-on" : ""}" data-filter="">Все</button>`]
    .concat(kinds.map((k) => `<button type="button" class="mn-chip ${FILTER === k ? "is-on" : ""}" data-filter="${k}"><i style="background:${KINDS[k]?.color || "#888"}"></i>${esc(KINDS[k]?.label || k)} ${m.summary.by_kind[k]}</button>`))
    .join("");
  const rows = m.events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => !FILTER || e.kind === FILTER)
    .map(({ e, i }) => {
      let what = "";
      if (e.order_id) what += `№${esc(e.order_id)} `;
      if (e.kind === "status" && e.detail) what += `→ ${esc(e.detail)} `;
      if (e.kind === "tg_message") what += `<span class="mn-muted">${esc(e.chat || "чат")}${e.detail && e.detail !== "text" ? ` · ${esc(TG_KIND[e.detail] || e.detail)}` : ""}</span> `;
      if (e.kind === "vitrine_action") what += `<span class="mn-muted">${esc(e.detail || "")}</span> `;
      if (isCall(e)) what = esc(callParts(e).join(" · "));
      const text = isCall(e) ? "" : esc(e.text || "");
      return `<tr id="mn-ev-${i}"><td class="mn-time">${hhmm(e.at)}</td><td><span class="mn-dot" style="background:${KINDS[e.kind]?.color || "#888"}"></span>${esc(KINDS[e.kind]?.label || e.kind)}</td><td>${what}${text}</td></tr>`;
    })
    .join("");
  $("#mn-events").innerHTML = rows || `<tr><td class="mn-muted">Событий нет.</td></tr>`;
  if (focus != null) {
    const tr = $(`#mn-ev-${focus}`);
    if (tr) {
      tr.classList.add("is-focus");
      tr.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
}

function renderUnlinked() {
  const box = $("#mn-unlinked");
  const g = DATA.unlinked?.gincore || [];
  const t = DATA.unlinked?.telegram || [];
  box.hidden = !g.length && !t.length;
  if (box.hidden) return;
  const list = (arr, name) => arr.map((x) => `${esc(name(x))} — ${x.events}`).join(", ");
  box.innerHTML = `<details><summary>Не привязаны к карточкам: ${g.length + t.length} — их события в монитор не попали</summary>
    <p class="card-sub">Привязать — «Расписание» → «Менеджеры» → карточка → блок «Монитор СЦ». Мастеров и тех, кого не отслеживаем, привязывать не нужно.</p>
    ${g.length ? `<p><b>Gincore:</b> ${list(g, (x) => x.name)}</p>` : ""}
    ${t.length ? `<p><b>Telegram:</b> ${list(t, (x) => x.name || `id ${x.user_id}`)}</p>` : ""}</details>`;
}

function renderNoHours() {
  const no = DATA.managers.some((m) => m.shifts.some((sh) => !sh.start || !sh.end));
  $("#mn-nohours").hidden = !no;
}

const stamp = (iso, withDay) =>
  new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", ...(withDay ? { day: "numeric", month: "long" } : {}) });

function renderMeta() {
  const s = DATA.synced_at;
  const today = DAY === todayKyiv();
  const parts = [];
  if (DATA.calls_at) parts.push(`Звонки — ${stamp(DATA.calls_at, !today)}${today ? " (обновляются раз в 5 мин)" : ""}`);
  parts.push(s ? `Gincore — ${stamp(s, true)}` : "Gincore ещё не собирался (Jarvis → Обновления → «Монитор СЦ»)");
  parts.push("Telegram и витрина — сразу");
  const err = DATA.live?.calls_error ? ` Звонки не обновились: ${DATA.live.calls_error}` : "";
  $("#mn-meta").textContent = parts.join(" · ") + "." + err;
}

function render(focus) {
  renderMeta();
  renderTimeline();
  renderNoHours();
  renderSummary();
  renderDetail(focus);
  renderUnlinked();
}

// Сегодня страница обновляется сама: раз в минуту, пока вкладка видна. Облако подтягивает звонки
// в фоне (не чаще раза в 5 минут) — если подтягивает сейчас, перечитываем через 15 секунд.
const AUTO_MS = 60_000;
let autoTimer = null;
let loadedAt = 0;
function scheduleAuto(ms) {
  clearTimeout(autoTimer);
  autoTimer = null;
  if (DAY !== todayKyiv() || document.hidden) return;
  autoTimer = setTimeout(() => load(DAY), ms);
}

async function load(day) {
  DAY = day;
  loadedAt = Date.now();
  $("#mn-date").value = day;
  $("#mn-daytitle").textContent = dayTitle(day);
  $("#mn-today").disabled = day === todayKyiv();
  try {
    const data = await api(`/monitor/day?date=${encodeURIComponent(day)}`);
    if (DAY !== day) return; // пока грузили, выбрали другой день
    DATA = data;
    if (SELECTED != null && !rowsOf().some((m) => m.id === SELECTED)) SELECTED = null;
    showError(null);
    render();
    scheduleAuto(data.refreshing ? 15_000 : AUTO_MS);
  } catch (e) {
    showError(e);
    scheduleAuto(AUTO_MS);
  }
}

function pick(id, focus) {
  if (focus != null || id !== SELECTED) FILTER = "";
  SELECTED = SELECTED === id && focus == null ? null : id;
  render(focus);
  if (focus == null && SELECTED != null) $("#mn-detail-card").scrollIntoView({ block: "start", behavior: "smooth" });
}

document.addEventListener("DOMContentLoaded", () => {
  if (!auth()?.session?.()?.login) return;
  renderLegend();
  document.addEventListener("click", (ev) => {
    const evBtn = ev.target.closest(".mn-ev");
    if (evBtn) return pick(evBtn.dataset.m, Number(evBtn.dataset.i));
    const p = ev.target.closest("[data-pick]");
    if (p) return pick(p.dataset.pick);
    const f = ev.target.closest("[data-filter]");
    if (f) {
      FILTER = f.dataset.filter;
      return renderDetail();
    }
    const d = ev.target.closest("[data-day]");
    if (d) return load(addDays(DAY, Number(d.dataset.day)));
  });
  $("#mn-date").addEventListener("change", (e) => e.target.value && load(e.target.value));
  $("#mn-today").addEventListener("click", () => load(todayKyiv()));
  $("#mn-reload").addEventListener("click", () => load(DAY));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return scheduleAuto(0); // на скрытой вкладке не дёргаем облако
    if (DAY === todayKyiv()) Date.now() - loadedAt >= AUTO_MS ? load(DAY) : scheduleAuto(AUTO_MS - (Date.now() - loadedAt));
  });
  const want = new URLSearchParams(location.search).get("date");
  load(/^\d{4}-\d{2}-\d{2}$/.test(want || "") ? want : todayKyiv());
});
