/* global Chart */

const $ = (sel) => document.querySelector(sel);
let DATA = null;
let BRANCH_KPI = null;
let REVIEWS_STATS = null;
let BUFFER_QUALITY = null;
let LOGISTICS = null;
let rsOutcomesChart = null;
let rsGoogleChart = null;
let rsGoogleDynChart = null;
let rsCallsDynChart = null;
let moneyChart = null;
let volumeChart = null;
let whoChart = null;
let debtChart = null;
let bkCharts = {};
let bqCharts = {};

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtMoney(n) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  return new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 }).format(Number(n));
}

function fmtPct(ratio) {
  if (ratio == null || Number.isNaN(Number(ratio))) return "—";
  return `${(Number(ratio) * 100).toFixed(1)}%`;
}

function shortLabel(title) {
  const t = String(title || "").replace(/^!/, "");
  const m = t.match(/^(\d{6,8})\((\d{2}-\d{2})\)$/);
  if (!m) return t;
  const head = m[1];
  const range = m[2];
  if (head.length >= 8) return `${head.slice(4, 6)}.${head.slice(6, 8)}`;
  return `${head.slice(4, 6)}/${head.slice(2, 4)} · ${range}`;
}

let debtSort = { key: "flag", dir: 1 };
/** work | pending | rework — какой блок сейчас листаем */
let debtQueueMode = "work";
const DEBT_PROGRESS_KEY = "jarvis.vyrobotka.debt.progress";
/**
 * Пропуск — только на текущий проход очереди (сбрасывается при новом открытии блока).
 * Отложить — в localStorage, не в очереди, в таблице бирюзовым внизу.
 */
const debtPassSkipped = { work: new Set(), pending: new Set(), rework: new Set() };
const debtDeferred = new Set();
/** ticket → ISO времени отправки решения (нужно, чтобы не сбрасывать при старом rework в снимке) */
const debtDecidedAt = new Map();

function debtFlagRank(flag) {
  const order = { red: 0, mismatch: 1, yellow: 2, open: 3 };
  return order[flag] ?? 9;
}

function debtIsDeferred(ticket) {
  return debtDeferred.has(String(ticket));
}

function debtIsDecided(ticket) {
  return debtDecidedAt.has(String(ticket));
}

