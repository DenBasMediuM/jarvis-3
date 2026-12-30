const state = {
  conversationId: null,
  charts: [],
};

const $ = (sel) => document.querySelector(sel);
const messagesEl = $("#messages");

const FINANCE_TAB_KEY = "jarvis.finance.tab";

function savedFinanceTab() {
  try {
    const v = localStorage.getItem(FINANCE_TAB_KEY);
    return v === "cash" || v === "growth" ? v : "salary";
  } catch {
    return "salary";
  }
}

// Финансы: вкладки «Зарплаты мастеров», «Сведение касс» и «Карта роста» (в меню — подпункты)
function setFinanceTab(tab) {
  const id = tab === "cash" || tab === "growth" ? tab : "salary";
  try {
    localStorage.setItem(FINANCE_TAB_KEY, id);
  } catch {
    /* ignore */
  }
  document.querySelectorAll("#view-finance [data-finance-tab]").forEach((el) => {
    const on = el.getAttribute("data-finance-tab") === id;
    if (el.classList.contains("quality-tab")) {
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
    } else {
      el.hidden = !on;
    }
  });
  if ($("#view-finance")?.classList.contains("active")) {
    document.querySelectorAll(".nav-btn[data-finance-tab]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-finance-tab") === id);
    });
  }
  $("#salary-root").hidden = id !== "salary";
  $("#cashauto-root").hidden = id !== "cash";
  $("#growth-root").hidden = id !== "growth";
  if (id !== "growth") stopGrowthPoll();
  if (id === "salary") {
    stopCashAutoPoll();
    loadSalary();
  } else if (id === "cash") {
    stopSalaryPoll();
    loadCashAuto();
  } else {
    stopSalaryPoll();
    stopCashAutoPoll();
    loadGrowth();
  }
}

function showView(view, opts = {}) {
  const resolved = document.getElementById(`view-${view}`) ? view : "status";
  const tab = resolved === "finance" ? opts.financeTab || savedFinanceTab() : null;
  document.querySelectorAll(".nav-btn[data-view]").forEach((b) => {
    const on =
      b.dataset.view === resolved && (!tab || b.getAttribute("data-finance-tab") === tab);
    b.classList.toggle("active", on);
  });
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $(`#view-${resolved}`).classList.add("active");
  if (resolved === "debt") {
    requestAnimationFrame(() => {
      loadVyrobotkaStats().then(() => resizeVyrobotkaCharts());
    });
  } else {
    stopVyrobotkaVerifyPoll();
  }
  if (resolved === "reviews") {
    loadReviewsStats();
  }
  if (resolved === "status") {
    loadSystemStatus();
  }
  if (resolved === "journal") {
    loadJournal();
  }
  if (resolved === "modules") {
    loadConnections();
  }
  if (resolved === "vitrine-users") {
    loadVitrineUsers();
  }
  if (resolved === "feedback") {
    loadFeedbackAdmin();
  }
  if (resolved === "updates") {
    loadUpdatesStatus();
    startUpdatesPoll();
  } else {
    stopUpdatesPoll();
  }
  if (resolved === "finance") {
    setFinanceTab(tab);
  } else {
    stopSalaryPoll();
    stopCashAutoPoll();
    stopGrowthPoll();
  }
}

document.querySelectorAll(".nav-btn[data-view]").forEach((btn) => {
  btn.addEventListener("click", () =>
    showView(btn.dataset.view, { financeTab: btn.getAttribute("data-finance-tab") }),
  );
});
document.querySelectorAll("#view-finance .quality-tab[data-finance-tab]").forEach((btn) => {
  btn.addEventListener("click", () => setFinanceTab(btn.getAttribute("data-finance-tab")));
});

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMarkdown(text) {
  let s = escapeHtml(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
  return s;
}

function isTableSeparator(line) {
  return /^\s*\|?[\s:|-]+\|\s*$/.test(line) || /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function parseTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function renderMarkdown(src, { stripTables = false } = {}) {
  // Drop fake chart image refs the model sometimes invents
  let text = String(src || "")
    .replace(/!\[[^\]]*]\(\s*charts?\[[^\]]*]\s*\)/gi, "")
    .replace(/!\[[^\]]*]\(\s*charts\/[^\)]*\)/gi, "")
    .trim();

  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    const body = para.map(inlineMarkdown).join("<br>");
    out.push(`<p>${body}</p>`);
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      flushPara();
      if (stripTables) {
        i += 2;
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) i += 1;
        continue;
      }
      const header = parseTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        if (isTableSeparator(lines[i])) {
          i += 1;
          continue;
        }
        rows.push(parseTableRow(lines[i]));
        i += 1;
      }
      const thead = `<tr>${header.map((c) => `<th>${inlineMarkdown(c)}</th>`).join("")}</tr>`;
      const tbody = rows
        .map((r) => {
          const cells = header.map((_, idx) => r[idx] ?? "");
          return `<tr>${cells.map((c) => `<td>${inlineMarkdown(c)}</td>`).join("")}</tr>`;
        })
        .join("");
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead>${thead}</thead><tbody>${tbody}</tbody></table></div>`
      );
      continue;
    }

    // Headings
    const hm = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (hm) {
      flushPara();
      const level = hm[1].length;
      out.push(`<h${level + 2} class="md-h">${inlineMarkdown(hm[2])}</h${level + 2}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*-{3,}\s*$/.test(line)) {
      flushPara();
      out.push("<hr class='md-hr' />");
      i += 1;
      continue;
    }

    // Blank line → new paragraph
    if (!line.trim()) {
      flushPara();
      i += 1;
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ""));
        i += 1;
      }
      out.push(`<ul>${items.map((it) => `<li>${inlineMarkdown(it)}</li>`).join("")}</ul>`);
      continue;
    }

    para.push(line);
    i += 1;
  }
  flushPara();
  return out.join("") || (stripTables ? "" : `<p>${escapeHtml(text)}</p>`);
}

