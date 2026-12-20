/**
 * Техотдел (технический консультант) — чистые функции: права, типы записей, проверка, ступени оплаты.
 * Без D1. Тесты: test/tech.test.mjs
 */

export const TECH_ACCESS = { work: "processes.tech", lead: "processes.tech_lead" };

/** Записи журнала: что вводит консультант. */
export const TECH_KINDS = {
  hung: "Зависший ремонт выведен",
  refusal: "Отказ превращён в ремонт",
  parts: "Экономия на запчастях",
  consult: "Консультация по платной диагностике",
  candidate: "Кандидат-мастер оценён",
  idea: "Идея недели",
  rework: "Доработка разобрана",
};
export const PARTS_TOPICS = { analog: "Аналог", donor: "Снято с нашей техники", cheaper: "Дешевле", faster: "Быстрее" };
export const CONSULT_TOPICS = { send: "Стоит ли отправлять", price: "Цена", answer: "Ответ клиенту", photo: "Диагноз по фото" };
export const IDEA_STATUSES = { new: "Новая", discuss: "Обсуждаем", accepted: "Приняли", rejected: "Отклонили" };

/** Ступени по умолчанию: процент начисляется на всю выработку месяца. */
export const DEFAULT_TIERS = [
  { from: 0, pct: 0.5 },
  { from: 550000, pct: 1 },
  { from: 600000, pct: 1.5 },
];

export class TechInputError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

export function techRights(access) {
  const list = Array.isArray(access) ? access : [];
  const lead = list.includes(TECH_ACCESS.lead);
  const work = lead || list.includes(TECH_ACCESS.work);
  return { work, lead, view: work };
}

const str = (v, max) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const text = (v, max = 1000) => String(v ?? "").trim().slice(0, max);

function money(v) {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(String(v).replace(",", ".").replace(/[\s\u00a0]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new TechInputError("bad_amount", "Сумма — число от 0 до 10 000 000");
  return Math.round(n * 100) / 100;
}

function isoDay(v) {
  const s = String(v ?? "").slice(0, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new TechInputError("bad_date", "Дата — в формате ГГГГ-ММ-ДД");
  return s;
}

/** Поля записи из формы; partial — только переданные (для правки). */
export function normalizeEntry(raw, { partial = false } = {}) {
  const b = raw && typeof raw === "object" ? raw : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const out = {};
  if (!partial || has("kind")) out.kind = String(b.kind || "");
  if (!partial || has("ticket")) out.ticket = String(b.ticket ?? "").replace(/\D/g, "").slice(0, 12) || null;
  if (!partial || has("device")) out.device = str(b.device, 160) || null;
  if (!partial || has("amount")) out.amount = money(b.amount);
  if (!partial || has("topic")) out.topic = str(b.topic, 40) || null;
  if (!partial || has("rating")) {
    const r = b.rating === null || b.rating === undefined || b.rating === "" ? null : Number(b.rating);
    if (r !== null && !(Number.isInteger(r) && r >= 1 && r <= 5)) throw new TechInputError("bad_rating", "Оценка — от 1 до 5");
    out.rating = r;
  }
  if (!partial || has("candidate_id")) {
    const c = b.candidate_id === null || b.candidate_id === undefined || b.candidate_id === "" ? null : Number(b.candidate_id);
    out.candidate_id = Number.isInteger(c) && c > 0 ? c : null;
  }
  if (!partial || has("candidate_name")) out.candidate_name = str(b.candidate_name, 120) || null;
  if (!partial || has("title")) out.title = str(b.title, 200) || null;
  if (!partial || has("idea_status")) out.idea_status = IDEA_STATUSES[b.idea_status] ? b.idea_status : partial ? undefined : null;
  if (out.idea_status === undefined) delete out.idea_status;
  if (!partial || has("comment")) out.comment = text(b.comment) || null;
  if (!partial || has("entry_date")) out.entry_date = isoDay(b.entry_date);
  return out;
}

/** Проверка записи в итоговом виде (после слияния с текущей). */
export function validateEntry(e) {
  if (!TECH_KINDS[e.kind]) throw new TechInputError("bad_kind", "Выберите тип записи");
  const needTicket = ["hung", "refusal", "rework"];
  if (needTicket.includes(e.kind) && !/^\d{4,}$/.test(String(e.ticket || ""))) {
    throw new TechInputError("ticket_required", "Укажите № квитанции");
  }
  if (e.kind === "parts" && !(Number(e.amount) > 0)) throw new TechInputError("amount_required", "Укажите сумму экономии");
  if (e.kind === "parts" && e.topic && !PARTS_TOPICS[e.topic]) throw new TechInputError("bad_topic", "Неизвестный вид экономии");
  if (e.kind === "consult" && e.topic && !CONSULT_TOPICS[e.topic]) throw new TechInputError("bad_topic", "Неизвестная тема консультации");
  if (e.kind === "candidate") {
    if (!e.candidate_id && !e.candidate_name) throw new TechInputError("candidate_required", "Выберите кандидата");
    if (!e.rating) throw new TechInputError("rating_required", "Поставьте оценку от 1 до 5");
  }
  if (e.kind === "idea") {
    if (!e.title || e.title.length < 3) throw new TechInputError("title_required", "Коротко опишите идею");
    if (!e.idea_status) e.idea_status = "new";
  }
  return e;
}

/** Ступени: [{from, pct}] по возрастанию порога, первая — от 0. */
export function normalizeTiers(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = list
    .map((t) => ({ from: Number(t?.from), pct: Number(t?.pct) }))
    .filter((t) => Number.isFinite(t.from) && t.from >= 0 && Number.isFinite(t.pct) && t.pct >= 0 && t.pct <= 100)
    .map((t) => ({ from: Math.round(t.from), pct: Math.round(t.pct * 1000) / 1000 }))
    .sort((a, b) => a.from - b.from);
  const uniq = out.filter((t, i) => i === 0 || t.from !== out[i - 1].from);
  if (!uniq.length || uniq[0].from !== 0) throw new TechInputError("bad_tiers", "Нужна ступень с порогом 0 (базовый процент)");
  if (uniq.length > 10) throw new TechInputError("bad_tiers", "Не больше 10 ступеней");
  return uniq;
}

export function normalizeMonth(v) {
  const s = String(v ?? "").slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new TechInputError("bad_month", "Месяц — в формате ГГГГ-ММ");
  return s;
}

/** Ступени, действовавшие в месяце: последняя версия с effective_from ≤ месяц. */
export function tiersFor(month, versions) {
  const v = (versions || [])
    .filter((x) => String(x.effective_from) <= month)
    .sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from)) || Number(a.id || 0) - Number(b.id || 0))
    .at(-1);
  return v ? v.tiers : DEFAULT_TIERS;
}

/** Оплата за месяц: процент ступени × вся выработка; сколько не хватает до следующей. */
export function payFor(total, tiers) {
  const t = Number(total) || 0;
  const list = tiers?.length ? tiers : DEFAULT_TIERS;
  let idx = 0;
  list.forEach((x, i) => {
    if (t >= x.from) idx = i;
  });
  const cur = list[idx];
  const next = list[idx + 1] || null;
  return {
    pct: cur.pct,
    tier: idx + 1,
    tiers_total: list.length,
    pay: Math.round(t * cur.pct) / 100,
    next_from: next ? next.from : null,
    next_pct: next ? next.pct : null,
    to_next: next ? Math.max(0, next.from - t) : null,
  };
}