function debtProgressLoad() {
  for (const k of Object.keys(debtPassSkipped)) debtPassSkipped[k].clear();
  debtDeferred.clear();
  debtDecidedAt.clear();
  try {
    const raw = localStorage.getItem(DEBT_PROGRESS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    for (const t of data.deferred || []) debtDeferred.add(String(t));
    // миграция: старые persistent skipped → отложенные
    if (!data.deferred && data.skipped) {
      if (typeof data.skipped === "object" && !Array.isArray(data.skipped)) {
        for (const mode of ["work", "pending", "rework"]) {
          for (const t of data.skipped[mode] || []) debtDeferred.add(String(t));
        }
      } else {
        for (const t of data.skipped || []) debtDeferred.add(String(t));
      }
    }
    if (data.decided_at && typeof data.decided_at === "object") {
      for (const [t, at] of Object.entries(data.decided_at)) {
        if (t) debtDecidedAt.set(String(t), String(at || new Date().toISOString()));
      }
    } else {
      const fallbackAt = data.saved_at || new Date().toISOString();
      for (const t of data.decided || []) debtDecidedAt.set(String(t), fallbackAt);
    }
    if (data.queueMode === "pending" || data.queueMode === "rework" || data.queueMode === "work") {
      debtQueueMode = data.queueMode;
    }
  } catch {
    /* ignore */
  }
}

function debtProgressSave() {
  try {
    localStorage.setItem(
      DEBT_PROGRESS_KEY,
      JSON.stringify({
        v: 4,
        exported_at: DATA?.exported_at || null,
        deferred: [...debtDeferred],
        decided: [...debtDecidedAt.keys()],
        decided_at: Object.fromEntries(debtDecidedAt),
        queueMode: debtQueueMode,
        saved_at: new Date().toISOString(),
      }),
    );
  } catch {
    /* ignore */
  }
}

/** Подчистить прогресс под актуальный снимок (после модерации/экспорта). */
function debtProgressReconcile() {
  const byTicket = new Map(
    (DATA?.debt_table || []).map((r) => [String(r.ticket || ""), r]),
  );
  const snapAt = Date.parse(DATA?.exported_at || "") || 0;
  for (const t of [...debtDeferred]) {
    if (!byTicket.has(t)) debtDeferred.delete(t);
  }
  for (const t of [...debtDecidedAt.keys()]) {
    const row = byTicket.get(t);
    if (!row) {
      debtDecidedAt.delete(t);
      continue;
    }
    const ds = String(row.decision_status || "");
    // снимок уже с pending из Jarvis — локальный маркер лишний
    if (ds === "pending") {
      debtDecidedAt.delete(t);
      continue;
    }
    // admin вернул на доработку только если снимок НОВЕЕ нашего решения
    if (ds === "rework") {
      const decidedMs = Date.parse(debtDecidedAt.get(t) || "") || 0;
      if (snapAt && decidedMs && snapAt > decidedMs) {
        debtDecidedAt.delete(t);
        debtDeferred.delete(t);
      }
      // иначе: отправили с «доработать», data.json ещё старый — не трогаем
    }
  }
  debtProgressSave();
}

/** Pending из снимка + локально отправленные (пока data.json не обновили). */
function debtPendingTicketIds() {
  const ids = new Set();
  for (const r of DATA?.debt_table || []) {
    const t = String(r.ticket || "");
    if (!t) continue;
    if (String(r.decision_status || "") === "pending") ids.add(t);
    else if (debtIsDecided(t)) ids.add(t);
  }
  return ids;
}

function debtRowInMainTable(row) {
  const t = String(row?.ticket || "");
  if (!t) return false;
  if (debtIsDecided(t)) return false;
  const ds = String(row?.decision_status || "");
  if (ds === "closed") return false;
  // отложенные показываем в таблице (голубым внизу), даже если pending
  if (debtDeferred.has(t)) return true;
  if (ds === "pending") return false;
  return true;
}

function debtBrowseTicketList(mode = debtQueueMode) {
  const passSkip = debtPassSkipped[mode] || new Set();
  return (DATA?.debt_table || [])
    .filter((r) => {
      const t = String(r.ticket || "");
      if (!t) return false;
      if (debtDeferred.has(t)) return false;
      if (passSkip.has(t)) return false;
      const ds = String(r.decision_status || "");
      if (mode === "pending") {
        return ds === "pending" || debtIsDecided(t);
      }
      if (mode === "rework") return ds === "rework" && !debtIsDecided(t);
      return debtRowInMainTable(r);
    })
    .map((r) => String(r.ticket || ""));
}

function debtMarkDecided(ticket) {
  const t = String(ticket);
  debtDecidedAt.set(t, new Date().toISOString());
  debtDeferred.delete(t);
  for (const mode of Object.keys(debtPassSkipped)) debtPassSkipped[mode].delete(t);
  const row = (DATA?.debt_table || []).find((r) => String(r.ticket) === t);
  if (row) row.decision_status = "pending";
  debtProgressSave();
}

/** Пропуск только до конца текущего прохода очереди. */
function debtMarkPassSkipped(ticket) {
  const mode = debtQueueMode;
  if (!debtPassSkipped[mode]) debtPassSkipped[mode] = new Set();
  debtPassSkipped[mode].add(String(ticket));
}

/** Отложить — переживает F5 и новое открытие блока. */
function debtMarkDeferred(ticket) {
  const t = String(ticket);
  debtDeferred.add(t);
  for (const mode of Object.keys(debtPassSkipped)) debtPassSkipped[mode].delete(t);
  debtProgressSave();
}

function debtClearDeferred() {
  debtDeferred.clear();
  debtProgressSave();
  renderDebt();
}

/** Следующая квитанция после current в текущем блоке. */
function debtNextBrowseTicket(current, mode = debtQueueMode) {
  const eligible = new Set(debtBrowseTicketList(mode));
  eligible.delete(String(current));
  if (!eligible.size) return null;
  const ordered = (DATA?.debt_table || [])
    .map((r) => String(r.ticket || ""))
    .filter(Boolean);
  const start = ordered.indexOf(String(current));
  const from = start >= 0 ? start + 1 : 0;
  for (let i = from; i < ordered.length; i++) {
    if (eligible.has(ordered[i])) return ordered[i];
  }
  for (let i = 0; i < from; i++) {
    if (eligible.has(ordered[i])) return ordered[i];
  }
  return null;
}

function startDebtQueue(mode) {
  debtQueueMode = mode || "work";
  // «Пропустить» сбрасывается при каждом новом открытии блока
  debtPassSkipped[debtQueueMode] = new Set();
  debtProgressSave();
  const list = debtBrowseTicketList(debtQueueMode);
  if (!list.length) {
    const labels = { pending: "на модерации", rework: "на доработке", work: "к обработке" };
    const deferredHere = (DATA?.debt_table || []).filter((r) => {
      const t = String(r.ticket || "");
      if (!debtDeferred.has(t)) return false;
      const ds = String(r.decision_status || "");
      if (debtQueueMode === "pending") return ds === "pending";
      if (debtQueueMode === "rework") return ds === "rework";
      return debtRowInMainTable(r);
    }).length;
    const hint = deferredHere
      ? `\n(${deferredHere} отложено — нажмите «Вернуть отложенные»)`
      : "";
    alert(`Нет квитанций «${labels[debtQueueMode] || debtQueueMode}».${hint}`);
    return;
  }
  openDebtModal(list[0]);
}

function debtFlagMeta(flag, decisionStatus, ticket) {
  if (ticket && debtIsDeferred(ticket)) {
    return { label: "отложено", cls: "is-debt-deferred", chip: "is-deferred" };
  }
  const ds = String(decisionStatus || "");
  if (ds === "pending") return { label: "решение", cls: "is-debt-pending", chip: "is-ok" };
  if (ds === "rework") return { label: "доработать", cls: "is-debt-rework", chip: "is-miss" };
  const f = String(flag || "");
  if (f === "red") return { label: "красный", cls: "is-debt-red", chip: "is-bad" };
  if (f === "yellow") return { label: "жёлтый", cls: "is-debt-yellow", chip: "is-ok" };
  if (f === "mismatch") return { label: "разница", cls: "is-debt-mismatch", chip: "is-bad" };
  if (f === "open") return { label: "CRM", cls: "is-debt-open", chip: "" };
  return { label: "—", cls: "", chip: "" };
}

function debtDecisionCodes() {
  return (
    DATA?.debt_inbox?.decision_codes || {
      mgmt_ok: "закрыть с разрешения руководства",
      paid_fact: "оплата по факту была",
      no_pay: "оплаты не было и не будет",
    }
  );
}

function vitrineLogin() {
  try {
    return window.JarvisVitrineAuth?.session()?.login || "";
  } catch {
    return "";
  }
}

function debtSortValue(row, key) {
  if (key === "ticket") return String(row.ticket || "");
  if (key === "crm_status") return String(row.crm_status || "");
  if (key === "flag" || key === "flag_reason") return debtFlagRank(row.flag);
  if (key === "sheet_debt") return Number(row.sheet_debt) || 0;
  if (key === "crm_debt") return Number(row.crm_debt) || 0;
  if (key === "crm_paid") return Number(row.crm_paid) || 0;
  if (key === "report_amount") return Number(row.report_amount) || 0;
  return Number(row.crm_debt || row.sheet_debt) || 0;
}

function fmtDay(day) {
  const m = String(day || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(day || "—");
}

function closeDebtModal() {
  document.getElementById("debt-order-modal")?.remove();
}

function openDebtModal(ticket) {
  if (!ticket) return;
  closeDebtModal();
  const table = DATA?.debt_table || [];
  const row = table.find((r) => String(r.ticket) === String(ticket));
  if (!row) return;
  const displayStatus = debtIsDecided(ticket) ? "pending" : row.decision_status;
  const flagMeta = debtFlagMeta(row.flag, displayStatus, row.ticket);
  const codes = debtDecisionCodes();
  const feed = Array.isArray(row.live_feed) ? row.live_feed : [];
  const feedAt = row.crm_feed_at
    ? `<span class="debt-feed-cached">кэш ${escapeHtml(String(row.crm_feed_at).slice(0, 19).replace("T", " "))}</span>`
    : `<span class="debt-feed-cached">лента не в снимке</span>`;
  const feedHtml = feed.length
    ? feed
        .map(
          (f) => `<article class="debt-feed-item">
            <header><time>${escapeHtml(f.date || "")}</time><span>${escapeHtml(f.author || "")}</span></header>
            <p>${escapeHtml(f.text || "")}</p>
          </article>`,
        )
        .join("")
    : `<p class="debt-feed-empty">${row.crm_feed_at ? "Комментариев в CRM нет" : "Лента ещё не сохранена при сверке"}</p>`;
  const crmLink = row.crm_url
    ? `<a class="debt-order-crm-link" href="${escapeHtml(row.crm_url)}" target="_blank" rel="noopener">Открыть в CRM ↗</a>`
    : "";
  const opts = Object.entries(codes)
    .map(
      ([code, label]) =>
        `<option value="${escapeHtml(code)}"${row.decision_code === code ? " selected" : ""}>${escapeHtml(label)}</option>`,
    )
    .join("");
  // решение уходит в ящик дебиторки через облако витрины по входу (ключ записи в браузер не попадает)
  const cloudReady = !!window.JarvisVitrineAuth?.feedbackToken?.();
  const overlay = document.createElement("div");
  overlay.id = "debt-order-modal";
  overlay.className = "debt-order-overlay";
  overlay.innerHTML = `<div class="debt-order-card">
    <div class="debt-order-head">
      <div>
        <p class="debt-order-kicker">Дебиторка · ${
          debtQueueMode === "pending"
            ? "на модерации"
            : debtQueueMode === "rework"
              ? "доработать"
              : "карточка"
        }</p>
        <h2>№${escapeHtml(row.ticket)}</h2>
        <p class="debt-order-status-line">
          <span class="debt-order-status">${escapeHtml(row.crm_status || "—")}</span>
          <span class="chip ${flagMeta.chip}">${escapeHtml(flagMeta.label)}</span>
        </p>
      </div>
      <div class="debt-order-head-actions">
        ${crmLink}
        <button type="button" class="debt-close-btn" data-close>Закрыть</button>
      </div>
    </div>
    ${
      row.flag_reason
        ? `<div class="debt-order-reason ${flagMeta.cls}">${escapeHtml(row.flag_reason)}</div>`
        : ""
    }
    <div class="debt-order-grid">
      <section class="debt-order-panel">
        <h3>CRM</h3>
        <dl>
          <div><dt>Стоимость</dt><dd>${fmtMoney(row.crm_total)}</dd></div>
          <div><dt>Оплачено</dt><dd>${fmtMoney(row.crm_paid)}</dd></div>
          <div><dt>Долг</dt><dd class="is-emphasis">${fmtMoney(row.crm_debt)}</dd></div>
        </dl>
      </section>
      <section class="debt-order-panel">
        <h3>Отчёт мастера</h3>
        <dl>
          <div><dt>Мастер</dt><dd>${escapeHtml(row.master || "—")}</dd></div>
          <div><dt>Лист</dt><dd>${escapeHtml(row.sheet_title || "—")}</dd></div>
          <div><dt>Долг в отчёте</dt><dd class="is-emphasis">${fmtMoney(row.sheet_debt)}</dd></div>
          <div><dt>ЗП мастеру</dt><dd>${fmtMoney(row.report_amount)}</dd></div>
        </dl>
      </section>
    </div>
    <section class="debt-order-decision">
      <h3>Решение</h3>
      ${
        displayStatus
          ? `<p class="debt-order-decision-hint">Сейчас: <strong>${escapeHtml(displayStatus)}</strong>
             ${row.decision_code ? ` · ${escapeHtml(codes[row.decision_code] || row.decision_code)}` : ""}</p>`
          : ""
      }
      <div class="debt-decision-row">
        <button type="button" class="debt-close-btn" data-skip title="Только до конца этого прохода; при новом открытии блока снова в очереди">Пропустить</button>
        <button type="button" class="debt-defer-btn" data-defer title="Убрать из очереди до «Вернуть отложенные»">Отложить</button>
        <select data-decision-select>
          <option value="">— выбрать решение —</option>
          ${opts}
        </select>
      </div>
      <p class="debt-order-decision-hint" data-decision-status></p>
    </section>
    <section class="debt-order-feed">
      <h3>Комментарии CRM <span>${feed.length}</span> ${feedAt}</h3>
      <div class="debt-feed-list">${feedHtml}</div>
    </section>
  </div>`;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeDebtModal();
  });
  overlay.querySelector("[data-close]")?.addEventListener("click", () => {
    debtQueueMode = "work";
    debtProgressSave();
    closeDebtModal();
  });
  const goNextInQueue = () => {
    const next = debtNextBrowseTicket(ticket);
    if (next) openDebtModal(next);
    else {
      debtQueueMode = "work";
      debtProgressSave();
      closeDebtModal();
      renderDebt();
    }
  };
  overlay.querySelector("[data-skip]")?.addEventListener("click", () => {
    debtMarkPassSkipped(ticket);
    goNextInQueue();
  });
  overlay.querySelector("[data-defer]")?.addEventListener("click", () => {
    debtMarkDeferred(ticket);
    renderDebt();
    goNextInQueue();
  });
  overlay.querySelector("[data-decision-select]")?.addEventListener("change", async (ev) => {
    const code = ev.target.value;
    const statusEl = overlay.querySelector("[data-decision-status]");
    if (!code) return;
    if (!cloudReady) {
      if (statusEl) statusEl.textContent = "Нет входа в облако — выйдите и войдите на витрину заново.";
      ev.target.value = row.decision_code || "";
      return;
    }
    if (statusEl) statusEl.textContent = "Отправка…";
    try {
      const res = await window.JarvisVitrineAuth.cloudFetch("/debt-inbox/decision", "POST", {
        ticket: String(ticket),
        decision_code: code,
        decision_by: vitrineLogin() || undefined,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message || j.error || res.statusText);
      window.JarvisVitrineAuth?.track?.("change", "Дебиторка", `решение по заказу №${ticket}`, ev.target.selectedOptions?.[0]?.textContent || code);
      const next = debtNextBrowseTicket(ticket);
      debtMarkDecided(ticket);
      renderDebt();
      if (next) openDebtModal(next);
      else {
        debtQueueMode = "work";
        debtProgressSave();
        closeDebtModal();
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
      ev.target.value = row.decision_code || "";
    }
  });
  document.body.appendChild(overlay);
}

function initDebtSort() {
  const table = $("#table-debt");
  if (!table || table.dataset.sortReady) return;
  table.dataset.sortReady = "1";
  table.querySelectorAll("th[data-debt-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-debt-sort");
      if (!key) return;
      if (debtSort.key === key) debtSort.dir *= -1;
      else {
        debtSort.key = key;
        debtSort.dir = 1;
      }
      renderDebt();
    });
  });
}

function destroyCharts() {
  moneyChart?.destroy();
  volumeChart?.destroy();
  debtChart?.destroy();
  whoChart?.destroy();
  moneyChart = volumeChart = debtChart = whoChart = null;
}

function lineDefaults() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: {
        position: "bottom",
        labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 }, padding: 12 },
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(28,36,48,0.06)" },
        ticks: { maxRotation: 40, autoSkip: true, maxTicksLimit: 12, font: { size: 10 }, color: "#5d6b7c" },
      },
    },
  };
}