function renderStructuredTable(table) {
  const wrap = document.createElement("div");
  wrap.className = "md-table-wrap structured-table";
  if (table.title) {
    const title = document.createElement("div");
    title.className = "md-table-title";
    title.textContent = table.title;
    wrap.appendChild(title);
  }
  const el = document.createElement("table");
  el.className = "md-table";
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  (table.columns || []).forEach((c) => {
    const th = document.createElement("th");
    th.textContent = c;
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  el.appendChild(thead);
  const tbody = document.createElement("tbody");
  (table.rows || []).forEach((row) => {
    const tr = document.createElement("tr");
    (table.columns || []).forEach((_, idx) => {
      const td = document.createElement("td");
      td.textContent = row[idx] ?? "";
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  el.appendChild(tbody);
  if (table.footer?.length) {
    const tfoot = document.createElement("tfoot");
    const tr = document.createElement("tr");
    (table.columns || []).forEach((_, idx) => {
      const td = document.createElement("td");
      td.textContent = table.footer[idx] ?? "";
      tr.appendChild(td);
    });
    tfoot.appendChild(tr);
    el.appendChild(tfoot);
  }
  wrap.appendChild(el);
  return wrap;
}

function fmtMoney(n) {
  const num = Number(n) || 0;
  return num.toLocaleString("ru-RU", {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(num) ? 0 : 2,
  });
}

function computeCashJournal(journal) {
  let cash = Number(journal.opening_cash) || 0;
  let card = Number(journal.opening_card) || 0;
  for (const line of journal.lines || []) {
    if (line.is_checkpoint) continue;
    const a = Math.abs(Number(line.amount) || 0);
    switch (line.action) {
      case "cash_out":
        cash -= a;
        break;
      case "cash_in":
        cash += a;
        break;
      case "card_out":
        card -= a;
        break;
      case "card_in":
        card += a;
        break;
      case "cash_to_card":
        cash -= a;
        card += a;
        break;
      case "card_to_cash":
        card -= a;
        cash += a;
        break;
      default:
        break;
    }
  }
  return { cash, card };
}

function applyWidgetLine(cash, card, line) {
  const a = Math.abs(Number(line.amount) || 0);
  switch (line.action) {
    case "cash_out":
      return { cash: cash - a, card };
    case "cash_in":
      return { cash: cash + a, card };
    case "card_out":
      return { cash, card: card - a };
    case "card_in":
      return { cash, card: card + a };
    case "cash_to_card":
      return { cash: cash - a, card: card + a };
    case "card_to_cash":
      return { cash: cash + a, card: card - a };
    default:
      return { cash, card };
  }
}

function parseBalanceCheckpoint(raw) {
  const body = String(raw || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cashRe = /касс?[аыу]?\s*[:\-–—]\s*([\d\s.,]+)/i;
  const factRe = /касс?[аыу]?\s+факт\s*:?\s*([\d\s.,]+)/i;
  const cardRe = /карт[аыу]?\s*[:\-–—]\s*([\d\s.,]+)/i;
  const cashM = body.match(cashRe);
  const factM = cashM ? null : body.match(factRe);
  const cardM = body.match(cardRe);
  let rest = body;
  if (cashM) rest = rest.replace(cashRe, " ");
  else if (factM) rest = rest.replace(factRe, " ");
  if (cardM) rest = rest.replace(cardRe, " ");
  rest = rest.replace(/\s+/g, " ").trim();
  rest = rest.replace(/(?:грн|uah|₴)\.?\s*$/i, "").trim();
  if (rest || (!cashM && !factM && !cardM)) return null;
  const out = {};
  const cashVal = cashM ? cashM[1] : factM ? factM[1] : null;
  if (cashVal) {
    const v = parseMoneyLoose(cashVal);
    if (v != null) out.written_cash = Math.abs(v);
  }
  if (cardM) {
    const v = parseMoneyLoose(cardM[1]);
    if (v != null) out.written_card = Math.abs(v);
  }
  return Object.keys(out).length ? out : null;
}

function parseMoneyLoose(raw) {
  const s = String(raw || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s/g, "")
    .replace(",", ".")
    .replace(/[^\d.+-]/g, "");
  const m = s.match(/^([+-]?)(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return (m[1] === "-" ? -1 : 1) * parseFloat(m[2]);
}

function isQuoteLine(raw) {
  const s = String(raw || "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
  return /^>/.test(s);
}

function ensureLineMeta(data) {
  for (const line of data.lines || []) {
    if (!line.is_quote && isQuoteLine(line.raw)) {
      line.is_quote = true;
      line.action = "ignore";
    }
    if (!line.is_checkpoint && !line.is_quote) {
      const cp = parseBalanceCheckpoint(line.raw);
      if (cp) {
        line.is_checkpoint = true;
        line.action = "ignore";
        line.order_id = null;
        if (cp.written_cash != null) line.written_cash = cp.written_cash;
        if (cp.written_card != null) line.written_card = cp.written_card;
      }
    }
  }
}

function enrichCheckpoints(data) {
  ensureLineMeta(data);
  let cash = Number(data.opening_cash) || 0;
  let card = Number(data.opening_card) || 0;
  for (const line of data.lines || []) {
    if (line.is_checkpoint) {
      line.calc_cash = cash;
      line.calc_card = card;
      if (line.written_cash != null) {
        line.cash_match = Math.abs(cash - Number(line.written_cash)) <= 1;
      }
      if (line.written_card != null) {
        line.card_match = Math.abs(card - Number(line.written_card)) <= 1;
      }
      continue;
    }
    ({ cash, card } = applyWidgetLine(cash, card, line));
  }
}

function checkpointLineHtml(line) {
  const parts = [];
  if (line.written_cash != null) {
    const ok = line.cash_match !== false;
    if (ok) {
      parts.push(`Касса: ${fmtMoney(line.written_cash)} = расчёт ${fmtMoney(line.calc_cash)} ✓`);
    } else {
      const delta = Number(line.calc_cash) - Number(line.written_cash);
      const sign = delta > 0 ? "+" : "−";
      parts.push(
        `Касса: написано ${fmtMoney(line.written_cash)}, расчёт ${fmtMoney(line.calc_cash)} ✗ (Δ ${sign}${fmtMoney(Math.abs(delta))})`
      );
    }
  }
  if (line.written_card != null) {
    const ok = line.card_match !== false;
    if (ok) {
      parts.push(`Карта: ${fmtMoney(line.written_card)} = расчёт ${fmtMoney(line.calc_card)} ✓`);
    } else {
      const delta = Number(line.calc_card) - Number(line.written_card);
      const sign = delta > 0 ? "+" : "−";
      parts.push(
        `Карта: написано ${fmtMoney(line.written_card)}, расчёт ${fmtMoney(line.calc_card)} ✗ (Δ ${sign}${fmtMoney(Math.abs(delta))})`
      );
    }
  }
  return parts.join(" · ");
}

const CJ_REFUND_ICON = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M12 9L6 15l6 6" fill="none" stroke="#c62828" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 15h12a6 6 0 010 12h-4" fill="none" stroke="#c62828" stroke-width="2.4" stroke-linecap="round"/></svg>`;

const CJ_ACTION_ICONS = {
  cash_in: `<svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="22" rx="9" ry="6" fill="#c4a574" stroke="#8a6b3d" stroke-width="1.2"/><path d="M10 18c0-5 2.5-10 6-10s6 5 6 10" fill="#d4b896" stroke="#8a6b3d" stroke-width="1.2"/><circle cx="24" cy="10" r="6" fill="#2e7d32"/><path d="M24 7v6M21 10h6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  cash_out: `<svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="22" rx="9" ry="6" fill="#c4a574" stroke="#8a6b3d" stroke-width="1.2"/><path d="M10 18c0-5 2.5-10 6-10s6 5 6 10" fill="#d4b896" stroke="#8a6b3d" stroke-width="1.2"/><circle cx="24" cy="10" r="6" fill="#c62828"/><path d="M21 10h6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  card_in: `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="4" y="10" width="20" height="14" rx="2" fill="#5c6bc0" stroke="#3949ab" stroke-width="1.2"/><path d="M4 15h20" stroke="#fff" stroke-width="2"/><rect x="7" y="19" width="6" height="2.5" rx="0.5" fill="#c5cae9"/><circle cx="24" cy="10" r="6" fill="#1565c0"/><path d="M24 7v6M21 10h6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  card_out: `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="4" y="10" width="20" height="14" rx="2" fill="#8e24aa" stroke="#6a1b9a" stroke-width="1.2"/><path d="M4 15h20" stroke="#fff" stroke-width="2"/><rect x="7" y="19" width="6" height="2.5" rx="0.5" fill="#e1bee7"/><circle cx="24" cy="10" r="6" fill="#ad1457"/><path d="M21 10h6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  cash_to_card: `<svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="9" cy="22" rx="6" ry="4.5" fill="#c4a574" stroke="#8a6b3d" stroke-width="1"/><path d="M5.5 19c0-3.5 1.6-7 3.5-7s3.5 3.5 3.5 7" fill="#d4b896" stroke="#8a6b3d" stroke-width="1"/><path d="M15 16h4M17.5 13.5L21 16l-3.5 2.5" fill="none" stroke="#1565c0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="20" y="12" width="10" height="8" rx="1.2" fill="#5c6bc0" stroke="#3949ab" stroke-width="1"/><path d="M20 15h10" stroke="#fff" stroke-width="1.4"/></svg>`,
  card_to_cash: `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="2" y="12" width="10" height="8" rx="1.2" fill="#5c6bc0" stroke="#3949ab" stroke-width="1"/><path d="M2 15h10" stroke="#fff" stroke-width="1.4"/><path d="M13 16h4M15.5 13.5L19 16l-3.5 2.5" fill="none" stroke="#2e7d32" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="24" cy="22" rx="6" ry="4.5" fill="#c4a574" stroke="#8a6b3d" stroke-width="1"/><path d="M20.5 19c0-3.5 1.6-7 3.5-7s3.5 3.5 3.5 7" fill="#d4b896" stroke="#8a6b3d" stroke-width="1"/></svg>`,
  ignore: `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M10 10l12 12M22 10L10 22" stroke="#c62828" stroke-width="3.2" stroke-linecap="round"/></svg>`,
  parts: `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="5.5" fill="#6d4c41" stroke="#4e342e" stroke-width="1.2"/><path d="M16 4.5v3.2M16 24.3v3.2M4.5 16h3.2M24.3 16h3.2M8.2 8.2l2.3 2.3M21.5 21.5l2.3 2.3M8.2 23.8l2.3-2.3M21.5 10.5l2.3-2.3" stroke="#8d6e63" stroke-width="2.2" stroke-linecap="round"/><circle cx="16" cy="16" r="2.2" fill="#efebe9"/></svg>`,
};

const CJ_LAST_CASHBOX_KEY = "jarvis_cj_last_cashbox_id";
const CJ_LAST_CARD_CASHBOX_KEY = "jarvis_cj_last_card_cashbox_id";

function getLastCashboxId(preferCard = false) {
  try {
    const key = preferCard ? CJ_LAST_CARD_CASHBOX_KEY : CJ_LAST_CASHBOX_KEY;
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function setLastCashboxId(id, preferCard = false) {
  try {
    if (!id) return;
    const key = preferCard ? CJ_LAST_CARD_CASHBOX_KEY : CJ_LAST_CASHBOX_KEY;
    localStorage.setItem(key, String(id));
  } catch {
    /* ignore */
  }
}

function pickPaymentCashbox(cashboxes, formSelected, { preferCard = false } = {}) {
  const list = cashboxes || [];
  const last = getLastCashboxId(preferCard);
  if (last && list.some((b) => String(b.id) === String(last))) return String(last);
  if (preferCard) {
    const cardBox = list.find((b) => /карт/i.test(String(b.name || "")));
    if (cardBox) return String(cardBox.id);
  }
  if (formSelected && list.some((b) => String(b.id) === String(formSelected))) {
    return String(formSelected);
  }
  return list[0] ? String(list[0].id) : "";
}

function isPaymentLabel(label) {
  return /(предоплат|доплат|\bоплат|\bаванс|\bпред\b|срочн|остаток|на\s*карт|на\s*сч[её]т|безнал|терминал)/i.test(
    String(label || "").replace(/ё/g, "е"),
  );
}

function extractOrderIdFromText(raw) {
  const s = String(raw || "").replace(/\u00a0/g, " ");
  const m = s.match(/\b(\d{5,})\b/);
  return m ? m[1] : "";
}

const CJ_REFUND_RE = /возврат|вернул|верну(?:ть|ли)?(?![а-яё])|поверн/i;

/** Возврат денег клиенту по квитанции: «125267 -750 возврат» (из кассы/карты, с номером). */
function isRefundLine(line) {
  if (!line || (line.action !== "cash_out" && line.action !== "card_out") || !line.order_id) return false;
  if (line.is_breakdown_total) return false;
  if (line.refund_manual === true) return true;
  if (line.refund_manual === false || line.parts_manual === true || line.force_parts) return false;
  return CJ_REFUND_RE.test(String(line.raw || line.note || ""));
}

function isPartsAttachLine(line) {
  if (!line || line.action !== "cash_out" || !line.order_id) return false;
  if (line.is_breakdown_total) return false;
  // false — явно снято кнопкой; true — принудительно ЗЧ
  if (line.parts_manual === false) return false;
  if (line.parts_manual === true || line.force_parts) return true;
  if (isRefundLine(line)) return false;
  const raw = String(line.raw || line.note || "").trim();
  const core = raw.replace(/^зч\.?\s+/i, "").trim();
  // приход «+2500 …» / «… грн» — не ЗЧ (кроме ручной отметки выше)
  if (/[+]|\bгрн\b|\buah\b|₴/i.test(core)) return false;
  const oid = String(line.order_id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const n = core.toLowerCase().replace(/ё/g, "е");
  if (/(^|\s)(зп|зарплат\w*)(\s|$)/.test(n)) return false;
  // «123956 -256 …» / «123959 -427 зч»
  if (new RegExp(`^${oid}\\s*[-−–]\\s*\\d+(?:[.,]\\d+)?\\b`).test(core)) {
    return true;
  }
  // «122114 - помпа - 1500»
  if (new RegExp(`^${oid}\\s*[-−–]\\s*.+\\s*[-−–]\\s*\\d+(?:[.,]\\d+)?\\s*$`).test(core)) {
    return true;
  }
  // «121985 - Шлейфы , датчики, 2000»
  if (new RegExp(`^${oid}\\s*[-−–]\\s*.+,\\s*\\d+(?:[.,]\\d+)?\\s*$`).test(core)) {
    return true;
  }
  // «122084 енкодер глайди 700» / «122361 акб 700»
  // «125439 200 зч» / «125515 100 провод» — сумма сразу после №, потом название
  const amtFirst = core.match(new RegExp(`^${oid}\\s+(\\d+(?:[.,]\\d+)?)\\s+(\\D.*)$`));
  if (amtFirst && !isPaymentLabel(amtFirst[2])) {
    const a = Number(String(amtFirst[1]).replace(",", "."));
    const la = Math.abs(Number(line.amount) || 0);
    return !la || Math.abs(a - la) <= 0.01;
  }
  // «125640 акумы 14 шт 1877 грн» — «грн» после суммы, как на сервере (is_parts_attach_line)
  const space = core.match(
    new RegExp(`^${oid}\\s+(?![+\\-−–])(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*(?:грн|uah|₴)?\\.?\\s*$`, "i"),
  );
  if (!space || isPaymentLabel(space[1])) return false;
  const spaceAmt = Number(String(space[2]).replace(",", "."));
  const lineAmt = Math.abs(Number(line.amount) || 0);
  if (lineAmt > 0 && Math.abs(spaceAmt - lineAmt) > 0.01) return false;
  return true;
}

/** Уже открытый журнал: «122361 акб 700» → из кассы / ЗЧ, без полного перепарса. */
function reclassifyPartsLines(lines) {
  let n = 0;
  for (const line of lines || []) {
    if (line.posted || line.is_checkpoint || line.is_breakdown_total) continue;
    const oid = line.order_id ? String(line.order_id) : "";
    if (!oid) continue;
    const raw = String(line.raw || line.note || "").trim();
    const core = raw.replace(/^зч\.?\s+/i, "").trim();
    // не трогаем явные приходы и оплаты «на счёт/карту»
    if (/[+]|\bгрн\b|\buah\b|₴/i.test(core)) continue;
    if (isPaymentLabel(core)) continue;
    const esc = oid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const space = core.match(
      new RegExp(`^${esc}\\s+(?![+\\-−–])(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*$`),
    );
    if (!space || isPaymentLabel(space[1])) continue;
    if (/(^|\s)(зп|зарплат\w*)(\s|$)/i.test(core)) continue;
    if (CJ_REFUND_RE.test(core)) continue;
    const spaceAmt = Number(String(space[2]).replace(",", "."));
    const lineAmt = Math.abs(Number(line.amount) || 0);
    // «+2500 … 08,10» ловит 08,10 — сумма должна совпасть с суммой строки
    if (lineAmt > 0 && Math.abs(spaceAmt - lineAmt) > 0.01) continue;
    line.action = "cash_out";
    line.is_breakdown = true;
    n += 1;
  }
  return n;
}

function importableCashJournalLines(lines) {
  return (lines || []).filter((l) => {
    if (l.posted) return false;
    if (l.is_quote || l.is_checkpoint || l.is_breakdown_total) return false;
    const amt = Math.abs(Number(l.amount) || 0);
    if (amt <= 0) return false;
    if (isRefundLine(l)) return true;
    if (isPartsAttachLine(l)) return true;
    if (l.is_breakdown) return false;
    if ((l.action === "cash_in" || l.action === "card_in") && l.order_id) return true;
    if (l.action === "cash_out" && !l.order_id) return true;
    return false;
  });
}

function closeCashImportModal() {
  document.getElementById("cj-import-modal")?.remove();
}

function guessCategoryId(categories, note) {
  const n = String(note || "").toLowerCase();
  const rules = [
    [/такси|бензин|логістик|логистик|почт/, /логистик|почт|транспорт/i],
    [/зп|зарплат/, /зарплат/i],
    [/аренда|оренда/, /аренд/i],
    [/смс|телефон|связь|зв.язок/, /телефон|смс|связ|телефони/i],
  ];
  for (const [noteRe, catRe] of rules) {
    if (!noteRe.test(n)) continue;
    const hit = categories.find((c) => catRe.test(c.name || ""));
    if (hit) return String(hit.id);
  }
  return "";
}

function guessContractorId(contractors, note) {
  const n = String(note || "").toLowerCase();
  const hit = contractors.find((c) => {
    const name = String(c.name || "").toLowerCase();
    return name && n.includes(name);
  });
  return hit ? String(hit.id) : "";
}

async function openCashImportFlow(lines, { onUpdate } = {}) {
  const queue = importableCashJournalLines(lines);
  if (!queue.length) {
    alert(
      "Нет строк для внесения: «в кассу»/«в карту» с квитанцией, «из кассы» без заказа (расход), «из кассы» с номером (привязка запчасти) или возврат клиенту по квитанции."
    );
    return;
  }
  await runCashImportStep(queue, 0, { onUpdate });
}

async function runCashImportStep(queue, index, { onUpdate } = {}) {
  closeCashImportModal();
  if (index >= queue.length) {
    alert("Готово: очередь внесения завершена.");
    return;
  }
  const line = queue[index];
  const overlay = document.createElement("div");
  overlay.id = "cj-import-modal";
  overlay.className = "cj-import-overlay";
  const card = document.createElement("div");
  card.className = "cj-import-card";
  const loadingLabel = isRefundLine(line)
    ? `Загрузка квитанции №${line.order_id} (возврат)…`
    : isPartsAttachLine(line)
      ? `Загрузка квитанции №${line.order_id} (запчасть)…`
      : line.action === "cash_out"
        ? "Загрузка формы расхода…"
        : `Загрузка квитанции №${line.order_id}…`;
  card.innerHTML = `<div class="cj-import-loading">${loadingLabel}</div>`;
  overlay.appendChild(card);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeCashImportModal();
  });
  document.body.appendChild(overlay);

  let preview;
  try {
    const resp = await fetch("/api/cash-journal/import/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        order_id: line.order_id ? String(line.order_id) : null,
        amount: Number(line.amount),
        action: line.action,
        line_id: line.id,
        cashbox_id: getLastCashboxId() || null,
        note: line.raw || line.note || "",
        parts_manual: !!(line.parts_manual || line.force_parts),
        refund: isRefundLine(line),
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
    preview = data;
  } catch (err) {
    card.innerHTML = `<div class="cj-import-error">Ошибка: ${err.message || err}</div>
      <div class="cj-import-actions"></div>`;
    const actionsEl = card.querySelector(".cj-import-actions");
    addImportBtn(actionsEl, "Закрыть", "is-muted", closeCashImportModal);
    addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
      runCashImportStep(queue, index + 1, { onUpdate })
    );
    return;
  }

  if (preview.branch?.foreign) {
    CJ_BRANCH_CACHE.set(String(line.order_id), preview.branch);
    line.branch_foreign = true;
    line.branch_where = preview.branch.accepted_where || null;
    const go = await new Promise((resolve) => {
      card.innerHTML = `
        <div class="cj-import-head"><strong>Проверьте номер квитанции</strong><span>${index + 1} / ${queue.length}</span></div>
        <div class="cj-import-line">${escapeHtml(line.raw || line.note || "")}</div>
        <div class="cj-foreign-alert">⚠ Квитанция №${escapeHtml(String(line.order_id))} принята на филиале
          «${escapeHtml(preview.branch.accepted_where || "Сахарова")}» — он к нам не относится.
          Скорее всего, в журнале ошибка в номере. Действие с этой квитанцией изменит чужой заказ.</div>
        <div class="cj-import-actions"></div>`;
      const actionsEl = card.querySelector(".cj-import-actions");
      addImportBtn(actionsEl, "Закрыть", "is-muted", () => resolve("close"));
      addImportBtn(actionsEl, "Пропустить строку", "is-primary", () => resolve("skip"));
      addImportBtn(actionsEl, "Всё равно продолжить", "is-skip", () => resolve("go"));
    });
    if (go === "close") {
      closeCashImportModal();
      return;
    }
    if (go === "skip") {
      runCashImportStep(queue, index + 1, { onUpdate });
      return;
    }
  }

  if (preview.kind === "cashbox_expense") {
    await renderCashExpenseImport(card, {
      queue,
      index,
      line,
      preview,
      onUpdate,
    });
    return;
  }

  if (preview.kind === "client_order_refund") {
    await renderRefundImport(card, { queue, index, line, preview, onUpdate });
    return;
  }

  if (preview.kind === "parts_attach") {
    await renderPartsAttachImport(card, {
      queue,
      index,
      line,
      preview,
      onUpdate,
    });
    return;
  }

  await renderCashPaymentImport(card, {
    queue,
    index,
    line,
    preview,
    onUpdate,
  });
}

function addImportBtn(parent, label, cls, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `cj-import-btn ${cls || ""}`;
  b.textContent = label;
  b.addEventListener("click", onClick);
  parent.appendChild(b);
  return b;
}

function wireSearchCombo(card, {
  combo,
  items,
  getSelected,
  setSelected,
  disabled,
  onPick,
}) {
  const root = card.querySelector(`[data-combo="${combo}"]`);
  if (!root || disabled) return;
  const input = root.querySelector(".cj-combo-input");
  const list = root.querySelector(".cj-combo-list");
  if (!input || !list) return;

  const hide = () => list.classList.add("is-hidden");
  const showFiltered = (q) => {
    const qq = String(q || "")
      .trim()
      .toLowerCase();
    const filtered = items.filter(
      (c) => !qq || String(c.name || "").toLowerCase().includes(qq)
    );
    if (!filtered.length) {
      list.innerHTML = `<li class="cj-combo-empty">Ничего не найдено</li>`;
    } else {
      const selected = String(getSelected() || "");
      list.innerHTML = filtered
        .slice(0, 100)
        .map((c) => {
          const id = String(c.id);
          const active = id === selected ? " is-active" : "";
          return `<li class="cj-combo-item${active}" role="option" data-id="${escapeHtml(id)}">${escapeHtml(c.name || id)}</li>`;
        })
        .join("");
    }
    list.classList.remove("is-hidden");
  };

  const applyPick = (id, label) => {
    setSelected(id || "");
    if (label != null) input.value = label;
    hide();
    onPick?.(id || "");
  };

  const pickExact = (text) => {
    const t = String(text || "").trim().toLowerCase();
    if (!t) {
      applyPick("", "");
      return;
    }
    const match = items.find((c) => String(c.name || "").toLowerCase() === t);
    if (match) applyPick(String(match.id), match.name || String(match.id));
    else setSelected("");
  };

  input.addEventListener("focus", () => showFiltered(input.value));
  input.addEventListener("input", () => {
    setSelected("");
    showFiltered(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hide();
      input.blur();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const first = list.querySelector(".cj-combo-item");
      if (first && !list.classList.contains("is-hidden")) {
        applyPick(first.dataset.id || "", first.textContent || "");
      } else {
        pickExact(input.value);
        hide();
      }
    }
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest(".cj-combo-item[data-id]");
    if (!li) return;
    e.preventDefault();
    applyPick(li.dataset.id || "", li.textContent || "");
  });
  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (!getSelected()) pickExact(input.value);
      if (getSelected()) {
        const name =
          items.find((c) => String(c.id) === String(getSelected()))?.name || "";
        if (name) input.value = name;
      }
      hide();
    }, 120);
  });
}

async function renderCashPaymentImport(card, { queue, index, line, preview, onUpdate }) {
  const order = preview.order || {};
  const pay = order.payment || {};
  const form = preview.payment_form || {};
  const cashboxes = form.cashboxes || [];
  const preferCard = line.action === "card_in";
  let step = "preview";
  let selectedCashbox = pickPaymentCashbox(cashboxes, form.selected_cashbox_id, {
    preferCard,
  });

  function render() {
    const feedHtml = (order.live_feed || [])
      .slice(0, 30)
      .map(
        (f) =>
          `<div class="cj-feed-row"><span class="cj-feed-date">${escapeHtml(f.date || "")}</span>
           <span class="cj-feed-author">${escapeHtml(f.author || "")}</span>
           <span class="cj-feed-text">${escapeHtml(f.text || "")}</span></div>`
      )
      .join("");
    const boxOpts = cashboxes
      .map((b) => {
        const bal = b.total_uah != null ? ` (${fmtMoney(b.total_uah)})` : "";
        const sel = String(b.id) === String(selectedCashbox) ? " selected" : "";
        return `<option value="${escapeHtml(String(b.id))}"${sel}>${escapeHtml(b.name || b.id)}${escapeHtml(bal)}</option>`;
      })
      .join("");
    const headTitle = preferCard ? "Внесение в базу · на карту" : "Внесение в базу · в кассу";
    const boxTitle = preferCard ? "Карта (касса CRM)" : "Касса";

    card.innerHTML = `
      <div class="cj-import-head">
        <strong>${headTitle}</strong>
        <span>${index + 1} / ${queue.length}</span>
      </div>
      <div class="cj-import-line">${escapeHtml(line.raw || line.note || "")} → <b>${fmtMoney(line.amount)}</b></div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Оплата
          <a href="${escapeHtml(order.url || "#")}" target="_blank" rel="noopener">№${escapeHtml(order.order_id || "")}</a>
        </div>
        <div class="cj-pay-grid">
          <div><span>Форма оплаты</span><strong>${escapeHtml(pay.payment_method || "—")}</strong></div>
          <div><span>Стоимость ремонта</span><strong>${fmtMoney(pay.repair_cost)}</strong></div>
          <div><span>Оплачено</span><strong>${fmtMoney(pay.paid)}</strong></div>
          <div><span>Предоплата</span><strong>${fmtMoney(pay.prepay)}</strong></div>
          <div><span>Итого к оплате</span><strong>${fmtMoney(pay.due)}</strong></div>
          <div><span>Сумма из журнала</span><strong>${fmtMoney(preview.amount)}</strong></div>
        </div>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Живая лента</div>
        <div class="cj-feed">${feedHtml || "<em>пусто</em>"}</div>
      </div>
      <div class="cj-import-section${step === "cashbox" || step === "done" ? "" : " is-hidden"}">
        <div class="cj-import-sec-title">${boxTitle}</div>
        <select class="cj-cashbox-select">${boxOpts}</select>
      </div>
      <div class="cj-import-status" data-status></div>
      <div class="cj-import-actions"></div>
    `;

    const actionsEl = card.querySelector(".cj-import-actions");
    const statusEl = card.querySelector("[data-status]");
    card.querySelector(".cj-cashbox-select")?.addEventListener("change", (e) => {
      selectedCashbox = e.target.value;
    });

    addImportBtn(actionsEl, "Закрыть", "is-muted", closeCashImportModal);

    if (step === "preview") {
      addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
      addImportBtn(actionsEl, "Принять оплату", "is-primary", () => {
        step = "cashbox";
        render();
      });
    } else if (step === "cashbox") {
      addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
      const acceptBtn = addImportBtn(actionsEl, "Принять", "is-success", async () => {
        if (!selectedCashbox) {
          statusEl.textContent = preferCard ? "Выберите карту/кассу" : "Выберите кассу";
          return;
        }
        acceptBtn.disabled = true;
        statusEl.textContent = "Отправка в CRM…";
        try {
          const resp = await fetch("/api/cash-journal/import/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "client_order_cash_in",
              order_id: String(line.order_id),
              amount: Number(preview.amount || line.amount),
              cashbox_id: String(selectedCashbox),
              currency_id: String(form.currency_id || "3"),
              form_act: form.form_act || "pay_for_repair_form",
              transaction_type: String(form.transaction_type || "2"),
              order_kind: form.order_kind || "repair",
              line_id: line.id,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
          setLastCashboxId(selectedCashbox, preferCard);
          line.posted = true;
          step = "done";
          statusEl.textContent = data.crm?.msg || "Оплата внесена.";
          onUpdate?.();
          render();
        } catch (err) {
          acceptBtn.disabled = false;
          statusEl.textContent = `Ошибка: ${err.message || err}`;
        }
      });
    } else if (step === "done") {
      addImportBtn(actionsEl, "Следующая", "is-primary", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
    }
  }

  render();
}

async function renderRefundImport(card, { queue, index, line, preview, onUpdate }) {
  const order = preview.order || {};
  const pay = order.payment || {};
  const form = preview.refund_form || {};
  const cashboxes = form.cashboxes || [];
  const amount = Math.abs(Number(preview.amount || line.amount) || 0);
  const paid = form.paid != null ? Number(form.paid) : pay.paid != null ? Number(pay.paid) : null;
  const tooMuch = paid != null && amount > paid + 0.009;
  const fromCard = line.action === "card_out";
  let selectedCashbox = "";
  const last = getLastCashboxId(fromCard);
  if (last && cashboxes.some((b) => String(b.id) === String(last))) selectedCashbox = String(last);
  else if (fromCard) selectedCashbox = String((cashboxes.find((b) => /безнал|карт/i.test(b.name || "")) || cashboxes[0] || {}).id || "");
  else selectedCashbox = String((cashboxes.find((b) => !/безнал|сейф/i.test(b.name || "")) || cashboxes[0] || {}).id || "");
  let step = "form";

  function render() {
    const feedHtml = (order.live_feed || [])
      .slice(0, 20)
      .map(
        (f) =>
          `<div class="cj-feed-row"><span class="cj-feed-date">${escapeHtml(f.date || "")}</span>
           <span class="cj-feed-author">${escapeHtml(f.author || "")}</span>
           <span class="cj-feed-text">${escapeHtml(f.text || "")}</span></div>`
      )
      .join("");
    const boxOpts = cashboxes
      .map((b) => {
        const bal = b.total_uah != null ? ` (${fmtMoney(b.total_uah)})` : "";
        const sel = String(b.id) === String(selectedCashbox) ? " selected" : "";
        return `<option value="${escapeHtml(String(b.id))}"${sel}>${escapeHtml(b.name || b.id)}${escapeHtml(bal)}</option>`;
      })
      .join("");
    const blocked = !form.has_form || tooMuch || !cashboxes.length;
    const reason = !form.has_form
      ? form.warning || "CRM не даёт сделать возврат по этому заказу."
      : tooMuch
        ? `Возврат ${fmtMoney(amount)} больше оплаченного по заказу (${fmtMoney(paid)}). Проверьте сумму или номер квитанции.`
        : !cashboxes.length
          ? "CRM не предложила ни одной кассы для возврата."
          : form.warning || "";
    card.innerHTML = `
      <div class="cj-import-head">
        <strong>Возврат клиенту · ${fromCard ? "с карты" : "из кассы"}</strong>
        <span>${index + 1} / ${queue.length}</span>
      </div>
      <div class="cj-import-line">${escapeHtml(line.raw || line.note || "")} → <b>${fmtMoney(amount)}</b></div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Квитанция
          <a href="${escapeHtml(order.url || "#")}" target="_blank" rel="noopener">№${escapeHtml(order.order_id || line.order_id || "")}</a>
        </div>
        <div class="cj-pay-grid">
          <div><span>Форма оплаты</span><strong>${escapeHtml(form.payment_method || pay.payment_method || "—")}</strong></div>
          <div><span>Стоимость ремонта</span><strong>${fmtMoney(form.repair_cost ?? pay.repair_cost)}</strong></div>
          <div><span>Оплачено</span><strong>${fmtMoney(paid)}</strong></div>
          <div><span>Вернуть</span><strong style="color:#c62828">${fmtMoney(amount)}</strong></div>
        </div>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Живая лента</div>
        <div class="cj-feed">${feedHtml || "<em>пусто</em>"}</div>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Выдать из кассы</div>
        <select class="cj-cashbox-select"${blocked ? " disabled" : ""}>${boxOpts}</select>
      </div>
      <div class="cj-import-status" data-status>${escapeHtml(reason)}</div>
      <div class="cj-import-actions"></div>
    `;
    const actionsEl = card.querySelector(".cj-import-actions");
    const statusEl = card.querySelector("[data-status]");
    card.querySelector(".cj-cashbox-select")?.addEventListener("change", (e) => {
      selectedCashbox = e.target.value;
    });
    addImportBtn(actionsEl, "Закрыть", "is-muted", closeCashImportModal);
    if (step === "done") {
      addImportBtn(actionsEl, "Следующая", "is-primary", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
      return;
    }
    addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
      runCashImportStep(queue, index + 1, { onUpdate })
    );
    if (blocked) return;
    const btn = addImportBtn(actionsEl, `Вернуть ${fmtMoney(amount)}`, "is-success", async () => {
      if (!selectedCashbox) {
        statusEl.textContent = "Выберите кассу";
        return;
      }
      const boxName = (cashboxes.find((b) => String(b.id) === String(selectedCashbox)) || {}).name || "";
      if (!confirm(`Вернуть клиенту ${fmtMoney(amount)} грн по №${line.order_id} из кассы «${boxName}»?`)) return;
      btn.disabled = true;
      statusEl.textContent = "Отправка в CRM…";
      try {
        const resp = await fetch("/api/cash-journal/import/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "client_order_refund",
            order_id: String(line.order_id),
            amount,
            cashbox_id: String(selectedCashbox),
            line_id: line.id,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
        setLastCashboxId(selectedCashbox, fromCard);
        line.posted = true;
        step = "done";
        render();
        card.querySelector("[data-status]").textContent = data.crm?.msg || "Возврат проведён.";
        onUpdate?.();
      } catch (err) {
        btn.disabled = false;
        statusEl.textContent = `Ошибка: ${err.message || err}`;
      }
    });
  }

  render();
}

async function renderCashExpenseImport(card, { queue, index, line, preview, onUpdate }) {
  const form = preview.expense_form || {};
  const cashboxes = form.cashboxes || [];
  const categories = form.categories || [];
  let selectedCashbox =
    getLastCashboxId() ||
    form.selected_cashbox_id ||
    cashboxes[0]?.id ||
    "";
  if (
    selectedCashbox &&
    !cashboxes.some((b) => String(b.id) === String(selectedCashbox))
  ) {
    selectedCashbox = form.selected_cashbox_id || cashboxes[0]?.id || "";
  }
  let selectedCategory = guessCategoryId(categories, preview.note || line.raw);
  let contractors = [];
  let selectedContractor = "";
  let comment = preview.note || line.raw || line.note || "";
  let step = "form"; // form | done
  let loadingContractors = false;

  async function loadContractors(categoryId) {
    contractors = [];
    selectedContractor = "";
    if (!categoryId) return;
    loadingContractors = true;
    render();
    try {
      const resp = await fetch(
        `/api/cash-journal/import/contractors?category_id=${encodeURIComponent(categoryId)}`
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
      contractors = data.contractors || [];
      selectedContractor = guessContractorId(contractors, comment);
    } catch (err) {
      contractors = [];
      card.querySelector("[data-status]") &&
        (card.querySelector("[data-status]").textContent = `Ошибка контрагентов: ${err.message || err}`);
    } finally {
      loadingContractors = false;
      render();
    }
  }

  function render() {
    const boxOpts = cashboxes
      .map((b) => {
        const bal = b.total_uah != null ? ` (${fmtMoney(b.total_uah)})` : "";
        const sel = String(b.id) === String(selectedCashbox) ? " selected" : "";
        return `<option value="${escapeHtml(String(b.id))}"${sel}>${escapeHtml(b.name || b.id)}${escapeHtml(bal)}</option>`;
      })
      .join("");
    const selectedCategoryName =
      categories.find((c) => String(c.id) === String(selectedCategory))?.name || "";
    const selectedContractorName =
      contractors.find((c) => String(c.id) === String(selectedContractor))?.name || "";
    const categoryDisabled = step === "done";
    const contractorDisabled = step === "done" || loadingContractors || !contractors.length;

    card.innerHTML = `
      <div class="cj-import-head">
        <strong>Внесение в базу · расход</strong>
        <span>${index + 1} / ${queue.length}</span>
      </div>
      <div class="cj-import-line">${escapeHtml(line.raw || line.note || "")} → <b>${fmtMoney(line.amount)}</b></div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">С кассы</div>
        <select class="cj-cashbox-select" data-field="cashbox" ${step === "done" ? "disabled" : ""}>${boxOpts}</select>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Статья</div>
        <div class="cj-combo" data-combo="category">
          <input type="text" class="cj-combo-input" data-field="category-query"
            placeholder="Начните вводить статью…"
            value="${escapeHtml(selectedCategoryName)}"
            autocomplete="off"
            ${categoryDisabled ? "disabled" : ""} />
          <ul class="cj-combo-list is-hidden" role="listbox"></ul>
        </div>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Контрагент ${loadingContractors ? "(загрузка…)" : ""}</div>
        <div class="cj-combo" data-combo="contractor">
          <input type="text" class="cj-combo-input" data-field="contractor-query"
            placeholder="${contractors.length ? "Начните вводить имя…" : "Сначала выберите статью"}"
            value="${escapeHtml(selectedContractorName)}"
            autocomplete="off"
            ${contractorDisabled ? "disabled" : ""} />
          <ul class="cj-combo-list is-hidden" role="listbox"></ul>
        </div>
      </div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Примечание</div>
        <textarea class="cj-import-comment" data-field="comment" rows="2" ${step === "done" ? "disabled" : ""}>${escapeHtml(comment)}</textarea>
      </div>
      <div class="cj-import-status" data-status></div>
      <div class="cj-import-actions"></div>
    `;

    const actionsEl = card.querySelector(".cj-import-actions");
    const statusEl = card.querySelector("[data-status]");

    card.querySelector('[data-field="cashbox"]')?.addEventListener("change", (e) => {
      selectedCashbox = e.target.value;
    });
    wireSearchCombo(card, {
      combo: "category",
      items: categories,
      getSelected: () => selectedCategory,
      setSelected: (id) => {
        selectedCategory = id;
      },
      disabled: categoryDisabled,
      onPick: (id) => {
        if (id) loadContractors(id);
        else {
          contractors = [];
          selectedContractor = "";
          render();
        }
      },
    });
    wireSearchCombo(card, {
      combo: "contractor",
      items: contractors,
      getSelected: () => selectedContractor,
      setSelected: (id) => {
        selectedContractor = id;
      },
      disabled: contractorDisabled,
    });
    card.querySelector('[data-field="comment"]')?.addEventListener("input", (e) => {
      comment = e.target.value;
    });

    addImportBtn(actionsEl, "Закрыть", "is-muted", closeCashImportModal);

    if (step === "form") {
      addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
      const issueBtn = addImportBtn(actionsEl, "Выдать", "is-success", async () => {
        if (!selectedCashbox) {
          statusEl.textContent = "Выберите кассу";
          return;
        }
        if (!selectedCategory) {
          statusEl.textContent = "Выберите статью";
          return;
        }
        if (!selectedContractor) {
          statusEl.textContent = "Выберите контрагента";
          return;
        }
        issueBtn.disabled = true;
        statusEl.textContent = "Отправка в CRM…";
        try {
          const resp = await fetch("/api/cash-journal/import/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "cashbox_expense",
              amount: Number(preview.amount || line.amount),
              cashbox_id: String(selectedCashbox),
              category_id: String(selectedCategory),
              contractor_id: String(selectedContractor),
              comment: comment || "",
              currency_id: String(form.currency_id || "3"),
              line_id: line.id,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
          setLastCashboxId(selectedCashbox);
          line.posted = true;
          step = "done";
          statusEl.textContent = data.crm?.msg || "Расход проведён.";
          onUpdate?.();
          render();
        } catch (err) {
          issueBtn.disabled = false;
          statusEl.textContent = `Ошибка: ${err.message || err}`;
        }
      });
    } else if (step === "done") {
      addImportBtn(actionsEl, "Следующая", "is-primary", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
    }
  }

  render();
  if (selectedCategory) {
    await loadContractors(selectedCategory);
  }
}

async function renderPartsAttachImport(card, { queue, index, line, preview, onUpdate }) {
  const order = preview.order || {};
  const payment = order.payment || {};
  let step = "preview"; // preview | done

  function render() {
    const statusLine = preview.will_change_status
      ? `${escapeHtml(preview.current_status_name || preview.current_status_id || "—")} → <b>${escapeHtml(preview.target_status_name || "В процессе ремонта")}</b> (потом вернём)`
      : `Уже «${escapeHtml(preview.current_status_name || preview.target_status_name || "В процессе ремонта")}» — менять не нужно`;

    card.innerHTML = `
      <div class="cj-import-head">
        <strong>Внесение в базу · запчасть</strong>
        <span>${index + 1} / ${queue.length}</span>
      </div>
      <div class="cj-import-line">${escapeHtml(line.raw || line.note || "")} → <b>${fmtMoney(Math.abs(Number(preview.amount || line.amount) || 0))}</b></div>
      <div class="cj-import-section">
        <div class="cj-import-sec-title">Квитанция №${escapeHtml(String(preview.order_id || line.order_id || ""))}</div>
        <div class="cj-import-meta">
          <div>Статус: ${statusLine}</div>
          <div>Товар: <b>${escapeHtml(preview.product_title || "Запчасти.")}</b></div>
          <div>Поставщик: <b>${escapeHtml(preview.supplier_name || "prom.ua")}</b></div>
          <div>Цена: <b>${fmtMoney(Math.abs(Number(preview.amount || line.amount) || 0))}</b></div>
          <div>Оплата в CRM: ремонт ${fmtMoney(payment.repair_cost)} · оплачено ${fmtMoney(payment.paid)} · к оплате ${fmtMoney(payment.due)}</div>
        </div>
      </div>
      <div class="cj-import-status" data-status></div>
      <div class="cj-import-actions"></div>
    `;

    const actionsEl = card.querySelector(".cj-import-actions");
    const statusEl = card.querySelector("[data-status]");
    addImportBtn(actionsEl, "Закрыть", "is-muted", closeCashImportModal);

    if (step === "preview") {
      addImportBtn(actionsEl, "Пропустить", "is-skip", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
      const goBtn = addImportBtn(actionsEl, "Привязать запчасть", "is-success", async () => {
        goBtn.disabled = true;
        statusEl.textContent = "Привязка в CRM (статус → заказ → оприходование)…";
        try {
          const resp = await fetch("/api/cash-journal/import/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "parts_attach",
              order_id: String(preview.order_id || line.order_id),
              amount: Math.abs(Number(preview.amount || line.amount) || 0),
              note: preview.note || line.raw || line.note || "",
              line_id: line.id,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.detail || data.error || resp.statusText);
          line.posted = true;
          step = "done";
          const so = data.supplier_order_id ? ` · ЗП №${data.supplier_order_id}` : "";
          statusEl.textContent =
            (data.crm && (data.crm.msg || data.crm.message)) ||
            `Запчасть оприходована${so}.`;
          onUpdate?.();
          render();
        } catch (err) {
          goBtn.disabled = false;
          statusEl.textContent = `Ошибка: ${err.message || err}`;
        }
      });
    } else if (step === "done") {
      addImportBtn(actionsEl, "Следующая", "is-primary", () =>
        runCashImportStep(queue, index + 1, { onUpdate })
      );
    }
  }

  render();
}

const CJ_BRANCH_CACHE = new Map();

async function checkJournalBranches(data, onDone) {
  const ids = [...new Set((data.lines || []).map((l) => String(l.order_id || "")).filter((x) => /^\d{4,}$/.test(x)))];
  const need = ids.filter((id) => !CJ_BRANCH_CACHE.has(id));
  if (need.length) {
    try {
      const resp = await fetch("/api/cash-journal/orders-branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_ids: need }),
      });
      const res = await resp.json().catch(() => ({}));
      if (resp.ok) Object.entries(res.items || {}).forEach(([k, v]) => CJ_BRANCH_CACHE.set(k, v));
    } catch {
      return; // CRM недоступна — просто без подсветки
    }
  }
  let changed = false;
  for (const l of data.lines || []) {
    const info = CJ_BRANCH_CACHE.get(String(l.order_id || ""));
    if (!info || info.error) continue;
    const foreign = !!info.foreign;
    if (l.branch_foreign !== foreign || l.branch_where !== info.accepted_where) {
      l.branch_foreign = foreign;
      l.branch_where = info.accepted_where || null;
      changed = true;
    }
  }
  if (changed) onDone?.();
}

function renderCashJournal(journal) {
  const root = document.createElement("div");
  root.className = "cash-journal";
  const data = {
    opening_cash: journal.opening_cash,
    opening_card: journal.opening_card,
    lines: (journal.lines || []).map((l) => ({ ...l })),
  };
  // Текущий подход без перезапуска: строки вида «акб 700» → ЗЧ
  reclassifyPartsLines(data.lines);
  // где приняты квитанции журнала: Сахарова — чужой филиал, скорее всего ошибка в номере
  setTimeout(() => checkJournalBranches(data, () => {
    renderLines();
    refreshSummary();
  }), 0);

  const title = document.createElement("div");
  title.className = "cash-journal-title";
  title.textContent = journal.title || "Сведение кассы";
  root.appendChild(title);

  const opening = document.createElement("div");
  opening.className = "cash-journal-opening";
  root.appendChild(opening);

  const summary = document.createElement("div");
  summary.className = "cash-journal-summary";
  root.appendChild(summary);

  const toolbar = document.createElement("div");
  toolbar.className = "cash-journal-toolbar";
  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.className = "cj-import-open";
  importBtn.textContent = "Внести в базу";
  importBtn.addEventListener("click", () => {
    reclassifyPartsLines(data.lines);
    renderLines();
    refreshSummary();
    openCashImportFlow(data.lines, { onUpdate: renderLines });
  });
  toolbar.appendChild(importBtn);
  root.appendChild(toolbar);

  const head = document.createElement("div");
  head.className = "cj-cols-head";
  head.innerHTML = `<span>№</span><span>Текст</span><span>Сумма</span>`;
  root.appendChild(head);

  const list = document.createElement("div");
  list.className = "cash-journal-lines";
  root.appendChild(list);

  const actions = journal.actions || [
    { id: "cash_in", label: "в кассу" },
    { id: "cash_out", label: "из кассы" },
    { id: "card_in", label: "в карту" },
    { id: "card_out", label: "из карты" },
    { id: "cash_to_card", label: "из кассы в карту" },
    { id: "card_to_cash", label: "из карты в кассу" },
    { id: "ignore", label: "игнорировать транзакцию" },
  ];

  function refreshSummary() {
    enrichCheckpoints(data);
    const tot = computeCashJournal(data);
    opening.textContent = `Начальные балансы: Касса: ${fmtMoney(data.opening_cash)} | Карта: ${fmtMoney(data.opening_card)}`;
    summary.innerHTML = `
      <div class="cj-pill"><span>Касса</span><strong>${fmtMoney(data.opening_cash)}</strong><em>→</em><strong>${fmtMoney(tot.cash)}</strong></div>
      <div class="cj-pill"><span>Карта</span><strong>${fmtMoney(data.opening_card)}</strong><em>→</em><strong>${fmtMoney(tot.card)}</strong></div>
    `;
  }

  function renderLines() {
    enrichCheckpoints(data);
    list.innerHTML = "";
    data.lines.forEach((line, idx) => {
      const mismatch =
        line.is_checkpoint &&
        (line.cash_match === false || line.card_match === false);
      const row = document.createElement("div");
      row.className = `cash-journal-line${
        line.is_checkpoint
          ? ` is-checkpoint${mismatch ? " is-mismatch" : " is-match"}`
          : line.is_breakdown_total
            ? " is-breakdown is-breakdown-total"
            : line.is_breakdown
              ? " is-breakdown"
              : line.is_quote
                ? " is-quote"
                : line.action === "ignore"
                  ? " is-ignored"
                  : ""
      }${line.posted ? " is-posted" : ""}${line.branch_foreign ? " is-foreign-branch" : ""}`;
      if (line.branch_foreign) {
        row.title = `Квитанция №${line.order_id} принята: ${line.branch_where || "Сахарова"} — не наш филиал. Проверьте номер!`;
      }

      const num = document.createElement("div");
      num.className = "cj-num";
      num.textContent = String(idx + 1);

      const main = document.createElement("div");
      main.className = "cj-main";

      const text = document.createElement("div");
      text.className = "cj-text";
      if (line.is_checkpoint) {
        const badge = document.createElement("span");
        badge.className = "cj-checkpoint-badge";
        badge.textContent = "сверка";
        text.appendChild(badge);
      } else if (line.is_breakdown_total) {
        const badge = document.createElement("span");
        badge.className = "cj-breakdown-badge is-total";
        badge.textContent = "итог ЗЧ";
        text.appendChild(badge);
      } else if (line.is_breakdown) {
        const badge = document.createElement("span");
        badge.className = "cj-breakdown-badge";
        badge.textContent = "ЗЧ";
        text.appendChild(badge);
      } else if (isRefundLine(line)) {
        const badge = document.createElement("span");
        badge.className = "cj-breakdown-badge cj-refund-badge";
        badge.textContent = "возврат";
        text.appendChild(badge);
      } else if (line.is_quote) {
        const badge = document.createElement("span");
        badge.className = "cj-quote-badge";
        badge.textContent = "цитата";
        text.appendChild(badge);
      }
      if (line.branch_foreign) {
        const badge = document.createElement("span");
        badge.className = "cj-foreign-badge";
        badge.textContent = `⚠ ${line.branch_where || "Сахарова"} — не наш филиал`;
        text.appendChild(badge);
      }
      let label = line.raw || line.note || "";
      const oid = line.order_id ? String(line.order_id) : "";
      if (oid && !String(label).includes(oid)) {
        label = `${oid} ${label}`.trim();
      }
      const labelNode = document.createTextNode(label);
      text.appendChild(labelNode);
      if (line.posted) text.appendChild(document.createTextNode(" ✓ внесено"));
      main.appendChild(text);

      if (line.is_checkpoint) {
        const cp = document.createElement("div");
        cp.className = "cj-checkpoint";
        cp.textContent = checkpointLineHtml(line);
        main.appendChild(cp);
      }

      if (!line.is_checkpoint) {
        const btns = document.createElement("div");
        btns.className = "cj-actions";
        actions.forEach((act) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `cj-btn cj-btn-icon${line.action === act.id ? " active" : ""}`;
          b.title = act.label;
          b.setAttribute("aria-label", act.label);
          b.disabled = !!line.posted;
          b.innerHTML = CJ_ACTION_ICONS[act.id] || "";
          b.addEventListener("click", () => {
            const row = data.lines[idx];
            row.action = act.id;
            // смена типа операции снимает ручную ЗЧ, если ушли с «из кассы»
            if (act.id !== "cash_out" && row.parts_manual) {
              row.parts_manual = false;
              row.is_breakdown = false;
            }
            if (act.id !== "cash_out" && act.id !== "card_out" && row.refund_manual) {
              row.refund_manual = undefined;
            }
            renderLines();
            refreshSummary();
          });
          btns.appendChild(b);
        });
        if (!line.is_breakdown_total) {
          const partsOn =
            line.parts_manual === true ||
            (line.parts_manual !== false &&
              !!(line.is_breakdown || isPartsAttachLine(line)));
          const pb = document.createElement("button");
          pb.type = "button";
          pb.className = `cj-btn cj-btn-icon cj-btn-parts${partsOn ? " active" : ""}`;
          pb.title = partsOn ? "Снять отметку «запчасть»" : "Отметить как запчасть";
          pb.setAttribute("aria-label", pb.title);
          pb.disabled = !!line.posted;
          pb.innerHTML = CJ_ACTION_ICONS.parts;
          pb.addEventListener("click", () => {
            const row = data.lines[idx];
            const on =
              row.parts_manual === true ||
              (row.parts_manual !== false &&
                !!(row.is_breakdown || isPartsAttachLine(row)));
            if (on) {
              row.parts_manual = false;
              row.is_breakdown = false;
              renderLines();
              refreshSummary();
              return;
            }
            let oid = row.order_id ? String(row.order_id) : "";
            if (!oid) {
              oid = extractOrderIdFromText(row.raw || row.note || "");
              if (oid) row.order_id = oid;
            }
            if (!oid) {
              alert("Для запчасти нужен номер квитанции в тексте строки.");
              return;
            }
            const amt = Math.abs(Number(row.amount) || 0);
            if (amt <= 0) {
              alert("Для запчасти нужна сумма больше 0.");
              return;
            }
            row.parts_manual = true;
            row.is_breakdown = true;
            row.refund_manual = false;
            row.action = "cash_out";
            renderLines();
            refreshSummary();
          });
          btns.appendChild(pb);

          const refundOn = isRefundLine(line);
          const rb = document.createElement("button");
          rb.type = "button";
          rb.className = `cj-btn cj-btn-icon cj-btn-refund${refundOn ? " active" : ""}`;
          rb.title = refundOn ? "Снять отметку «возврат клиенту»" : "Возврат денег клиенту по квитанции";
          rb.setAttribute("aria-label", rb.title);
          rb.disabled = !!line.posted;
          rb.innerHTML = CJ_REFUND_ICON;
          rb.addEventListener("click", () => {
            const row = data.lines[idx];
            if (isRefundLine(row)) {
              row.refund_manual = false;
              renderLines();
              refreshSummary();
              return;
            }
            let oid = row.order_id ? String(row.order_id) : "";
            if (!oid) {
              oid = extractOrderIdFromText(row.raw || row.note || "");
              if (oid) row.order_id = oid;
            }
            if (!oid) {
              alert("Для возврата нужен номер квитанции в тексте строки.");
              return;
            }
            row.refund_manual = true;
            row.parts_manual = false;
            row.is_breakdown = false;
            if (row.action !== "cash_out" && row.action !== "card_out") row.action = "cash_out";
            renderLines();
            refreshSummary();
          });
          btns.appendChild(rb);
        }
        main.appendChild(btns);
      }

      const sum = document.createElement("div");
      sum.className = "cj-sum";
      sum.textContent = line.is_checkpoint ? "—" : fmtMoney(line.amount);

      row.appendChild(num);
      row.appendChild(main);
      row.appendChild(sum);
      list.appendChild(row);
    });
  }

  renderLines();
  refreshSummary();
  return root;
}

function addBubble(role, text, extras = {}) {
  const el = document.createElement("div");
  el.className = `bubble ${role}`;
  const body = document.createElement("div");
  body.className = "bubble-body";
  const hasCashJournal = !!extras.cash_journals?.length;
  const hasStructuredTables = !!extras.tables?.length && !hasCashJournal;
  if (role === "assistant") {
    body.innerHTML = renderMarkdown(text, {
      stripTables: hasStructuredTables || hasCashJournal,
    });
  } else {
    body.textContent = text;
  }
  el.appendChild(body);
  if (hasCashJournal) {
    extras.cash_journals.forEach((journal) => {
      el.appendChild(renderCashJournal(journal));
    });
  } else if (hasStructuredTables) {
    extras.tables.forEach((table) => {
      el.appendChild(renderStructuredTable(table));
    });
  }
  if (extras.meta) {
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = extras.meta;
    el.appendChild(meta);
  }
  if (extras.charts?.length) {
    extras.charts.forEach((chart) => {
      const wrap = document.createElement("div");
      wrap.className = "chart-wrap";
      const canvas = document.createElement("canvas");
      canvas.height = 220;
      wrap.appendChild(canvas);
      el.appendChild(wrap);
      const palette = [
        "rgba(15, 110, 86, 0.75)",
        "rgba(198, 40, 40, 0.65)",
        "rgba(21, 101, 192, 0.7)",
        "rgba(245, 124, 0, 0.7)",
        "rgba(123, 31, 162, 0.65)",
        "rgba(0, 121, 107, 0.7)",
        "rgba(69, 90, 100, 0.7)",
        "rgba(46, 125, 50, 0.7)",
        "rgba(239, 108, 0, 0.7)",
        "rgba(84, 110, 122, 0.7)",
      ];
      requestAnimationFrame(() => {
        const datasets = (chart.datasets || []).map((ds, i) => {
          const fallback = palette[i % palette.length];
          return {
            ...ds,
            backgroundColor: ds.backgroundColor || fallback,
            borderColor: ds.borderColor || fallback,
            borderWidth: ds.borderWidth ?? 1.5,
            fill: ds.fill ?? (chart.type === "line" ? true : undefined),
            tension: ds.tension,
          };
        });
        // eslint-disable-next-line no-new
        new Chart(canvas, {
          type: chart.type || "bar",
          data: {
            labels: chart.labels || [],
            datasets,
          },
          options: {
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
              title: {
                display: !!chart.title,
                text: chart.title || "",
                font: { size: 14, weight: "600" },
              },
              legend: {
                display: datasets.length > 1 || (chart.labels || []).length > 6,
                position: "bottom",
              },
              tooltip: {
                callbacks: {
                  label(ctx) {
                    const v = ctx.parsed.y ?? ctx.parsed;
                    const num = Number(v);
                    return `${ctx.dataset.label || ""}: ${num.toLocaleString("ru-RU")}`;
                  },
                },
              },
            },
            scales: {
              x: {
                ticks: {
                  maxRotation: 45,
                  minRotation: 0,
                  autoSkip: true,
                  maxTicksLimit: 16,
                },
              },
              y: {
                beginAtZero: true,
                ticks: {
                  callback(v) {
                    return Number(v).toLocaleString("ru-RU");
                  },
                },
              },
            },
          },
        });
      });
    });
  }
  messagesEl.appendChild(el);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#chat-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  addBubble("user", text);
  const btn = $("#send-btn");
  btn.disabled = true;
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        conversation_id: state.conversationId,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Ошибка чата");
    state.conversationId = data.conversation_id;
    const tools = (data.tool_traces || []).map((t) => t.tool).join(", ");
    addBubble("assistant", data.message, {
      meta: tools ? `инструменты: ${tools}` : null,
      charts: data.charts || [],
      tables: data.tables || [],
      cash_journals: data.cash_journals || [],
    });
  } catch (err) {
    addBubble("assistant", String(err.message || err));
  } finally {
    btn.disabled = false;
    input.focus();
  }
});

async function loadSettings() {
  const res = await fetch("/api/settings");
  const data = await res.json();
  const form = $("#llm-form");
  form.llm_base_url.value = data.llm_base_url || "";
  form.llm_api_key.value = data.llm_api_key || "";
  form.llm_model.value = data.llm_model || "";
}

$("#llm-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const status = $("#llm-status");
  status.textContent = "Сохраняю...";
  const res = await fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      llm_base_url: form.llm_base_url.value,
      llm_api_key: form.llm_api_key.value,
      llm_model: form.llm_model.value,
    }),
  });
  if (!res.ok) {
    status.className = "status err";
    status.textContent = "Не удалось сохранить";
    return;
  }
  status.className = "status ok";
  status.textContent = "Сохранено";
  await loadSettings();
});

function fieldInput(field, value) {
  if (field.type === "checkbox") {
    return `<div class="checkbox-row">
      <input type="checkbox" name="${field.key}" ${value ? "checked" : ""} />
      <span>${field.label}</span>
    </div>`;
  }
  if (field.type === "textarea") {
    return `<label>
      ${field.label}
      <textarea name="${field.key}" rows="6" placeholder="${escapeHtml(field.placeholder || "")}">${escapeHtml(
        value ?? "",
      )}</textarea>
      ${field.help ? `<span class="field-help">${field.help}</span>` : ""}
    </label>`;
  }
  return `<label>
    ${field.label}
    <input name="${field.key}" type="${field.type}" value="${escapeHtml(value ?? "")}" placeholder="${escapeHtml(
      field.placeholder || "",
    )}" />
    ${field.help ? `<span class="field-help">${field.help}</span>` : ""}
  </label>`;
}

async function loadModules() {
  const res = await fetch("/api/modules");
  const data = await res.json();
  const root = $("#modules-list");
  root.innerHTML = "";
  for (const mod of data.modules) {
    const card = document.createElement("div");
    card.className = "module-card";
    card.innerHTML = `
      <h2>${mod.name}</h2>
      <p class="desc">${mod.description}</p>
      <form data-module="${mod.id}">
        ${mod.settings
          .map((f) => fieldInput(f, mod.values?.[f.key]))
          .join("")}
        <div class="actions">
          <button type="submit">Сохранить</button>
          ${
            mod.id === "gincore"
              ? `<button type="button" class="secondary" data-test="gincore">Проверить вход</button>`
              : ""
          }
          ${
            mod.id === "vyrobotka"
              ? `<button type="button" class="secondary" data-test="vyrobotka">Проверить подключение</button>`
              : ""
          }
        </div>
        <p class="status" data-status></p>
      </form>
    `;
    root.appendChild(card);
  }

  root.querySelectorAll("form[data-module]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const moduleId = form.dataset.module;
      const status = form.querySelector("[data-status]");
      const values = {};
      for (const el of form.elements) {
        if (!el.name) continue;
        if (el.type === "checkbox") values[el.name] = el.checked;
        else values[el.name] = el.value;
      }
      status.textContent = "Сохраняю...";
      const res = await fetch(`/api/modules/${moduleId}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      });
      const data = await res.json();
      if (!res.ok) {
        status.className = "status err";
        status.textContent = data.detail || "Ошибка";
        return;
      }
      status.className = "status ok";
      status.textContent = "Сохранено";
    });
  });

  root.querySelectorAll('[data-test="gincore"]').forEach((btn) => {
    btn.addEventListener("click", async () => {
      const status = btn.closest("form").querySelector("[data-status]");
      status.textContent = "Проверяю вход в Gincore...";
      const res = await fetch("/api/modules/gincore/test", { method: "POST" });
      const data = await res.json();
      if (data.ok) {
        status.className = "status ok";
        status.textContent = `Вход успешен${data.result?.title ? ": " + data.result.title : ""}`;
      } else {
        status.className = "status err";
        status.textContent = data.error || "Ошибка входа";
      }
    });
  });

  root.querySelectorAll('[data-test="vyrobotka"]').forEach((btn) => {
    btn.addEventListener("click", async () => {
      const status = btn.closest("form").querySelector("[data-status]");
      status.className = "status";
      status.textContent = "Проверяю доступ к Google Таблице…";
      try {
        const res = await fetch("/api/modules/vyrobotka/test", { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          throw new Error(data.error || data.detail || res.statusText || "Нет доступа");
        }
        const names = (data.sheets || []).map((s) => s.title).filter(Boolean);
        status.className = "status ok";
        status.textContent = [
          "Подключение есть.",
          `Таблица: «${data.title || "—"}».`,
          `ID: ${data.spreadsheet_id || "—"}.`,
          `Листов: ${data.sheets_count ?? names.length}.`,
          names.length ? `Вкладки: ${names.slice(0, 10).join(", ")}${names.length > 10 ? "…" : ""}.` : "",
          data.client_email ? `Аккаунт: ${data.client_email}.` : "",
        ]
          .filter(Boolean)
          .join(" ");
      } catch (err) {
        status.className = "status err";
        status.textContent = `Нет подключения: ${err.message || err}`;
      }
    });
  });
}

/* —— Выработка —— */
let vyrobotkaSheetsCache = [];
let vyrobotkaDebtCache = {
  sheets: [],
  tickets: [],
  debt_sum: 0,
  tickets_count: 0,
  verify: null,
  daily: [],
  atypical: [],
  baseline: null,
  table: [],
  table_counts: null,
};
let vyrobotkaMoneyChart = null;
let vyrobotkaVolumeChart = null;
let vyrobotkaDebtChart = null;
let vyrobotkaVerifyPollTimer = null;
let vyrobotkaWindowResizeBound = false;

function formatVyrobotkaSync(sync) {
  if (!sync) return "—";
  const st = sync.status || "idle";
  if (st === "running") {
    const done = sync.done ?? 0;
    const total = sync.total ?? 0;
    const msg = sync.message ? ` · ${sync.message}` : "";
    return `Обновление… ${done}/${total}${msg}`;
  }
  if (st === "error") return `Ошибка: ${sync.message || "неизвестно"}`;
  if (sync.message) return sync.message;
  return "Готово";
}

function fmtQualityDate(s) {
  if (!s) return "—";
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  return String(s);
}

function fmtMoneyUa(n) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  return new Intl.NumberFormat("uk-UA", {
    maximumFractionDigits: 0,
  }).format(Number(n));
}

function stopVyrobotkaVerifyPoll() {
  if (vyrobotkaVerifyPollTimer) {
    clearInterval(vyrobotkaVerifyPollTimer);
    vyrobotkaVerifyPollTimer = null;
  }
}

function formatVyrobotkaVerify(verify) {
  if (!verify) return "—";
  const st = verify.status || "idle";
  if (st === "running") {
    const done = verify.done ?? 0;
    const total = verify.total ?? 0;
    const msg = verify.message ? ` · ${verify.message}` : "";
    return `Сверка… ${done}/${total}${msg}`;
  }
  if (st === "error") return `Ошибка сверки: ${verify.message || "неизвестно"}`;
  if (verify.message) return verify.message;
  return "Сверка не запускалась";
}

let vyrobotkaDebtSort = { key: "closed_at", dir: -1 };
/** visible | hidden — какой список закрытых показывать в таблице */
let vyrobotkaDebtClosedView = "visible";
const DEBT_MANAGER_COLORS = [
  "rgba(26, 79, 134, 0.55)",
  "rgba(15, 110, 86, 0.55)",
  "rgba(196, 92, 38, 0.55)",
  "rgba(110, 70, 180, 0.5)",
  "rgba(138, 90, 0, 0.5)",
  "rgba(70, 150, 220, 0.5)",
];

function vyrobotkaDebtSortValue(row, key) {
  if (key === "ticket") return String(row.ticket || "");
  if (key === "closed_at") return String(row.closed_at || "");
  if (key === "decision_by") return String(row.decision_by || "").toLowerCase();
  if (key === "decision_code") return String(row.decision_label || row.decision_code || "").toLowerCase();
  if (key === "crm_status") return String(row.crm_status || "").toLowerCase();
  if (key === "flag" || key === "flag_reason") return vyrobotkaDebtFlagRank(row.flag);
  if (key === "sheet_debt") return Number(row.sheet_debt) || 0;
  if (key === "crm_debt") return Number(row.crm_debt) || 0;
  if (key === "crm_paid") return Number(row.crm_paid ?? row.sheet_paid) || 0;
  if (key === "report_amount") return Number(row.report_amount) || 0;
  return Number(row.crm_debt || row.sheet_debt) || 0;
}

function vyrobotkaDebtFlagRank(flag) {
  const order = { red: 0, mismatch: 1, yellow: 2, open: 3 };
  return order[String(flag || "")] ?? 9;
}

function vyrobotkaDebtFlagMeta(flag, decisionStatus) {
  const ds = String(decisionStatus || "");
  if (ds === "pending") return { label: "решение", cls: "is-debt-pending", chip: "is-ok" };
  if (ds === "rework") return { label: "доработать", cls: "is-debt-rework", chip: "is-warn" };
  const f = String(flag || "");
  if (f === "red") return { label: "красный", cls: "is-debt-red", chip: "is-bad" };
  if (f === "yellow") return { label: "жёлтый", cls: "is-debt-yellow", chip: "is-ok" };
  if (f === "mismatch") return { label: "разница", cls: "is-debt-mismatch", chip: "is-warn" };
  if (f === "open") return { label: "CRM", cls: "is-debt-open", chip: "" };
  return { label: f || "—", cls: "", chip: "" };
}

const DEBT_DECISION_CODES = {
  mgmt_ok: "закрыть с разрешения руководства",
  paid_fact: "оплата по факту была",
  no_pay: "оплаты не было и не будет",
};

let debtModerateQueue = null;
/** Пропущенные в сессии (режим просмотра таблицы) — не открывать снова. */
const debtSessionSkipped = new Set();
let debtModalMode = "browse";

function updateVyrobotkaSortHeaders(tableId, sortState, attr) {
  const table = document.getElementById(tableId);
  if (!table) return;
  table.querySelectorAll(`th[${attr}]`).forEach((th) => {
    const key = th.getAttribute(attr);
    const on = key === sortState.key;
    th.classList.toggle("is-sorted", on);
    const ind = th.querySelector(".vyrobotka-sort-ind");
    if (ind) ind.textContent = on ? (sortState.dir > 0 ? "▲" : "▼") : "";
  });
}

function initVyrobotkaTableSort() {
  const debtTable = $("#vyrobotka-debt-table");
  if (debtTable && !debtTable.dataset.sortReady) {
    debtTable.dataset.sortReady = "1";
    debtTable.querySelectorAll("th[data-debt-sort]").forEach((th) => {
      th.querySelector(".vyrobotka-th-btn")?.addEventListener("click", () => {
        const key = th.getAttribute("data-debt-sort");
        if (vyrobotkaDebtSort.key === key) vyrobotkaDebtSort.dir *= -1;
        else {
          vyrobotkaDebtSort.key = key;
          vyrobotkaDebtSort.dir = 1;
        }
        renderVyrobotkaDebt();
      });
    });
  }
}

function destroyVyrobotkaCharts() {
  if (vyrobotkaMoneyChart) {
    vyrobotkaMoneyChart.destroy();
    vyrobotkaMoneyChart = null;
  }
  if (vyrobotkaVolumeChart) {
    vyrobotkaVolumeChart.destroy();
    vyrobotkaVolumeChart = null;
  }
  if (vyrobotkaDebtChart) {
    vyrobotkaDebtChart.destroy();
    vyrobotkaDebtChart = null;
  }
}

function resizeVyrobotkaCharts() {
  requestAnimationFrame(() => {
    try {
      vyrobotkaMoneyChart?.resize();
      vyrobotkaVolumeChart?.resize();
      vyrobotkaDebtChart?.resize();
    } catch {
      /* ignore */
    }
  });
}

function initVyrobotkaSplits() {
  if (!vyrobotkaWindowResizeBound) {
    vyrobotkaWindowResizeBound = true;
    window.addEventListener("resize", () => {
      if ($("#view-debt")?.classList.contains("active")) resizeVyrobotkaCharts();
    });
  }
}

function vyrobotkaLineDefaults() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    layout: { padding: { top: 4, right: 4, bottom: 0, left: 0 } },
    plugins: {
      legend: {
        position: "bottom",
        labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 }, padding: 14 },
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(28,36,48,0.06)" },
        ticks: {
          maxRotation: 45,
          minRotation: 0,
          autoSkip: true,
          maxTicksLimit: 12,
          font: { size: 10 },
          color: "#5d6b7c",
        },
      },
    },
  };
}

function applyVyrobotkaVerifyUi(verify) {
  const statusEl = $("#vyrobotka-debt-verify-status");
  const btn = $("#vyrobotka-debt-verify-btn");
  const btnNew = $("#vyrobotka-debt-verify-new-btn");
  const cancel = $("#vyrobotka-debt-verify-cancel");
  if (statusEl) statusEl.textContent = formatVyrobotkaVerify(verify);
  const running = verify?.status === "running";
  if (btn) btn.disabled = !!running;
  if (btnNew) btnNew.disabled = !!running;
  if (cancel) cancel.hidden = !running;
}

function closeDebtOrderModal() {
  document.getElementById("debt-order-modal")?.remove();
}

function debtDecisionSelectHtml(selected) {
  const opts = Object.entries(DEBT_DECISION_CODES)
    .map(
      ([code, label]) =>
        `<option value="${escapeHtml(code)}"${selected === code ? " selected" : ""}>${escapeHtml(label)}</option>`,
    )
    .join("");
  return `<select data-decision-select>
    <option value="">— выбрать решение —</option>
    ${opts}
  </select>`;
}

function debtQueueTicketsForSkip(currentTicket) {
  const table = vyrobotkaDebtCache.table || [];
  return table
    .filter((r) => {
      const t = String(r.ticket || "");
      if (!t) return false;
      if (currentTicket && t === String(currentTicket)) return false;
      if (debtSessionSkipped.has(t)) return false;
      const ds = r.decision_status;
      if (ds === "pending" || ds === "closed") return false;
      return true;
    })
    .map((r) => String(r.ticket || ""))
    .filter(Boolean);
}

function debtNextBrowseTicketAdmin(current) {
  const eligible = new Set(debtQueueTicketsForSkip(current));
  if (!eligible.size) return null;
  const ordered = (vyrobotkaDebtCache.table || [])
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

function debtRemoveTicketFromAdminTable(ticket) {
  const t = String(ticket);
  if (!Array.isArray(vyrobotkaDebtCache.table)) return;
  vyrobotkaDebtCache.table = vyrobotkaDebtCache.table.filter((r) => String(r.ticket) !== t);
  debtSessionSkipped.delete(t);
  if (vyrobotkaDebtCache.table_counts) {
    vyrobotkaDebtCache.table_counts.total = vyrobotkaDebtCache.table.length;
  }
}

async function openDebtOrderModal(orderId, { mode } = {}) {
  if (!orderId) return;
  if (mode) debtModalMode = mode;
  closeDebtOrderModal();
  const overlay = document.createElement("div");
  overlay.id = "debt-order-modal";
  overlay.className = "cj-import-overlay debt-order-overlay";
  const card = document.createElement("div");
  card.className = "cj-import-card debt-order-card";
  card.innerHTML = `<div class="cj-import-loading">Загрузка квитанции №${escapeHtml(orderId)}…</div>`;
  overlay.appendChild(card);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeDebtOrderModal();
  });
  document.body.appendChild(overlay);
  try {
    const res = await fetch(`/api/vyrobotka/debt-order/${encodeURIComponent(orderId)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    const pay = data.payment || {};
    const ledger = data.ledger || {};
    const flagMeta = vyrobotkaDebtFlagMeta(ledger.flag, ledger.decision_status);
    const total = pay.repair_cost ?? pay.total_with_discount ?? ledger.crm_total;
    const paid = pay.paid ?? ledger.crm_paid;
    let due = pay.due ?? ledger.crm_debt;
    if (due == null && total != null && paid != null) {
      due = Math.max(0, Number(total) - Number(paid));
    }
    const sheetDebt = ledger.sheet_debt;
    const zp = ledger.report_amount;
    const feed = Array.isArray(data.live_feed) ? data.live_feed : [];
    const feedAt = data.crm_feed_at
      ? `<span class="debt-feed-cached">кэш ${escapeHtml(String(data.crm_feed_at).slice(0, 19).replace("T", " "))}</span>`
      : `<span class="debt-feed-cached">лента ещё не сохранена — запустите сверку</span>`;
    const feedHtml = feed.length
      ? feed
          .map(
            (f) => `<article class="debt-feed-item">
              <header>
                <time>${escapeHtml(f.date || "")}</time>
                <span>${escapeHtml(f.author || "")}</span>
              </header>
              <p>${escapeHtml(f.text || "")}</p>
            </article>`,
          )
          .join("")
      : `<p class="debt-feed-empty">${
          data.crm_feed_at
            ? "Комментариев в CRM нет"
            : "Лента ещё не подтянута при сверке"
        }</p>`;
    const crmLink = data.url
      ? `<a class="debt-order-crm-link" href="${escapeHtml(data.url)}" target="_blank" rel="noopener">Открыть в CRM ↗</a>`
      : "";
    const codes = data.decision_codes || DEBT_DECISION_CODES;
    Object.assign(DEBT_DECISION_CODES, codes);
    const isModerate = debtModalMode === "moderate";
    const modHint =
      isModerate && debtModerateQueue
        ? ` · модерация ${debtModerateQueue.index + 1}/${debtModerateQueue.tickets.length}`
        : "";
    let decisionBlock = "";
    if (isModerate) {
      decisionBlock = `
        <p class="debt-decision-current">${
          ledger.decision_code
            ? `Предложено: <strong>${escapeHtml(ledger.decision_label || DEBT_DECISION_CODES[ledger.decision_code] || ledger.decision_code)}</strong>
               ${ledger.decision_by ? ` · ${escapeHtml(ledger.decision_by)}` : ""}`
            : "Нет решения"
        }</p>
        <div class="debt-decision-row">
          <button type="button" class="cj-import-btn" data-approve>Одобрить</button>
          <button type="button" class="cj-import-btn is-muted" data-rework>Доработать</button>
          <button type="button" class="secondary" data-skip-mod>Пропустить</button>
        </div>`;
    } else {
      decisionBlock = `
        ${
          ledger.decision_status
            ? `<p class="debt-decision-current">Статус: <strong>${escapeHtml(ledger.decision_status)}</strong>
               ${ledger.decision_code ? ` · ${escapeHtml(ledger.decision_label || ledger.decision_code)}` : ""}</p>`
            : ""
        }
        <div class="debt-decision-row">
          <button type="button" class="secondary" data-skip>Пропустить</button>
          ${debtDecisionSelectHtml(ledger.decision_code)}
        </div>`;
    }
    card.innerHTML = `
      <div class="debt-order-head">
        <div>
          <p class="debt-order-kicker">Дебиторка · карточка${escapeHtml(modHint)}</p>
          <h2>№${escapeHtml(data.order_id || orderId)}</h2>
          <p class="debt-order-status-line">
            <span class="debt-order-status">${escapeHtml(data.crm_status || "—")}</span>
            <span class="vyrobotka-verdict ${flagMeta.chip}">${escapeHtml(flagMeta.label)}</span>
          </p>
        </div>
        <div class="debt-order-head-actions">
          ${crmLink}
          <button type="button" class="quality-back-btn" data-close>Закрыть</button>
        </div>
      </div>

      ${
        ledger.flag_reason
          ? `<div class="debt-order-reason ${flagMeta.cls || ""}">${escapeHtml(ledger.flag_reason)}</div>`
          : ""
      }

      <div class="debt-order-grid">
        <section class="debt-order-panel">
          <h3>CRM</h3>
          <dl>
            <div><dt>Стоимость</dt><dd>${fmtMoneyUa(total)}</dd></div>
            <div><dt>Оплачено</dt><dd>${fmtMoneyUa(paid)}</dd></div>
            <div><dt>Долг</dt><dd class="is-emphasis">${fmtMoneyUa(due)}</dd></div>
            <div><dt>Форма оплаты</dt><dd>${escapeHtml(pay.payment_method || "—")}</dd></div>
          </dl>
        </section>
        <section class="debt-order-panel">
          <h3>Отчёт мастера</h3>
          <dl>
            <div><dt>Мастер</dt><dd>${escapeHtml(ledger.master || "—")}</dd></div>
            <div><dt>Лист</dt><dd>${escapeHtml(ledger.sheet_title || "—")}</dd></div>
            <div><dt>Долг в отчёте</dt><dd class="is-emphasis">${fmtMoneyUa(sheetDebt)}</dd></div>
            <div><dt>ЗП мастеру</dt><dd>${fmtMoneyUa(zp)}</dd></div>
          </dl>
        </section>
      </div>

      <section class="debt-order-decision" aria-label="Решение">
        <h3>Решение</h3>
        ${decisionBlock}
      </section>

      <section class="debt-order-feed">
        <h3>Комментарии CRM <span>${feed.length}</span> ${feedAt}</h3>
        <div class="debt-feed-list">${feedHtml}</div>
      </section>
    `;
    card.querySelector("[data-close]")?.addEventListener("click", () => {
      debtModalMode = "browse";
      debtModerateQueue = null;
      closeDebtOrderModal();
    });
    card.querySelector("[data-skip]")?.addEventListener("click", () => {
      debtSessionSkipped.add(String(orderId));
      const next = debtNextBrowseTicketAdmin(orderId);
      if (next) openDebtOrderModal(next);
      else closeDebtOrderModal();
    });
    card.querySelector("[data-decision-select]")?.addEventListener("change", async (ev) => {
      const code = ev.target.value;
      if (!code) return;
      try {
        const r = await fetch("/api/vyrobotka/debt-decision", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: orderId, decision_code: code, decision_by: "admin" }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || j.error || r.statusText);
        const next = debtNextBrowseTicketAdmin(orderId);
        debtRemoveTicketFromAdminTable(orderId);
        renderVyrobotkaDebt();
        if (next) openDebtOrderModal(next);
        else closeDebtOrderModal();
      } catch (err) {
        alert(err.message || err);
        ev.target.value = ledger.decision_code || "";
      }
    });
    const goNextModerate = async () => {
      if (!debtModerateQueue) {
        closeDebtOrderModal();
        return;
      }
      debtModerateQueue.index += 1;
      if (debtModerateQueue.index >= debtModerateQueue.tickets.length) {
        debtModerateQueue = null;
        debtModalMode = "browse";
        closeDebtOrderModal();
        await loadVyrobotkaStats();
        return;
      }
      await openDebtOrderModal(debtModerateQueue.tickets[debtModerateQueue.index], {
        mode: "moderate",
      });
    };
    card.querySelector("[data-approve]")?.addEventListener("click", async () => {
      try {
        const r = await fetch("/api/vyrobotka/debt-decision/moderate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: orderId, action: "approve", moderated_by: "admin" }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || j.error || r.statusText);
        debtRemoveTicketFromAdminTable(orderId);
        renderVyrobotkaDebt();
        await goNextModerate();
      } catch (err) {
        alert(err.message || err);
      }
    });
    card.querySelector("[data-rework]")?.addEventListener("click", async () => {
      try {
        const r = await fetch("/api/vyrobotka/debt-decision/moderate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: orderId, action: "rework", moderated_by: "admin" }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || j.error || r.statusText);
        await goNextModerate();
      } catch (err) {
        alert(err.message || err);
      }
    });
    card.querySelector("[data-skip-mod]")?.addEventListener("click", () => goNextModerate());
  } catch (err) {
    card.innerHTML = `<div class="cj-import-error">Ошибка: ${escapeHtml(err.message || err)}</div>
      <div class="cj-import-actions"></div>`;
    const actions = card.querySelector(".cj-import-actions");
    addImportBtn(actions, "Закрыть", "is-muted", closeDebtOrderModal);
  }
}

function renderVyrobotkaDebt() {
  const meta = $("#vyrobotka-debt-meta");
  const kpis = $("#vyrobotka-debt-kpis");
  const tbody = $("#vyrobotka-debt-tbody");
  const canvas = $("#vyrobotka-chart-debt");
  const closedMeta = $("#vyrobotka-debt-closed-meta");
  if (Array.isArray(vyrobotkaDebtCache.table)) {
    vyrobotkaDebtCache.table = vyrobotkaDebtCache.table.filter((r) => {
      const ds = String(r.decision_status || "");
      return ds !== "pending" && ds !== "closed";
    });
  }
  const activeTable = vyrobotkaDebtCache.table || [];
  const closedVisible = vyrobotkaDebtCache.closed || [];
  const closedHidden = vyrobotkaDebtCache.closed_hidden_rows || [];
  const showingHidden = vyrobotkaDebtClosedView === "hidden";
  const closed = showingHidden ? closedHidden : closedVisible;
  const counts = vyrobotkaDebtCache.table_counts || {};
  const verify = vyrobotkaDebtCache.verify || null;
  const hasData =
    (vyrobotkaSheetsCache || []).length > 0 ||
    activeTable.length > 0 ||
    closedVisible.length > 0 ||
    closedHidden.length > 0;

  if (!hasData) {
    if (vyrobotkaDebtChart) {
      vyrobotkaDebtChart.destroy();
      vyrobotkaDebtChart = null;
    }
    return;
  }
  initVyrobotkaSplits();
  initVyrobotkaTableSort();
  applyVyrobotkaVerifyUi(verify);

  const daily = vyrobotkaDebtCache.daily || [];
  const decisionsSeries = vyrobotkaDebtCache.decisions_series || {};
  const lastDaily = daily.length ? daily[daily.length - 1] : null;
  const flags = {
    red: counts.red ?? 0,
    yellow: counts.yellow ?? 0,
    open: counts.open ?? 0,
    mismatch: counts.mismatch ?? 0,
  };

  if (kpis) {
    const kpiRows = [
      [
        "CRM (фильтр)",
        fmtMoneyUa(lastDaily?.crm_debt_sum),
        lastDaily ? `other=pay · ${fmtQualityDate(lastDaily.day)}` : "после сверки",
      ],
      ["Активных в сверке", String(activeTable.length), "ledger"],
      ["Закрытых", String(vyrobotkaDebtCache.closed_count ?? closed.length), "в статистике"],
      ["В таблице", String(closedVisible.length), "видимых"],
      ["Скрыто", String(vyrobotkaDebtCache.closed_hidden || closedHidden.length || 0), "вкладка «Скрытые»"],
      ["Красных (активные)", String(flags.red || 0), "подозрение"],
      ["На модерации", String(counts.pending || 0), "зелёные"],
      ["Доработать", String(counts.rework || 0), "фиолетовые"],
    ];
    kpis.innerHTML = kpiRows
      .map(
        ([label, value, hint]) => `<div class="vyrobotka-kpi">
          <span class="vyrobotka-kpi-label">${escapeHtml(label)}</span>
          <span class="vyrobotka-kpi-value">${escapeHtml(value)}</span>
          <span class="vyrobotka-kpi-hint">${escapeHtml(hint)}</span>
        </div>`
      )
      .join("");
  }

  if (meta) {
    const bl = vyrobotkaDebtCache.baseline;
    const blNote = bl?.day ? ` · отчёты мастеров с ${fmtQualityDate(bl.day)}` : "";
    meta.textContent = showingHidden
      ? `Скрытые закрытые · ${closedHidden.length}${blNote}`
      : `Закрытые квитанции · ${closedVisible.length} видимых · активных ${activeTable.length}${blNote}`;
  }
  if (closedMeta) {
    closedMeta.textContent = showingHidden
      ? `Скрытые: ${closedHidden.length} · статистика сохранена · «Показать» вернёт в видимые`
      : `Показано ${closedVisible.length} · скрыто ${vyrobotkaDebtCache.closed_hidden || closedHidden.length || 0} · всего закрытий ${vyrobotkaDebtCache.closed_count ?? closedVisible.length + closedHidden.length}`;
  }
  const hiddenCountEl = $("#vyrobotka-debt-hidden-count");
  if (hiddenCountEl) {
    hiddenCountEl.textContent = String(vyrobotkaDebtCache.closed_hidden || closedHidden.length || 0);
  }
  document.querySelectorAll("[data-debt-closed-view]").forEach((btn) => {
    const mode = btn.getAttribute("data-debt-closed-view");
    btn.classList.toggle("is-active", mode === vyrobotkaDebtClosedView);
  });

  if (tbody) {
    if (!closed.length) {
      tbody.innerHTML = showingHidden
        ? `<tr><td colspan="7" class="quality-empty">Скрытых квитанций нет</td></tr>`
        : `<tr><td colspan="7" class="quality-empty">Закрытых квитанций пока нет</td></tr>`;
    } else {
      const key = vyrobotkaDebtSort.key || "closed_at";
      const dir = vyrobotkaDebtSort.dir || -1;
      const ordered = [...closed].sort((a, b) => {
        const av = vyrobotkaDebtSortValue(a, key);
        const bv = vyrobotkaDebtSortValue(b, key);
        let cmp = 0;
        if (typeof av === "string" || typeof bv === "string") {
          cmp = String(av).localeCompare(String(bv), "ru", { numeric: true });
        } else {
          cmp = Number(av) - Number(bv);
        }
        if (cmp) return dir * cmp;
        return String(b.closed_at || "").localeCompare(String(a.closed_at || ""), "ru");
      });
      updateVyrobotkaSortHeaders("vyrobotka-debt-table", vyrobotkaDebtSort, "data-debt-sort");
      const btnNew = $("#vyrobotka-debt-verify-new-btn");
      if (btnNew && verify?.status !== "running") {
        btnNew.textContent = "Сверить новые";
      }

      tbody.innerHTML = ordered
        .map((r) => {
          const when = String(r.closed_at || "").slice(0, 19).replace("T", " ");
          const label = r.decision_label || DEBT_DECISION_CODES[r.decision_code] || r.decision_code || "—";
          const metaF = vyrobotkaDebtFlagMeta(r.flag, null);
          return `<tr class="${metaF.cls}" title="${escapeHtml(r.flag_reason || "")}">
            <td>${escapeHtml(when || "—")}</td>
            <td><strong>${escapeHtml(r.ticket || "—")}</strong></td>
            <td>${escapeHtml(r.decision_by || "—")}</td>
            <td>${escapeHtml(label)}</td>
            <td>${fmtMoneyUa(r.crm_debt)}</td>
            <td>${escapeHtml(metaF.label)}</td>
            <td class="debt-closed-actions">
              <button type="button" class="secondary" data-debt-reopen="${escapeHtml(r.ticket || "")}">В обработку</button>
              ${
                showingHidden
                  ? `<button type="button" class="secondary" data-debt-unhide-row="${escapeHtml(r.ticket || "")}">Показать</button>`
                  : `<button type="button" class="secondary" data-debt-hide="${escapeHtml(r.ticket || "")}">Скрыть</button>`
              }
            </td>
          </tr>`;
        })
        .join("");
      tbody.querySelectorAll("[data-debt-reopen]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ticket = btn.getAttribute("data-debt-reopen");
          if (!ticket || !confirm(`Вернуть №${ticket} в обработку?`)) return;
          btn.disabled = true;
          try {
            const res = await fetch("/api/vyrobotka/debt-closed/reopen", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ticket }),
            });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(j.detail || j.error || res.statusText);
            await loadVyrobotkaStats();
          } catch (err) {
            alert(err.message || err);
            btn.disabled = false;
          }
        });
      });
      tbody.querySelectorAll("[data-debt-hide]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ticket = btn.getAttribute("data-debt-hide");
          if (!ticket || !confirm(`Скрыть №${ticket} из таблицы? Статистика сохранится.`)) return;
          btn.disabled = true;
          try {
            const res = await fetch("/api/vyrobotka/debt-closed/hide", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ticket }),
            });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(j.detail || j.error || res.statusText);
            await loadVyrobotkaStats();
          } catch (err) {
            alert(err.message || err);
            btn.disabled = false;
          }
        });
      });
      tbody.querySelectorAll("[data-debt-unhide-row]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ticket = btn.getAttribute("data-debt-unhide-row");
          if (!ticket) return;
          btn.disabled = true;
          try {
            const res = await fetch("/api/vyrobotka/debt-closed/unhide", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ticket }),
            });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(j.detail || j.error || res.statusText);
            await loadVyrobotkaStats();
          } catch (err) {
            alert(err.message || err);
            btn.disabled = false;
          }
        });
      });
    }
  }

  const dailyMeta = $("#vyrobotka-debt-daily-meta");
  if (dailyMeta) {
    const closedDays = (decisionsSeries.days || []).length;
    if (!daily.length && !closedDays) {
      dailyMeta.textContent = "Точек динамики пока нет — появится после сверки / закрытий.";
    } else {
      const tip = daily.length ? daily[daily.length - 1] : null;
      dailyMeta.textContent = tip
        ? `CRM точек: ${daily.length} · посл. ${fmtQualityDate(tip.day)} · ${fmtMoneyUa(tip.crm_debt_sum)} · закрытий по дням: ${closedDays}`
        : `Закрытий по дням: ${closedDays}`;
    }
  }

  if (!canvas || typeof Chart === "undefined") return;
  if (vyrobotkaDebtChart) {
    vyrobotkaDebtChart.destroy();
    vyrobotkaDebtChart = null;
  }
  const daySet = new Set([
    ...daily.map((d) => String(d.day || "").slice(0, 10)),
    ...((decisionsSeries.days || []).map((d) => String(d).slice(0, 10))),
  ]);
  const dayList = [...daySet].filter((d) => d.length >= 8).sort();
  if (!dayList.length) {
    resizeVyrobotkaCharts();
    return;
  }
  const labels = dayList.map((d) => {
    const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}.${m[2]}` : d;
  });
  const crmByDay = Object.fromEntries(
    daily.map((d) => [String(d.day || "").slice(0, 10), d.crm_debt_sum]),
  );
  const base = vyrobotkaLineDefaults();
  const mgrEntries = Object.entries(decisionsSeries.by_manager || {});
  const barDatasets = mgrEntries.map(([mgr, points], i) => {
    const map = Object.fromEntries((points || []).map((p) => [p.day, p.count]));
    return {
      type: "bar",
      label: mgr,
      data: dayList.map((d) => map[d] || 0),
      backgroundColor: DEBT_MANAGER_COLORS[i % DEBT_MANAGER_COLORS.length],
      yAxisID: "yCount",
      order: 2,
      stack: "closed",
    };
  });
  vyrobotkaDebtChart = new Chart(canvas, {
    data: {
      labels,
      datasets: [
        {
          type: "line",
          label: "CRM (ожидаемая оплата)",
          data: dayList.map((d) => (crmByDay[d] == null ? null : Number(crmByDay[d]))),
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
        x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14 } },
        y: {
          position: "left",
          title: { display: true, text: "₴ CRM", font: { size: 11 } },
          ticks: {
            callback: (v) => fmtMoneyUa(v).replace(/\s*₴\s*$/, ""),
          },
        },
        yCount: {
          position: "right",
          stacked: true,
          grid: { drawOnChartArea: false },
          title: { display: true, text: "закрыто, шт", font: { size: 11 } },
          ticks: { precision: 0 },
          beginAtZero: true,
        },
      },
      plugins: {
        ...base.plugins,
        legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            title: (items) => fmtQualityDate(dayList[items[0]?.dataIndex]),
            label(ctx) {
              const v = ctx.parsed.y;
              if (v == null) return `${ctx.dataset.label}: —`;
              if (ctx.dataset.yAxisID === "yCount") return `${ctx.dataset.label}: ${v} шт`;
              return `${ctx.dataset.label}: ${fmtMoneyUa(v)}`;
            },
          },
        },
      },
    },
  });
  resizeVyrobotkaCharts();
}

function renderVyrobotkaAll() {
  const debt = vyrobotkaDebtCache || {};
  const hasData =
    (vyrobotkaSheetsCache || []).length > 0 ||
    (debt.table || []).length > 0 ||
    (debt.closed || []).length > 0 ||
    (debt.closed_hidden_rows || []).length > 0;
  const empty = $("#vyrobotka-empty");
  const body = $("#vyrobotka-debt-body");
  if (empty) empty.hidden = hasData;
  if (body) body.hidden = !hasData;
  if (!hasData) {
    destroyVyrobotkaCharts();
    return;
  }
  renderVyrobotkaDebt();
}

async function ingestDebtInboxQuiet() {
  try {
    const res = await fetch("/api/vyrobotka/debt-decision/ingest", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.skipped) return data;
    return data;
  } catch {
    return null;
  }
}

async function loadVyrobotkaStats() {
  const statusEl = $("#vyrobotka-sync-status");
  try {
    await ingestDebtInboxQuiet();
    const res = await fetch("/api/vyrobotka/stats");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    vyrobotkaSheetsCache = data.sheets || [];
    vyrobotkaDebtCache = data.debt || {
      sheets: [],
      tickets: [],
      debt_sum: 0,
      tickets_count: 0,
      verify: null,
      daily: [],
      table: [],
      table_counts: null,
      closed: [],
      decisions_series: null,
    };
    if (!Array.isArray(vyrobotkaDebtCache.daily)) vyrobotkaDebtCache.daily = [];
    if (!Array.isArray(vyrobotkaDebtCache.table)) vyrobotkaDebtCache.table = [];
    if (!Array.isArray(vyrobotkaDebtCache.closed)) vyrobotkaDebtCache.closed = [];
    if (!Array.isArray(vyrobotkaDebtCache.closed_hidden_rows)) {
      vyrobotkaDebtCache.closed_hidden_rows = [];
    }
    if (statusEl) statusEl.textContent = formatVyrobotkaSync(data.sync);
    renderVyrobotkaAll();
    if (vyrobotkaDebtCache.verify?.status === "running") startVyrobotkaVerifyPoll();
    return data.sync || null;
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
    vyrobotkaSheetsCache = [];
    vyrobotkaDebtCache = {
      sheets: [],
      tickets: [],
      debt_sum: 0,
      tickets_count: 0,
      verify: null,
      table: [],
      closed: [],
    };
    renderVyrobotkaAll();
    return null;
  }
}

function startVyrobotkaVerifyPoll() {
  stopVyrobotkaVerifyPoll();
  vyrobotkaVerifyPollTimer = setInterval(async () => {
    try {
      const res = await fetch("/api/vyrobotka/debt-verify");
      const data = await res.json().catch(() => ({}));
      const verify = data.verify;
      if (vyrobotkaDebtCache) vyrobotkaDebtCache.verify = verify;
      applyVyrobotkaVerifyUi(verify);
      if (verify?.status !== "running") {
        stopVyrobotkaVerifyPoll();
        await loadVyrobotkaStats();
      } else {
        renderVyrobotkaDebt();
      }
    } catch {
      /* ignore */
    }
  }, 1200);
}

async function startVyrobotkaDebtVerify(mode = "all") {
  const btn = $("#vyrobotka-debt-verify-btn");
  const btnNew = $("#vyrobotka-debt-verify-new-btn");
  if (btn) btn.disabled = true;
  if (btnNew) btnNew.disabled = true;
  try {
    const res = await fetch("/api/vyrobotka/debt-verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    if (vyrobotkaDebtCache) vyrobotkaDebtCache.verify = data.verify;
    applyVyrobotkaVerifyUi(data.verify);
    startVyrobotkaVerifyPoll();
  } catch (err) {
    applyVyrobotkaVerifyUi({
      status: "error",
      message: err.message || String(err),
    });
    if (btn) btn.disabled = false;
    if (btnNew) btnNew.disabled = false;
  }
}

async function cancelVyrobotkaDebtVerify() {
  try {
    const res = await fetch("/api/vyrobotka/debt-verify/cancel", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (vyrobotkaDebtCache) vyrobotkaDebtCache.verify = data.verify;
    applyVyrobotkaVerifyUi(data.verify);
  } catch {
    /* ignore */
  }
}

$("#vyrobotka-debt-verify-btn")?.addEventListener("click", () => startVyrobotkaDebtVerify("all"));
$("#vyrobotka-debt-verify-new-btn")?.addEventListener("click", () =>
  startVyrobotkaDebtVerify("new")
);
$("#vyrobotka-debt-verify-cancel")?.addEventListener("click", () => cancelVyrobotkaDebtVerify());

$("#vyrobotka-debt-moderate-btn")?.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/vyrobotka/debt-decision/pending");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    const tickets = data.tickets || [];
    if (!tickets.length) {
      alert("Нет квитанций с решением на модерации");
      return;
    }
    debtModerateQueue = { tickets, index: 0 };
    debtModalMode = "moderate";
    openDebtOrderModal(tickets[0], { mode: "moderate" });
  } catch (err) {
    alert(err.message || err);
  }
});

$("#vyrobotka-debt-unhide-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const input = $("#vyrobotka-debt-unhide-input");
  const ticket = String(input?.value || "").trim();
  if (!ticket) {
    alert("Укажите номер квитанции");
    return;
  }
  try {
    const res = await fetch("/api/vyrobotka/debt-closed/unhide", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.detail || j.error || res.statusText);
    if (input) input.value = "";
    vyrobotkaDebtClosedView = "visible";
    await loadVyrobotkaStats();
  } catch (err) {
    alert(err.message || err);
  }
});

document.querySelectorAll("[data-debt-closed-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = btn.getAttribute("data-debt-closed-view") || "visible";
    vyrobotkaDebtClosedView = mode === "hidden" ? "hidden" : "visible";
    renderVyrobotkaDebt();
  });
});

async function publishVyrobotkaPages() {
  const btn = $("#vyrobotka-debt-publish-btn");
  const statusEl = $("#vyrobotka-debt-verify-status");
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = "Обновление витрины (снимок → облако)…";
  try {
    const res = await fetch("/api/vyrobotka/publish-pages", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    const pub = data.publish || {};
    const exp = data.export || {};
    let msg;
    if (pub.reason === "cloud") {
      // снимок с телефонами клиентов живёт только в облаке витрины (на GitHub не публикуется)
      msg = pub.ok
        ? `Витрина обновлена: ${exp.debt_table ?? "—"} долгов → облако витрины`
        : `Снимок записан, но облако не ответило: ${pub.cloud?.error || pub.cloud?.skipped || "?"}`;
    } else if (pub.skipped && pub.reason === "no_changes") {
      msg = `Витрина уже актуальна (долгов ${exp.debt_table ?? "—"}, push не нужен)`;
    } else if (pub.pushed) {
      msg = `Витрина опубликована: ${exp.debt_table ?? "—"} долгов → GitHub Pages`;
    } else {
      msg = `Экспорт готов (${exp.debt_table ?? "—"} долгов)`;
    }
    if (statusEl) statusEl.textContent = msg;
    alert(msg);
  } catch (err) {
    const text = `Публикация: ${err.message || err}`;
    if (statusEl) statusEl.textContent = text;
    alert(text);
  } finally {
    if (btn) btn.disabled = false;
  }
}

$("#vyrobotka-debt-publish-btn")?.addEventListener("click", () => publishVyrobotkaPages());

/* —— Пользователи витрины —— */
let vitrineAccessOptions = [];
let vitrineUsersCache = [];

function accessLabel(id) {
  return vitrineAccessOptions.find((o) => o.id === id)?.label || id;
}

function renderVitrineAccessOptions(selected = []) {
  const box = $("#vitrine-access-options");
  if (!box) return;
  const byGroup = {};
  for (const opt of vitrineAccessOptions) {
    const g = opt.group || "Прочее";
    (byGroup[g] ||= []).push(opt);
  }
  box.innerHTML = Object.entries(byGroup)
    .map(
      ([group, opts]) => `<div class="vitrine-access-group">
        <div class="vitrine-access-group-title">${escapeHtml(group)}</div>
        ${opts
          .map(
            (o) => `<label class="vitrine-access-item">
          <input type="checkbox" name="access" value="${escapeHtml(o.id)}" ${
              selected.includes(o.id) ? "checked" : ""
            } />
          <span>${escapeHtml(o.label)}</span>
        </label>`
          )
          .join("")}
      </div>`
    )
    .join("");
}

function resetVitrineUserForm() {
  const form = $("#vitrine-user-form");
  if (!form) return;
  form.reset();
  form.id.value = "";
  form.enabled.checked = true;
  const pass = form.password;
  if (pass) {
    pass.required = true;
    pass.placeholder = "мин. 4 символа";
  }
  const hint = $("#vitrine-user-pass-hint");
  if (hint) hint.textContent = "При создании пароль обязателен. При правке — оставьте пустым, чтобы не менять.";
  renderVitrineAccessOptions([]);
}

function editVitrineUser(user) {
  const form = $("#vitrine-user-form");
  if (!form || !user) return;
  form.id.value = String(user.id);
  form.login.value = user.login || "";
  form.password.value = "";
  form.password.required = false;
  form.password.placeholder = "без изменений";
  form.enabled.checked = !!user.enabled;
  const hint = $("#vitrine-user-pass-hint");
  if (hint) hint.textContent = "Пароль можно не заполнять — останется прежний.";
  renderVitrineAccessOptions(user.access || []);
  form.login.focus();
}

function renderVitrineUsersTable() {
  const tbody = $("#vitrine-users-tbody");
  if (!tbody) return;
  if (!vitrineUsersCache.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="quality-empty">Пользователей пока нет — создайте первого.</td></tr>`;
    return;
  }
  tbody.innerHTML = vitrineUsersCache
    .map((u) => {
      const access = (u.access || []).map(accessLabel).join(", ") || "—";
      return `<tr>
        <td><strong>${escapeHtml(u.login)}</strong></td>
        <td class="vitrine-access-cell">${escapeHtml(access)}</td>
        <td>${u.enabled ? "активен" : "выкл"}${
          u.feedback_ready === false
            ? `<br><small class="vitrine-fb-warn" title="Задайте пароль заново — тогда пользователь сможет отправлять заявки в «Улучшения»">нужен новый пароль для «Улучшений»</small>`
            : ""
        }</td>
        <td class="vitrine-users-row-actions">
          <button type="button" class="cj-import-btn is-muted" data-edit-user="${u.id}">Изменить</button>
          <button type="button" class="cj-import-btn is-muted" data-del-user="${u.id}">Удалить</button>
        </td>
      </tr>`;
    })
    .join("");
  tbody.querySelectorAll("[data-edit-user]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = vitrineUsersCache.find((x) => String(x.id) === btn.getAttribute("data-edit-user"));
      if (u) editVitrineUser(u);
    });
  });
  tbody.querySelectorAll("[data-del-user]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-user");
      const u = vitrineUsersCache.find((x) => String(x.id) === id);
      if (!u || !confirm(`Удалить пользователя «${u.login}»?`)) return;
      const statusEl = $("#vitrine-users-status");
      try {
        const res = await fetch(`/api/vitrine/users/${id}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
        if (statusEl) statusEl.textContent = `Удалён · экспорт ${data.export?.users ?? 0} польз. → docs/auth/users.json`;
        await loadVitrineUsers();
        resetVitrineUserForm();
      } catch (err) {
        if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
      }
    });
  });
}

async function loadVitrineUsers() {
  const statusEl = $("#vitrine-users-status");
  try {
    if (!vitrineAccessOptions.length) {
      const optRes = await fetch("/api/vitrine/access-options");
      const optData = await optRes.json().catch(() => ({}));
      vitrineAccessOptions = optData.options || [];
    }
    const res = await fetch("/api/vitrine/users");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    vitrineUsersCache = data.users || [];
    const form = $("#vitrine-user-form");
    const editingId = form?.id?.value;
    if (editingId) {
      const u = vitrineUsersCache.find((x) => String(x.id) === String(editingId));
      if (u) editVitrineUser(u);
      else resetVitrineUserForm();
    } else if (!$("#vitrine-access-options")?.children.length) {
      renderVitrineAccessOptions([]);
    }
    renderVitrineUsersTable();
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
}

$("#vitrine-user-form")?.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const statusEl = $("#vitrine-users-status");
  const id = String(form.id.value || "").trim();
  const login = String(form.login.value || "").trim();
  const password = String(form.password.value || "");
  const access = [...form.querySelectorAll('input[name="access"]:checked')].map((el) => el.value);
  const enabled = !!form.enabled.checked;
  if (!login) {
    if (statusEl) statusEl.textContent = "Укажите логин";
    return;
  }
  if (!id && password.length < 4) {
    if (statusEl) statusEl.textContent = "Пароль обязателен (мин. 4 символа)";
    return;
  }
  const body = { login, access, enabled };
  if (password) body.password = password;
  try {
    const res = await fetch(id ? `/api/vitrine/users/${id}` : "/api/vitrine/users", {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    if (statusEl) {
      statusEl.textContent = `Сохранено · экспорт ${data.export?.users ?? 0} польз. → docs/auth/users.json (git push)`;
    }
    await loadVitrineUsers();
    resetVitrineUserForm();
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
});

$("#vitrine-user-reset")?.addEventListener("click", () => {
  resetVitrineUserForm();
  const statusEl = $("#vitrine-users-status");
  if (statusEl) statusEl.textContent = "";
});

$("#vitrine-users-export-btn")?.addEventListener("click", async () => {
  const statusEl = $("#vitrine-users-status");
  try {
    const res = await fetch("/api/vitrine/users/export", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    if (statusEl) {
      statusEl.textContent = `Экспорт: ${data.users ?? 0} польз. → docs/auth/users.json (git push)`;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Экспорт: ${err.message || err}`;
  }
});

