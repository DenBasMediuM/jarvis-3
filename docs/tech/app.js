/* Техотдел — витрина технического консультанта.
 * Данные — Worker jarvis-feedback (D1) по токену входа: записи журнала, ступени оплаты, снимок Jarvis
 * (выработка, скорость, подсказки, справочник квитанций без данных клиентов).
 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const KINDS = {
  hung: { label: "Зависший ремонт выведен", short: "Зависший", icon: "⏱" },
  refusal: { label: "Отказ → ремонт", short: "Отказ→ремонт", icon: "↺" },
  parts: { label: "Экономия на запчастях", short: "Экономия ЗЧ", icon: "₴" },
  consult: { label: "Консультация по платной диагностике", short: "Консультация", icon: "?" },
  candidate: { label: "Кандидат-мастер оценён", short: "Кандидат", icon: "★" },
  idea: { label: "Идея недели", short: "Идея", icon: "💡" },
  rework: { label: "Доработка разобрана", short: "Доработка", icon: "⚙" },
};
const PARTS_TOPICS = { analog: "Аналог", donor: "Снято с нашей техники", cheaper: "Дешевле", faster: "Быстрее" };
const CONSULT_TOPICS = { send: "Стоит ли отправлять", price: "Цена", answer: "Ответ клиенту", photo: "Диагноз по фото" };
const IDEA_STATUSES = { new: "Новая", discuss: "Обсуждаем", accepted: "Приняли", rejected: "Отклонили" };
const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];

let STATE = null;
let RIGHTS = { work: false, lead: false };
let LOGIN = "";
let activeTab = null;
let charts = {};
let editing = null; // запись, которую правим
let formKind = (() => {
  try {
    return localStorage.getItem("jarvis.pages.tech.kind") || "hung";
  } catch {
    return "hung";
  }
})();

// ---------- утилиты ----------
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
const num = (v) => Math.round(Number(v) || 0).toLocaleString("ru-RU");
const money = (v) => (v === null || v === undefined || v === "" ? "—" : `${num(v)} грн`);
function dayKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
const todayKey = () => dayKey(new Date());
const monthKey = (d = new Date()) => dayKey(d).slice(0, 7);
function monthLabel(m) {
  const [y, mm] = String(m).split("-");
  return `${MONTHS[Number(mm) - 1] || mm} ${y}`;
}
function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
}
function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}
function weekStart(key) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(d);
}
function speedClass(v, target) {
  if (v === null || v === undefined) return "";
  if (v <= target) return "is-good";
  if (v <= target * 1.5) return "is-warn";
  return "is-bad";
}

// ---------- данные ----------
const auth = () => window.JarvisVitrineAuth;
async function api(method, path, body) {
  const base = auth()?.feedbackUrl?.() || "";
  const token = auth()?.feedbackToken?.() || "";
  if (!base) throw new Error("облако не настроено");
  if (!token) throw new Error("Нет токена облака — выйдите и войдите на витрину заново");
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const e = new Error(data.message || data.error || `HTTP ${res.status}`);
    e.code = data.error;
    throw e;
  }
  return data;
}

function applyState(data) {
  STATE = {
    entries: data.entries || [],
    log: data.log || [],
    crm: data.crm || null,
    claims: data.claims || [],
    tiersVersions: data.tiers_versions || [],
    tiersCurrent: data.tiers_current || [],
    payMonths: data.pay_months || [],
    candidates: data.candidates || [],
    questions: data.questions || [],
  };
  if (data.rights) RIGHTS = data.rights;
  if (data.login) LOGIN = data.login;
  $$("[data-lead]").forEach((el) => (el.hidden = !RIGHTS.lead));
}

async function loadAll() {
  const banner = $("#tc-banner");
  try {
    applyState(await api("GET", "/tech/state"));
    banner.hidden = true;
  } catch (err) {
    banner.hidden = false;
    banner.textContent = `Не удалось загрузить: ${err.message || err}`;
    $("#tc-meta").textContent = "Ошибка загрузки";
    return;
  }
  const crm = STATE.crm;
  $("#tc-meta").innerHTML = crm
    ? `Снимок Jarvis: ${fmtDateTime(crm.received_at)}${(crm.warnings || []).length ? `<br><span class="tc-muted">${esc(crm.warnings.join("; "))}</span>` : ""}`
    : "Снимок Jarvis ещё не получен — данные появятся после утренней пересборки";
  renderAll();
}

async function mutate(method, path, body) {
  const data = await api(method, path, body);
  applyState(data);
  renderAll();
  return data;
}

// ---------- расчёты на клиенте ----------
function payFor(total, tiers) {
  const list = tiers?.length ? tiers : [{ from: 0, pct: 0.5 }];
  let idx = 0;
  list.forEach((t, i) => {
    if (total >= t.from) idx = i;
  });
  const next = list[idx + 1] || null;
  return { pct: list[idx].pct, pay: (total * list[idx].pct) / 100, next, toNext: next ? Math.max(0, next.from - total) : null };
}
function entriesIn(prefix) {
  return STATE.entries.filter((e) => String(e.entry_date || "").startsWith(prefix));
}
function countByKind(list) {
  const out = {};
  for (const e of list) out[e.kind] = (out[e.kind] || 0) + 1;
  return out;
}
const savings = (list) => list.filter((e) => e.kind === "parts").reduce((s, e) => s + (Number(e.amount) || 0), 0);

// ---------- вкладка «Месяц» ----------
const CONTRIB_KINDS = ["hung", "refusal", "parts"];
const amountOf = (e) => (CONTRIB_KINDS.includes(e.kind) ? Number(e.amount) || 0 : 0);
const contribution = (list) => list.reduce((s, e) => s + amountOf(e), 0);

function renderMonth() {
  const out = STATE.crm?.output || {};
  const cur = out.current || { total: 0 };
  const month = out.current_month || monthKey();
  const tiers = STATE.tiersCurrent;
  const total = Number(cur.total) || 0;
  const now = payFor(total, tiers);
  const fc = cur.forecast ? payFor(cur.forecast, tiers) : null;
  const left = cur.workdays_left ?? 0;
  const goalBox = $("#tc-goal");
  if (!STATE.crm) {
    goalBox.innerHTML = '<p class="tc-muted">Данных ещё нет — появятся после пересборки Jarvis.</p>';
  } else {
    const steps = (tiers || []).filter((t) => t.from > 0);
    const max = Math.max(steps.length ? steps.at(-1).from * 1.08 : total, cur.forecast || 0, total) || 1;
    const marks = steps
      .map((t, i) => `<span class="tc-bar-mark ${i % 2 ? "is-up" : ""}" style="left:${(t.from / max) * 100}%"><i></i><em>${num(t.from / 1000)}k · ${t.pct}%</em></span>`)
      .join("");
    const asOf = cur.as_of ? ` <span class="tc-muted">(листы выработки по ${fmtDate(cur.as_of)})</span>` : "";
    let head;
    if (now.next) {
      const perDay = left ? Math.ceil(now.toNext / left) : null;
      head = `Сделано <b>${money(total)}</b>${asOf}. До ${now.next.pct}% не хватает <b>${money(now.toNext)}</b>${
        perDay ? ` — это <b>${money(perDay)}</b> в рабочий день (осталось ${left} дн.; сейчас темп ${money(cur.per_day)} в день)` : ""
      }.`;
      head += fc && fc.pct >= now.next.pct
        ? ' <span class="tc-good">При нынешнем темпе ступень будет взята.</span>'
        : ' <span class="tc-warn">При нынешнем темпе не дотягиваем.</span>';
    } else {
      head = `Сделано <b>${money(total)}</b>${asOf} — верхняя ступень ${now.pct}% уже взята.`;
    }
    goalBox.innerHTML = `<h3>${esc(monthLabel(month))}: выработка (столбец «В отчете»)</h3>
      <p class="tc-goal-text">${head}</p>
      <div class="tc-bar">
        <div class="tc-bar-fc" style="width:${Math.min(100, ((cur.forecast || 0) / max) * 100)}%"></div>
        <div class="tc-bar-fill" style="width:${Math.min(100, (total / max) * 100)}%"></div>
        ${marks}
      </div>
      <p class="tc-muted tc-bar-legend"><span class="tc-dot tc-dot-fill"></span>сделано <span class="tc-dot tc-dot-fc"></span>прогноз на конец месяца: ${cur.forecast ? money(cur.forecast) : "—"}</p>`;
  }
  $("#tc-kpis").innerHTML = `
    <div class="tc-kpi">
      <span class="tc-kpi-label">Оплата консультанту сейчас</span>
      <b>${money(now.pay)}</b>
      <span class="tc-kpi-sub">${now.pct}% от ${money(total)}</span>
    </div>
    <div class="tc-kpi">
      <span class="tc-kpi-label">Оплата по прогнозу</span>
      <b>${fc ? money(fc.pay) : "—"}</b>
      <span class="tc-kpi-sub">${fc ? `${fc.pct}% от ${money(cur.forecast)}` : ""}</span>
    </div>
    <div class="tc-kpi">
      <span class="tc-kpi-label">Если взять следующую ступень</span>
      <b>${now.next ? money((now.next.from * now.next.pct) / 100) : "—"}</b>
      <span class="tc-kpi-sub">${now.next ? `минимум: ${now.next.pct}% от ${money(now.next.from)}` : "верхняя ступень"}</span>
    </div>`;
  renderMonthChart(out.months || {}, month, cur);
  renderSpeed();
  renderContribution();
}

function renderMonthChart(months, curMonth, cur) {
  const canvas = $("#tc-chart");
  if (!window.Chart || !canvas) return;
  charts.month?.destroy();
  const keys = Object.keys(months).sort().slice(-12);
  if (!keys.length) return;
  const pays = new Map(STATE.payMonths.map((m) => [m.month, m]));
  const tiers = STATE.tiersCurrent.filter((t) => t.from > 0);
  const incomplete = (m) => months[m].complete === false && !months[m].in_progress;
  const colorFor = (m) => {
    if (incomplete(m)) return "rgba(154,166,178,0.35)";
    const p = pays.get(m);
    const idx = p?.tier || 1;
    return ["#9aa6b2", "#c45c26", "#0f6e56", "#6b4fa0"][Math.min(idx - 1, 3)];
  };
  const fact = keys.map((m) => months[m].total);
  const extra = keys.map((m) => (m === curMonth && cur.forecast ? Math.max(0, cur.forecast - (cur.total || 0)) : 0));
  charts.month = new Chart(canvas, {
    type: "bar",
    data: {
      labels: keys.map((m) => `${MONTHS[Number(m.slice(5, 7)) - 1].slice(0, 3)} ${m.slice(2, 4)}${incomplete(m) ? " ⚠" : ""}`),
      datasets: [
        { label: "Сделано (цвет — взятая ступень)", data: fact, backgroundColor: keys.map(colorFor), borderColor: keys.map((m) => (incomplete(m) ? "#9aa6b2" : "transparent")), borderWidth: 1, borderDash: [4, 3], stack: "a" },
        { label: "Прогноз до конца месяца", data: extra, backgroundColor: "rgba(15,110,86,0.18)", stack: "a" },
        ...tiers.map((t, i) => ({
          type: "line",
          label: `${t.pct}% от ${num(t.from)}`,
          data: keys.map(() => t.from),
          borderColor: ["#c45c26", "#0f6e56", "#6b4fa0"][i % 3],
          borderDash: [4, 4],
          borderWidth: 1.5,
          pointRadius: 0,
          stack: `tier${i}`,
        })),
      ],
    },
    options: {
      maintainAspectRatio: false,
      onClick: (_, els) => {
        if (!els.length) return;
        setTab("history");
        openMonthDetails(keys[els[0].index]);
      },
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: (c) => (c.raw ? `${c.dataset.label}: ${num(c.raw)} грн` : null),
            footer: (items) => {
              const m = keys[items[0].dataIndex];
              if (incomplete(m)) return `Данные неполные: ${(months[m].reasons || []).join("; ")}. Ступень не считается.`;
              const p = pays.get(m);
              return p?.pay !== null && p?.pay !== undefined ? `Ступень ${p.pct}% → оплата ${num(p.pay)} грн` : "";
            },
          },
        },
      },
      scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, ticks: { callback: (v) => `${Math.round(v / 1000)}k` } } },
    },
  });
}

function renderSpeed() {
  const sp = STATE.crm?.speed;
  const box = $("#tc-speed");
  const chartBox = $("#tc-speed-chart-box");
  if (!sp || !sp.last4_count) {
    box.innerHTML = '<p class="tc-muted tc-span">Пока нет готовых заказов, по которым можно посчитать скорость.</p>';
    chartBox.hidden = true;
    charts.speed?.destroy();
    return;
  }
  const t = sp.targets || { diag: 3, repair: 2, cycle: 5 };
  const g = sp.goals || {};
  const card = (key, title, hint) => {
    const v = sp.last4?.[key];
    const goal = g[key];
    const cls = goal ? (v <= goal ? "is-good" : v <= goal * 1.25 ? "is-warn" : "is-bad") : speedClass(v, t[key]);
    const share = sp.last4_goal_ok?.[key];
    return `<div class="tc-speed-card ${cls}">
      <span class="tc-kpi-label">${title}</span>
      <b>${v === null || v === undefined ? "—" : `${String(v).replace(".", ",")} дн.`}</b>
      <span class="tc-kpi-sub">${hint}</span>
      <span class="tc-kpi-sub">${goal ? `цель месяца ≤ ${String(goal).replace(".", ",")} дн.${share === null || share === undefined ? "" : ` · уложились ${Math.round(share * 100)}%`}` : "цель месяца появится, когда наберётся прошлый месяц"}</span>
      <span class="tc-kpi-sub tc-final">конечная цель ≤ ${t[key]} дн. · заказов: ${sp.last4_counts?.[key] ?? "—"}</span>
    </div>`;
  };
  const base = sp.goal_base_month ? `Цель месяца — медиана за ${monthLabel(sp.goal_base_month)} минус 20%.` : "";
  box.innerHTML = `${card("diag", "Диагностика", "от назначения мастера до согласования — как в «Качестве»")}${card("repair", "Ремонт", "от согласования до «Готов», без ожидания запчастей")}${card("cycle", "Весь путь", "от приёмки до «Готов» (в «Качестве» — до выдачи)")}
    <p class="tc-muted tc-span">Медиана по ${sp.last4_count} заказам, ставшим готовыми за 28 дней${sp.no_agreement ? `; у ${sp.no_agreement} нет даты согласования — они только во «всём пути»` : ""}${sp.reworks_excluded ? `; доработки (${sp.reworks_excluded}) не считаются` : ""}. ${base}</p>`;
  const weeks = (sp.weeks || []).filter((w) => w.count);
  chartBox.hidden = weeks.length < 3;
  charts.speed?.destroy();
  const canvas = $("#tc-speed-chart");
  if (chartBox.hidden || !window.Chart || !canvas) return;
  charts.speed = new Chart(canvas, {
    type: "line",
    data: {
      labels: weeks.map((w) => `нед. ${fmtDate(w.week)}`),
      datasets: [
        { label: "Диагностика", data: weeks.map((w) => w.diag), borderColor: "#0f6e56", tension: 0.25 },
        { label: "Ремонт", data: weeks.map((w) => w.repair), borderColor: "#c45c26", tension: 0.25 },
        { label: "Весь путь", data: weeks.map((w) => w.cycle), borderColor: "#1c2430", tension: 0.25 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } }, tooltip: { callbacks: { afterBody: (it) => `заказов: ${weeks[it[0].dataIndex].count}` } } },
      scales: { y: { beginAtZero: true, title: { display: true, text: "дней (медиана)" } } },
    },
  });
}

function renderContribution() {
  const ws = weekStart(todayKey());
  const ms = `${monthKey()}-01`;
  const week = STATE.entries.filter((e) => String(e.entry_date) >= ws);
  const month = STATE.entries.filter((e) => String(e.entry_date) >= ms);
  const total = contribution(month);
  const row = (k) => {
    const w = week.filter((e) => e.kind === k);
    const m = month.filter((e) => e.kind === k);
    const money2 = CONTRIB_KINDS.includes(k);
    if (k === "idea") {
      const ok = w.length > 0;
      return `<tr><td>${KINDS[k].icon} ${esc(KINDS[k].label)}</td><td class="${ok ? "tc-good" : "tc-bad"}"><b>${w.length ? 1 : 0}/1</b> за неделю</td><td>${m.length} за месяц</td></tr>`;
    }
    return `<tr><td>${KINDS[k].icon} ${esc(KINDS[k].label)}</td><td>${w.length}${money2 && w.length ? ` · ${money(contribution(w))}` : ""}</td><td>${m.length}${money2 && m.length ? ` · ${money(contribution(m))}` : ""}</td></tr>`;
  };
  // 8 недель
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const d = new Date(`${ws}T12:00:00`);
    d.setDate(d.getDate() - i * 7);
    weeks.push(dayKey(d));
  }
  const perWeek = weeks.map((w, i) => {
    const end = weeks[i + 1] || "9999";
    return contribution(STATE.entries.filter((e) => String(e.entry_date) >= w && String(e.entry_date) < end));
  });
  $("#tc-week").innerHTML = `
    <div class="tc-contrib">
      <div class="tc-kpi"><span class="tc-kpi-label">Вклад консультанта за ${esc(monthLabel(monthKey()))}</span><b>${money(total)}</b>
      <span class="tc-kpi-sub">выведенные зависшие + отказы → ремонт (по сумме заказа) + экономия на запчастях</span></div>
      <div class="tc-chart tc-chart-xs"><canvas id="tc-contrib-chart"></canvas></div>
    </div>
    <div class="tc-scroll"><table class="vtable tc-table tc-table-kinds"><thead><tr><th>Задача</th><th>Эта неделя</th><th>Месяц</th></tr></thead>
    <tbody>${Object.keys(KINDS).map(row).join("")}</tbody></table></div>`;
  charts.contrib?.destroy();
  const canvas = $("#tc-contrib-chart");
  if (!window.Chart || !canvas) return;
  charts.contrib = new Chart(canvas, {
    type: "bar",
    data: { labels: weeks.map((w) => fmtDate(w)), datasets: [{ label: "Вклад за неделю, грн", data: perWeek, backgroundColor: "#0f6e56" }] },
    options: {
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${num(c.raw)} грн` } } },
      scales: { y: { beginAtZero: true, ticks: { callback: (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v) } } },
    },
  });
}

// ---------- «Подсказки» ----------
function hungRow(h, claims) {
  const c = claims.get(String(h.ticket));
  return `<div class="tc-row">
    <div class="tc-row-main">
      <span><a class="tc-ticket" ${h.url ? `href="${esc(h.url)}" target="_blank" rel="noopener"` : ""}>№${esc(h.ticket)}</a> · <b>${money(h.cost)}</b></span>
      <span>${esc(h.device)}</span>
      <span class="tc-muted">${esc(h.master || "мастер не назначен")} · ${esc(h.status)}${h.status_days !== null && h.status_days !== undefined ? ` ${h.status_days} дн.` : ""} · в работе <b class="tc-bad">${h.days} дн.</b></span>
      ${c ? `<span class="tc-claim">взял ${esc(c.login)} ${fmtDate(c.at)}</span>` : ""}
    </div>
    <div class="tc-row-actions">
      <button type="button" class="tc-btn tc-btn-muted" data-claim="${esc(h.ticket)}" data-on="${c ? 0 : 1}">${c ? "Снять" : "Беру"}</button>
      <button type="button" class="tc-btn" data-solve="${esc(h.ticket)}" data-kind="hung" data-device="${esc(h.device)}" data-amount="${h.cost || ""}">Решено</button>
    </div>
  </div>`;
}
function renderHints() {
  const crm = STATE.crm || {};
  const claims = new Map(STATE.claims.map((c) => [String(c.ticket), c]));
  const split = crm.hung_split || { save: crm.hung || [], save_total: crm.hung_total || 0, old: [], old_total: 0 };
  const save = split.save || [];
  const head = split.save_total > save.length ? `<p class="tc-muted">Всего в этом окне: ${split.save_total} на ${money(split.save_sum)}, показаны 10 самых дорогих.</p>` : "";
  const old = split.old || [];
  const oldBlock = split.old_total
    ? `<details class="tc-old"><summary><b>Старше 60 дней: ${split.old_total} шт. на ${money(split.old_sum)}</b>${split.old_over90 ? ` (из них старше 90 дней — ${split.old_over90})` : ""} — вопрос к управляющей: закрыть, списать или вернуть</summary>
        <div class="tc-scroll"><table class="vtable"><thead><tr><th>№</th><th>Устройство</th><th>Мастер</th><th>Статус</th><th>Дней</th><th>Сумма</th></tr></thead><tbody>${old
          .map((h) => `<tr><td>${h.url ? `<a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.ticket)}</a>` : esc(h.ticket)}</td><td>${esc(h.device)}</td><td>${esc(h.master || "—")}</td><td>${esc(h.status)}</td><td>${h.days}</td><td>${money(h.cost)}</td></tr>`)
          .join("")}</tbody></table></div></details>`
    : "";
  $("#tc-hung").innerHTML =
    (save.length ? `${head}<div class="tc-list">${save.map((h) => hungRow(h, claims)).join("")}</div>` : '<p class="tc-muted">Зависших 10–60 дней нет 👍</p>') + oldBlock;

  const done = new Set(STATE.entries.filter((e) => e.kind === "refusal").map((e) => String(e.ticket)));
  const ref = (crm.refusals || []).filter((r) => !done.has(String(r.ticket)));
  $("#tc-refusals").innerHTML = ref.length
    ? `<div class="tc-list">${ref
        .map(
          (r) => `<div class="tc-row">
            <div class="tc-row-main">
              <span><a class="tc-ticket" ${r.url ? `href="${esc(r.url)}" target="_blank" rel="noopener"` : ""}>№${esc(r.ticket)}</a>${r.price ? ` · названа цена <b>${money(r.price)}</b>` : ""}</span>
              <span>${esc(r.device)}</span>
              <span class="tc-muted">${esc(r.status)} · принят ${fmtDate(r.accepted_at)}${r.refusal_at ? ` · отказ ${fmtDate(r.refusal_at)}` : ""}</span>
              ${r.reason ? `<span class="tc-reason">«${esc(r.reason)}»</span>` : ""}
            </div>
            <div class="tc-row-actions">
              <button type="button" class="tc-btn" data-solve="${esc(r.ticket)}" data-kind="refusal" data-device="${esc(r.device)}" data-amount="${r.price || ""}">Превратил в ремонт</button>
            </div>
          </div>`,
        )
        .join("")}</div>`
    : '<p class="tc-muted">Свежих отказов, которые ещё у нас, нет.</p>';

  const cands = STATE.candidates.filter((c) => !c.rated);
  $("#tc-cands").innerHTML = cands.length
    ? `<div class="tc-list">${cands
        .map(
          (c) => `<div class="tc-row">
            <div class="tc-row-main"><b>${esc(c.name)}</b><span class="tc-muted">${esc([c.area, c.devices].filter(Boolean).join(" · "))}</span></div>
            <div class="tc-row-actions"><button type="button" class="tc-btn" data-rate="${c.id}">Оценить</button></div>
          </div>`,
        )
        .join("")}</div>`
    : '<p class="tc-muted">Кандидатов без оценки нет.</p>';
  renderQuestions();
}

function renderQuestions() {
  const qs = STATE.questions || [];
  const open = qs.filter((q) => !q.answered_at);
  const done = qs.filter((q) => q.answered_at).slice(0, 10);
  const tab = $('.mod-tab[data-tctab="hints"]');
  if (tab) tab.innerHTML = `Подсказки${open.length ? ` <span class="tc-badge">${open.length}</span>` : ""}`;
  $("#tc-questions-card").hidden = !qs.length;
  $("#tc-questions").innerHTML =
    (open.length
      ? `<div class="tc-list">${open
          .map(
            (q) => `<form class="tc-row tc-q" data-qid="${q.id}">
              <div class="tc-row-main">
                <span><b>№${esc(q.ticket)}</b>${q.device ? ` · ${esc(q.device)}` : ""} <span class="tc-muted">· ${esc(q.asked_by)}, ${fmtDateTime(q.asked_at)}</span></span>
                <span class="tc-question">${esc(q.question)}</span>
                <select class="tc-input" name="topic"><option value="">Тема —</option>${Object.entries(CONSULT_TOPICS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>
                <textarea class="tc-input" name="answer" rows="2" placeholder="Ответ — уйдёт менеджеру и запишется в журнал как консультация" required></textarea>
              </div>
              <div class="tc-row-actions"><button type="submit" class="tc-btn">Ответить</button></div>
            </form>`,
          )
          .join("")}</div>`
      : '<p class="tc-muted">Новых вопросов нет.</p>') +
    (done.length
      ? `<details class="tc-old"><summary>Отвеченные (${done.length})</summary><div class="tc-list">${done
          .map((q) => `<div class="tc-row"><div class="tc-row-main"><span><b>№${esc(q.ticket)}</b> · ${esc(q.asked_by)}</span><span>${esc(q.question)}</span><span class="tc-good">${esc(q.answer)}</span></div></div>`)
          .join("")}</div></details>`
      : "");
}

// ---------- «Журнал» ----------
function entrySummary(e) {
  const parts = [];
  if (e.ticket) parts.push(`№${esc(e.ticket)}`);
  if (e.device) parts.push(esc(e.device));
  if (e.kind === "parts") parts.push(`<b>${money(e.amount)}</b>${e.topic ? ` · ${esc(PARTS_TOPICS[e.topic] || e.topic)}` : ""}`);
  if (e.kind === "consult" && e.topic) parts.push(esc(CONSULT_TOPICS[e.topic] || e.topic));
  if (e.kind === "candidate") parts.push(`${esc(e.candidate_name || `#${e.candidate_id}`)} · ${"★".repeat(e.rating || 0)}`);
  if (e.kind === "idea") parts.push(`«${esc(e.title)}» · ${esc(IDEA_STATUSES[e.idea_status] || "")}`);
  return parts.join(" · ");
}
function fillJournalFilters() {
  const months = [...new Set(STATE.entries.map((e) => String(e.entry_date).slice(0, 7)))].sort().reverse();
  if (!months.includes(monthKey())) months.unshift(monthKey());
  const sel = $("#tc-j-month");
  const keep = sel.value;
  sel.innerHTML = `<option value="">Все месяцы</option>${months.map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join("")}`;
  sel.value = keep || monthKey();
  const ks = $("#tc-j-kind");
  if (ks.options.length <= 1) ks.insertAdjacentHTML("beforeend", Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join(""));
}
function renderJournal() {
  fillJournalFilters();
  const m = $("#tc-j-month").value;
  const k = $("#tc-j-kind").value;
  const q = $("#tc-j-search").value.trim().toLowerCase();
  const list = STATE.entries.filter(
    (e) =>
      (!m || String(e.entry_date).startsWith(m)) &&
      (!k || e.kind === k) &&
      (!q || [e.ticket, e.device, e.title, e.comment, e.candidate_name].join(" ").toLowerCase().includes(q)),
  );
  const by = countByKind(list);
  const head = `<p class="tc-muted">${list.length} записей${by.parts ? ` · экономия ЗЧ ${money(savings(list))}` : ""}</p>`;
  $("#tc-journal").innerHTML =
    head +
    (list.length
      ? `<div class="tc-list">${list
          .map((e) => {
            const mine = RIGHTS.lead || String(e.created_by || "").toLowerCase() === LOGIN.toLowerCase();
            return `<div class="tc-row">
              <div class="tc-row-main">
                <span class="tc-kind tc-kind-${e.kind}">${KINDS[e.kind]?.icon || ""} ${esc(KINDS[e.kind]?.short || e.kind)}</span>
                <span>${entrySummary(e)}</span>
                ${e.comment ? `<span class="tc-muted">${esc(e.comment)}</span>` : ""}
                <span class="tc-muted">${fmtDate(e.entry_date)}${RIGHTS.lead ? ` · ${esc(e.created_by)}` : ""}</span>
              </div>
              ${mine ? `<div class="tc-row-actions"><button type="button" class="tc-btn tc-btn-muted" data-edit="${e.id}">Править</button><button type="button" class="tc-btn tc-btn-muted" data-del="${e.id}">Удалить</button></div>` : ""}
            </div>`;
          })
          .join("")}</div>`
      : '<p class="tc-muted">Записей нет. Журнал — это то, что консультант отмечает кнопкой «+ Отметить» (справа внизу): вывел зависший ремонт, превратил отказ в ремонт, сэкономил на запчасти, проконсультировал, оценил кандидата, предложил идею недели, разобрал доработку. Из этих отметок считается его вклад по месяцам.</p>');
}

// ---------- «История» ----------
function renderHistory() {
  const months = [...STATE.payMonths].reverse();
  if (!months.length) {
    $("#tc-history").innerHTML = '<p class="tc-muted">Пока нет данных по месяцам.</p>';
    return;
  }
  $("#tc-history").innerHTML = `<table class="vtable tc-table">
    <thead><tr><th>Месяц</th><th>Выработка</th><th>Ступень</th><th>Оплата</th><th>Вклад, грн</th>${Object.values(KINDS)
      .map((k) => `<th title="${esc(k.label)}">${esc(k.short)}</th>`)
      .join("")}</tr></thead>
    <tbody>${months
      .map((m) => {
        const list = entriesIn(m.month);
        const by = countByKind(list);
        const bad = m.pay === null || m.pay === undefined;
        return `<tr class="tc-click ${bad ? "is-incomplete" : ""}" data-month="${m.month}"><td>${esc(monthLabel(m.month))}${m.in_progress ? " · идёт" : ""}</td><td>${money(m.total)}${bad ? ' <span class="tc-warn" title="' + esc((m.reasons || []).join("; ")) + '">⚠ неполные</span>' : ""}</td><td>${bad ? "—" : `${m.pct}%`}</td><td><b>${bad ? "—" : money(m.pay)}</b></td><td>${contribution(list) ? money(contribution(list)) : ""}</td>${Object.keys(KINDS)
          .map((k) => `<td>${by[k] || ""}</td>`)
          .join("")}</tr>`;
      })
      .join("")}</tbody></table>
    <p class="tc-muted">Нажмите на месяц — покажу, из каких листов и мастеров собрана сумма.</p>
    <div id="tc-month-details"></div>`;
}
function openMonthDetails(month) {
  const m = STATE.crm?.output?.months?.[month];
  const box = $("#tc-month-details");
  if (!box) return;
  if (!m) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = `<article class="card tc-details">
    <h3>${esc(monthLabel(month))}: ${money(m.total)} · ${m.count} строк</h3>
    ${m.complete === false ? `<p class="tc-warn">⚠ Данные неполные: ${esc((m.reasons || []).join("; "))}. Ступень и оплата за месяц не считаются.</p>` : '<p class="tc-good">Данные полные.</p>'}
    <div class="tc-grid2">
      <div><h4>Листы</h4><table class="vtable"><thead><tr><th>Лист</th><th>Период</th><th>Строк</th><th>Без суммы</th><th>Сумма</th></tr></thead><tbody>${(m.sheets || [])
        .map((s) => `<tr><td>${esc(s.title)}</td><td>${fmtDate(s.start)}–${fmtDate(s.end)}</td><td>${s.rows}</td><td>${s.null || ""}</td><td>${money(s.sum)}</td></tr>`)
        .join("")}</tbody></table></div>
      <div><h4>Мастера</h4><table class="vtable"><thead><tr><th>Мастер</th><th>Строк</th><th>Сумма</th></tr></thead><tbody>${(m.masters || [])
        .map((x) => `<tr><td>${esc(x.name)}</td><td>${x.rows}</td><td>${money(x.sum)}</td></tr>`)
        .join("")}</tbody></table></div>
    </div></article>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- «Настройки» ----------
function tiersText(tiers) {
  return tiers.map((t) => `${t.pct}%${t.from ? ` от ${num(t.from)}` : " всегда"}`).join(" · ");
}
function renderSettings() {
  const cur = monthKey();
  const versions = [...STATE.tiersVersions].reverse();
  $("#tc-tiers").innerHTML = `<div class="tc-list">${versions
    .map((v) => {
      const active = v.effective_from <= cur && !versions.some((x) => x.effective_from <= cur && x.effective_from > v.effective_from);
      return `<div class="tc-row ${active ? "is-active" : ""}">
        <div class="tc-row-main">
          <b>${v.effective_from <= "2000-12" ? "С самого начала" : `С ${esc(monthLabel(v.effective_from))}`}${active ? " · действует сейчас" : ""}</b>
          <span>${esc(tiersText(v.tiers))}</span>
          <span class="tc-muted">${esc(v.note || "")}${v.created_by && v.created_by !== "system" ? ` · ${esc(v.created_by)} ${fmtDate(v.created_at)}` : ""}</span>
        </div>
      </div>`;
    })
    .join("")}</div>`;
  if (RIGHTS.lead) {
    const form = $("#tc-tiers-form");
    if (!form.dataset.ready) {
      form.dataset.ready = "1";
      form.effective_from.value = cur;
      (STATE.tiersCurrent.length ? STATE.tiersCurrent : [{ from: 0, pct: 0.5 }]).forEach((t) => addTierRow(t));
    }
    $("#tc-log").innerHTML = STATE.log.length
      ? `<table class="vtable"><tbody>${STATE.log
          .slice(0, 100)
          .map((l) => `<tr><td>${fmtDateTime(l.at)}</td><td>${esc(l.login || "")}</td><td>${esc(l.action)}</td><td>${esc(l.text || "")}</td></tr>`)
          .join("")}</tbody></table>`
      : '<p class="tc-muted">Пусто.</p>';
  }
}
function addTierRow(t = { from: "", pct: "" }) {
  $("#tc-tier-rows").insertAdjacentHTML(
    "beforeend",
    `<div class="tc-tier-row">
      <label>от, грн <input type="number" class="tc-input" data-tf min="0" step="1000" value="${esc(t.from)}" /></label>
      <label>% <input type="number" class="tc-input" data-tp min="0" max="100" step="0.1" value="${esc(t.pct)}" /></label>
      <button type="button" class="tc-x" data-tier-del aria-label="Убрать">×</button>
    </div>`,
  );
}

// ---------- форма «Отметить» ----------
function field(name, label, html) {
  return `<label class="tc-field" data-f="${name}"><span>${label}</span>${html}</label>`;
}
function renderFormFields(kind, e = {}) {
  formKind = kind;
  if (!e.id) {
    try {
      localStorage.setItem("jarvis.pages.tech.kind", kind);
    } catch {
      /* нет хранилища */
    }
  }
  $$("#tc-kinds button").forEach((b) => b.classList.toggle("is-active", b.dataset.kind === kind));
  const ticketField = (req) =>
    field("ticket", `№ квитанции${req ? "" : " (если есть)"}`, `<input class="tc-input" name="ticket" inputmode="numeric" value="${esc(e.ticket || "")}" ${req ? "required" : ""} /><small class="tc-lookup" id="tc-lookup"></small>`);
  const device = field("device", "Устройство", `<input class="tc-input" name="device" maxlength="160" value="${esc(e.device || "")}" />`);
  const comment = field("comment", "Комментарий", `<textarea class="tc-input" name="comment" rows="2" maxlength="1000">${esc(e.comment || "")}</textarea>`);
  const date = field("entry_date", "Дата", `<input type="date" class="tc-input" name="entry_date" value="${esc(e.entry_date || todayKey())}" />`);
  const opts = (map, val) => Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === val ? "selected" : ""}>${esc(v)}</option>`).join("");
  let html = "";
  const orderSum = field("amount", "Сумма заказа, грн (идёт во вклад)", `<input class="tc-input" name="amount" inputmode="decimal" value="${esc(e.amount ?? "")}" />`);
  if (kind === "hung" || kind === "refusal") html = ticketField(true) + orderSum + device + comment + date;
  if (kind === "rework") html = ticketField(true) + device + comment + date;
  if (kind === "parts")
    html =
      ticketField(false) +
      device +
      field("amount", "Сэкономлено, грн", `<input class="tc-input" name="amount" inputmode="decimal" value="${esc(e.amount ?? "")}" required />`) +
      field("topic", "Как", `<select class="tc-input" name="topic"><option value="">—</option>${opts(PARTS_TOPICS, e.topic)}</select>`) +
      comment +
      date;
  if (kind === "consult")
    html = ticketField(false) + field("topic", "Тема", `<select class="tc-input" name="topic"><option value="">—</option>${opts(CONSULT_TOPICS, e.topic)}</select>`) + comment + date;
  if (kind === "candidate") {
    const list = STATE.candidates;
    html =
      field(
        "candidate_id",
        "Кандидат",
        `<select class="tc-input" name="candidate_id"><option value="">— другой (впишите имя) —</option>${list
          .map((c) => `<option value="${c.id}" ${Number(e.candidate_id) === c.id ? "selected" : ""}>${esc(c.name)}${c.rated ? " (оценён)" : ""}</option>`)
          .join("")}</select>`,
      ) +
      field("candidate_name", "Имя (если нет в списке)", `<input class="tc-input" name="candidate_name" maxlength="120" value="${esc(e.candidate_name || "")}" />`) +
      field(
        "rating",
        "Оценка",
        `<div class="tc-stars">${[1, 2, 3, 4, 5]
          .map((n) => `<label><input type="radio" name="rating" value="${n}" ${Number(e.rating) === n ? "checked" : ""} required /><span>${n}</span></label>`)
          .join("")}</div>`,
      ) +
      comment +
      date;
  }
  if (kind === "idea") {
    const ws = weekStart(todayKey());
    const exists = !e.id && STATE.entries.some((x) => x.kind === "idea" && String(x.entry_date) >= ws);
    html =
      (exists ? '<p class="tc-warn">На этой неделе идея уже записана — идея недели одна. Можно поправить её в журнале.</p>' : "") +
      field("title", "Идея", `<input class="tc-input" name="title" maxlength="200" value="${esc(e.title || "")}" required />`) +
      (RIGHTS.lead || e.id ? field("idea_status", "Статус", `<select class="tc-input" name="idea_status">${opts(IDEA_STATUSES, e.idea_status || "new")}</select>`) : "") +
      comment +
      date;
  }
  $("#tc-fields").innerHTML = html;
  const t = $("#tc-fields [name=ticket]");
  if (t) {
    t.addEventListener("input", () => lookupTicket(t.value));
    lookupTicket(t.value);
  }
}
function lookupTicket(v) {
  const box = $("#tc-lookup");
  if (!box) return;
  const tk = String(v || "").replace(/\D/g, "");
  const hit = tk ? STATE.crm?.tickets?.[tk] : null;
  if (!hit) {
    box.textContent = tk.length >= 4 ? "нет в справочнике (последние 4 месяца)" : "";
    return;
  }
  const [device, status, cost] = hit;
  box.textContent = `${device} · ${status}${cost ? ` · ${num(cost)} грн` : ""}`;
  const dev = $("#tc-fields [name=device]");
  if (dev && !dev.value) dev.value = device;
  const amt = $("#tc-fields [name=amount]");
  if (amt && !amt.value && cost && (formKind === "hung" || formKind === "refusal")) amt.value = cost;
}
function openForm(kind = "hung", e = {}) {
  editing = e.id ? e : null;
  $("#tc-form-title").textContent = editing ? "Правка записи" : "Новая запись";
  $("#tc-kinds").hidden = !!editing;
  $("#tc-err").hidden = true;
  renderFormFields(kind, e);
  $("#tc-sheet").showModal();
  const first = $("#tc-fields [name=ticket]") || $("#tc-fields [name=title]") || $("#tc-fields [name=amount]");
  if (first && !first.value) setTimeout(() => first.focus(), 50);
}
function readForm() {
  const f = $("#tc-form");
  const body = { kind: formKind };
  $$("[name]", f).forEach((el) => {
    if (el.type === "radio") {
      if (el.checked) body[el.name] = el.value;
    } else body[el.name] = el.value;
  });
  if (body.candidate_id) {
    const c = STATE.candidates.find((x) => String(x.id) === String(body.candidate_id));
    if (c && !body.candidate_name) body.candidate_name = c.name;
  }
  return body;
}

// ---------- отрисовка и события ----------
function renderAll() {
  if (!STATE) return;
  renderMonth();
  renderHints();
  renderJournal();
  renderHistory();
  renderSettings();
}
function setTab(tab) {
  activeTab = tab;
  $$(".mod-tab[data-tctab]").forEach((b) => b.classList.toggle("is-active", b.dataset.tctab === tab));
  $$(".tc-panel").forEach((p) => (p.hidden = p.id !== `tc-panel-${tab}`));
  try {
    localStorage.setItem("jarvis.pages.tech.tab", tab);
  } catch {
    /* нет хранилища — не страшно */
  }
  if (tab === "month") Object.values(charts).forEach((c) => c?.resize?.());
}

function bind() {
  $$(".mod-tab[data-tctab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tctab)));
  $("#tc-kinds").innerHTML = Object.entries(KINDS)
    .map(([k, v]) => `<button type="button" class="tc-kind-btn" data-kind="${k}">${v.icon} ${esc(v.short)}</button>`)
    .join("");
  $("#tc-kinds").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-kind]");
    if (b) renderFormFields(b.dataset.kind);
  });
  $("#tc-fab").addEventListener("click", () => openForm(formKind));
  $("#tc-close").addEventListener("click", () => $("#tc-sheet").close());
  $("#tc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = $("#tc-err");
    err.hidden = true;
    $("#tc-save").disabled = true;
    try {
      const body = readForm();
      if (editing) {
        delete body.kind;
        await mutate("PATCH", `/tech/entries/${editing.id}`, body);
      } else await mutate("POST", "/tech/entries", body);
      $("#tc-sheet").close();
    } catch (e) {
      err.hidden = false;
      err.textContent = e.message || String(e);
    } finally {
      $("#tc-save").disabled = false;
    }
  });
  document.addEventListener("click", async (ev) => {
    const t = ev.target.closest("button");
    if (!t) return;
    try {
      if (t.dataset.claim) await mutate("POST", "/tech/claims", { ticket: t.dataset.claim, on: t.dataset.on === "1" });
      else if (t.dataset.solve) openForm(t.dataset.kind, { ticket: t.dataset.solve, device: t.dataset.device, amount: t.dataset.amount || "" });
      else if (t.dataset.rate) openForm("candidate", { candidate_id: Number(t.dataset.rate) });
      else if (t.dataset.edit) {
        const e = STATE.entries.find((x) => String(x.id) === t.dataset.edit);
        if (e) openForm(e.kind, e);
      } else if (t.dataset.del) {
        if (!window.confirm("Удалить запись?")) return;
        await mutate("POST", `/tech/entries/${t.dataset.del}/delete`);
      } else if (t.hasAttribute("data-tier-del")) t.closest(".tc-tier-row")?.remove();
    } catch (e) {
      const banner = $("#tc-banner");
      banner.hidden = false;
      banner.textContent = e.message || String(e);
    }
  });
  ["#tc-j-month", "#tc-j-kind", "#tc-j-search"].forEach((s) => $(s).addEventListener("input", renderJournal));
  $("#tc-questions").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.target.closest("[data-qid]");
    if (!f) return;
    const btn = f.querySelector("button");
    btn.disabled = true;
    try {
      await mutate("POST", `/tech/questions/${f.dataset.qid}/answer`, { answer: f.answer.value, topic: f.topic.value });
    } catch (e) {
      window.alert(e.message || String(e));
      btn.disabled = false;
    }
  });
  $("#tc-history").addEventListener("click", (ev) => {
    const tr = ev.target.closest("tr[data-month]");
    if (tr) openMonthDetails(tr.dataset.month);
  });
  $("#tc-tier-add").addEventListener("click", () => addTierRow());
  $("#tc-tiers-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    const tiers = $$(".tc-tier-row", f)
      .map((r) => ({ from: $("[data-tf]", r).value, pct: $("[data-tp]", r).value }))
      .filter((x) => x.from !== "" && x.pct !== "");
    try {
      await mutate("PUT", "/tech/tiers", { effective_from: f.effective_from.value, tiers, note: f.note.value });
      f.note.value = "";
    } catch (e) {
      window.alert(e.message || String(e));
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  const a = auth();
  if (!a?.session?.() || !a.hasAccess(a.session().access, "processes.tech")) return;
  bind();
  let saved = "";
  try {
    saved = localStorage.getItem("jarvis.pages.tech.tab") || "";
  } catch {
    saved = "";
  }
  setTab(["month", "hints", "journal", "history", "settings"].includes(saved) ? saved : "month");
  await loadAll();
});