function setTab(tab) {
  if (tab === "reviews") {
    location.href = "../reviews/";
    return;
  }
  if (tab === "outsource") {
    location.href = "../outsource/";
    return;
  }
  if (tab === "clients") {
    location.href = "../clients/";
    return;
  }
  if (tab === "diag") {
    location.href = "../diag/";
    return;
  }
  if (tab === "tech") {
    location.href = "../tech/";
    return;
  }
  if (tab === "schedule") {
    location.href = "../schedule/";
    return;
  }
  if (tab === "monitor") {
    location.href = "../monitor/";
    return;
  }
  document.querySelectorAll(".mod-tab").forEach((btn) => {
    const on = btn.getAttribute("data-tab") === tab;
    btn.classList.toggle("is-active", on);
  });
  window.JarvisVitrineAuth?.setActiveNav?.(`processes.${tab}`);
  document.querySelectorAll("main .panel").forEach((panel) => {
    const on = panel.id === `panel-${tab}`;
    panel.hidden = !on;
    panel.classList.toggle("is-active", on);
  });
  if (tab === "reviews_stats") {
    requestAnimationFrame(() => renderReviewsStats(REVIEWS_STATS));
  }
  if (tab === "buffer_quality") {
    requestAnimationFrame(() => renderBufferQuality(BUFFER_QUALITY));
  }
  if (tab === "logistics") {
    requestAnimationFrame(() => renderLogistics(LOGISTICS));
  }
  try {
    localStorage.setItem("jarvis.pages.vyrobotka.tab", tab);
  } catch {
    /* ignore */
  }
  requestAnimationFrame(() => {
    moneyChart?.resize();
    volumeChart?.resize();
    whoChart?.resize();
    debtChart?.resize();
    Object.values(bkCharts).forEach((c) => {
      try {
        c.resize();
      } catch {
        /* ignore */
      }
    });
    Object.values(bqCharts).forEach((c) => {
      try {
        c.resize();
      } catch {
        /* ignore */
      }
    });
  });
}

// ---------- фильтр по месяцу (Досогласования) ----------
const UPSELL_MONTH_KEY = "jarvis.upsell.month";
const MONTHS_RU = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
let upsellAllSheets = [];

/** Месяц листа: первые 6 цифр sort_ym (как в названии листа, например 202610…). */
function upsellMonthKey(s) {
  const ym = String(s?.sort_ym || "").slice(0, 6);
  return /^\d{6}$/.test(ym) ? ym : "";
}
function upsellMonthLabel(key) {
  const m = Number(key.slice(4, 6));
  return `${MONTHS_RU[m - 1] || key.slice(4, 6)} ${key.slice(0, 4)}`;
}
function upsellSelectedMonth() {
  try {
    return localStorage.getItem(UPSELL_MONTH_KEY) || "";
  } catch {
    return "";
  }
}
/** Пустой лист (0 квитанций) — не заполнен или не разобран: на графиках разрыв, а не провал в 0. */
const upsellEmpty = (s) => !(Number(s?.tickets_count) > 0);
const upsellVal = (s, v) => (upsellEmpty(s) ? null : v);

function renderUpsellFilter(sheets) {
  upsellAllSheets = sheets || [];
  const sel = $("#upsell-month");
  if (!sel) return upsellAllSheets;
  const months = [...new Set(upsellAllSheets.map(upsellMonthKey).filter(Boolean))].sort().reverse();
  let cur = upsellSelectedMonth();
  if (cur && !months.includes(cur)) cur = "";
  sel.innerHTML =
    `<option value="">Все месяцы</option>` +
    months.map((m) => `<option value="${m}" ${m === cur ? "selected" : ""}>${upsellMonthLabel(m)}</option>`).join("");
  if (!sel.dataset.bound) {
    sel.dataset.bound = "1";
    sel.addEventListener("change", () => {
      try {
        localStorage.setItem(UPSELL_MONTH_KEY, sel.value);
      } catch {
        /* ignore */
      }
      renderUpsell(upsellAllSheets);
    });
  }
  const picked = cur ? upsellAllSheets.filter((s) => upsellMonthKey(s) === cur) : upsellAllSheets;
  const emptyN = picked.filter(upsellEmpty).length;
  const note = $("#upsell-filter-note");
  if (note) {
    note.textContent = `${picked.length} нед.${emptyN ? ` · без данных: ${emptyN} (лист не заполнен или не подтянулся)` : ""}`;
  }
  return picked;
}

function renderUpsell(sheetsAll) {
  const empty = $("#upsell-empty");
  const body = $("#upsell-body");
  const sheets = sheetsAll?.length ? renderUpsellFilter(sheetsAll) : sheetsAll;
  const monthPicked = Boolean(upsellSelectedMonth()) && sheets !== sheetsAll;
  if (!sheets?.length) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;

  const last = sheets[sheets.length - 1];
  const totalTickets = sheets.reduce((a, s) => a + (Number(s.tickets_count) || 0), 0);
  const totalUpsell = sheets.reduce((a, s) => a + (Number(s.upsell_sum) || 0), 0);
  const totalUpsellN = sheets.reduce((a, s) => a + (Number(s.upsell_count) || 0), 0);
  const totalReport = sheets.reduce((a, s) => a + (Number(s.report_sum) || 0), 0);

  const kpis = $("#upsell-kpis");
  if (kpis) {
    kpis.innerHTML = [
      ["Листов", String(sheets.length), last?.sheet_title || ""],
      ["Квитанций", fmtMoney(totalTickets), monthPicked ? "за месяц" : "все недели"],
      ["Σ досогл.", fmtMoney(totalUpsell), `${totalUpsellN} шт.`],
      ["Σ в отчёте", fmtMoney(totalReport), "мастера"],
      ["Посл. ср.", fmtMoney(last?.avg_upsell), last?.sheet_title || ""],
      ["Посл. доля", fmtPct(last?.upsell_ratio), ""],
    ]
      .map(
        ([l, v, h]) => `<div class="kpi"><span class="kpi-label">${escapeHtml(l)}</span>
        <span class="kpi-value">${escapeHtml(v)}</span>
        <span class="kpi-hint">${escapeHtml(h)}</span></div>`
      )
      .join("");
  }

  const tbody = $("#tbody-upsell");
  if (tbody) {
    tbody.innerHTML = sheets
      .map(
        (s) => upsellEmpty(s)
          ? `<tr class="is-empty-week">
          <td>${escapeHtml(s.sheet_title)}</td>
          <td colspan="6">нет данных — лист не заполнен или не подтянулся</td>
        </tr>`
          : `<tr>
          <td>${escapeHtml(s.sheet_title)}</td>
          <td>${fmtMoney(s.avg_upsell)}</td>
          <td>${fmtMoney(s.upsell_sum)}</td>
          <td>${s.upsell_count ?? 0}</td>
          <td>${fmtPct(s.upsell_ratio)}</td>
          <td>${s.tickets_count ?? 0}</td>
          <td>${fmtMoney(s.report_sum)}</td>
        </tr>`
      )
      .join("");
  }

  const labels = sheets.map((s) => shortLabel(s.sheet_title));
  const base = lineDefaults();
  const line = { tension: 0.3, spanGaps: true, pointRadius: 2, borderWidth: 2.25, backgroundColor: "transparent" };

  const moneyCanvas = $("#chart-money");
  if (moneyCanvas && typeof Chart !== "undefined") {
    moneyChart?.destroy();
    moneyChart = new Chart(moneyCanvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            ...line,
            label: "Ср. досогласование",
            data: sheets.map((s) => upsellVal(s, s.avg_upsell)),
            borderColor: "#0f6e56",
            yAxisID: "yAvg",
          },
          {
            ...line,
            label: "Σ досогласований",
            data: sheets.map((s) => upsellVal(s, s.upsell_sum)),
            borderColor: "#c45c26",
            yAxisID: "y",
          },
          {
            ...line,
            label: "Σ в отчёте",
            data: sheets.map((s) => upsellVal(s, s.report_sum)),
            borderColor: "#1a5f8a",
            yAxisID: "y",
          },
        ],
      },
      options: {
        ...base,
        scales: {
          ...base.scales,
          y: {
            beginAtZero: true,
            position: "left",
            title: { display: true, text: "Σ", color: "#5d6b7c", font: { size: 11 } },
            ticks: { callback: (v) => fmtMoney(v), color: "#5d6b7c", font: { size: 10 } },
            grid: { color: "rgba(28,36,48,0.07)" },
          },
          yAvg: {
            beginAtZero: true,
            position: "right",
            title: { display: true, text: "Ср.", color: "#0f6e56", font: { size: 11 } },
            grid: { drawOnChartArea: false },
            ticks: { callback: (v) => fmtMoney(v), color: "#0f6e56", font: { size: 10 } },
          },
        },
      },
    });
  }

  const volumeCanvas = $("#chart-volume");
  if (volumeCanvas && typeof Chart !== "undefined") {
    volumeChart?.destroy();
    volumeChart = new Chart(volumeCanvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          { ...line, label: "Кол-во досогл.", data: sheets.map((s) => upsellVal(s, s.upsell_count)), borderColor: "#6b4f9a", yAxisID: "y" },
          { ...line, label: "Квитанций", data: sheets.map((s) => upsellVal(s, s.tickets_count)), borderColor: "#5d6b7c", yAxisID: "y" },
          {
            ...line,
            label: "Доля, %",
            data: sheets.map((s) => (upsellEmpty(s) || s.upsell_ratio == null ? null : Number(s.upsell_ratio) * 100)),
            borderColor: "#a12828",
            borderDash: [5, 4],
            yAxisID: "y1",
          },
        ],
      },
      options: {
        ...base,
        scales: {
          ...base.scales,
          y: { beginAtZero: true, position: "left", grid: { color: "rgba(28,36,48,0.07)" }, ticks: { color: "#5d6b7c", font: { size: 10 } } },
          y1: {
            beginAtZero: true,
            max: 100,
            position: "right",
            grid: { drawOnChartArea: false },
            ticks: { color: "#5d6b7c", font: { size: 10 }, callback: (v) => `${v}%` },
          },
        },
      },
    });
  }
  renderUpsellWho();
}

// ---------- Кто проводил досогласования ----------
const WHO_COLORS = ["#2f6f4f", "#6b4f9a", "#c0612b", "#2b6ca3", "#a12828", "#8a7a1f", "#4f8a8b"];
const WHO_OTHER = "Другие";
const WHO_NONE = "Не определено";
let whoShowAll = false;