/* —— Пульт системы: общие помощники —— */
const SYS_STATES = {
  ok: { label: "готово", cls: "is-ok" },
  running: { label: "идёт", cls: "is-run" },
  error: { label: "сбой", cls: "is-err" },
  stale: { label: "устарел", cls: "is-warn" },
};

function sysChip(state, label) {
  const s = SYS_STATES[state] || SYS_STATES.ok;
  return `<span class="sys-chip ${s.cls}">${escapeHtml(label || s.label)}</span>`;
}

function sysWhen(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace("T", " ");
  const hm = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return `сегодня, ${hm}`;
  if (d.toDateString() === y.toDateString()) return `вчера, ${hm}`;
  return `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })}, ${hm}`;
}

function sysDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s} с`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, "0")} мин`;
}

function sysEmpty(text) {
  return `<p class="sys-empty">${escapeHtml(text)}</p>`;
}

/* —— Запуск прогона кнопкой (scripts/rebuild.py -y на сервере) —— */
let rebuildPollTimer = null;

function renderRebuildLine(rb, tail) {
  const last = (tail || []).filter((l) => l.trim()).slice(-1)[0] || "";
  let text = "";
  if (rb?.running) text = `Прогон идёт с ${sysWhen(rb.started_at)}${last ? " · " + last.slice(0, 160) : ""}`;
  else if (rb?.started_at) {
    text =
      rb.exit_code === 0
        ? `Прогон, запущенный ${sysWhen(rb.started_at)}, завершён без ошибок.`
        : `Прогон, запущенный ${sysWhen(rb.started_at)}, завершён с ошибками (код ${rb.exit_code}) — см. «Сбои и журнал».`;
  }
  document.querySelectorAll(".sys-rebuild-line").forEach((el) => {
    el.hidden = !text;
    el.textContent = text;
  });
  document.querySelectorAll(".js-rebuild-btn").forEach((b) => {
    b.disabled = !!rb?.running;
    b.textContent = rb?.running ? "Прогон идёт…" : "Запустить прогон";
  });
}