function weekStart(iso) {
  const d = new Date(`${iso}T00:00:00`);
  const wd = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - wd);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function renderUpsellWho() {
  const card = $("#upsell-who-card");
  const data = DATA?.upsell_who;
  // повтор «квитанция +сумма» в тот же день (переслали в ТГ ещё раз) — одно досогласование
  const seenWho = new Set();
  const all = (data?.rows || []).filter((r) => {
    const k = `${r.date}|${r.ticket}|${r.amount}`;
    if (seenWho.has(k)) return false;
    seenWho.add(k);
    return true;
  });
  if (!card) return;
  card.hidden = !all.length;
  if (!all.length) return;
  const month = upsellSelectedMonth();
  const rows = month ? all.filter((r) => String(r.date || "").slice(0, 7).replace("-", "") === month) : all;
  const label = (r) => r.who || WHO_NONE;

  const byWho = new Map();
  for (const r of rows) {
    const k = label(r);
    const a = byWho.get(k) || { n: 0, sum: 0, other: 0 };
    a.n += 1;
    a.sum += Number(r.amount) || 0;
    if (r.who && !r.same) a.other += 1;
    byWho.set(k, a);
  }
  const ranked = [...byWho.entries()].filter(([k]) => k !== WHO_NONE).sort((a, b) => b[1].n - a[1].n);
  const top = ranked.slice(0, WHO_COLORS.length - 1).map(([k]) => k);
  const groupOf = (r) => (!r.who ? WHO_NONE : top.includes(r.who) ? r.who : WHO_OTHER);
  const groups = [...top, ...(ranked.length > top.length ? [WHO_OTHER] : []), ...(byWho.has(WHO_NONE) ? [WHO_NONE] : [])];

  const msgs = data.stats?.by_month || {};
  const msgN = month ? msgs[month] || 0 : Object.values(msgs).reduce((a, b) => a + b, 0);
  const sure = rows.filter((r) => r.method === "call_edit").length;
  const note = $("#upsell-who-note");
  if (note) {
    note.textContent =
      `Разобрано ${rows.length}${msgN ? ` из ${msgN} сообщений «+сумма» в ТГ` : ""}${month ? ` за ${upsellMonthLabel(month).toLowerCase()}` : ""}` +
      ` · уверенно (звонок → правка): ${sure}` +
      (data.updated_at ? ` · обновлено ${new Date(data.updated_at).toLocaleString("ru-RU")}` : "");
  }

  const weeks = [...new Set(rows.map((r) => weekStart(r.date)))].sort();
  const canvas = $("#chart-upsell-who");
  if (canvas && typeof Chart !== "undefined") {
    whoChart?.destroy();
    const base = lineDefaults();
    whoChart = new Chart(canvas, {
      type: "bar",
      data: {
        labels: weeks.map((w) => {
          const e = new Date(`${w}T00:00:00`);
          e.setDate(e.getDate() + 6);
          return `${w.slice(8, 10)}.${w.slice(5, 7)}–${String(e.getDate()).padStart(2, "0")}.${String(e.getMonth() + 1).padStart(2, "0")}`;
        }),
        datasets: groups.map((g, i) => ({
          label: g,
          data: weeks.map((w) => rows.filter((r) => groupOf(r) === g && weekStart(r.date) === w).length),
          backgroundColor: g === WHO_NONE ? "#c9ced6" : g === WHO_OTHER ? "#9aa5b1" : WHO_COLORS[i % WHO_COLORS.length],
          stack: "who",
        })),
      },
      options: {
        ...base,
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { color: "#5d6b7c", font: { size: 10 } } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0, color: "#5d6b7c", font: { size: 10 } }, grid: { color: "rgba(28,36,48,0.07)" } },
        },
      },
    });
  }

  const total = rows.length || 1;
  const tb = $("#tbody-upsell-who");
  if (tb) {
    tb.innerHTML = [...ranked, ...(byWho.has(WHO_NONE) ? [[WHO_NONE, byWho.get(WHO_NONE)]] : [])]
      .map(
        ([k, a]) => `<tr>
          <td>${k === WHO_NONE ? `<span class="muted">${WHO_NONE}</span>` : escapeHtml(k)}</td>
          <td>${a.n}</td>
          <td>${fmtMoney(a.sum)}</td>
          <td>${fmtPct(a.n / total)}</td>
          <td>${k === WHO_NONE ? "—" : a.other}</td>
        </tr>`,
      )
      .join("");
  }

  const methods = data.methods || {};
  const onlyMismatch = $("#upsell-who-mismatch")?.checked;
  const filtered = rows.filter((r) => !onlyMismatch || (r.who && !r.same));
  const list = whoShowAll ? filtered : filtered.slice(0, 20);
  const tl = $("#tbody-upsell-who-list");
  if (tl) {
    tl.innerHTML = list.length
      ? list
          .map(
            (r) => `<tr class="${r.who && !r.same ? "is-mismatch" : ""}">
          <td>${escapeHtml(fmtDateRu(r.date))}</td>
          <td>${escapeHtml(r.ticket)}</td>
          <td>${fmtMoney(r.amount)}</td>
          <td>${escapeHtml(r.tg || "—")}</td>
          <td>${r.who ? escapeHtml(r.who) : `<span class="muted">${WHO_NONE}</span>`}</td>
          <td><span class="muted">${escapeHtml(methods[r.method] || r.method || "")}${r.line ? ` · линия: ${escapeHtml(r.line)}` : ""}</span></td>
        </tr>`,
          )
          .join("")
      : `<tr><td colspan="6" class="muted">Нет записей</td></tr>`;
  }
  const more = $("#upsell-who-more");
  if (more) {
    more.hidden = filtered.length <= 20;
    more.textContent = whoShowAll ? "Свернуть" : `Показать все (${filtered.length})`;
    if (!more.dataset.bound) {
      more.dataset.bound = "1";
      more.addEventListener("click", () => {
        whoShowAll = !whoShowAll;
        renderUpsellWho();
      });
    }
  }
  const cb = $("#upsell-who-mismatch");
  if (cb && !cb.dataset.bound) {
    cb.dataset.bound = "1";
    cb.addEventListener("change", renderUpsellWho);
  }
}

function fmtDateRu(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1].slice(2)}` : String(iso || "");
}

// ---------- Логистика ----------
const LG_KINDS = ["supplier", "courier", "taxi", "post", "other"];
const LG_COLORS = { supplier: "#2b6ca3", courier: "#c0612b", taxi: "#6b4f9a", post: "#2f6f4f", other: "#9aa5b1" };
const LG_BRANCHES = ["Каретный", "Сегедская", "Левитан", "Прочие кассы"];
const LG_RANGE_KEY = "jarvis.logistics.range";
let lgCharts = {};
let lgShowAll = false;

const lgDay = (iso) => {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}` : "—";
};
const lgWeekLabel = (w) => `${lgDay(w.week)}–${lgDay(w.week_end)}${w.partial ? " (идёт)" : ""}`;
const lgMonthLabel = (ym) => {
  const [y, m] = String(ym).split("-");
  return `${(MONTHS_RU[Number(m) - 1] || m).slice(0, 3)} ${String(y).slice(2)}`;
};

function lgDestroy() {
  Object.values(lgCharts).forEach((c) => {
    try {
      c.destroy();
    } catch {
      /* ignore */
    }
  });
  lgCharts = {};
}

function renderLogistics(data) {
  const empty = $("#logistics-empty");
  const body = $("#logistics-body");
  if (!data?.weeks?.length) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;
  const kinds = data.kinds || {};
  const s = data.summary || {};
  const sel = $("#logistics-range");
  if (sel && !sel.dataset.bound) {
    sel.dataset.bound = "1";
    try {
      const saved = localStorage.getItem(LG_RANGE_KEY);
      if (saved) sel.value = saved;
    } catch {
      /* ignore */
    }
    sel.addEventListener("change", () => {
      try {
        localStorage.setItem(LG_RANGE_KEY, sel.value);
      } catch {
        /* ignore */
      }
      renderLogistics(LOGISTICS);
    });
  }
  const nWeeks = Number(sel?.value || 26);
  const weeks = data.weeks.slice(-nWeeks);
  const months = data.months.filter((m) => m.month >= (weeks[0]?.week || "").slice(0, 7));

  const note = $("#logistics-note");
  if (note) {
    const when = data.exported_at ? new Date(data.exported_at).toLocaleString("ru-RU") : "—";
    note.textContent = `Статья «${data.category || "Почтовые расходы, логистика"}», все кассы · снимок ${when}` + (data.warnings?.length ? ` · ${data.warnings.join("; ")}` : "");
  }

  const cur = s.current_week;
  const kpis = $("#logistics-kpis");
  if (kpis) {
    kpis.innerHTML = [
      ["Этот месяц", `${fmtMoney(s.month_total)} грн`, `прошлый ${fmtMoney(s.prev_month_total)} грн`],
      ["Средняя неделя", `${fmtMoney(s.avg_week_4)} грн`, `за 4 полные недели · норма ${fmtMoney(s.norm_week)} грн`],
      ["Дней поездок в неделю", String(s.avg_trip_days_4 ?? "—"), `в среднем за 4 нед. · норма ${s.norm_trip_days}`],
      ["Сверх нормы", `${fmtMoney(s.over_norm_4)} грн`, `за 4 недели · недель выше нормы: ${s.weeks_over_norm_4 ?? "—"}`],
      ["Типичный день поездок", `${fmtMoney(s.day_cost)} грн`, "медиана за 12 недель"],
      ["Текущая неделя", cur ? `${fmtMoney(cur.total)} грн` : "—", cur ? `${cur.trip_days} дн. поездок · ${lgWeekLabel(cur)}` : "проводок ещё нет"],
    ]
      .map(
        ([l, v, h]) => `<div class="kpi"><span class="kpi-label">${escapeHtml(l)}</span>
        <span class="kpi-value">${escapeHtml(v)}</span>
        <span class="kpi-hint">${escapeHtml(h)}</span></div>`,
      )
      .join("");
  }

  if (typeof Chart === "undefined") return;
  lgDestroy();
  const base = lineDefaults();
  const stackedScales = {
    x: { stacked: true, grid: { display: false }, ticks: { color: "#5d6b7c", font: { size: 10 }, maxRotation: 50, autoSkip: true } },
    y: { stacked: true, beginAtZero: true, grid: { color: "rgba(28,36,48,0.07)" }, ticks: { color: "#5d6b7c", font: { size: 10 } } },
  };
  const usedKinds = LG_KINDS.filter((k) => data.weeks.some((w) => (w.by_kind?.[k] || 0) > 0));
  const wc = $("#chart-lg-weeks");
  if (wc) {
    lgCharts.weeks = new Chart(wc, {
      type: "bar",
      data: {
        labels: weeks.map(lgWeekLabel),
        datasets: [
          ...usedKinds.map((k) => ({
            type: "bar",
            label: kinds[k] || k,
            data: weeks.map((w) => w.by_kind?.[k] || 0),
            backgroundColor: LG_COLORS[k],
            stack: "lg",
          })),
          {
            type: "line",
            label: "Норма недели",
            data: weeks.map((w) => w.norm),
            borderColor: "#a12828",
            borderDash: [6, 4],
            borderWidth: 2,
            pointRadius: 0,
            fill: false,
          },
        ],
      },
      options: { ...base, scales: stackedScales },
    });
  }
  const dc = $("#chart-lg-days");
  if (dc) {
    lgCharts.days = new Chart(dc, {
      type: "bar",
      data: {
        labels: weeks.map(lgWeekLabel),
        datasets: [
          {
            type: "bar",
            label: "Дней поездок",
            data: weeks.map((w) => w.trip_days),
            backgroundColor: weeks.map((w) => (w.trip_days > s.norm_trip_days ? "#c0612b" : "#2f6f4f")),
          },
          {
            type: "line",
            label: `Норма (${s.norm_trip_days})`,
            data: weeks.map(() => s.norm_trip_days),
            borderColor: "#a12828",
            borderDash: [6, 4],
            borderWidth: 2,
            pointRadius: 0,
          },
        ],
      },
      options: {
        ...base,
        scales: {
          x: stackedScales.x,
          y: { beginAtZero: true, ticks: { precision: 0, color: "#5d6b7c", font: { size: 10 } }, grid: { color: "rgba(28,36,48,0.07)" } },
        },
      },
    });
  }
  const mc = $("#chart-lg-months");
  if (mc) {
    lgCharts.months = new Chart(mc, {
      type: "bar",
      data: {
        labels: months.map((m) => lgMonthLabel(m.month)),
        datasets: usedKinds.map((k) => ({ label: kinds[k] || k, data: months.map((m) => m.by_kind?.[k] || 0), backgroundColor: LG_COLORS[k], stack: "lg" })),
      },
      options: { ...base, scales: stackedScales },
    });
  }

  const tm = $("#tbody-logistics-months");
  if (tm) {
    tm.innerHTML = months
      .slice()
      .reverse()
      .map(
        (m) => `<tr>
          <td>${escapeHtml(lgMonthLabel(m.month))}</td>
          <td><b>${fmtMoney(m.total)}</b></td>
          <td>${fmtMoney(m.by_kind?.supplier)}</td>
          <td>${fmtMoney(m.by_kind?.courier)}</td>
          <td>${fmtMoney(m.by_kind?.taxi)}</td>
          <td>${fmtMoney(m.by_kind?.post)}</td>
          <td>${m.count}</td>
          <td>${m.trip_days}</td>
          <td>${fmtMoney(m.avg_week)}</td>
          ${LG_BRANCHES.map((b) => `<td>${fmtMoney(m.by_branch?.[b] || 0)}</td>`).join("")}
        </tr>`,
      )
      .join("");
  }

  const recent = data.recent || [];
  const shown = lgShowAll ? recent : recent.slice(0, 25);
  const tr = $("#tbody-logistics-recent");
  if (tr) {
    tr.innerHTML = shown
      .map(
        (r) => `<tr>
          <td>${escapeHtml(lgDay(r.posted))}</td>
          <td>${escapeHtml(lgDay(r.trip))}</td>
          <td>${escapeHtml(r.cashbox)}</td>
          <td>${escapeHtml(r.contractor)}</td>
          <td>${fmtMoney(r.amount)}</td>
          <td>${escapeHtml(r.note || "")}</td>
        </tr>`,
      )
      .join("");
  }
  const more = $("#logistics-more");
  if (more) {
    more.hidden = recent.length <= 25;
    more.textContent = lgShowAll ? "Свернуть" : `Показать все (${recent.length})`;
    if (!more.dataset.bound) {
      more.dataset.bound = "1";
      more.addEventListener("click", () => {
        lgShowAll = !lgShowAll;
        renderLogistics(LOGISTICS);
      });
    }
  }
}