async function pollRebuild() {
  try {
    const res = await fetch("/api/system/rebuild?tail=60");
    const data = await res.json().catch(() => ({}));
    renderRebuildLine(data.rebuild, data.tail);
    const logEl = $("#journal-log");
    if (logEl && data.tail?.length) logEl.textContent = data.tail.join("\n");
    if (!data.rebuild?.running && rebuildPollTimer) {
      clearInterval(rebuildPollTimer);
      rebuildPollTimer = null;
      if ($("#view-status")?.classList.contains("active")) loadSystemStatus({ quiet: true });
      if ($("#view-updates")?.classList.contains("active")) loadUpdatesStatus({ quiet: true });
    }
    return data.rebuild;
  } catch {
    return null;
  }
}

function startRebuildPoll() {
  if (!rebuildPollTimer) rebuildPollTimer = setInterval(pollRebuild, 5000);
}

async function startRebuild() {
  if (
    !confirm(
      "Запустить полный прогон (как утренний scripts/rebuild.py)?\n\nОбновятся все блоки, снимки уйдут на витрину (git push), сводки — в Telegram. Обычно ~30 мин.",
    )
  )
    return;
  try {
    const res = await fetch("/api/system/rebuild", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || res.statusText);
    renderRebuildLine(data.rebuild, []);
    startRebuildPoll();
  } catch (err) {
    alert(`Не удалось запустить прогон: ${err.message || err}`);
  }
}

document.querySelectorAll(".js-rebuild-btn").forEach((b) => b.addEventListener("click", () => startRebuild()));

function sysGoto(item) {
  if (item.action) {
    runUpdatesAction(item.action).then(() => loadSystemStatus({ quiet: true }));
    return;
  }
  if (item.view) showView(item.view, { financeTab: item.tab });
}

document.querySelectorAll("[data-goto]").forEach((b) =>
  b.addEventListener("click", () => showView(b.getAttribute("data-goto"))),
);

/* —— Экран «Состояние» —— */

function renderSystemTiles(d) {
  const b = d.blocks || {};
  const run = (d.runs || [])[0];
  const blocksSub = [
    `в норме ${b.ok || 0}`,
    b.running ? `идёт ${b.running}` : "",
    b.stale ? `<span class="t-warn">устарели ${b.stale}</span>` : "",
    b.error ? `<span class="t-err">сбой ${b.error}</span>` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const runSub = run
    ? `${sysWhen(run.started_at)} · шагов ${run.steps.length}${
        run.steps_failed ? ` · <span class="t-err">с ошибкой ${run.steps_failed}</span>` : " · все ок"
      }`
    : "история появится после следующего прогона";
  const tiles = [
    ["Блоки данных", `${b.ok || 0} из ${b.total || 0}`, blocksSub],
    ["Последний прогон", run ? sysDuration(run.duration_sec) : "—", runSub],
    [
      "Витрина",
      d.pages_exported_at ? sysWhen(d.pages_exported_at).replace("сегодня, ", "") : "—",
      run?.published && run.published !== "пропущено"
        ? `экспорт снимков · коммит ${escapeHtml(run.published)}`
        : "последний экспорт снимков",
    ],
    [
      "Заявки сотрудников",
      d.feedback_new == null ? "—" : `${d.feedback_new} ${d.feedback_new === 1 ? "новая" : "новых"}`,
      `решений дебиторки на модерации: ${d.debt_pending || 0}`,
    ],
  ];
  $("#sys-tiles").innerHTML = tiles
    .map(
      ([label, value, sub]) =>
        `<div class="sys-tile"><span class="sys-tile-label">${escapeHtml(label)}</span><strong>${escapeHtml(
          value,
        )}</strong><span class="sys-tile-sub">${sub}</span></div>`,
    )
    .join("");
}

function attentionRowHtml(it, i) {
  const chip =
    it.kind === "error"
      ? sysChip("error", "Сбой")
      : it.kind === "stale"
        ? sysChip("stale", "Устарело")
        : sysChip("stale", "Внимание");
  return `<div class="sys-att-row">
    ${chip}
    <div class="sys-att-text"><strong>${escapeHtml(it.title || "")}</strong><span>${escapeHtml(it.text || "")}</span></div>
    ${it.action || it.view ? `<button type="button" class="secondary sys-btn-sm" data-att="${i}">${escapeHtml(it.action_label || "Открыть")}</button>` : ""}
  </div>`;
}

function renderSystemAttention(items) {
  const box = $("#sys-attention");
  $("#sys-att-count").textContent = items.length ? String(items.length) : "";
  if (!items.length) {
    box.innerHTML = `<p class="sys-empty sys-all-good">Всё в порядке — действий не требуется.</p>`;
    return;
  }
  box.innerHTML = items.map(attentionRowHtml).join("");
  box.querySelectorAll("[data-att]").forEach((btn) =>
    btn.addEventListener("click", () => sysGoto(items[Number(btn.getAttribute("data-att"))])),
  );
}

function connectionsHtml(items) {
  if (!items?.length) return sysEmpty("Нет данных.");
  return items
    .map(
      (c) => `<div class="sys-conn-row">
        <span class="sys-dot ${c.ok ? "is-ok" : "is-err"}" aria-hidden="true"></span>
        <span class="sys-conn-title">${escapeHtml(c.title)}</span>
        <span class="sys-conn-note ${c.ok ? "" : "t-err"}">${escapeHtml(c.note || "")}${
          c.at ? ` · ${escapeHtml(sysWhen(c.at))}` : c.ms != null && c.ok ? ` · ${c.ms} мс` : ""
        }</span>
      </div>`,
    )
    .join("");
}

function runsTableHtml(runs, { details = false } = {}) {
  if (!runs?.length) {
    return sysEmpty("Прогонов пока нет. Их записывает scripts/rebuild.py в конце работы — после следующего прогона они появятся здесь.");
  }
  const rows = runs
    .map((r) => {
      const steps = r.steps_failed
        ? `<span class="t-err">${r.steps_ok} ок · ${r.steps_failed} с ошибкой</span>`
        : `${r.steps_ok} ок`;
      const pub = r.publish_error
        ? `<span class="t-err">ошибка</span>`
        : r.published
          ? escapeHtml(r.published === "пропущено" ? "пропущена" : "опубликована")
          : "—";
      const todo = r.todo?.length ? escapeHtml(r.todo[0]) + (r.todo.length > 1 ? ` (+${r.todo.length - 1})` : "") : "—";
      const main = `<tr>
        <th scope="row">${escapeHtml(sysWhen(r.started_at))}</th>
        <td>${escapeHtml(sysDuration(r.duration_sec))}</td>
        <td>${steps}</td>
        <td>${pub}</td>
        <td class="sys-cell-wrap">${todo}</td>
      </tr>`;
      if (!details) return main;
      const stepRows = (r.steps || [])
        .map(
          (s) =>
            `<li class="${s.ok ? "" : "t-err"}"><strong>${escapeHtml(s.title)}</strong> · ${escapeHtml(
              sysDuration(s.sec),
            )}${s.message ? ` — ${escapeHtml(s.message)}` : ""}</li>`,
        )
        .join("");
      return `${main}<tr class="sys-run-steps"><td colspan="5"><details><summary>Шаги (${r.steps.length})${
        r.mode && r.mode !== "full" ? ` · режим ${escapeHtml(r.mode)}` : ""
      }</summary><ul>${stepRows}</ul>${
        r.publish_error ? `<p class="t-err">Публикация: ${escapeHtml(r.publish_error)}</p>` : ""
      }</details></td></tr>`;
    })
    .join("");
  return `<table class="sys-table">
    <thead><tr><th scope="col" style="width:20%">Когда</th><th scope="col" style="width:12%">Длительность</th><th scope="col" style="width:20%">Шаги</th><th scope="col" style="width:14%">Витрина</th><th scope="col" style="width:34%">Нужно сделать</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function setNavBadges(d) {
  const errs = (d.attention || []).filter((a) => a.kind === "error").length;
  const sb = $("#status-nav-badge");
  if (sb) {
    sb.hidden = !errs;
    sb.textContent = String(errs);
  }
  const db = $("#debt-nav-badge");
  if (db) {
    db.hidden = !d.debt_pending;
    db.textContent = String(d.debt_pending || 0);
  }
}

async function loadSystemStatus({ quiet = false, refresh = false } = {}) {
  const sub = $("#sys-subtitle");
  if (!quiet && sub) sub.textContent = refresh ? "Проверяю подключения…" : "Загрузка…";
  try {
    const res = await fetch(`/api/system/status${refresh ? "?refresh=1" : ""}`);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || res.statusText);
    const run = (d.runs || [])[0];
    if (sub) {
      sub.textContent = [
        new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" }),
        run ? `последний прогон ${sysWhen(run.finished_at)}` : "прогонов ещё нет",
        d.pages_exported_at ? `снимки витрины ${sysWhen(d.pages_exported_at)}` : "",
        `подключения проверены ${sysWhen(d.connections_checked_at)}`,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    renderSystemTiles(d);
    renderSystemAttention(d.attention || []);
    $("#sys-connections").innerHTML = connectionsHtml(d.connections);
    $("#sys-runs").innerHTML = runsTableHtml(d.runs);
    setNavBadges(d);
    renderRebuildLine(d.rebuild, []);
    if (d.rebuild?.running) startRebuildPoll();
  } catch (err) {
    if (sub) sub.textContent = `Ошибка: ${err.message || err}`;
  }
}

$("#sys-refresh-btn")?.addEventListener("click", () => loadSystemStatus({ refresh: true }));

/* —— Экран «Сбои и журнал» —— */
async function loadJournal() {
  try {
    const res = await fetch("/api/system/journal");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || res.statusText);
    const failing = d.failing || [];
    const fBox = $("#journal-failing");
    fBox.innerHTML = failing.length
      ? failing
          .map((m, i) =>
            attentionRowHtml(
              { kind: "error", title: m.title, text: m.message, action: m.primary_action, action_label: "Повторить" },
              i,
            ),
          )
          .join("")
      : `<p class="sys-empty sys-all-good">Сейчас ни один блок не в ошибке.</p>`;
    fBox.querySelectorAll("[data-att]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const m = failing[Number(btn.getAttribute("data-att"))];
        runUpdatesAction(m.primary_action).then(() => loadJournal());
      }),
    );
    $("#journal-runs").innerHTML = runsTableHtml(d.runs, { details: true });
    const errors = d.errors || [];
    $("#journal-errors").innerHTML = errors.length
      ? `<ul class="sys-errors">${errors
          .map(
            (e) => `<li><span class="sys-err-when">${escapeHtml(sysWhen(e.at))}</span>
              <span class="sys-err-src">${e.source === "run" ? "прогон" : "блок"}</span>
              <strong>${escapeHtml(e.title || "")}</strong>
              <span class="sys-err-msg">${escapeHtml(e.message || "")}</span></li>`,
          )
          .join("")}</ul>`
      : sysEmpty("Сбоев не записано.");
    renderRebuildLine(d.rebuild, []);
    await pollRebuild();
  } catch (err) {
    $("#journal-errors").innerHTML = sysEmpty(`Ошибка: ${err.message || err}`);
  }
}

$("#journal-refresh-btn")?.addEventListener("click", () => loadJournal());

/* —— Экран «Подключения»: проверка —— */
async function loadConnections({ refresh = false } = {}) {
  const box = $("#conn-check");
  if (!box) return;
  if (refresh) box.innerHTML = sysEmpty("Проверяю…");
  try {
    const res = await fetch(`/api/system/connections${refresh ? "?refresh=1" : ""}`);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || res.statusText);
    box.innerHTML =
      connectionsHtml(d.items) + `<p class="sys-note">Проверено ${escapeHtml(sysWhen(d.checked_at))}.</p>`;
  } catch (err) {
    box.innerHTML = sysEmpty(`Ошибка: ${err.message || err}`);
  }
}

$("#conn-check-btn")?.addEventListener("click", () => loadConnections({ refresh: true }));

/* —— Экран «Данные и обновления» —— */
let updatesPollTimer = null;
let updatesBusy = false;
const updatesView = { modules: [], groups: {}, filter: "all", query: "", selected: null };

function stopUpdatesPoll() {
  if (updatesPollTimer) {
    clearInterval(updatesPollTimer);
    updatesPollTimer = null;
  }
}

function startUpdatesPoll() {
  stopUpdatesPoll();
  updatesPollTimer = setInterval(() => {
    if ($("#view-updates")?.classList.contains("active")) loadUpdatesStatus({ quiet: true });
  }, 4000);
}

function updatesActionBtn(a, m, { small = false, primary = false } = {}) {
  const disabled = updatesBusy || m.state === "running" ? " disabled" : "";
  const cls = primary ? "cj-import-open" : "cj-import-btn";
  return `<button type="button" class="${cls}${small ? " sys-btn-sm" : ""}" data-updates-action="${escapeHtml(
    a.id,
  )}"${disabled}>${escapeHtml(a.label)}</button>`;
}

function updatesVisible() {
  const q = updatesView.query.trim().toLowerCase();
  return updatesView.modules.filter(
    (m) =>
      (updatesView.filter === "all" || m.state === updatesView.filter) &&
      (!q || `${m.title} ${m.description || ""}`.toLowerCase().includes(q)),
  );
}

function renderUpdatesFilters() {
  const count = (st) => updatesView.modules.filter((m) => m.state === st).length;
  const chips = [
    ["all", "Все", updatesView.modules.length],
    ["error", "Сбой", count("error")],
    ["stale", "Устарели", count("stale")],
    ["running", "Идёт", count("running")],
    ["ok", "В норме", count("ok")],
  ].filter(([id, , n]) => id === "all" || id === "ok" || n > 0);
  const box = $("#updates-filters");
  box.innerHTML = chips
    .map(
      ([id, label, n]) =>
        `<button type="button" class="upd-chip${updatesView.filter === id ? " is-active" : ""} upd-chip-${id}" data-filter="${id}" aria-pressed="${
          updatesView.filter === id
        }">${label} · ${n}</button>`,
    )
    .join("");
  box.querySelectorAll("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      updatesView.filter = b.getAttribute("data-filter");
      renderUpdates();
    }),
  );
}

function renderUpdatesDetail() {
  const box = $("#updates-detail");
  const m = updatesView.modules.find((x) => x.id === updatesView.selected);
  if (!m) {
    box.innerHTML = sysEmpty("Выберите блок слева.");
    return;
  }
  const pages = m.pages || {};
  const prog = m.progress;
  const snap = m.snapshot;
  const actions = m.actions || [];
  const goto =
    m.id === "processes-debt"
      ? `<button type="button" class="cj-import-btn" data-goto-view="debt">Открыть экран «Дебиторка»</button>`
      : m.id === "processes-reviews"
        ? `<button type="button" class="cj-import-btn" data-goto-view="reviews">Открыть экран «Отзывы»</button>`
        : m.id === "vitrine-users"
          ? `<button type="button" class="cj-import-btn" data-goto-view="vitrine-users">Открыть «Пользователи»</button>`
          : "";
  box.innerHTML = `
    <div class="upd-detail-head">
      <div><h2>${escapeHtml(m.title)}</h2><p>${escapeHtml(m.description || "")}</p></div>
      ${sysChip(m.state)}
    </div>
    <dl class="upd-dl">
      <div><dt>Обновлено</dt><dd>${escapeHtml(sysWhen(m.updated_at))}</dd></div>
      <div><dt>Группа</dt><dd>${escapeHtml(updatesView.groups[m.group] || m.group)}</dd></div>
      ${pages.path ? `<div><dt>Снимок витрины</dt><dd>${pages.exists ? escapeHtml(sysWhen(pages.exported_at)) : "ещё нет"}</dd></div>` : ""}
      ${m.state === "running" && prog?.total ? `<div><dt>Прогресс</dt><dd>${prog.done} / ${prog.total}</dd></div>` : ""}
    </dl>
    ${m.message ? `<div class="upd-msg${m.state === "error" ? " is-err" : ""}">${escapeHtml(m.message)}</div>` : ""}
    ${
      snap
        ? `<p class="sys-note">Снимок дебиторки ${escapeHtml(snap.day || "—")}: CRM ${fmtMoneyUa(snap.crm_debt_sum)} · отчёты ${fmtMoneyUa(snap.sheets_debt_sum)}</p>`
        : ""
    }
    ${pages.path ? `<p class="sys-note">Файл витрины: <code>${escapeHtml(pages.path)}</code></p>` : ""}
    <div class="upd-detail-actions">
      ${actions.map((a, i) => updatesActionBtn(a, m, { primary: i === 0 || a.kind === "primary" })).join("")}
      ${goto}
    </div>`;
  box.querySelectorAll("[data-updates-action]").forEach((b) =>
    b.addEventListener("click", () => runUpdatesAction(b.getAttribute("data-updates-action"))),
  );
  box.querySelectorAll("[data-goto-view]").forEach((b) =>
    b.addEventListener("click", () => showView(b.getAttribute("data-goto-view"))),
  );
}

function renderUpdates() {
  renderUpdatesFilters();
  const grid = $("#updates-grid");
  const visible = updatesVisible();
  if (!updatesView.modules.length) {
    grid.innerHTML = sysEmpty("Нет блоков в сводке.");
    renderUpdatesDetail();
    return;
  }
  if (!updatesView.selected || !updatesView.modules.some((m) => m.id === updatesView.selected)) {
    const first =
      updatesView.modules.find((m) => m.state === "error") ||
      updatesView.modules.find((m) => m.state === "stale") ||
      updatesView.modules[0];
    updatesView.selected = first?.id || null;
  }
  const order = Object.keys(updatesView.groups);
  const groups = [...new Set([...order, ...visible.map((m) => m.group)])].filter((g) =>
    visible.some((m) => m.group === g),
  );
  grid.innerHTML = groups.length
    ? groups
        .map((g) => {
          const rows = visible
            .filter((m) => m.group === g)
            .map((m) => {
              const primary = (m.actions || []).find((a) => a.id === m.primary_action);
              return `<tr data-id="${escapeHtml(m.id)}" class="${m.id === updatesView.selected ? "is-selected" : ""}">
                <td><button type="button" class="upd-name" data-select="${escapeHtml(m.id)}"><strong>${escapeHtml(
                  m.title,
                )}</strong></button></td>
                <td>${sysChip(m.state)}</td>
                <td class="${m.state === "stale" ? "t-warn" : ""}">${escapeHtml(sysWhen(m.updated_at))}</td>
                <td class="upd-msg-cell${m.state === "error" ? " t-err" : ""}" title="${escapeHtml(m.message || "")}">${escapeHtml(
                  m.message || "—",
                )}</td>
                <td><div class="upd-row-actions">${
                  primary ? updatesActionBtn(primary, m, { small: true }) : ""
                }<button type="button" class="cj-import-btn sys-btn-sm upd-more" data-select="${escapeHtml(
                  m.id,
                )}" aria-label="Все действия: ${escapeHtml(m.title)}">⋯</button></div></td>
              </tr>`;
            })
            .join("");
          return `<section class="sys-panel upd-group">
            <h2 class="upd-group-title">${escapeHtml(updatesView.groups[g] || g)} · ${
              visible.filter((m) => m.group === g).length
            }</h2>
            <div class="sys-table-wrap"><table class="sys-table upd-table">
              <thead><tr><th scope="col" style="width:24%">Блок</th><th scope="col" style="width:11%">Статус</th><th scope="col" style="width:14%">Обновлено</th><th scope="col" style="width:24%">Итог</th><th scope="col" style="width:27%">Действие</th></tr></thead>
              <tbody>${rows}</tbody></table></div>
          </section>`;
        })
        .join("")
    : sysEmpty("Ничего не найдено.");
  grid.querySelectorAll("[data-select]").forEach((b) =>
    b.addEventListener("click", () => {
      updatesView.selected = b.getAttribute("data-select");
      renderUpdates();
    }),
  );
  grid.querySelectorAll("tr[data-id]").forEach((tr) =>
    tr.addEventListener("click", (ev) => {
      if (ev.target.closest("button")) return;
      updatesView.selected = tr.getAttribute("data-id");
      renderUpdates();
    }),
  );
  grid.querySelectorAll("[data-updates-action]").forEach((b) =>
    b.addEventListener("click", () => runUpdatesAction(b.getAttribute("data-updates-action"))),
  );
  renderUpdatesDetail();
}

$("#updates-search")?.addEventListener("input", (ev) => {
  updatesView.query = ev.target.value || "";
  renderUpdates();
});