function renderDebt() {
  const empty = $("#debt-empty");
  const body = $("#debt-body");
  const allRows = DATA?.debt_table || [];
  const table = allRows.filter(debtRowInMainTable);
  const counts = DATA?.debt_table_counts || {};
  const pendingN = debtPendingTicketIds().size;
  const reworkN = allRows.filter(
    (r) => String(r.decision_status || "") === "rework" && !debtIsDecided(r.ticket),
  ).length;
  const daily = DATA?.debt_daily || [];
  const hasData = allRows.length > 0 || daily.length > 0;
  if (!hasData) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;
  initDebtSort();

  const lastDaily = daily.length ? daily[daily.length - 1] : null;
  const flags = {
    red: table.filter((r) => r.flag === "red").length,
    yellow: table.filter((r) => r.flag === "yellow").length,
    open: table.filter((r) => r.flag === "open").length,
    mismatch: table.filter((r) => r.flag === "mismatch").length,
  };
  const tableCrmDebt = table.reduce((s, r) => s + (Number(r.crm_debt) || 0), 0);

  const meta = $("#debt-meta");
  if (meta) {
    const bl = DATA?.debt_baseline;
    const blNote = bl?.day ? ` · отчёты мастеров с ${fmtDay(bl.day)}` : "";
    const progBits = [];
    if (debtDeferred.size) progBits.push(`отложено ${debtDeferred.size}`);
    if (debtDecidedAt.size) progBits.push(`решений ${debtDecidedAt.size}`);
    const prog = progBits.length ? ` · прогресс: ${progBits.join(", ")}` : "";
    meta.textContent = `Таблица дебиторки · ${table.length} активных${blNote}${prog}`;
  }
  const verifyStatus = $("#debt-verify-status");
  if (verifyStatus) {
    verifyStatus.textContent = DATA?.debt_verify_message || "";
  }

  const actions = $("#debt-queue-actions");
  if (actions) {
    actions.innerHTML = debtDeferred.size
      ? `<button type="button" class="debt-return-deferred-btn" data-return-deferred>
           Вернуть отложенные (${debtDeferred.size})
         </button>`
      : "";
    actions.querySelector("[data-return-deferred]")?.addEventListener("click", () => {
      debtClearDeferred();
    });
  }

  const kpis = $("#debt-kpis");
  if (kpis) {
    kpis.innerHTML = [
      ["CRM (фильтр)", fmtMoney(lastDaily?.crm_debt_sum), lastDaily ? `other=pay · ${fmtDay(lastDaily.day)}` : "после сверки", null],
      ["Σ в таблице", fmtMoney(tableCrmDebt), `${table.length} активных`, null],
      ["Красных", String(flags.red || 0), "подозрение", null],
      ["Жёлтых", String(flags.yellow || 0), "совпадает", null],
      ["Только CRM", String(flags.open || 0), "без отчёта", null],
      ["Расхождение", String(flags.mismatch || 0), "отчёт ≠ CRM", null],
      ["На модерации", String(pendingN), pendingN ? "клик — открыть очередь" : "очередь пуста", "pending"],
      ["Доработать", String(reworkN), reworkN ? "клик — открыть очередь" : "очередь пуста", "rework"],
    ]
      .map(([l, v, h, queue]) => {
        if (queue) {
          return `<div class="kpi kpi-queue" role="button" tabindex="0" data-debt-queue="${queue}">
            <span class="kpi-label">${escapeHtml(l)}</span>
            <span class="kpi-value">${escapeHtml(v)}</span>
            <span class="kpi-hint">${escapeHtml(h)}</span></div>`;
        }
        return `<div class="kpi"><span class="kpi-label">${escapeHtml(l)}</span>
        <span class="kpi-value">${escapeHtml(v)}</span>
        <span class="kpi-hint">${escapeHtml(h)}</span></div>`;
      })
      .join("");
    kpis.querySelectorAll("[data-debt-queue]").forEach((el) => {
      const run = () => startDebtQueue(el.getAttribute("data-debt-queue"));
      el.addEventListener("click", run);
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          run();
        }
      });
    });
  }

  const tbody = $("#tbody-debt");
  if (tbody) {
    if (!table.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">Таблица пуста</td></tr>`;
    } else {
      const key = debtSort.key || "flag";
      const dir = debtSort.dir || 1;
      const ordered = [...table].sort((a, b) => {
        const aDef = debtIsDeferred(a.ticket) ? 1 : 0;
        const bDef = debtIsDeferred(b.ticket) ? 1 : 0;
        if (aDef !== bDef) return aDef - bDef; // отложенные в самый низ
        const av = debtSortValue(a, key);
        const bv = debtSortValue(b, key);
        let cmp = 0;
        if (typeof av === "string" || typeof bv === "string") {
          cmp = String(av).localeCompare(String(bv), "ru", { numeric: true });
        } else {
          cmp = Number(av) - Number(bv);
        }
        if (cmp) return dir * cmp;
        const fr = debtFlagRank(a.flag) - debtFlagRank(b.flag);
        if (fr) return fr;
        const da = (Number(b.crm_debt) || 0) - (Number(a.crm_debt) || 0);
        if (da) return da;
        return String(a.ticket || "").localeCompare(String(b.ticket || ""), "ru");
      });
      tbody.innerHTML = ordered
        .map((r) => {
          const metaF = debtFlagMeta(r.flag, r.decision_status, r.ticket);
          const sheetDebtHtml = r.sheet_url
            ? `<a class="ticket-link" href="${escapeHtml(r.sheet_url)}" target="_blank" rel="noopener"><strong>${fmtMoney(r.sheet_debt)}</strong></a>`
            : `<strong>${fmtMoney(r.sheet_debt)}</strong>`;
          const crmDebtHtml = r.crm_url
            ? `<a class="ticket-link" href="${escapeHtml(r.crm_url)}" target="_blank" rel="noopener"><strong>${fmtMoney(r.crm_debt)}</strong></a>`
            : `<strong>${fmtMoney(r.crm_debt)}</strong>`;
          return `<tr class="${metaF.cls}" title="${escapeHtml(r.flag_reason || "")}">
            <td><button type="button" class="debt-ticket-btn" data-debt-ticket="${escapeHtml(r.ticket || "")}">${escapeHtml(r.ticket || "—")}</button></td>
            <td>${sheetDebtHtml}</td>
            <td>${crmDebtHtml}</td>
            <td>${fmtMoney(r.crm_paid)}</td>
            <td>${fmtMoney(r.report_amount)}</td>
            <td>${escapeHtml(r.crm_status || "—")}</td>
            <td class="debt-flag-reason">${escapeHtml(r.flag_reason || "—")}</td>
          </tr>`;
        })
        .join("");
      tbody.querySelectorAll("[data-debt-ticket]").forEach((btn) => {
        btn.addEventListener("click", () => {
          debtQueueMode = "work";
          debtProgressSave();
          openDebtModal(btn.getAttribute("data-debt-ticket"));
        });
      });
    }
  }

  const decisionsSeriesEarly = DATA?.debt_decisions_series || {};
  const dailyMeta = $("#debt-daily-meta");
  if (dailyMeta) {
    const closedDays = (decisionsSeriesEarly.days || []).length;
    if (!daily.length && !closedDays) {
      dailyMeta.textContent = "Точек динамики пока нет в снимке.";
    } else {
      const tip = daily.length ? daily[daily.length - 1] : null;
      dailyMeta.textContent = tip
        ? `CRM точек: ${daily.length} · посл. ${fmtDay(tip.day)} · ${fmtMoney(tip.crm_debt_sum)} · закрытий по дням: ${closedDays}`
        : `Закрытий по дням: ${closedDays}`;
    }
  }

  const canvas = $("#chart-debt");
  if (!canvas || typeof Chart === "undefined") return;
  debtChart?.destroy();
  debtChart = null;
  if (!daily.length && !(decisionsSeriesEarly.days || []).length) return;
  const labels = daily.map((d) => {
    const m = String(d.day || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}.${m[2]}` : d.day;
  });
  const base = lineDefaults();
  const decisionsSeries = decisionsSeriesEarly;
  const daySet = new Set([
    ...daily.map((d) => String(d.day || "").slice(0, 10)),
    ...((decisionsSeries.days || []).map((d) => String(d).slice(0, 10))),
  ]);
  const dayList = [...daySet].filter((d) => d.length >= 8).sort();
  const labels2 = dayList.map((d) => {
    const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}.${m[2]}` : d;
  });
  const crmByDay = Object.fromEntries(daily.map((d) => [String(d.day || "").slice(0, 10), d.crm_debt_sum]));
  const mgrColors = [
    "rgba(26, 79, 134, 0.55)",
    "rgba(15, 110, 86, 0.55)",
    "rgba(196, 92, 38, 0.55)",
    "rgba(110, 70, 180, 0.5)",
    "rgba(138, 90, 0, 0.5)",
  ];
  const barDatasets = Object.entries(decisionsSeries.by_manager || {}).map(([mgr, points], i) => {
    const map = Object.fromEntries((points || []).map((p) => [p.day, p.count]));
    return {
      type: "bar",
      label: mgr,
      data: dayList.map((d) => map[d] || 0),
      backgroundColor: mgrColors[i % mgrColors.length],
      yAxisID: "yCount",
      stack: "closed",
      order: 2,
    };
  });
  debtChart = new Chart(canvas, {
    data: {
      labels: labels2.length ? labels2 : labels,
      datasets: [
        {
          type: "line",
          label: "CRM (ожидаемая оплата)",
          data: (dayList.length ? dayList : daily.map((d) => d.day)).map((d) => {
            const key = String(d).slice(0, 10);
            const v = crmByDay[key];
            return v == null ? null : Number(v);
          }),
          borderColor: "#a12828",
          backgroundColor: "transparent",
          tension: 0.3,
          spanGaps: true,
          pointRadius: 3,
          borderWidth: 2.25,
          yAxisID: "y",
          order: 1,
        },
        ...barDatasets,
      ],
    },
    options: {
      ...base,
      interaction: { mode: "index", intersect: false },
      scales: {
        ...base.scales,
        x: {
          stacked: true,
          ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14, color: "#5d6b7c", font: { size: 10 } },
        },
        y: {
          position: "left",
          beginAtZero: true,
          title: { display: true, text: "₴ CRM", color: "#5d6b7c", font: { size: 11 } },
          ticks: { callback: (v) => fmtMoney(v), color: "#5d6b7c", font: { size: 10 } },
          grid: { color: "rgba(28,36,48,0.07)" },
        },
        yCount: {
          position: "right",
          stacked: true,
          beginAtZero: true,
          grid: { drawOnChartArea: false },
          title: { display: true, text: "закрыто, шт", color: "#5d6b7c", font: { size: 11 } },
          ticks: { precision: 0, color: "#5d6b7c" },
        },
      },
    },
  });
}

function destroyBkCharts() {
  Object.values(bkCharts).forEach((c) => {
    try {
      c.destroy();
    } catch {
      /* ignore */
    }
  });
  bkCharts = {};
}

function bkLine(canvas, series, labels, { pct = false } = {}) {
  if (!canvas || typeof Chart === "undefined") return null;
  const base = lineDefaults();
  const line = {
    tension: 0.3,
    spanGaps: true,
    pointRadius: 2,
    pointHoverRadius: 4,
    borderWidth: 2.25,
    backgroundColor: "transparent",
  };
  return new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: (series || []).map((s) => ({
        ...line,
        label: s.label,
        data: s.data,
        borderColor: s.color || "#0f6e56",
      })),
    },
    options: {
      ...base,
      scales: {
        ...base.scales,
        y: {
          ticks: {
            callback: (v) => (pct ? `${v}%` : fmtMoney(v)),
            color: "#5d6b7c",
            font: { size: 10 },
          },
          grid: { color: "rgba(28,36,48,0.07)" },
        },
      },
    },
  });
}

function renderBranchKpi(data) {
  const empty = $("#branch-kpi-empty");
  const body = $("#branch-kpi-body");
  const months = data?.months || [];
  const branches = data?.branches || [];
  const charts = data?.charts || {};
  const titleById = Object.fromEntries(branches.map((b) => [b.id, b.title]));
  destroyBkCharts();
  if (!months.length) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;

  const latestKey = months.reduce((best, r) => {
    const k = Number(r.year) * 100 + Number(r.month);
    return k > best ? k : best;
  }, 0);
  const latest = months.filter((r) => Number(r.year) * 100 + Number(r.month) === latestKey);
  const kpis = $("#branch-kpi-kpis");
  if (kpis) {
    kpis.innerHTML = latest
      .map((r) => {
        const title = titleById[r.branch_id] || r.branch_id;
        const mm = `${String(r.month).padStart(2, "0")}.${String(r.year).slice(2)}`;
        return `<div class="kpi"><span class="kpi-label">${escapeHtml(title)} · ${mm}</span>
          <strong>${r.acceptances ?? "—"} приёмок</strong>
          <span class="kpi-sub">вал ${fmtMoney(r.gross_profit)} · чист ${fmtMoney(r.net_profit)} · возвр. ${
            r.return_rate == null ? "—" : fmtPct(r.return_rate)
          }</span></div>`;
      })
      .join("");
  }

  const tbody = $("#tbody-branch-kpi");
  if (tbody) {
    const order = { karetn: 0, seged: 1, levitan: 2 };
    const sorted = [...months].sort((a, b) => {
      const ka = Number(a.year) * 100 + Number(a.month);
      const kb = Number(b.year) * 100 + Number(b.month);
      if (ka !== kb) return kb - ka;
      return (order[a.branch_id] ?? 9) - (order[b.branch_id] ?? 9);
    });
    tbody.innerHTML = sorted
      .map((r) => {
        const mm = `${String(r.month).padStart(2, "0")}.${String(r.year).slice(2)}`;
        return `<tr>
          <td>${mm}</td>
          <td><strong>${escapeHtml(titleById[r.branch_id] || r.branch_id)}</strong></td>
          <td>${r.acceptances ?? "—"}</td>
          <td>${fmtMoney(r.gross_profit)}</td>
          <td>${fmtMoney(r.net_profit)}</td>
          <td>${r.refusals ?? "—"}</td>
          <td>${r.return_rate == null ? "—" : fmtPct(r.return_rate)}</td>
        </tr>`;
      })
      .join("");
  }

  const labels = charts.labels || [];
  bkCharts.accept = bkLine($("#chart-bk-accept"), charts.acceptances, labels);
  bkCharts.gross = bkLine($("#chart-bk-gross"), charts.gross_profit, labels);
  bkCharts.net = bkLine($("#chart-bk-net"), charts.net_profit, labels);
  bkCharts.ret = bkLine($("#chart-bk-return"), charts.return_rate_pct, labels, { pct: true });
}

function destroyBqCharts() {
  Object.values(bqCharts).forEach((c) => {
    try {
      c.destroy();
    } catch {
      /* ignore */
    }
  });
  bqCharts = {};
}

function bqZoneColor(zone) {
  if (zone === "high") return "#c62828";
  if (zone === "ok") return "#ef6c00";
  if (zone === "low") return "#2e7d32";
  return "#90a4ae";
}