async function loadUpdatesStatus({ quiet = false } = {}) {
  const statusEl = $("#updates-status");
  try {
    const res = await fetch("/api/updates/status");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    updatesView.modules = data.modules || [];
    updatesView.groups = data.groups || {};
    renderUpdates();
    renderRebuildLine(data.rebuild, []);
    if (data.rebuild?.running) startRebuildPoll();
    if (!quiet && statusEl) statusEl.textContent = "";
    if (updatesView.modules.some((m) => m.state === "running")) startUpdatesPoll();
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
    if (!quiet) $("#updates-grid").innerHTML = sysEmpty("Не удалось загрузить статус.");
  }
}

async function runUpdatesAction(actionId) {
  const statusEl = $("#updates-status");
  if (!actionId || updatesBusy) return;
  updatesBusy = true;
  if (statusEl) statusEl.textContent = "Запуск…";
  document.querySelectorAll("[data-updates-action]").forEach((b) => {
    b.disabled = true;
  });
  try {
    let res;
    if (actionId === "quality-sync") {
      res = await fetch("/api/quality/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      });
    } else if (actionId === "quality-force") {
      if (
        !confirm(
          "Перекачать ленту по всем заказам из списка? Это ~300 запросов к CRM (несколько минут).",
        )
      ) {
        updatesBusy = false;
        await loadUpdatesStatus();
        return;
      }
      res = await fetch("/api/quality/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
    } else if (actionId === "quality-tg") {
      res = await fetch("/api/quality/analysis/telegram", { method: "POST" });
    } else if (actionId === "quality-export") {
      res = await fetch("/api/quality/export-pages", { method: "POST" });
    } else if (actionId === "vyrobotka-full") {
      res = await fetch("/api/vyrobotka/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full: true }),
      });
    } else if (actionId === "vyrobotka-sync") {
      res = await fetch("/api/vyrobotka/sync", { method: "POST" });
    } else if (actionId === "vyrobotka-export") {
      res = await fetch("/api/vyrobotka/export-pages", { method: "POST" });
    } else if (actionId === "debt-verify-new") {
      res = await fetch("/api/vyrobotka/debt-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "new" }),
      });
    } else if (actionId === "debt-verify-all") {
      if (!confirm("Перепроверить все недоплаченные квитанции в Gincore? Это может занять несколько минут.")) {
        updatesBusy = false;
        await loadUpdatesStatus();
        return;
      }
      res = await fetch("/api/vyrobotka/debt-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "all" }),
      });
    } else if (actionId === "users-export") {
      res = await fetch("/api/vitrine/users/export", { method: "POST" });
    } else if (actionId === "branch-kpi-sync") {
      res = await fetch("/api/branch-kpi/sync", { method: "POST" });
    } else if (actionId === "branch-kpi-export") {
      res = await fetch("/api/branch-kpi/export-pages", { method: "POST" });
    } else if (actionId === "buffer-quality-sync") {
      res = await fetch("/api/buffer-quality/sync", { method: "POST" });
    } else if (actionId === "buffer-quality-export") {
      res = await fetch("/api/buffer-quality/export-pages", { method: "POST" });
    } else if (actionId === "diag-sync") {
      res = await fetch("/api/diag/sync", { method: "POST" });
    } else if (actionId === "growth-sync") {
      res = await fetch("/api/growth/sync", { method: "POST" });
    } else if (actionId === "monitor-sync" || actionId === "monitor-sync-old") {
      res = await fetch("/api/monitor/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actionId === "monitor-sync-old" ? { include_old: true } : {}),
      });
    } else if (actionId === "manager-digest-send") {
      if (statusEl) statusEl.textContent = "Собираю сводку…";
      const pre = await fetch("/api/manager-digest");
      const preData = await pre.json().catch(() => ({}));
      if (!pre.ok) throw new Error(preData.detail || pre.statusText);
      if (!confirm(`Отправить в группу «СТАТИСТИКА ИТСА»?\n\n${preData.text}`)) {
        updatesBusy = false;
        await loadUpdatesStatus();
        return;
      }
      res = await fetch("/api/manager-digest/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day: preData.day }),
      });
    } else if (actionId === "reviews-batch") {
      res = await fetch("/api/reviews/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
    } else if (actionId === "reviews-export") {
      res = await fetch("/api/reviews/export-pages", { method: "POST" });
    } else if (actionId === "reviews-publish") {
      res = await fetch("/api/reviews/publish-pages", { method: "POST" });
    } else if (actionId === "tech-sync") {
      res = await fetch("/api/tech/sync", { method: "POST" });
    } else if (actionId === "tech-backfill") {
      res = await fetch("/api/tech/backfill", { method: "POST" });
    } else if (actionId === "logistics-sync") {
      res = await fetch("/api/logistics/sync", { method: "POST" });
    } else if (actionId === "logistics-export") {
      res = await fetch("/api/logistics/export-pages", { method: "POST" });
    } else if (actionId === "clients-sync") {
      res = await fetch("/api/clients/sync", { method: "POST" });
    } else if (actionId === "outsource-sync") {
      res = await fetch("/api/outsource/sync", { method: "POST" });
    } else if (actionId === "outsource-export") {
      res = await fetch("/api/outsource/export-pages", { method: "POST" });
    } else {
      throw new Error(`Неизвестное действие: ${actionId}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = data.detail || data.error || res.statusText;
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    if (statusEl) {
      if (actionId === "reviews-publish") {
        const pub = data.publish || {};
        statusEl.textContent = pub.pushed ? "Витрина отзывов опубликована (git push)" : pub.skipped ? "Изменений нет — публикация пропущена" : "Экспорт отзывов готов";
      } else if (actionId === "quality-tg") {
        statusEl.textContent = `В ТГ отправлено ${data.sent ?? "—"} сообщ.`;
      } else if (actionId.endsWith("export") || actionId === "users-export") {
        statusEl.textContent = `Экспорт готов → ${data.path || "docs/…"} (сделайте git push)`;
      } else {
        statusEl.textContent = data.sync?.message || data.verify?.message || data.message || "Запущено";
      }
    }
    const needsPoll =
      actionId === "quality-sync" ||
      actionId === "quality-force" ||
      actionId === "vyrobotka-sync" ||
      actionId === "vyrobotka-full" ||
      actionId === "debt-verify-new" ||
      actionId === "debt-verify-all" ||
      actionId === "branch-kpi-sync" ||
      actionId === "outsource-sync" ||
      actionId === "clients-sync" ||
      actionId === "logistics-sync" ||
      actionId === "tech-sync" ||
      actionId === "tech-backfill" ||
      actionId === "monitor-sync" ||
      actionId === "monitor-sync-old" ||
      actionId === "diag-sync" ||
      actionId === "growth-sync";
    if (needsPoll) startUpdatesPoll();
    await loadUpdatesStatus({ quiet: true });
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
  } finally {
    updatesBusy = false;
    await loadUpdatesStatus({ quiet: true });
  }
}

$("#updates-refresh-btn")?.addEventListener("click", () => loadUpdatesStatus());

let reviewsOutcomesChart = null;
let reviewsGoogleChart = null;
let reviewsGoogleDynChart = null;
let reviewsCallsDynChart = null;
let reviewsStatsCache = null;
let reviewsCallsSort = { key: "called_at", dir: -1 };
let reviewsOutcomeFilter = "all";
const REVIEWS_BRANCH_COLORS = {
  karetnaya: "rgba(26, 79, 134, 0.95)",
  segedskaya: "rgba(15, 110, 86, 0.95)",
  levitana: "rgba(196, 92, 38, 0.95)",
};

function initReviewsTableSort() {
  const table = $("#reviews-calls-table");
  if (!table || table.dataset.sortReady) return;
  table.dataset.sortReady = "1";
  table.querySelectorAll("th[data-reviews-sort]").forEach((th) => {
    th.querySelector(".vyrobotka-th-btn")?.addEventListener("click", () => {
      const key = th.getAttribute("data-reviews-sort");
      if (reviewsCallsSort.key === key) reviewsCallsSort.dir *= -1;
      else {
        reviewsCallsSort.key = key;
        reviewsCallsSort.dir = key === "called_at" ? -1 : 1;
      }
      renderReviewsCallsTable();
    });
  });
}

function reviewsCallSortValue(c, key) {
  if (key === "called_at") return String(c.called_at || "");
  if (key === "ticket") return String(c.ticket || "");
  if (key === "manager") return String(c.manager || "").toLowerCase();
  if (key === "outcome") return String(c.outcome || "");
  if (key === "client") return String(c.client_name || c.phone || "").toLowerCase();
  if (key === "comment") return String(c.comment || "").toLowerCase();
  return "";
}

function reviewsOutcomeClass(code) {
  if (code === "will_review") return "is-ok";
  if (code === "unhappy") return "is-bad";
  if (code === "no_answer") return "is-miss";
  return "is-muted";
}

function renderReviewsAdminChips(data) {
  const el = $("#reviews-admin-chips");
  if (!el) return;
  const b = data.batch;
  const chips = [];
  chips.push(
    `<span class="vyrobotka-verify-chip ${data.inbox_configured ? "is-ok" : "is-miss"}">${
      data.inbox_configured ? "Inbox CF OK" : "Inbox не настроен"
    }</span>`,
  );
  if (b) {
    chips.push(`<span class="vyrobotka-verify-chip">Пул ${escapeHtml(b.day || "—")} · ${escapeHtml(String(b.count ?? 0))}</span>`);
    if (b.left != null) {
      const low = b.left < (data.queue_size ?? 10);
      chips.push(`<span class="vyrobotka-verify-chip ${low ? "is-miss" : "is-ok"}">Не прозвонено ${escapeHtml(String(b.left))}</span>`);
    }
    chips.push(`<span class="vyrobotka-verify-chip">Окно витрины ${escapeHtml(String(data.queue_size ?? 10))}</span>`);
  } else {
    chips.push(`<span class="vyrobotka-verify-chip is-miss">Пул не собран</span>`);
  }
  const rate = Math.round((data.will_review_rate || 0) * 100);
  chips.push(`<span class="vyrobotka-verify-chip is-ok">Конверсия ${rate}%</span>`);
  el.innerHTML = chips.join("");
}

function renderReviewsFilterChips(data) {
  const el = $("#reviews-filter-chips");
  if (!el) return;
  const oc = data.outcome_counts || {};
  const items = [
    ["all", "Все", data.calls_total ?? 0],
    ...Object.entries(data.outcomes || {}).map(([k, label]) => [k, label, oc[k] ?? 0]),
  ];
  el.innerHTML = items
    .map(
      ([key, label, n]) =>
        `<button type="button" class="reviews-filter-chip${reviewsOutcomeFilter === key ? " is-active" : ""}" data-filter="${escapeHtml(key)}">${escapeHtml(label)} <em>${escapeHtml(String(n))}</em></button>`,
    )
    .join("");
  el.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      reviewsOutcomeFilter = btn.getAttribute("data-filter") || "all";
      renderReviewsFilterChips(data);
      renderReviewsCallsTable();
    });
  });
}

function renderReviewsManagers(data) {
  const tbody = $("#reviews-managers-tbody");
  if (!tbody) return;
  const rows = data.managers || [];
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="quality-empty">Пока нет звонков</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map((m) => {
      const rate = Math.round((m.will_review_rate || 0) * 100);
      return `<tr>
        <td>${escapeHtml(m.manager || "—")}</td>
        <td>${escapeHtml(String(m.total ?? 0))}</td>
        <td>${escapeHtml(String(m.will_review ?? 0))}</td>
        <td><span class="reviews-rate">${escapeHtml(String(rate))}%</span></td>
      </tr>`;
    })
    .join("");
}

function renderReviewsCallsTable() {
  const data = reviewsStatsCache;
  const tbody = $("#reviews-calls-tbody");
  const meta = $("#reviews-calls-meta");
  if (!data || !tbody) return;
  updateVyrobotkaSortHeaders("reviews-calls-table", reviewsCallsSort, "data-reviews-sort");
  let calls = [...(data.calls || [])];
  if (reviewsOutcomeFilter !== "all") {
    calls = calls.filter((c) => c.outcome === reviewsOutcomeFilter);
  }
  calls.sort((a, b) => {
    const av = reviewsCallSortValue(a, reviewsCallsSort.key);
    const bv = reviewsCallSortValue(b, reviewsCallsSort.key);
    if (av < bv) return -1 * reviewsCallsSort.dir;
    if (av > bv) return 1 * reviewsCallsSort.dir;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
  if (meta) {
    meta.textContent = `Показано ${calls.length} из ${data.calls_total ?? 0}`;
  }
  if (!calls.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="quality-empty">Нет записей по фильтру</td></tr>`;
    return;
  }
  tbody.innerHTML = calls
    .map((c) => {
      const label = (data.outcomes && data.outcomes[c.outcome]) || c.outcome || "—";
      const when = String(c.called_at || "").slice(0, 19).replace("T", " ");
      const client = [c.client_name, c.phone].filter(Boolean).join(" · ") || "—";
      return `<tr data-call-id="${escapeHtml(String(c.id))}">
        <td>${escapeHtml(when)}</td>
        <td><strong>${escapeHtml(c.ticket || "—")}</strong></td>
        <td>${escapeHtml(c.manager || "—")}</td>
        <td><span class="reviews-outcome ${reviewsOutcomeClass(c.outcome)}">${escapeHtml(label)}</span></td>
        <td title="${escapeHtml(client)}">${escapeHtml(client)}</td>
        <td title="${escapeHtml(c.comment || "")}">${escapeHtml(c.comment || "—")}</td>
        <td class="reviews-row-actions">
          <button type="button" class="reviews-del-btn" data-del="${escapeHtml(String(c.id))}" title="Удалить запись">✕</button>
        </td>
      </tr>`;
    })
    .join("");
  tbody.querySelectorAll("[data-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del");
      if (!id || !confirm(`Удалить запись #${id}? Клиент снова сможет попасть в пул после пересборки.`)) return;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/reviews/calls/${id}`, { method: "DELETE" });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.detail || j.error || res.statusText);
        await loadReviewsStats();
      } catch (err) {
        alert(err.message || err);
        btn.disabled = false;
      }
    });
  });
}

function renderReviewsCharts(data) {
  const oc = data.outcome_counts || {};
  const canvasOc = $("#reviews-chart-outcomes");
  if (canvasOc && typeof Chart !== "undefined") {
    reviewsOutcomesChart?.destroy();
    const labels = Object.keys(data.outcomes || {});
    reviewsOutcomesChart = new Chart(canvasOc, {
      type: "doughnut",
      data: {
        labels: labels.map((k) => data.outcomes[k] || k),
        datasets: [
          {
            data: labels.map((k) => oc[k] || 0),
            backgroundColor: [
              "rgba(15, 110, 86, 0.75)",
              "rgba(138, 90, 0, 0.65)",
              "rgba(26, 79, 134, 0.55)",
              "rgba(161, 40, 40, 0.7)",
            ],
            borderWidth: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } },
      },
    });
  }
  const canvasG = $("#reviews-chart-google");
  if (canvasG && typeof Chart !== "undefined") {
    reviewsGoogleChart?.destroy();
    const latest = data.google_latest || [];
    const nameBy = Object.fromEntries((data.branches || []).map((b) => [b.id, b.name]));
    reviewsGoogleChart = new Chart(canvasG, {
      type: "bar",
      data: {
        labels: latest.map((r) => nameBy[r.branch_id] || r.branch_id),
        datasets: [
          {
            label: "Рейтинг",
            data: latest.map((r) => r.rating),
            backgroundColor: latest.map(
              (r) => REVIEWS_BRANCH_COLORS[r.branch_id] || "rgba(70, 150, 220, 0.55)",
            ),
            borderRadius: 8,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { min: 1, max: 5, ticks: { stepSize: 0.5 } } },
        plugins: { legend: { display: false } },
      },
    });
  }
  const canvasDyn = $("#reviews-chart-google-dyn");
  if (canvasDyn && typeof Chart !== "undefined") {
    reviewsGoogleDynChart?.destroy();
    const series = data.google_series || {};
    const days = series.days || [];
    const byBranch = series.by_branch || {};
    const nameBy = Object.fromEntries((data.branches || []).map((b) => [b.id, b.name]));
    const branchIds = (data.branches || []).map((b) => b.id).filter((id) => byBranch[id]?.length);
    const datasets = branchIds.map((bid) => {
      const map = Object.fromEntries((byBranch[bid] || []).map((p) => [p.day, p.rating]));
      return {
        label: nameBy[bid] || bid,
        data: days.map((d) => (map[d] != null ? map[d] : null)),
        borderColor: REVIEWS_BRANCH_COLORS[bid] || "rgba(26, 79, 134, 0.8)",
        backgroundColor: "transparent",
        spanGaps: true,
        tension: 0.25,
        pointRadius: 3,
        pointHoverRadius: 5,
        borderWidth: 2,
      };
    });
    reviewsGoogleDynChart = new Chart(canvasDyn, {
      type: "line",
      data: {
        labels: days.map((d) => {
          const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
          return m ? `${m[3]}.${m[2]}` : d;
        }),
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: {
          y: { min: 1, max: 5, ticks: { stepSize: 0.5 } },
          x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } },
        },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
        },
      },
    });
  }
  const canvasCalls = $("#reviews-chart-calls-dyn");
  if (canvasCalls && typeof Chart !== "undefined") {
    reviewsCallsDynChart?.destroy();
    const series = data.calls_series || {};
    const days = series.days || [];
    const byMgr = series.by_manager || {};
    const mgrNames = Object.keys(byMgr);
    const colors = [
      "rgba(26, 79, 134, 0.7)",
      "rgba(15, 110, 86, 0.7)",
      "rgba(196, 92, 38, 0.7)",
      "rgba(110, 70, 180, 0.65)",
      "rgba(138, 90, 0, 0.65)",
    ];
    reviewsCallsDynChart = new Chart(canvasCalls, {
      type: "bar",
      data: {
        labels: days.map((d) => {
          const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
          return m ? `${m[3]}.${m[2]}` : d;
        }),
        datasets: mgrNames.map((mgr, i) => {
          const map = Object.fromEntries((byMgr[mgr] || []).map((p) => [p.day, p.count]));
          return {
            label: mgr,
            data: days.map((d) => map[d] || 0),
            backgroundColor: colors[i % colors.length],
            stack: "calls",
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14 } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
        },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
        },
      },
    });
  }
}

async function ingestReviewsInboxQuiet() {
  try {
    const res = await fetch("/api/reviews/ingest", { method: "POST" });
    return await res.json().catch(() => ({}));
  } catch {
    return null;
  }
}

async function loadReviewsStats() {
  const statusEl = $("#reviews-sync-status");
  const meta = $("#reviews-meta");
  const kpis = $("#reviews-kpis");
  initReviewsTableSort();
  try {
    await ingestReviewsInboxQuiet();
    const res = await fetch("/api/reviews/stats");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
    reviewsStatsCache = data;
    if (statusEl) {
      statusEl.textContent = data.inbox_configured
        ? `Inbox · звонков ${data.calls_total ?? 0}`
        : "Inbox не настроен (.env)";
    }
    if (meta) {
      const b = data.batch;
      meta.textContent = b
        ? `Пул на ${b.day || "—"}: ${b.count ?? 0} кандидатов${b.left != null ? `, не прозвонено ${b.left}` : ""}. Витрина показывает по ${data.queue_size ?? 10}. Утренний скрипт пересобирает пул сам, когда непрозвоненных меньше ${data.queue_size ?? 10} или пулу 7 дней.`
        : "Пула ещё нет — нажмите «Собрать пул кандидатов», затем опубликуйте витрину.";
    }
    renderReviewsAdminChips(data);
    const oc = data.outcome_counts || {};
    const rate = Math.round((data.will_review_rate || 0) * 100);
    if (kpis) {
      kpis.innerHTML = [
        ["Всего звонков", String(data.calls_total ?? 0), "в журнале"],
        ["Оставит отзыв", String(oc.will_review ?? 0), `${rate}% конверсия`],
        ["Не дозвон", String(oc.no_answer ?? 0), ""],
        ["Не оставит", String(oc.wont_review ?? 0), ""],
        ["Недоволен", String(oc.unhappy ?? 0), "эскалация"],
        ["Менеджеров", String((data.managers || []).length), "в отчёте"],
      ]
        .map(
          ([l, v, h]) => `<div class="vyrobotka-kpi"><span class="vyrobotka-kpi-label">${escapeHtml(l)}</span>
          <span class="vyrobotka-kpi-value">${escapeHtml(v)}</span>
          <span class="vyrobotka-kpi-hint">${escapeHtml(h)}</span></div>`,
        )
        .join("");
    }
    renderReviewsFilterChips(data);
    renderReviewsManagers(data);
    renderReviewsCallsTable();
    renderReviewsCharts(data);
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message || String(err);
  }
}

async function reviewsPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
  return data;
}

$("#reviews-batch-btn")?.addEventListener("click", async () => {
  const statusEl = $("#reviews-sync-status");
  const btn = $("#reviews-batch-btn");
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = "Сборка пула из CRM (долго: открываем карточки)…";
  try {
    const data = await reviewsPost("/api/reviews/batch", { force: true });
    if (statusEl) statusEl.textContent = data.message || `Готово: ${data.count ?? 0}`;
    alert(data.message || `Пул: ${data.count ?? 0} кандидатов`);
    await loadReviewsStats();
  } catch (err) {
    alert(err.message || err);
    if (statusEl) statusEl.textContent = err.message || String(err);
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("#reviews-export-btn")?.addEventListener("click", async () => {
  try {
    const data = await reviewsPost("/api/reviews/export-pages");
    alert(`Экспорт: ${data.path || "ok"} · карточек ${data.batch ?? 0}`);
  } catch (err) {
    alert(err.message || err);
  }
});

$("#reviews-publish-btn")?.addEventListener("click", async () => {
  const statusEl = $("#reviews-sync-status");
  if (statusEl) statusEl.textContent = "Публикация…";
  try {
    const data = await reviewsPost("/api/reviews/publish-pages");
    const pub = data.publish || {};
    const msg =
      pub.reason === "cloud"
        ? pub.ok
          ? "Витрина отзывов обновлена (облако витрины)"
          : `Снимок записан, но облако не ответило: ${pub.cloud?.error || pub.cloud?.skipped || "?"}`
        : pub.pushed
          ? "Витрина отзывов опубликована (git push)"
          : pub.skipped
            ? "Изменений нет / push пропущен"
            : "Экспорт готов";
    alert(msg);
    if (statusEl) statusEl.textContent = msg;
  } catch (err) {
    alert(err.message || err);
  }
});

resetVitrineUserForm();

addBubble(
  "assistant",
  "Привет. Я Jarvis. Настройте модуль Gincore (логин/пароль) и модель ИИ — затем можно спрашивать про зарплаты, затраты и аналитику."
);
loadSettings();
loadModules();

// ---------------------------------------------------------------------------
// Улучшения — дорожная карта заявок пользователей витрины (Worker jarvis-feedback)
// ---------------------------------------------------------------------------
const FBADM_COLUMNS = [
  { id: "new", label: "На рассмотрении" },
  { id: "approved", label: "Одобрено" },
  { id: "in_progress", label: "В работе" },
  { id: "done", label: "Готово" },
  { id: "rejected", label: "Отклонено" },
];
const FBADM_TYPES = {
  feature: "Новая функция",
  improvement: "Улучшение",
  bug: "Ошибка",
  data: "Данные / расчёты",
  ux: "Удобство / интерфейс",
  other: "Другое",
};
const fbadm = { items: [], configured: true, openId: null, busy: false };

function fbEsc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
const fbNl = (s) => fbEsc(s).replace(/\n/g, "<br>");
const fbDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? String(iso).slice(0, 10)
    : d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

function fbadmSetBadge(items) {
  const n = (items || []).filter((it) => it.status === "new").length;
  const b = $("#feedback-nav-badge");
  if (!b) return;
  b.hidden = !n;
  b.textContent = String(n);
}

async function loadFeedbackAdmin({ quiet = false } = {}) {
  const statusEl = $("#fbadm-status");
  if (!quiet && statusEl) statusEl.textContent = "Загрузка…";
  try {
    const res = await fetch("/api/feedback/requests");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || res.statusText);
    fbadm.configured = data.configured !== false;
    fbadm.items = data.items || [];
    fbadmSetBadge(fbadm.items);
    if (statusEl) {
      const c = data.counts || {};
      statusEl.textContent = fbadm.configured
        ? `Всего ${fbadm.items.length} · новых ${c.new || 0} · в работе ${c.in_progress || 0}`
        : "";
      statusEl.className = "status";
    }
    fbadmRender();
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Ошибка: ${err.message || err}`;
      statusEl.className = "status err";
    }
    if (!quiet && !fbadm.items.length) {
      const board = $("#fbadm-board");
      if (board) board.innerHTML = `<p class="quality-empty">Не удалось загрузить заявки.</p>`;
    }
  }
}

function fbadmScore(it) {
  const a = it.assessment || {};
  return (Number(a.value) || 0) * 10 + (Number(a.clarity) || 0) * 2 + (Number(it.votes) || 1) * 5;
}

function fbadmFiltered() {
  const q = ($("#fbadm-search")?.value || "").trim().toLowerCase();
  const type = $("#fbadm-type")?.value || "";
  return fbadm.items.filter((it) => {
    if (type && it.type !== type) return false;
    if (!q) return true;
    return [it.title, it.area, it.proposal, it.problem, it.login, `#${it.id}`]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

function fbadmCard(it) {
  const a = it.assessment || {};
  const chips = [];
  if (a.value) chips.push(`<span class="fbadm-chip" title="Ценность по оценке ИИ">ценность ${a.value}/5</span>`);
  if (a.clarity) chips.push(`<span class="fbadm-chip" title="Ясность">ясность ${a.clarity}/5</span>`);
  if (a.complexity) {
    const cx = { low: "просто", medium: "средне", high: "сложно" }[a.complexity] || a.complexity;
    chips.push(`<span class="fbadm-chip fbadm-cx-${fbEsc(a.complexity)}">${cx}</span>`);
  }
  if (Number(it.votes) > 1) chips.push(`<span class="fbadm-chip fbadm-chip-votes">+${it.votes - 1}</span>`);
  if (it.duplicate_hint) chips.push(`<span class="fbadm-chip fbadm-chip-warn">дубль #${fbEsc(it.duplicate_hint)}?</span>`);
  if (a.already_exists) chips.push(`<span class="fbadm-chip fbadm-chip-warn">уже есть?</span>`);
  if (a.fits_product === false) chips.push(`<span class="fbadm-chip fbadm-chip-warn">вне продукта?</span>`);
  return `
    <button type="button" class="fbadm-card ${it.status === "new" ? "is-new" : ""}" data-fbadm-open="${it.id}">
      <span class="fbadm-card-top">
        <span class="fbadm-id">#${it.id}</span>
        <span class="fbadm-type fbadm-type-${fbEsc(it.type)}">${fbEsc(FBADM_TYPES[it.type] || it.type)}</span>
        ${it.priority ? `<span class="fbadm-prio">P${fbEsc(it.priority)}</span>` : ""}
      </span>
      <strong class="fbadm-title">${fbEsc(it.title)}</strong>
      <span class="fbadm-meta">${fbEsc(it.area || "—")} · ${fbEsc(it.login)} · ${fbDate(it.created_at)}</span>
      ${chips.length ? `<span class="fbadm-chips">${chips.join("")}</span>` : ""}
    </button>`;
}

function fbadmRender() {
  const board = $("#fbadm-board");
  if (!board) return;
  const typeSel = $("#fbadm-type");
  if (typeSel && typeSel.options.length <= 1) {
    typeSel.insertAdjacentHTML(
      "beforeend",
      Object.entries(FBADM_TYPES)
        .map(([k, v]) => `<option value="${k}">${v}</option>`)
        .join(""),
    );
  }
  if (!fbadm.configured) {
    board.innerHTML = `
      <div class="form-card fbadm-setup">
        <h2>Модуль не подключён</h2>
        <p>Разверните Worker <code>workers/feedback</code> (инструкция в его README) и добавьте в <code>.env</code>:</p>
        <pre>JARVIS_FEEDBACK_URL=https://jarvis-feedback.&lt;account&gt;.workers.dev
JARVIS_FEEDBACK_ADMIN_KEY=…</pre>
        <p>Затем перезапустите Jarvis.</p>
      </div>`;
    return;
  }
  const items = fbadmFiltered();
  const showRejected = $("#fbadm-show-rejected")?.checked;
  const cols = FBADM_COLUMNS.filter((c) => c.id !== "rejected" || showRejected);
  board.style.setProperty("--fbadm-cols", String(cols.length));
  board.innerHTML = cols
    .map((col) => {
      const list = items
        .filter((it) => it.status === col.id)
        .sort((a, b) =>
          col.id === "new"
            ? fbadmScore(b) - fbadmScore(a)
            : (Number(a.priority) || 99) - (Number(b.priority) || 99) ||
              String(b.updated_at).localeCompare(String(a.updated_at)),
        );
      return `
        <section class="fbadm-col fbadm-col-${col.id}">
          <header><span>${col.label}</span><span class="fbadm-count">${list.length}</span></header>
          <div class="fbadm-col-body">
            ${list.length ? list.map(fbadmCard).join("") : `<p class="fbadm-empty">Пусто</p>`}
          </div>
        </section>`;
    })
    .join("");
  board.querySelectorAll("[data-fbadm-open]").forEach((el) =>
    el.addEventListener("click", () => fbadmOpen(Number(el.dataset.fbadmOpen))),
  );
  if (fbadm.openId) fbadmOpen(fbadm.openId, { keepScroll: true });
}

function fbadmClose() {
  fbadm.openId = null;
  $("#fbadm-detail").hidden = true;
  $("#fbadm-overlay").hidden = true;
}

function fbadmOpen(id, { keepScroll = false } = {}) {
  const it = fbadm.items.find((x) => x.id === id);
  const box = $("#fbadm-detail");
  if (!it || !box) return fbadmClose();
  fbadm.openId = id;
  const prevScroll = keepScroll ? box.scrollTop : 0;
  const a = it.assessment || {};
  const statusOpts = FBADM_COLUMNS.map(
    (c) => `<option value="${c.id}" ${c.id === it.status ? "selected" : ""}>${c.label}</option>`,
  ).join("");
  const convo = (it.conversation || [])
    .map(
      (m) =>
        `<div class="fbadm-msg fbadm-msg-${m.role === "user" ? "user" : "ai"}"><span>${
          m.role === "user" ? fbEsc(it.login) : "ИИ"
        }</span>${fbNl(m.text)}</div>`,
    )
    .join("");
  box.innerHTML = `
    <header class="fbadm-detail-head">
      <div>
        <span class="fbadm-id">#${it.id} · ${fbEsc(FBADM_TYPES[it.type] || it.type)} · ${fbEsc(it.area || "—")}</span>
        <h2>${fbEsc(it.title)}</h2>
        <span class="fbadm-meta">${fbEsc(it.login)} · ${fbDate(it.created_at)}${
          Number(it.votes) > 1 ? ` · поддержали: ${fbEsc((it.voters || []).join(", "))}` : ""
        }${a.edited_by_user ? " · автор правил формулировку ИИ" : ""}</span>
      </div>
      <button type="button" class="fbadm-x" data-fbadm-close aria-label="Закрыть">×</button>
    </header>
    <div class="fbadm-sec"><h3>Что сейчас не так</h3><p>${fbNl(it.problem || "—")}</p></div>
    <div class="fbadm-sec"><h3>Что изменить</h3><p>${fbNl(it.proposal || "—")}</p></div>
    <div class="fbadm-sec"><h3>Польза</h3><p>${fbNl(it.benefit || "—")}</p></div>
    ${
      (it.acceptance || []).length
        ? `<div class="fbadm-sec"><h3>Критерии готовности</h3><ul>${it.acceptance
            .map((x) => `<li>${fbEsc(x)}</li>`)
            .join("")}</ul></div>`
        : ""
    }
    <div class="fbadm-sec fbadm-ai">
      <h3>Оценка ИИ</h3>
      <p>Ценность: <b>${a.value ?? "—"}/5</b> · ясность: <b>${a.clarity ?? "—"}/5</b> · сложность: <b>${
        { low: "низкая", medium: "средняя", high: "высокая" }[a.complexity] || "—"
      }</b>${a.fits_product === false ? " · <b>не вписывается в продукт</b>" : ""}${
        a.already_exists ? " · <b>возможно, уже есть</b>" : ""
      }${it.duplicate_hint ? ` · похоже на #${fbEsc(it.duplicate_hint)}` : ""}</p>
      ${a.risks ? `<p><b>Риски:</b> ${fbNl(a.risks)}</p>` : ""}
      ${a.notes_for_admin ? `<p><b>Заметки:</b> ${fbNl(a.notes_for_admin)}</p>` : ""}
    </div>
    <details class="fbadm-sec"><summary>Исходный текст и диалог с ИИ</summary>
      <p class="fbadm-orig">${fbNl(it.original_text || "")}</p>
      <div class="fbadm-convo">${convo || "—"}</div>
    </details>
    <form class="fbadm-decide" id="fbadm-decide">
      <h3>Решение</h3>
      <div class="fbadm-quick">
        <button type="button" data-fbadm-quick="approved">Одобрить</button>
        <button type="button" data-fbadm-quick="in_progress">В работу</button>
        <button type="button" data-fbadm-quick="done">Готово</button>
        <button type="button" data-fbadm-quick="rejected" class="is-danger">Отклонить</button>
      </div>
      <div class="fbadm-row">
        <label>Статус<select name="status">${statusOpts}</select></label>
        <label>Приоритет<input name="priority" type="number" min="1" max="9" value="${fbEsc(it.priority ?? "")}" placeholder="1–9"></label>
      </div>
      <label>Комментарий для автора <span class="fbadm-hint">(обязателен при отклонении)</span>
        <textarea name="admin_comment" rows="4" maxlength="2000">${fbEsc(it.admin_comment || "")}</textarea></label>
      <div class="fbadm-actions">
        <button type="submit" class="cj-import-open">Сохранить</button>
        <span class="status" id="fbadm-decide-status"></span>
      </div>
    </form>`;
  box.hidden = false;
  $("#fbadm-overlay").hidden = false;
  box.scrollTop = prevScroll;

  box.querySelector("[data-fbadm-close]").addEventListener("click", fbadmClose);
  const form = $("#fbadm-decide");
  box.querySelectorAll("[data-fbadm-quick]").forEach((b) =>
    b.addEventListener("click", () => {
      form.elements.namedItem("status").value = b.dataset.fbadmQuick;
      if (b.dataset.fbadmQuick === "rejected" && !form.elements.namedItem("admin_comment").value.trim()) {
        form.elements.namedItem("admin_comment").focus();
        $("#fbadm-decide-status").textContent = "Напишите причину отклонения и нажмите «Сохранить»";
        return;
      }
      form.requestSubmit();
    }),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (fbadm.busy) return;
    const st = $("#fbadm-decide-status");
    const pr = form.elements.namedItem("priority").value;
    const body = {
      status: form.elements.namedItem("status").value,
      admin_comment: form.elements.namedItem("admin_comment").value,
      priority: pr === "" ? null : Number(pr),
    };
    fbadm.busy = true;
    st.textContent = "Сохранение…";
    st.className = "status";
    try {
      const res = await fetch(`/api/feedback/requests/${it.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || res.statusText);
      await loadFeedbackAdmin({ quiet: true });
      const st2 = $("#fbadm-decide-status");
      if (st2) {
        st2.textContent = "Сохранено — автор увидит решение";
        st2.className = "status ok";
      }
    } catch (err) {
      st.textContent = `Ошибка: ${err.message || err}`;
      st.className = "status err";
    } finally {
      fbadm.busy = false;
    }
  });
}

$("#fbadm-overlay")?.addEventListener("click", fbadmClose);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && fbadm.openId) fbadmClose();
});
$("#fbadm-refresh-btn")?.addEventListener("click", () => loadFeedbackAdmin());
$("#fbadm-search")?.addEventListener("input", () => fbadmRender());
$("#fbadm-type")?.addEventListener("change", () => fbadmRender());
$("#fbadm-show-rejected")?.addEventListener("change", () => fbadmRender());
$("#fbadm-product-btn")?.addEventListener("click", async () => {
  const st = $("#fbadm-status");
  st.textContent = "Отправка PRODUCT.md…";
  try {
    const res = await fetch("/api/feedback/product-sync", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || res.statusText);
    st.textContent = `Описание продукта обновлено для ИИ (${data.chars} симв.)`;
    st.className = "status ok";
  } catch (err) {
    st.textContent = `Ошибка: ${err.message || err}`;
    st.className = "status err";
  }
});
// бейдж новых заявок в меню — тихо при старте
loadFeedbackAdmin({ quiet: true });

// ---------- Финансы: зарплаты мастеров ----------

let salaryState = null;
let salaryPoll = null;
const SALARY_STATUS = {
  ok: ["✓", "совпало"],
  diff: ["⚠", "расхождение"],
  no_total: ["…", "итога нет"],
  no_report: ["⚠", "нет в отчёте"],
  no_ali: ["?", "нет у Али"],
  no_folder: ["—", "нет папки"],
};

function salaryMoney(v) {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  if (!n) return "0";
  return n.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}

function salaryDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return withTime
    ? d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ru-RU");
}

async function salaryApi(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.error || res.statusText);
  return data;
}

function stopSalaryPoll() {
  if (salaryPoll) clearInterval(salaryPoll);
  salaryPoll = null;
}