function bqAssignLabel(q) {
  if (q === "good") return "хорошо";
  if (q === "ok") return "норм";
  if (q === "bad") return "плохо";
  if (q === "unknown") return "н/д";
  return "—";
}

function renderBufferQuality(data) {
  const empty = $("#buffer-quality-empty");
  const body = $("#buffer-quality-body");
  destroyBqCharts();
  const masters = data?.masters || [];
  const series = data?.series || {};
  const live = data?.live || {};
  const latest = data?.latest || {};
  const has =
    Boolean(masters.length) ||
    Boolean((data?.daily || []).length) ||
    live.buffer_count != null;
  if (!has) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;

  const kpis = $("#buffer-quality-kpis");
  if (kpis) {
    const assigned = latest.assigned_from_buffer;
    const score = latest.dispatch_score;
    const assignLbl = bufferGapLabel(latest);
    kpis.innerHTML = `
      <div class="kpi"><span class="kpi-label">Буфер сейчас</span><strong>${live.buffer_count ?? "—"}</strong><span class="kpi-sub">без мастера</span></div>
      <div class="kpi"><span class="kpi-label">Старше 3 дней</span><strong>${live.buffer_over_3d ?? "—"}</strong><span class="kpi-sub">в буфере</span></div>
      <div class="kpi"><span class="kpi-label">${assignLbl.title}</span><strong>${assigned == null ? "—" : assigned}</strong><span class="kpi-sub">${
        assigned == null
          ? "нужен 2-й снимок"
          : `high ${latest.assign_to_high || 0} · ok ${latest.assign_to_ok || 0} · low ${latest.assign_to_low || 0}${assignLbl.since}`
      }</span></div>
      <div class="kpi"><span class="kpi-label">Оценка раздачи</span><strong>${score == null ? "—" : score}</strong><span class="kpi-sub">dispatch score</span></div>
      <div class="kpi"><span class="kpi-label">Зоны мастеров</span><strong>${live.masters_high ?? 0} / ${live.masters_ok ?? 0} / ${live.masters_low ?? 0}</strong><span class="kpi-sub">high / ok / low</span></div>`;
  }

  const tbody = $("#tbody-buffer-quality");
  if (tbody) {
    tbody.innerHTML = masters.length
      ? masters
          .map((m) => {
            const zone = m.zone || "low";
            const aq = m.assign_quality;
            return `<tr>
              <td><strong>${escapeHtml(m.display_name || m.master_key || "—")}</strong></td>
              <td>${m.open_count ?? "—"}</td>
              <td>${m.age_sum_days ?? "—"}</td>
              <td>${m.rework_orders ?? "—"}</td>
              <td>${m.no_diag_count ?? "—"}</td>
              <td>${m.load_index == null ? "—" : Number(m.load_index).toFixed(0)}</td>
              <td><span class="bq-zone bq-zone-${escapeHtml(zone)}">${escapeHtml(zone)}</span></td>
              <td>${m.assigned_from_buffer ?? 0}</td>
              <td>${aq ? `<span class="bq-assign bq-assign-${escapeHtml(aq)}">${bqAssignLabel(aq)}</span>` : "—"}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="9">Нет мастеров в снимке</td></tr>`;
  }

  if (typeof Chart === "undefined") return;
  const labels = series.days || [];
  const line = {
    tension: 0.3,
    spanGaps: true,
    pointRadius: 2,
    borderWidth: 2.25,
    backgroundColor: "transparent",
  };
  const bufCanvas = $("#chart-bq-buffer");
  if (bufCanvas) {
    bqCharts.buffer = new Chart(bufCanvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          { ...line, label: "В буфере", data: series.buffer_count || [], borderColor: "#5d6b7c" },
          { ...line, label: "> 3 дней", data: series.buffer_over_3d || [], borderColor: "#c62828" },
          { ...line, label: "Роздано", data: series.assigned_from_buffer || [], borderColor: "#0f6e56" },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } } },
        scales: {
          x: { ticks: { maxRotation: 40, autoSkip: true, maxTicksLimit: 12, font: { size: 10 } } },
          y: { beginAtZero: true, ticks: { font: { size: 10 } } },
        },
      },
    });
  }
  const dispCanvas = $("#chart-bq-dispatch");
  if (dispCanvas) {
    bqCharts.dispatch = new Chart(dispCanvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          { ...line, label: "На high", data: series.assign_to_high || [], borderColor: "#c62828" },
          { ...line, label: "На ok", data: series.assign_to_ok || [], borderColor: "#ef6c00" },
          { ...line, label: "На low", data: series.assign_to_low || [], borderColor: "#2e7d32" },
          {
            ...line,
            label: "Оценка",
            data: series.dispatch_score || [],
            borderColor: "#1565c0",
            yAxisID: "y1",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } } },
        scales: {
          x: { ticks: { maxRotation: 40, autoSkip: true, maxTicksLimit: 12, font: { size: 10 } } },
          y: { beginAtZero: true, ticks: { font: { size: 10 } } },
          y1: {
            position: "right",
            min: 0,
            max: 100,
            grid: { drawOnChartArea: false },
            ticks: { font: { size: 10 } },
          },
        },
      },
    });
  }
  const mastersCanvas = $("#chart-bq-masters");
  const hist = buildAssignHistoryChart(mastersCanvas, data?.assign_history || [], bqAssignLabel);
  if (hist) bqCharts.masters = hist;
  const histEmpty = $("#chart-bq-masters-empty");
  if (histEmpty) histEmpty.hidden = Boolean(hist);
}

function renderAll() {
  destroyCharts();
  if (DATA) {
    const meta = $("#export-meta");
    if (meta) {
      const when = DATA.exported_at ? new Date(DATA.exported_at).toLocaleString("ru-RU") : "—";
      const title = DATA.spreadsheet_title ? ` · ${DATA.spreadsheet_title}` : "";
      let line = `Снимок: ${when}${title}`;
      if (DATA.debt_daily?.length) {
        const last = DATA.debt_daily[DATA.debt_daily.length - 1];
        const dayLabel = String(last.day || "").replace(/^(\d{4})-(\d{2})-(\d{2}).*/, "$3.$2.$1");
        line += ` · дебиторка CRM ${fmtMoney(last.crm_debt_sum)} (${dayLabel})`;
      }
      if (BRANCH_KPI?.exported_at) {
        line += ` · КПД фил. ${new Date(BRANCH_KPI.exported_at).toLocaleString("ru-RU")}`;
      }
      if (BUFFER_QUALITY?.exported_at) {
        line += ` · буфер ${new Date(BUFFER_QUALITY.exported_at).toLocaleString("ru-RU")}`;
      }
      meta.textContent = line;
    }
    renderUpsell(DATA.upsell_sheets || []);
    renderDebt();
  }
  renderBranchKpi(BRANCH_KPI);
}