async function loadSalary({ quiet = false } = {}) {
  const statusEl = $("#salary-status");
  try {
    salaryState = await salaryApi("/api/salary/state");
    renderSalary();
    const sync = salaryState.sync || {};
    if (sync.status === "running") {
      if (statusEl) statusEl.textContent = sync.message || "Считаю…";
      if (!salaryPoll) salaryPoll = setInterval(() => loadSalary({ quiet: true }), 2000);
    } else {
      stopSalaryPoll();
      if (statusEl && !quiet) {
        statusEl.textContent = sync.status === "error" ? `Ошибка: ${sync.message || ""}` : "";
      } else if (statusEl && sync.status === "error") {
        statusEl.textContent = `Ошибка: ${sync.message || ""}`;
      } else if (statusEl && quiet) {
        statusEl.textContent = sync.message || "";
      }
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
}

function salaryChecksCell(checks) {
  if (!checks || !checks.length) return "";
  return checks
    .map((c) => {
      const [icon, title] = SALARY_STATUS[c.status] || ["", c.status];
      return `<span class="salary-check is-${escapeHtml(c.status)}" title="${escapeHtml(`${c.label} ${title}: ${c.note || ""}`)}">${icon}&nbsp;${escapeHtml(c.label || "")}</span>`;
    })
    .join(" ");
}

function salaryDetails(r) {
  const parts = [];
  if (r.added_items && r.added_items.length) {
    parts.push(
      `<div><b>Добавилось (сообщения Али):</b> ${r.added_items
        .map((x) => `${escapeHtml(x.label)} — ${salaryMoney(x.amount)}${x.before ? ` (было ${salaryMoney(x.before)}, ${x.delta > 0 ? "+" : "−"}${salaryMoney(Math.abs(x.delta))})` : ""}`)
        .join("; ")}</div>`,
    );
  }
  if (r.payouts && r.payouts.length) {
    parts.push(
      `<div><b>Выдано (Gincore):</b> ${r.payouts
        .map((x) => `${escapeHtml(x.date || "")} — ${salaryMoney(x.amount)} · ${escapeHtml(x.contractor)}${x.note ? ` · ${escapeHtml(x.note)}` : ""}`)
        .join("; ")}</div>`,
    );
  }
  if (r.checks && r.checks.length) {
    parts.push(
      `<div><b>Отчёты мастера:</b><ul>${r.checks
        .map((c) => {
          const [icon, title] = SALARY_STATUS[c.status] || ["", c.status];
          const link = c.file_id ? ` · <a href="https://drive.google.com/open?id=${encodeURIComponent(c.file_id)}" target="_blank" rel="noopener">${escapeHtml(c.file || "файл")}</a>` : "";
          return `<li class="salary-check is-${escapeHtml(c.status)}">${icon} ${escapeHtml(c.label || "")} ${escapeHtml(title)}: ${escapeHtml(c.note || "")}${link}</li>`;
        })
        .join("")}</ul></div>`,
    );
  }
  return parts.join("") || "<div>Изменений нет.</div>";
}

function salaryTable(rows, { withChecks = false, onlyTotal = false } = {}) {
  if (!rows || !rows.length) return `<p class="quality-empty">Нет строк.</p>`;
  const head = onlyTotal
    ? "<th>Сотрудник</th><th>Итог</th>"
    : `<th>Сотрудник</th><th>Было</th><th>Добавилось</th><th>Выдано</th><th>Итог</th>${withChecks ? "<th>Проверка по отчётам</th>" : ""}`;
  const body = rows
    .map((r, i) => {
      if (onlyTotal) return `<tr><td>${escapeHtml(r.name || "")}</td><td class="num">${salaryMoney(r.total)}</td></tr>`;
      const neg = Number(r.total) < 0 ? " is-neg" : "";
      return `<tr class="salary-row" data-i="${i}"><td>${escapeHtml(r.name || "")}</td><td class="num">${salaryMoney(r.was)}</td><td class="num">${r.added ? salaryMoney(r.added) : ""}</td><td class="num">${r.paid ? salaryMoney(r.paid) : ""}</td><td class="num${neg}"><b>${salaryMoney(r.total)}</b></td>${withChecks ? `<td>${salaryChecksCell(r.checks)}</td>` : ""}</tr>
      <tr class="salary-detail" data-i="${i}" hidden><td colspan="${withChecks ? 6 : 5}">${salaryDetails(r)}</td></tr>`;
    })
    .join("");
  return `<table class="salary-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function salaryStavka(rows) {
  if (!rows || !rows.length) return "";
  const body = rows
    .map((r) => {
      const bal = Number(r.balance);
      const txt = bal < 0 ? `перебрал ${salaryMoney(-bal)}` : bal > 0 ? `недобрал ${salaryMoney(bal)}` : "в расчёте";
      return `<tr><td>${escapeHtml(r.name)}</td><td class="num">${salaryMoney(r.rate)}</td><td>${escapeHtml(r.rate_from || "")} (${r.months} мес.)</td><td class="num">${salaryMoney(r.due)}</td><td class="num">${salaryMoney(r.paid)}</td><td class="num${bal < 0 ? " is-neg" : ""}"><b>${txt}</b></td><td class="num">${salaryMoney(r.paid_this_month)}</td></tr>`;
    })
    .join("");
  return `<h3>Ставка</h3><table class="salary-table"><thead><tr><th>Мастер</th><th>Ставка</th><th>С месяца</th><th>Положено</th><th>Выдано</th><th>Сальдо</th><th>В этом месяце взял</th></tr></thead><tbody>${body}</tbody></table>`;
}

// имя контрагента для «Не мастера»: обрезанное слово («Букулеско Марга...») отбрасываем
function salaryContractorName(contractor) {
  let s = String(contractor || "").trim();
  if (/(\.\.\.|…)$/.test(s)) s = s.replace(/(\.\.\.|…)$/, "").trim().split(/\s+/).slice(0, -1).join(" ");
  return s.trim();
}

// контрагенты из «Выплаты без мастера» (черновик или последний пересчёт) — подсказки для «Не мастера»
function salaryNotMasterSuggestions() {
  const st = salaryState || {};
  const recs = st.recounts || [];
  const src = st.draft ? st.draft.unmatched : (recs[recs.length - 1] || {}).unmatched;
  const have = new Set(((st.config || {}).not_masters || []).map((x) => x.toLowerCase()));
  const out = [];
  for (const x of src || []) {
    const nm = salaryContractorName(x.contractor);
    if (nm && !have.has(nm.toLowerCase()) && !out.includes(nm)) out.push(nm);
  }
  return out;
}

async function salaryAddNotMaster(name) {
  const cur = ((salaryState || {}).config || {}).not_masters || [];
  await salaryAction(() => salaryApi("/api/salary/settings", { method: "POST", body: { not_masters: [...cur, name] } }));
}

function salaryPeriodLabel(key, labels) {
  return (labels && labels[key]) || key;
}

function salaryReports(d) {
  const reps = d.reports || [];
  if (!reps.length) return "";
  const flagged = new Set((d.repeated || []).map((x) => x.key));
  const rows = reps
    .map((r) => {
      const header = r.header ? `как в заголовке (${escapeHtml(r.header_label)})` : "как в заголовке";
      const opts = [`<option value=""${r.forced ? "" : " selected"}>${header}</option>`]
        .concat(
          (r.options || []).map(
            (o) => `<option value="${escapeHtml(o)}"${r.forced && r.period === o ? " selected" : ""}>${escapeHtml(salaryPeriodLabel(o, r.option_labels))}</option>`,
          ),
        )
        .join("");
      const text = String(r.text || "").replace(/\s+/g, " ").slice(0, 140);
      return `<tr class="${flagged.has(r.key) ? "is-flagged" : ""}"><td>${salaryDate(r.at)}</td><td>${escapeHtml(text)}</td><td><select class="salary-period" data-key="${escapeHtml(r.key)}">${opts}</select>${r.forced ? ' <span class="salary-hint">выбрано вручную</span>' : ""}</td></tr>`;
    })
    .join("");
  return `<details class="salary-box" id="salary-reports"${flagged.size ? " open" : ""}><summary>Отчёты Али — за какой период считать</summary>
    <p class="salary-caption">Если Аля ошиблась в заголовке «ЗВІТ …», выберите правильный период — ответы на это сообщение пойдут туда же, расчёт обновится. Выбор хранится только в Jarvis.</p>
    <table class="salary-table"><thead><tr><th>Когда</th><th>Сообщение</th><th>Период</th></tr></thead><tbody>${rows}</tbody></table></details>`;
}

function salaryIssues(d) {
  const out = [];
  if (d.repeated && d.repeated.length) {
    const labels = Object.assign({}, ...(d.reports || []).map((r) => r.option_labels || {}));
    out.push(
      `<div class="salary-issue is-strong"><b>Повторный отчёт за уже учтённый период</b> — похоже, ошибка в заголовке. Не фиксируйте расчёт, пока не проверите:<ul>${d.repeated
        .map((x) => {
          const sug = salaryPeriodLabel(x.suggest, labels);
          const cur = salaryPeriodLabel(x.period, labels);
          return `<li>Отчёт от ${salaryDate(x.at)} озаглавлен «ЗВІТ ${escapeHtml(cur.slice(0, 5))}», но отчёт за ${escapeHtml(cur)} уже был ${salaryDate(x.first_at)}: суммы заменены у ${x.masters} мастеров.
            <button type="button" class="salary-chip salary-set-period" data-key="${escapeHtml(x.key)}" data-period="${escapeHtml(x.suggest)}">Считать за ${escapeHtml(sug)}</button>
            <button type="button" class="salary-chip salary-set-period" data-key="${escapeHtml(x.key)}" data-period="${escapeHtml(x.period)}">Это правда ${escapeHtml(cur)}</button>
            <a href="#salary-reports">другой период…</a></li>`;
        })
        .join("")}</ul></div>`,
    );
  }
  if (d.unmatched && d.unmatched.length) {
    out.push(
      `<div class="salary-issue"><b>Выплаты без мастера (${d.unmatched.length})</b> — укажите контрагента в настройках мастера (иначе после фиксации они не попадут в таблицу) или добавьте в «Не мастера»:<ul>${d.unmatched
        .map((x) => {
          const nm = salaryContractorName(x.contractor);
          const btn = nm ? ` <button type="button" class="salary-chip salary-notmaster" data-name="${escapeHtml(nm)}" title="Добавить «${escapeHtml(nm)}» в «Не мастера»">не мастер</button>` : "";
          return `<li>${escapeHtml(x.date || "")} — ${salaryMoney(x.amount)} · ${escapeHtml(x.contractor || "без контрагента")}${x.note ? ` · ${escapeHtml(x.note)}` : ""}${btn}</li>`;
        })
        .join("")}</ul></div>`,
    );
  }
  if (d.unknown && d.unknown.length) {
    out.push(
      `<div class="salary-issue"><b>Не узнал мастера в сообщениях Али</b> — добавьте вариант написания:<ul>${d.unknown
        .map((x) => `<li>${salaryDate(x.at)} — «${escapeHtml(x.line)}»</li>`)
        .join("")}</ul></div>`,
    );
  }
  if (d.unresolved && d.unresolved.length) {
    out.push(
      `<div class="salary-issue"><b>Ответы с суммами, у которых не понял период</b>:<ul>${d.unresolved
        .map((x) => `<li>${salaryDate(x.at)} — «${escapeHtml(x.text)}»</li>`)
        .join("")}</ul></div>`,
    );
  }
  if (d.warnings && d.warnings.length) {
    out.push(`<div class="salary-issue"><b>Предупреждения</b><ul>${d.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul></div>`);
  }
  return out.join("");
}

function renderSalary() {
  const st = salaryState || {};
  const main = $("#salary-main");
  const recs = st.recounts || [];
  const last = recs[recs.length - 1];
  const draft = st.draft;
  const running = (st.sync || {}).status === "running";
  $("#salary-recount-btn").disabled = running || !recs.length;
  $("#salary-commit-btn").disabled = running || !draft;
  $("#salary-send-btn").disabled = running || !last || last.kind !== "recount";
  let html = "";
  if (!recs.length) {
    html = `<p class="quality-empty">Сначала добавьте мастеров и задайте стартовую точку — итоги последней таблицы (ниже).</p>`;
  } else if (draft) {
    html += `<p class="salary-caption">Расчёт ${salaryDate(draft.at)} · от пересчёта ${salaryDate(draft.prev_at)} · выплаты с ${escapeHtml(draft.tx_from)} · сообщений ${draft.messages}. Не зафиксирован: «Зафиксировать» сделает его точкой отсчёта для следующего.</p>`;
    html += salaryTable(draft.rows, { withChecks: true });
    html += salaryStavka(draft.stavka);
    html += salaryIssues(draft);
    html += salaryReports(draft);
  } else {
    html += `<p class="salary-caption">Последний пересчёт: ${salaryDate(last.at)}${last.kind === "start" ? " (стартовая точка)" : ""}. Нажмите «Пересчитать».</p>`;
    html += salaryTable(last.rows, { onlyTotal: last.kind === "start" });
    html += salaryStavka(last.stavka);
    if (last.kind === "recount") html += salaryIssues(last);
  }
  if (recs.length) {
    html += `<details class="salary-box"><summary>История пересчётов (${recs.length})</summary><ul>${recs
      .map((r) => `<li>${salaryDate(r.at)} — ${r.kind === "start" ? "стартовая точка" : r.auto ? "автопересчёт" : "пересчёт"}${r.sent_at ? ` · в чат ${salaryDate(r.sent_at)}` : ""}</li>`)
      .join("")}</ul><button type="button" class="cj-import-btn is-muted" id="salary-undo-btn">Отменить последний</button></details>`;
  }
  main.innerHTML = html;
  main.querySelectorAll(".salary-row").forEach((tr) =>
    tr.addEventListener("click", () => {
      const det = main.querySelector(`.salary-detail[data-i="${tr.dataset.i}"]`);
      if (det) det.hidden = !det.hidden;
    }),
  );
  main.querySelectorAll(".salary-notmaster").forEach((b) => b.addEventListener("click", () => salaryAddNotMaster(b.dataset.name)));
  const setPeriod = (key, period) =>
    salaryAction(() => salaryApi("/api/salary/period", { method: "POST", body: { key, period: period || null } }));
  main.querySelectorAll(".salary-set-period").forEach((b) => b.addEventListener("click", () => setPeriod(b.dataset.key, b.dataset.period)));
  main.querySelectorAll(".salary-period").forEach((sel) => sel.addEventListener("change", () => setPeriod(sel.dataset.key, sel.value)));
  main.querySelector('a[href="#salary-reports"]')?.addEventListener("click", (e) => {
    e.preventDefault();
    const box = $("#salary-reports");
    if (box) {
      box.open = true;
      box.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
  $("#salary-undo-btn")?.addEventListener("click", async () => {
    if (!confirm("Удалить последний пересчёт? Следующий расчёт пойдёт от предыдущего.")) return;
    await salaryAction(() => salaryApi("/api/salary/recounts/last", { method: "DELETE" }));
  });
  renderSalarySettings();
}

function renderSalarySettings() {
  const st = salaryState || {};
  const cfg = st.config || {};
  const masters = cfg.masters || [];
  $("#salary-settings").innerHTML = `<div class="salary-form">
    <label>Группа Telegram (chat id) <input id="salary-chat-id" value="${escapeHtml(cfg.chat_id ?? "")}" /></label>
    <label>Статья зарплат в Gincore (id) <input id="salary-category" value="${escapeHtml(cfg.category_id ?? "")}" /></label>
    <label>Не мастера (контрагенты Gincore через запятую) <input id="salary-not-masters" value="${escapeHtml((cfg.not_masters || []).join(", "))}" placeholder="их выплаты не попадут в «Выплаты без мастера»" /></label>
    <button type="button" class="cj-import-btn is-muted" id="salary-settings-save">Сохранить</button></div>${(() => {
      const sug = salaryNotMasterSuggestions();
      return sug.length
        ? `<div class="salary-suggest">Добавить в «Не мастера»: ${sug.map((n) => `<button type="button" class="salary-chip" data-name="${escapeHtml(n)}">${escapeHtml(n)}</button>`).join("")}</div>`
        : "";
    })()}`;
  $("#salary-settings").querySelectorAll(".salary-suggest .salary-chip").forEach((b) =>
    b.addEventListener("click", () => {
      const inp = $("#salary-not-masters");
      const parts = inp.value.split(",").map((x) => x.trim()).filter(Boolean);
      if (!parts.some((x) => x.toLowerCase() === b.dataset.name.toLowerCase())) parts.push(b.dataset.name);
      inp.value = parts.join(", ");
      b.remove();
    }),
  );
  $("#salary-settings-save").addEventListener("click", () =>
    salaryAction(() =>
      salaryApi("/api/salary/settings", { method: "POST", body: { chat_id: $("#salary-chat-id").value, category_id: $("#salary-category").value, not_masters: $("#salary-not-masters").value } }),
    ),
  );
  const row = (m) => `<tr data-id="${escapeHtml(m.id || "")}">
    <td><input data-f="name" value="${escapeHtml(m.name || "")}" placeholder="Фамилия Имя" /></td>
    <td><input data-f="aliases" value="${escapeHtml((m.aliases || []).join(", "))}" placeholder="через запятую" /></td>
    <td><input data-f="contractor" value="${escapeHtml(m.contractor || "")}" placeholder="авто по фамилии" /></td>
    <td><select data-f="scheme"><option value="reports"${m.scheme !== "stavka" ? " selected" : ""}>по отчётам</option><option value="stavka"${m.scheme === "stavka" ? " selected" : ""}>ставка</option></select></td>
    <td><input data-f="rate" type="number" value="${m.rate || ""}" placeholder="в месяц" /></td>
    <td><input data-f="rate_from" type="month" value="${escapeHtml(m.rate_from || "")}" /></td>
    <td><input data-f="opening" type="number" value="${m.opening || ""}" placeholder="0" /></td>
    <td><input data-f="drive_folder" value="${escapeHtml(m.drive_folder || "")}" placeholder="авто по фамилии" /></td>
    <td><input data-f="active" type="checkbox"${m.active !== false ? " checked" : ""} /></td>
    <td class="salary-actions"><button type="button" class="cj-import-btn is-muted" data-act="save">Сохранить</button>${m.id ? `<button type="button" class="cj-import-btn is-skip" data-act="del">Удалить</button>` : ""}</td></tr>`;
  $("#salary-masters").innerHTML = `<table class="salary-table salary-masters"><thead><tr><th>Мастер</th><th>Варианты написания у Али</th><th>Контрагент Gincore</th><th>Схема</th><th>Ставка</th><th>Ставка с</th><th>Сальдо на старт ставки</th><th>Папка Drive</th><th>Активен</th><th></th></tr></thead><tbody>${masters
    .map(row)
    .join("")}${row({ active: true })}</tbody></table>
    <p class="salary-hint">Ставка: сальдо = «Сальдо на старт» + ставка × месяцев (с «Ставка с» по текущий) − выдано; плюс — недобрал, минус — перебрал. Суммы Али по мастерам на ставке в таблицу не идут.</p>`;
  $("#salary-masters").querySelectorAll("tr[data-id]").forEach((tr) => {
    tr.querySelector('[data-act="save"]')?.addEventListener("click", () => {
      const body = { id: tr.dataset.id || undefined };
      tr.querySelectorAll("[data-f]").forEach((el) => {
        const f = el.dataset.f;
        if (el.type === "checkbox") body[f] = el.checked;
        else if (el.type === "number") body[f] = el.value === "" ? 0 : Number(el.value);
        else body[f] = el.value;
      });
      salaryAction(() => salaryApi("/api/salary/masters", { method: "POST", body }));
    });
    tr.querySelector('[data-act="del"]')?.addEventListener("click", () => {
      if (!confirm("Удалить мастера из списка? (лучше снять «Активен», если он просто не работает)")) return;
      salaryAction(() => salaryApi(`/api/salary/masters/${encodeURIComponent(tr.dataset.id)}`, { method: "DELETE" }));
    });
  });
  // стартовая точка
  const recs = st.recounts || [];
  const first = recs[0];
  const startTotals = {};
  (first?.rows || []).forEach((r) => (startTotals[r.master_id] = r.total));
  $("#salary-start").innerHTML = `<p class="salary-hint">Итоги последней таблицы, которую вы отправили в группу. Всё, что Аля написала до этого времени, считается уже учтённым; выплаты считаются с указанной даты. Сохранение удаляет все пересчёты.</p>
    <div class="salary-form"><label>Время таблицы <input id="salary-start-at" type="datetime-local" value="" /></label>
    <label>Выплаты считать с <input id="salary-start-tx" type="date" value="${escapeHtml(first?.tx_from || "")}" /></label></div>
    <table class="salary-table"><thead><tr><th>Мастер</th><th>Итог в таблице</th></tr></thead><tbody>${masters
      .filter((m) => m.scheme !== "stavka")
      .map((m) => `<tr><td>${escapeHtml(m.name)}</td><td><input type="number" data-start="${escapeHtml(m.id)}" value="${startTotals[m.id] ?? ""}" /></td></tr>`)
      .join("")}</tbody></table>
    <button type="button" class="cj-import-btn is-muted" id="salary-start-save">Сохранить стартовую точку</button>`;
  $("#salary-start-save").addEventListener("click", () => {
    const at = $("#salary-start-at").value;
    const tx = $("#salary-start-tx").value;
    if (!at || !tx) return alert("Укажите время таблицы и дату начала выплат");
    if (recs.length && !confirm("Стартовая точка заменит все пересчёты. Продолжить?")) return;
    const totals = {};
    document.querySelectorAll("[data-start]").forEach((el) => {
      if (el.value !== "") totals[el.dataset.start] = Number(el.value);
    });
    salaryAction(() => salaryApi("/api/salary/baseline", { method: "POST", body: { at, tx_from: tx, totals } }));
  });
  const imp = st.import || {};
  $("#salary-import").innerHTML = `<p class="salary-hint">Бот видит группу только с момента подключения. Более ранние сообщения вставьте текстом (скопировав из Telegram, формат «[18.12.2026 18:53] Аля: …»). Сейчас: ${imp.messages ? `${imp.messages} сообщ., ${salaryDate(imp.from)} — ${salaryDate(imp.to)}` : "нет"}.</p>
    <textarea id="salary-import-text" rows="6" placeholder="[18.12.2026 18:53] Аля: ЗВІТ 09-15 …"></textarea>
    <button type="button" class="cj-import-btn is-muted" id="salary-import-btn">Загрузить историю</button>`;
  $("#salary-import-btn").addEventListener("click", () =>
    salaryAction(async () => {
      const r = await salaryApi("/api/salary/import", { method: "POST", body: { text: $("#salary-import-text").value } });
      const res = r.result || {};
      $("#salary-status").textContent = `Загружено сообщений: ${res.messages}, строк отчётов: ${res.entries}${res.unknown?.length ? `, не узнал: ${res.unknown.map((u) => u.name).join(", ")}` : ""}`;
      return r;
    }, { keepStatus: true }),
  );
}

async function salaryAction(fn, { keepStatus = false } = {}) {
  const statusEl = $("#salary-status");
  try {
    if (!keepStatus) statusEl.textContent = "…";
    await fn();
    if (!keepStatus) statusEl.textContent = "Сохранено";
  } catch (err) {
    statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
  await loadSalary({ quiet: true });
}

$("#salary-recount-btn")?.addEventListener("click", async () => {
  try {
    await salaryApi("/api/salary/recount", { method: "POST" });
  } catch (err) {
    $("#salary-status").textContent = `Ошибка: ${err.message || err}`;
  }
  await loadSalary({ quiet: true });
});
$("#salary-commit-btn")?.addEventListener("click", () => {
  if (!confirm("Зафиксировать расчёт? Он станет точкой отсчёта («Было») для следующего.")) return;
  salaryAction(() => salaryApi("/api/salary/commit", { method: "POST" }));
});
$("#salary-send-btn")?.addEventListener("click", () => {
  if (!confirm("Отправить таблицу последнего пересчёта в группу Telegram?")) return;
  salaryAction(() => salaryApi("/api/salary/send", { method: "POST" }));
});


// ---------- Финансы → Сведение касс (журналы из чатов касс; блок журнала — старый renderCashJournal) ----------
var cashAutoState = null;
var cashAutoPoll = null;
var cashAutoBoxes = [];

function stopCashAutoPoll() {
  if (cashAutoPoll) clearInterval(cashAutoPoll);
  cashAutoPoll = null;
}

async function loadCashAuto({ quiet = false } = {}) {
  const statusEl = $("#cashauto-status");
  try {
    const prevSync = (cashAutoState || {}).sync || {};
    cashAutoState = await salaryApi("/api/cash-auto/state");
    const sync = cashAutoState.sync || {};
    // журнал перерисовываем только при новом сборе — иначе пропадут правки строк в блоке журнала
    if (!quiet || prevSync.finished_at !== sync.finished_at || !$("#cashauto-main").dataset.ready) renderCashAuto();
    renderCashAutoSettings();
    if (sync.status === "running") {
      if (statusEl) statusEl.textContent = sync.message || "Собираю…";
      if (!cashAutoPoll) cashAutoPoll = setInterval(() => loadCashAuto({ quiet: true }), 2000);
    } else {
      stopCashAutoPoll();
      if (statusEl) statusEl.textContent = sync.status === "error" ? `Ошибка: ${sync.message || ""}` : "";
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
}

function cashAutoAnchorText(a) {
  if (!a) return "";
  const src = a.source === "bot" ? "отправлено из Jarvis" : `в чате${a.author ? `, ${escapeHtml(a.author)}` : ""}`;
  return `Касса ${salaryMoney(a.cash)} · Карта ${salaryMoney(a.card)} — ${escapeHtml(a.local || "")} (${src})`;
}

// поля «Касса / Карта» у «Отправить остатки» следуют за итогами блока журнала (меняются кнопками строк);
// блок журнала — старый renderCashJournal, его не меняем: читаем его итоги «Касса 884 → 6 384» со страницы
function cashAutoFollowTotals(journalEl, form) {
  const summary = journalEl.querySelector(".cash-journal-summary");
  if (!summary || !form) return;
  const inputs = { cash: form.querySelector('[data-f="cash"]'), card: form.querySelector('[data-f="card"]') };
  Object.values(inputs).forEach((inp) => inp.addEventListener("input", () => (inp.dataset.manual = "1")));
  const num = (el) => {
    const v = Number(String(el?.textContent || "").replace(/[\s\u00a0\u202f]/g, "").replace(",", ".").replace("−", "-"));
    return Number.isFinite(v) ? v : null;
  };
  const sync = () => {
    const pills = summary.querySelectorAll(".cj-pill");
    ["cash", "card"].forEach((f, i) => {
      const v = num(pills[i]?.querySelectorAll("strong")[1]);
      if (v !== null && !inputs[f].dataset.manual) inputs[f].value = v;
    });
  };
  new MutationObserver(sync).observe(summary, { childList: true, subtree: true, characterData: true });
  sync();
}

function renderCashAuto() {
  const main = $("#cashauto-main");
  main.dataset.ready = "1";
  const st = cashAutoState || {};
  const chats = Object.keys((st.config || {}).chats || {});
  const journals = st.journals || [];
  $("#cashauto-sync-btn").disabled = (st.sync || {}).status === "running";
  if (!chats.length) {
    main.innerHTML = `<p class="quality-empty">Чаты касс ещё не настроены: откройте «Чаты касс и кассы Gincore» ниже и нажмите «Найти чаты».</p>`;
    return;
  }
  if (!journals.length) {
    main.innerHTML = `<p class="quality-empty">Журналы ещё не собирались — нажмите «Собрать журналы».</p>`;
    return;
  }
  main.innerHTML = `<p class="salary-caption">Собрано ${salaryDate(st.synced_at)}.</p>`;
  journals.forEach((j) => {
    const box = document.createElement("div");
    box.className = "cashauto-chat";
    const c = j.counts || {};
    let html = `<h3>${escapeHtml(j.title)}</h3>`;
    if (j.anchor) {
      html += `<p class="salary-caption">Точка отсчёта: ${cashAutoAnchorText(j.anchor)} · сообщений после неё ${j.messages}</p>
        <div class="cashauto-pills">
          <span class="cashauto-pill${c.to_import ? " is-warn" : ""}">к внесению <b>${c.to_import}</b></span>
          <span class="cashauto-pill">уже в Gincore <b>${c.in_gincore}</b></span>
          <span class="cashauto-pill${c.unclear ? " is-warn" : ""}">непонятных <b>${c.unclear}</b></span>
          <span class="cashauto-pill${c.mismatch ? " is-bad" : ""}">сверка не сошлась <b>${c.mismatch}</b></span>
        </div>`;
    }
    if ((j.warnings || []).length) {
      html += `<div class="salary-issue"><b>Предупреждения</b><ul>${j.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul></div>`;
    }
    box.innerHTML = html;
    if (j.journal) {
      const journalEl = renderCashJournal(j.journal);
      box.appendChild(journalEl);
      const extra = document.createElement("div");
      let ex = "";
      if ((j.in_gincore || []).length) {
        ex += `<details class="salary-box"><summary>Уже в Gincore (${j.in_gincore.length})</summary><ul class="cashauto-list">${j.in_gincore
          .map(
            (x) => `<li class="${x.off ? "is-off" : ""}">${escapeHtml(x.raw || "")} — <span class="cashauto-tx">№${escapeHtml(x.tx_id)} ${escapeHtml(x.movement || "")}</span>
              <button type="button" class="salary-chip cashauto-unmark" data-chat="${escapeHtml(j.chat_id)}" data-key="${escapeHtml(x.key)}" data-on="${x.off ? "0" : "1"}">${x.off ? "считать внесённым" : "не внесено"}</button></li>`,
          )
          .join("")}</ul><p class="salary-caption">Совпадение по кассе, сумме и квитанции. Если совпало не то — «не внесено», строка снова будет к внесению (после «Собрать журналы»).</p></details>`;
      }
      if ((j.hints || []).length) {
        ex += `<div class="salary-issue"><b>По квитанции в Gincore уже есть другая оплата — проверьте</b><ul>${j.hints
          .map((h) => `<li>${escapeHtml(h.raw || "")}: ${escapeHtml(h.hint)}</li>`)
          .join("")}</ul></div>`;
      }
      if ((j.edited || []).length) {
        ex += `<div class="salary-issue"><b>Исправленные сообщения</b><ul>${j.edited
          .map((e) => `<li>${escapeHtml(e.at)} ${escapeHtml(e.author || "")}: «${escapeHtml(e.was || "")}» → «${escapeHtml(e.now || "")}»</li>`)
          .join("")}</ul></div>`;
      }
      if ((j.photos || []).length) {
        ex += `<p class="salary-caption">Фото/файлы без текста: ${j.photos.length} (${j.photos
          .map((p) => `${escapeHtml(p.at.slice(11))} ${escapeHtml(p.author || "")}`)
          .join(", ")}) — суммы в них не распознаются.</p>`;
      }
      ex += `<div class="salary-form cashauto-balances">
          <label>Касса <input type="number" step="0.01" data-f="cash" value="${Number(j.closing_cash) || 0}" /></label>
          <label>Карта <input type="number" step="0.01" data-f="card" value="${Number(j.closing_card) || 0}" /></label>
          <button type="button" class="cj-import-btn is-success cashauto-send" data-chat="${escapeHtml(j.chat_id)}">Отправить остатки в чат</button>
          <span class="salary-caption">Остатки по разбору; если меняли строки в журнале — поправьте. Бот напишет «Касса: … / Карта: …» в чат, это станет новой точкой отсчёта.</span>
        </div>`;
      extra.innerHTML = ex;
      box.appendChild(extra);
      cashAutoFollowTotals(journalEl, extra.querySelector(".cashauto-balances"));
    }
    main.appendChild(box);
  });
  main.querySelectorAll(".cashauto-unmark").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await salaryApi("/api/cash-auto/unmark", { method: "POST", body: { chat_id: b.dataset.chat, key: b.dataset.key, on: b.dataset.on === "1" } });
        b.textContent = b.dataset.on === "1" ? "отмечено: не внесено" : "отмечено: внесено";
        b.disabled = true;
      } catch (err) {
        alert(err.message || err);
      }
    }),
  );
  main.querySelectorAll(".cashauto-send").forEach((b) =>
    b.addEventListener("click", async () => {
      const wrap = b.closest(".cashauto-balances");
      const cash = Number(wrap.querySelector('[data-f="cash"]').value);
      const card = Number(wrap.querySelector('[data-f="card"]').value);
      if (!confirm(`Отправить в чат кассы «Касса: ${cash} / Карта: ${card}»? Это станет новой точкой отсчёта.`)) return;
      try {
        await salaryApi("/api/cash-auto/send-balances", { method: "POST", body: { chat_id: b.dataset.chat, cash, card } });
        b.textContent = "Отправлено";
        b.disabled = true;
      } catch (err) {
        alert(err.message || err);
      }
    }),
  );
}

function renderCashAutoSettings() {
  const st = cashAutoState || {};
  const chats = (st.config || {}).chats || {};
  const ids = Object.keys(chats);
  const opts = cashAutoBoxes.map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
  $("#cashauto-settings").innerHTML = `<datalist id="cashauto-boxes">${opts}</datalist>
    <p class="salary-caption">Чаты, где есть бот. Кассы — названия, как в проводках Gincore («Каретный new», «Сегедская, безнал»): по ним ищется «уже внесено».</p>
    ${
      ids.length
        ? `<table class="salary-table salary-masters"><thead><tr><th>Чат</th><th>Касса наличных</th><th>Касса карты</th><th>Включён</th><th></th></tr></thead><tbody>${ids
            .map((id) => {
              const c = chats[id];
              return `<tr data-id="${escapeHtml(id)}"><td>${escapeHtml(c.title || id)}</td>
                <td><input data-f="cash_box" list="cashauto-boxes" value="${escapeHtml(c.cash_box || "")}" /></td>
                <td><input data-f="card_box" list="cashauto-boxes" value="${escapeHtml(c.card_box || "")}" placeholder="если есть" /></td>
                <td><input data-f="enabled" type="checkbox"${c.enabled !== false ? " checked" : ""} /></td>
                <td><button type="button" class="cj-import-btn is-muted" data-act="save">Сохранить</button></td></tr>`;
            })
            .join("")}</tbody></table>`
        : ""
    }
    <button type="button" class="cj-import-btn is-muted" id="cashauto-discover-btn">Найти чаты</button>`;
  $("#cashauto-discover-btn").addEventListener("click", async () => {
    const statusEl = $("#cashauto-status");
    statusEl.textContent = "Ищу чаты и кассы…";
    try {
      const res = await salaryApi("/api/cash-auto/discover", { method: "POST" });
      cashAutoBoxes = (res.result || res).boxes || [];
      statusEl.textContent = `Чатов касс: ${((res.result || res).chats || []).length}, касс в Gincore: ${cashAutoBoxes.length}`;
    } catch (err) {
      statusEl.textContent = `Ошибка: ${err.message || err}`;
    }
    await loadCashAuto({ quiet: true });
  });
  $("#cashauto-settings").querySelectorAll('[data-act="save"]').forEach((b) =>
    b.addEventListener("click", async () => {
      const tr = b.closest("tr");
      const body = { chat_id: tr.dataset.id, enabled: tr.querySelector('[data-f="enabled"]').checked };
      ["cash_box", "card_box"].forEach((f) => (body[f] = tr.querySelector(`[data-f="${f}"]`).value));
      try {
        await salaryApi("/api/cash-auto/chats", { method: "POST", body });
        $("#cashauto-status").textContent = "Сохранено";
      } catch (err) {
        $("#cashauto-status").textContent = `Ошибка: ${err.message || err}`;
      }
    }),
  );
}

$("#cashauto-sync-btn")?.addEventListener("click", async () => {
  try {
    await salaryApi("/api/cash-auto/sync", { method: "POST" });
  } catch (err) {
    $("#cashauto-status").textContent = `Ошибка: ${err.message || err}`;
  }
  await loadCashAuto({ quiet: true });
});

// Стартовый экран — после всех объявлений, чтобы не обращаться к ним раньше времени.
showView("status");


// ── Финансы → «Карта роста»: загрузка из Gincore и настройки (план, константы, выплаты собственникам) ──
var growthState = null; // var: вкладка может открыться при старте, до этой строки
var growthPoll = null;
const GROWTH_MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

function stopGrowthPoll() {
  if (growthPoll) clearInterval(growthPoll);
  growthPoll = null;
}

async function loadGrowth({ quiet = false } = {}) {
  const statusEl = $("#growth-status");
  try {
    const prev = ((growthState || {}).sync || {}).finished_at;
    growthState = await salaryApi("/api/growth/state");
    const sync = growthState.sync || {};
    renderGrowthMain();
    if (!quiet || prev !== sync.finished_at || !$("#growth-settings").dataset.ready) renderGrowthSettings();
    if (sync.status === "running") {
      statusEl.textContent = sync.message || "Загружаю…";
      if (!growthPoll) growthPoll = setInterval(() => loadGrowth({ quiet: true }), 2000);
    } else {
      stopGrowthPoll();
      statusEl.textContent = sync.status === "error" ? `Ошибка: ${sync.message || ""}` : sync.message || "";
    }
  } catch (err) {
    statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
}

function growthPct(v) {
  return v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`;
}

function renderGrowthMain() {
  const st = growthState || {};
  const sm = st.summary || {};
  const months = st.months || [];
  const warn = (sm.warnings || []).map((w) => `<li>${escapeHtml(w)}</li>`).join("");
  const rows = months
    .slice()
    .reverse()
    .map(
      (m) => `<tr><td>${escapeHtml(m.month)}</td><td>${m.cash_rows}</td><td>${m.orders}${
        m.orders_total && m.orders_total !== m.orders ? ` из ${m.orders_total}` : ""
      }</td><td>${escapeHtml((m.fetched_at || "").slice(0, 16).replace("T", " "))}</td><td>${
        m.final ? "закрыт" : "будет обновляться"
      }</td><td>${m.source === "import" ? "перенесён" : "Gincore"}</td></tr>`,
    )
    .join("");
  $("#growth-main").innerHTML = `
    ${
      sm.finished_at
        ? `<p class="salary-caption">Последний расчёт: ${escapeHtml(String(sm.finished_at).slice(0, 16).replace("T", " "))} ·
           запросов к Gincore: ${sm.requests ?? 0}${sm.rate_limited ? ` · отказов CRM: ${sm.rate_limited}` : ""} ·
           прибыль с начала года: ${salaryMoney(sm.profit_ytd || 0)} · отказы ${growthPct(sm.refusal_rate)} ·
           пустые ${growthPct(sm.empty_rate)} · облако: ${sm.cloud && sm.cloud.ok ? "отправлено" : "не отправлено"}</p>`
        : `<p class="salary-caption">Расчёта ещё не было.</p>`
    }
    ${warn ? `<ul class="salary-caption">${warn}</ul>` : ""}
    ${
      rows
        ? `<table class="salary-table"><thead><tr><th>Месяц</th><th>Операций касс</th><th>Выданных заказов</th><th>Скачан</th><th>Состояние</th><th>Источник</th></tr></thead><tbody>${rows}</tbody></table>`
        : `<p class="quality-empty">Месяцы ещё не загружены.</p>`
    }`;
}

function renderGrowthSettings() {
  const st = growthState || {};
  const cfg = st.config || {};
  const f = st.fields || {};
  const box = $("#growth-settings");
  box.dataset.ready = "1";
  const val = (v) => (v === null || v === undefined ? "" : String(v));
  const consts = Object.entries(f.constants || {})
    .map(
      ([k, label]) =>
        `<tr><td>${escapeHtml(label)}</td><td><input data-c="${k}" value="${escapeHtml(val((cfg.constants || {})[k]))}" /></td></tr>`,
    )
    .join("");
  const head = `<tr><th></th>${GROWTH_MONTHS.map((m) => `<th>${m}</th>`).join("")}</tr>`;
  const grid = (attr, key, label, arr) =>
    `<tr><td>${escapeHtml(label)}</td>${GROWTH_MONTHS.map(
      (_, i) => `<td><input class="growth-cell" ${attr}="${key}" data-i="${i}" value="${escapeHtml(val((arr || [])[i]))}" /></td>`,
    ).join("")}</tr>`;
  const plan = cfg.plan || {};
  const planRows = Object.entries(f.plan || {}).map(([k, label]) => grid("data-p", k, label, plan[k])).join("");
  const profitRows = Object.entries(f.profit_rows || {})
    .map(([k, label]) => grid("data-pp", k, label, (plan.profit || {})[k]))
    .join("");
  const fp = { ...(f.full_power_default || {}), ...(cfg.full_power || {}) };
  const fpRows = Object.entries(f.levers || {})
    .map(
      ([k, label]) =>
        `<tr><td>${escapeHtml(label)}</td><td><input data-fp="${k}" value="${escapeHtml(val(fp[k]))}" /></td></tr>`,
    )
    .join("");
  box.innerHTML = `
    <p class="salary-caption">Всё хранится только в базе Jarvis на этом компьютере; на витрину уходят готовые итоги.</p>
    <label class="salary-caption">Год плана <input id="growth-year" value="${escapeHtml(val(cfg.year))}" /></label>
    <h3>План прибыли, тыс. грн (месяц × рычаг)</h3>
    <div class="growth-scroll"><table class="salary-table">${head}${profitRows}</table></div>
    <h3>Планы рычагов по месяцам</h3>
    <div class="growth-scroll"><table class="salary-table">${head}${planRows}</table></div>
    <h3>Константы</h3>
    <table class="salary-table">${consts}</table>
    <h3>Месяц выхода рычага на полную силу (1–12)</h3>
    <table class="salary-table">${fpRows}</table>
    <h3>«Что решаем вместе» (блок на витрине, по одному решению в строке)</h3>
    <textarea id="growth-decisions" rows="5">${escapeHtml((cfg.decisions || []).join("\n"))}</textarea>
    <h3>Кассы</h3>
    <p class="salary-caption">Получатели «Зарплат», которые считаются выплатами собственникам (часть фамилии, по одному в строке):</p>
    <textarea id="growth-owners" rows="3">${escapeHtml((cfg.owner_contractors || []).join("\n"))}</textarea>
    <p class="salary-caption">Кассы, которые не учитываются:</p>
    <textarea id="growth-excluded" rows="2">${escapeHtml((cfg.excluded_cashboxes || []).join("\n"))}</textarea>
    <p class="salary-caption">Все кассы Gincore (по ним узнаются переводы между кассами; заполняется само при первой загрузке):</p>
    <textarea id="growth-boxes" rows="3">${escapeHtml((cfg.cashboxes || []).join("\n"))}</textarea>
    <p class="salary-caption">Пороги цвета: зелёный от <input id="growth-green" value="${escapeHtml(val((cfg.thresholds || {}).green))}" size="4" />,
      жёлтый от <input id="growth-yellow" value="${escapeHtml(val((cfg.thresholds || {}).yellow))}" size="4" /> (доля плана)</p>
    <button type="button" class="cj-import-btn is-primary" id="growth-save-btn">Сохранить</button>`;
  $("#growth-save-btn").addEventListener("click", saveGrowthSettings);
}

async function saveGrowthSettings() {
  const box = $("#growth-settings");
  const body = { year: $("#growth-year").value, constants: {}, plan: { profit: {} }, full_power: {} };
  box.querySelectorAll("[data-c]").forEach((el) => (body.constants[el.dataset.c] = el.value));
  box.querySelectorAll("[data-p]").forEach((el) => {
    (body.plan[el.dataset.p] = body.plan[el.dataset.p] || [])[Number(el.dataset.i)] = el.value;
  });
  box.querySelectorAll("[data-pp]").forEach((el) => {
    (body.plan.profit[el.dataset.pp] = body.plan.profit[el.dataset.pp] || [])[Number(el.dataset.i)] = el.value;
  });
  box.querySelectorAll("[data-fp]").forEach((el) => (body.full_power[el.dataset.fp] = el.value));
  body.owner_contractors = $("#growth-owners").value;
  body.decisions = $("#growth-decisions").value;
  body.excluded_cashboxes = $("#growth-excluded").value;
  body.cashboxes = $("#growth-boxes").value;
  body.thresholds = { green: $("#growth-green").value, yellow: $("#growth-yellow").value };
  const statusEl = $("#growth-status");
  try {
    await salaryApi("/api/growth/config", { method: "POST", body });
    statusEl.textContent = "Настройки сохранены — пересчёт при следующем обновлении";
    await loadGrowth({ quiet: true });
  } catch (err) {
    statusEl.textContent = `Ошибка: ${err.message || err}`;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const btn = $("#growth-sync-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    $("#growth-status").textContent = "Запускаю…";
    try {
      await salaryApi("/api/growth/sync", { method: "POST" });
    } catch (err) {
      $("#growth-status").textContent = `Ошибка: ${err.message || err}`;
    }
    await loadGrowth({ quiet: true });
  });
});