function renderReviewsStats(data) {
  const empty = $("#reviews-stats-empty");
  const body = $("#reviews-stats-body");
  if (!data || !(data.calls_total || data.cards?.length || data.google_latest?.length)) {
    if (empty) empty.hidden = false;
    if (body) body.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  if (body) body.hidden = false;
  const oc = data.outcome_counts || {};
  const rate = Math.round((data.will_review_rate || 0) * 100);
  const kpis = $("#reviews-stats-kpis");
  if (kpis) {
    kpis.innerHTML = [
      ["Всего звонков", String(data.calls_total ?? 0), "в журнале"],
      ["Оставит отзыв", String(oc.will_review ?? 0), `${rate}%`],
      ["Не дозвон", String(oc.no_answer ?? 0), ""],
      ["Пул", String(data.cards?.length ?? data.counts?.pool ?? 0), `окно ${data.queue_size ?? 10}`],
      ["Менеджеров", String((data.managers || []).length), ""],
    ]
      .map(([l, v, h]) => `<div class="kpi"><span class="kpi-label">${escapeHtml(l)}</span>
        <span class="kpi-value">${escapeHtml(v)}</span>
        <span class="kpi-hint">${escapeHtml(h)}</span></div>`)
      .join("");
  }
  const tbody = $("#tbody-rs-managers");
  if (tbody) {
    const rows = data.managers || [];
    tbody.innerHTML = rows.length
      ? rows
          .map((m) => {
            const r = Math.round((m.will_review_rate || 0) * 100);
            return `<tr><td>${escapeHtml(m.manager || "—")}</td><td>${escapeHtml(String(m.total ?? 0))}</td>
              <td>${escapeHtml(String(m.will_review ?? 0))}</td><td>${escapeHtml(String(r))}%</td></tr>`;
          })
          .join("")
      : `<tr><td colspan="4" class="empty-cell">Пока нет звонков</td></tr>`;
  }
  if (typeof Chart === "undefined") return;
  const outcomes = data.outcomes || {};
  const labels = Object.keys(outcomes);
  rsOutcomesChart?.destroy();
  const c1 = $("#chart-rs-outcomes");
  if (c1) {
    rsOutcomesChart = new Chart(c1, {
      type: "doughnut",
      data: {
        labels: labels.map((k) => outcomes[k] || k),
        datasets: [{
          data: labels.map((k) => oc[k] || 0),
          backgroundColor: [
            "rgba(15, 110, 86, 0.75)",
            "rgba(138, 90, 0, 0.65)",
            "rgba(26, 79, 134, 0.55)",
            "rgba(161, 40, 40, 0.7)",
          ],
          borderWidth: 0,
        }],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } } },
    });
  }
  const latest = data.google_latest || [];
  const nameBy = Object.fromEntries((data.branches || []).map((b) => [b.id, b.name]));
  const colors = {
    karetnaya: "rgba(26, 79, 134, 0.95)",
    segedskaya: "rgba(15, 110, 86, 0.95)",
    levitana: "rgba(196, 92, 38, 0.95)",
  };
  rsGoogleChart?.destroy();
  const c2 = $("#chart-rs-google");
  if (c2) {
    rsGoogleChart = new Chart(c2, {
      type: "bar",
      data: {
        labels: latest.map((r) => nameBy[r.branch_id] || r.branch_id),
        datasets: [{
          label: "Рейтинг",
          data: latest.map((r) => r.rating),
          backgroundColor: latest.map((r) => colors[r.branch_id] || "rgba(70,150,220,0.55)"),
          borderRadius: 8,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { min: 1, max: 5 } },
        plugins: { legend: { display: false } },
      },
    });
  }
  const gSeries = data.google_series || {};
  const gDays = gSeries.days || [];
  const byBranch = gSeries.by_branch || {};
  rsGoogleDynChart?.destroy();
  const c3 = $("#chart-rs-google-dyn");
  if (c3) {
    rsGoogleDynChart = new Chart(c3, {
      type: "line",
      data: {
        labels: gDays.map((d) => {
          const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
          return m ? `${m[3]}.${m[2]}` : d;
        }),
        datasets: Object.keys(byBranch).map((bid) => {
          const map = Object.fromEntries((byBranch[bid] || []).map((p) => [p.day, p.rating]));
          return {
            label: nameBy[bid] || bid,
            data: gDays.map((d) => (map[d] != null ? map[d] : null)),
            borderColor: colors[bid] || "rgba(26,79,134,0.8)",
            backgroundColor: "transparent",
            spanGaps: true,
            tension: 0.25,
            pointRadius: 3,
            borderWidth: 2,
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: { y: { min: 1, max: 5 } },
        plugins: { legend: { position: "bottom" } },
      },
    });
  }
  const cSeries = data.calls_series || {};
  const cDays = cSeries.days || [];
  const byMgr = cSeries.by_manager || {};
  rsCallsDynChart?.destroy();
  const c4 = $("#chart-rs-calls-dyn");
  if (c4) {
    const mgrColors = [
      "rgba(26, 79, 134, 0.7)",
      "rgba(15, 110, 86, 0.7)",
      "rgba(196, 92, 38, 0.7)",
      "rgba(110, 70, 180, 0.65)",
    ];
    rsCallsDynChart = new Chart(c4, {
      type: "bar",
      data: {
        labels: cDays.map((d) => {
          const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
          return m ? `${m[3]}.${m[2]}` : d;
        }),
        datasets: Object.keys(byMgr).map((mgr, i) => {
          const map = Object.fromEntries((byMgr[mgr] || []).map((p) => [p.day, p.count]));
          return {
            label: mgr,
            data: cDays.map((d) => map[d] || 0),
            backgroundColor: mgrColors[i % mgrColors.length],
            stack: "calls",
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
        },
        plugins: { legend: { position: "bottom" } },
      },
    });
  }
}


async function boot() {
  document.querySelectorAll(".mod-tab").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.getAttribute("data-tab")));
  });
  // Стартовая вкладка — только из доступных пользователю. Разделы на отдельных страницах
  // (отзывы, аутсорс, клиенты, диагностика) открываются только по клику — иначе «Процессы»
  // сами перебрасывали на последнюю открытую страницу.
  const auth = window.JarvisVitrineAuth;
  const access = auth?.session?.()?.access || [];
  const NEED = {
    upsell: "processes.upsell",
    debt: "processes.debt",
    branch_kpi: "processes.branch_kpi",
    reviews_stats: "processes.reviews_stats",
    buffer_quality: "processes.buffer_quality",
    logistics: "processes.logistics",
    reviews: "processes.reviews",
    outsource: "processes.outsource",
    clients: "processes.clients",
    diag: "processes.diag",
    tech: "processes.tech",
    schedule: "processes.schedule",
    monitor: "processes.monitor",
  };
  const can = (t) => !!auth?.hasAccess?.(access, NEED[t]);
  const IN_PAGE = ["upsell", "debt", "branch_kpi", "reviews_stats", "buffer_quality", "logistics"];
  const SEPARATE = ["reviews", "outsource", "clients", "diag", "tech", "schedule", "monitor"];
  let saved = "";
  try {
    saved = localStorage.getItem("jarvis.pages.vyrobotka.tab") || "";
  } catch {
    saved = "";
  }
  const inPage = IN_PAGE.filter(can);
  const separate = SEPARATE.filter(can);
  if (inPage.length) {
    setTab(inPage.includes(saved) ? saved : inPage[0]);
  } else if (separate.length === 1) {
    location.replace(`../${{ reviews: "reviews", outsource: "outsource", clients: "clients", diag: "diag", tech: "tech", schedule: "schedule", monitor: "monitor" }[separate[0]]}/`);
    return;
  } else {
    // только отдельные разделы — показываем вкладки и подсказку, никуда не перебрасываем
    document.querySelectorAll("main .panel").forEach((panel) => (panel.hidden = true));
    const main = document.querySelector("main");
    if (main) {
      main.insertAdjacentHTML(
        "afterbegin",
        '<article class="card" id="processes-pick"><h3>Выберите раздел</h3><p class="card-sub">Ваши разделы — в меню слева (на телефоне — кнопка «Меню»).</p></article>',
      );
    }
  }

  const meta = $("#export-meta");
  // снимки с телефонами клиентов — из облака по входу и праву (не из открытого data.json);
  // без права на «Дебиторку»/«Досогласования» снимок «Выработки» не нужен и облако его не отдаст
  const snap = window.JarvisVitrineAuth?.loadSnapshot;
  try {
    if (!can("debt") && !can("upsell")) {
      DATA = null;
      if (meta) meta.textContent = "";
    } else {
      DATA = await snap("vyrobotka");
      debtProgressLoad();
      debtProgressReconcile();
    }
  } catch (err) {
    if (meta) meta.textContent = `Нет снимка: ${err.message || err}. Экспортируйте из Jarvis.`;
    $("#upsell-empty").hidden = false;
    $("#debt-empty").hidden = false;
  }
  try {
    const res = await fetch(`../branch-kpi/data.json?t=${Date.now()}`);
    if (res.ok) BRANCH_KPI = await res.json();
  } catch {
    BRANCH_KPI = null;
  }
  try {
    REVIEWS_STATS = can("reviews_stats") || can("reviews") ? await snap("reviews") : null;
  } catch {
    REVIEWS_STATS = null;
  }
  try {
    const res = await fetch(`../buffer-quality/data.json?t=${Date.now()}`);
    if (res.ok) BUFFER_QUALITY = await res.json();
  } catch {
    BUFFER_QUALITY = null;
  }
  try {
    const res = await fetch(`../logistics/data.json?t=${Date.now()}`);
    if (res.ok) LOGISTICS = await res.json();
  } catch {
    LOGISTICS = null;
  }
  renderReviewsStats(REVIEWS_STATS);
  renderBufferQuality(BUFFER_QUALITY);
  renderLogistics(LOGISTICS);
  if (!BRANCH_KPI?.months?.length) {
    const empty = $("#branch-kpi-empty");
    if (empty) empty.hidden = false;
  }
  renderAll();
}

boot();

function bufferGapLabel(latest) {
  const gap = Number(latest?.gap_days || 0);
  if (gap > 1) {
    const [, m, d] = String(latest.prev_day || "").split("-");
    return { title: `Роздано за ${gap} дн.`, since: m && d ? ` · с ${d}.${m}` : "" };
  }
  return { title: "Роздано за день", since: "" };
}

// Раздача из буфера по дням: столбец = день снимка, сегменты = мастера (цвет стабилен для мастера)
function bqMasterColor(key) {
  let h = 0;
  for (const ch of String(key || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360}, 55%, ${42 + (h >> 9) % 18}%)`;
}

function bqShortName(name) {
  const parts = String(name || "").split(/\s+/).filter(Boolean);
  return parts.length >= 2 ? `${parts[0]} ${parts[1][0]}.` : String(name || "").slice(0, 16);
}

function buildAssignHistoryChart(canvas, history, assignLabel) {
  const days = (history || []).filter((d) => d && d.day);
  if (!canvas || !days.length || typeof Chart === "undefined") return null;
  const labels = days.map((d) => {
    const [, m, dd] = String(d.day).split("-");
    return Number(d.gap_days) > 1 ? `${dd}.${m} (${d.gap_days} дн.)` : `${dd}.${m}`;
  });
  const masters = new Map();
  days.forEach((d) =>
    (d.masters || []).forEach((m) => {
      const key = m.master_key || m.display_name;
      const cur = masters.get(key) || { key, name: m.display_name, total: 0 };
      cur.total += Number(m.assigned || 0);
      masters.set(key, cur);
    }),
  );
  const ordered = [...masters.values()].sort((a, b) => b.total - a.total);
  const datasets = ordered.map((ms) => ({
    label: bqShortName(ms.name),
    data: days.map((d) => {
      const hit = (d.masters || []).find((m) => (m.master_key || m.display_name) === ms.key);
      return hit ? Number(hit.assigned || 0) : 0;
    }),
    quality: days.map((d) => {
      const hit = (d.masters || []).find((m) => (m.master_key || m.display_name) === ms.key);
      return hit ? hit.quality : null;
    }),
    fullName: ms.name,
    backgroundColor: bqMasterColor(ms.key),
    borderColor: "#fff",
    borderWidth: 1,
    maxBarThickness: 90,
    stack: "assign",
  }));
  return new Chart(canvas, {
    type: "bar",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } },
        tooltip: {
          filter: (item) => Number(item.raw) > 0,
          itemSort: (a, b) => Number(b.raw) - Number(a.raw),
          callbacks: {
            title: (items) => {
              const d = days[items[0]?.dataIndex];
              if (!d) return "";
              const since = Number(d.gap_days) > 1 && d.prev_day ? ` (с ${d.prev_day})` : "";
              return `${d.day}${since} · роздано ${d.total}`;
            },
            label: (ctx) => {
              const q = ctx.dataset.quality?.[ctx.dataIndex];
              return `${ctx.dataset.fullName}: ${ctx.raw} · ${assignLabel(q)}`;
            },
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: { font: { size: 10 } } },
        y: { stacked: true, beginAtZero: true, ticks: { precision: 0, font: { size: 10 } } },
      },
    },
  });
}
