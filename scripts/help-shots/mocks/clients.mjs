// Демо-данные облака для «Постоянные клиенты» (GET /clients/state). Всё выдумано: компании, люди,
// телефоны (+38 000 000 …), квитанции. Даты — относительно сегодняшнего дня (Europe/Kyiv).
import { MANAGERS } from "./_demo.mjs";
const pad = (n) => String(n).padStart(2, "0");
const kyivNow = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
const day = (offset) => {
  const d = kyivNow();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const at = (offset, hh = 11, mm = 0) => `${day(offset)}T${pad(hh - 2)}:${pad(mm)}:00.000Z`;
const phone = (n) => `0000000${String(n).padStart(3, "0")}`;

function build() {
  const C = [];
  const add = (id, o) =>
    C.push({
      id,
      kind: "company",
      source: "crm",
      stage: "active",
      stage_at: at(-60),
      lost_reason: null,
      phones: [phone(id)],
      contacts: [],
      legal: {},
      conditions: {},
      area: "",
      devices: "",
      notes: "",
      next_step: null,
      next_step_at: null,
      last_touch_at: at(-5),
      created_by: "admin",
      created_at: at(-120),
      updated_at: at(-2),
      ...o,
    });
  add(1, {
    name: "ТОВ «Альфа-Офис»",
    area: "Центр",
    devices: "принтеры, МФУ, ноутбуки",
    contacts: [{ name: "Демченко Олег", role: "офис-менеджер", phone: phone(901) }],
    conditions: { discount_work: { value: "10" }, pay_delay: { value: "14" }, repair_days: { value: "5" }, debt_limit: { value: "15000" } },
    next_step: "Обсудить продление договора",
    next_step_at: day(3),
    last_touch_at: at(-4),
  });
  add(2, {
    name: "Сеть кофеен «Зерно»",
    devices: "кофемашины, кассовые терминалы",
    contacts: [{ name: "Коваль Ирина", role: "закупки", phone: phone(902) }],
    conditions: { priority: { value: "1" }, courier: { value: "по вторникам и пятницам" }, repair_days: { value: "3" } },
    next_step: "Забрать кофемашину курьером",
    next_step_at: day(-2),
    last_touch_at: at(-12),
  });
  add(3, {
    name: "ФОП Мельник А. В.",
    kind: "fop",
    devices: "ноутбуки",
    conditions: { discount_parts: { value: "5" } },
    next_step: "Позвонить: давно не заказывал",
    next_step_at: day(0),
    last_touch_at: at(-41),
  });
  add(4, {
    name: "Магазин «Техно-Лайн»",
    kind: "shop",
    devices: "телевизоры, приставки",
    conditions: { pay_delay: { value: "7" }, debt_limit: { value: "8000" } },
    next_step: "Сверка по долгу",
    next_step_at: day(1),
    last_touch_at: at(-9),
  });
  add(5, {
    name: "Агентство «Ривьера»",
    devices: "МФУ, проекторы",
    next_step: "Отправить акт за месяц",
    next_step_at: day(5),
    last_touch_at: at(-3),
  });
  add(6, { name: "Школа программирования «Код»", stage: "trial", stage_at: at(-6), devices: "ноутбуки (12 шт.)", next_step: "Узнать итог пробного ремонта", next_step_at: day(2), last_touch_at: at(-6) });
  add(7, { name: "Клиника «Добробут-Юг»", stage: "offer", stage_at: at(-14), source: "referral", devices: "медицинские мониторы, принтеры", next_step: "Отправить коммерческое предложение", next_step_at: day(-1) });
  add(8, { name: "Бондаренко Сергей", kind: "person", stage: "contacted", stage_at: at(-3), devices: "игровые ноутбуки", next_step: "Перезвонить после праздников", next_step_at: day(4) });
  add(9, { name: "Коворкинг «Улей»", stage: "found", stage_at: at(-2), source: "cold", devices: "принтеры", next_step: "Первый звонок", next_step_at: day(0) });
  add(10, { name: "ТОВ «Морской терминал»", stage: "found", stage_at: at(-1), source: "inbound", devices: "ИБП, ноутбуки", next_step: null, next_step_at: null });
  add(11, { name: "Салон «Мебель-Град»", stage: "paused", stage_at: at(-30), kind: "shop", next_step: "Вернуться в марте", next_step_at: day(70) });
  add(12, { name: "Ткачук Павел", kind: "person", stage: "lost", stage_at: at(-45), lost_reason: "ремонтирует сам" });

  const contracts = [
    { id: 1, client_id: 1, number: "12/24", kind: "legal", status: "active", signed_at: day(-340), valid_from: day(-340), valid_to: day(20), price: 60000 },
    { id: 2, client_id: 2, number: "15/24", kind: "legal", status: "active", signed_at: day(-200), valid_from: day(-200), valid_to: day(165), price: 90000 },
    { id: 3, client_id: 4, number: "09/24", kind: "legal", status: "active", signed_at: day(-380), valid_from: day(-380), valid_to: day(-15), price: 40000 },
    { id: 4, client_id: 5, number: "21/25", kind: "legal", status: "active", signed_at: day(-90), valid_from: day(-90), valid_to: day(275), price: 30000 },
    { id: 5, client_id: 6, number: "—", kind: "legal", status: "draft", valid_from: day(1), valid_to: day(365), price: 25000 },
    { id: 6, client_id: 3, number: "22/25", kind: "person", status: "signing", valid_from: day(0), valid_to: day(364), price: 12000 },
  ].map((c) => ({ file_url: null, body: "", notes: "", created_by: "admin", created_at: at(-100), updated_at: at(-10), ...c }));

  const order = (ticket, device, status, days, extra = {}) => ({ ticket, device, status, days, diag: false, ready: false, ...extra });
  const crmClients = {
    1: { orders_90: 14, gross_90: 48600, gross_prev_90: 41200, trend: 0.18, last_order_at: day(-2), days_since_last: 2, avg_interval: 6, asleep: false, debt: 6400, phones_matched: [phone(1)],
      in_work: [order("D-2041", "МФУ Canon i-SENSYS", "В процессе ремонта", 3), order("D-2047", "ноутбук Lenovo ThinkPad", "Ожидает запчасть", 7)],
      debt_orders: [{ ticket: "D-1988", cost: 4200, paid: 0, due: 4200, days: 9 }, { ticket: "D-2003", cost: 2200, paid: 0, due: 2200, days: 4 }] },
    2: { orders_90: 9, gross_90: 37400, gross_prev_90: 39800, trend: -0.06, last_order_at: day(-5), days_since_last: 5, avg_interval: 10, asleep: false, debt: 0, phones_matched: [phone(2)],
      in_work: [order("D-2033", "кофемашина DeLonghi", "В процессе ремонта", 6), order("D-2050", "кофемашина Saeco", "На диагностике", 2, { diag: true })], debt_orders: [] },
    3: { orders_90: 1, gross_90: 1800, gross_prev_90: 9600, trend: -0.81, last_order_at: day(-58), days_since_last: 58, avg_interval: 19, asleep: true, debt: 0, phones_matched: [phone(3)], in_work: [], debt_orders: [] },
    4: { orders_90: 6, gross_90: 15200, gross_prev_90: 22400, trend: -0.32, last_order_at: day(-11), days_since_last: 11, avg_interval: 14, asleep: false, debt: 9300, phones_matched: [phone(4)],
      in_work: [order("D-2012", "телевизор Samsung 55\"", "Ожидает запчасть", 12)],
      debt_orders: [{ ticket: "D-1931", cost: 5100, paid: 0, due: 5100, days: 18 }, { ticket: "D-1975", cost: 4200, paid: 0, due: 4200, days: 10 }] },
    5: { orders_90: 4, gross_90: 9800, gross_prev_90: 7600, trend: 0.29, last_order_at: day(-8), days_since_last: 8, avg_interval: 21, asleep: false, debt: 0, phones_matched: [phone(5)], in_work: [], debt_orders: [] },
    6: { orders_90: 2, gross_90: 3900, gross_prev_90: 0, trend: null, last_order_at: day(-6), days_since_last: 6, avg_interval: null, asleep: false, debt: 0, phones_matched: [phone(6)],
      in_work: [order("D-2049", "ноутбук ASUS VivoBook", "В процессе ремонта", 4)], debt_orders: [] },
  };

  const ticket = (n, d, device, status) => ({ ticket: `D-${n}`, date: day(d), device, status });
  const candidates = [
    { phone: phone(201), name: "ТОВ «Гарант-Буд»", orders: 7, gross: 26400, last_at: day(-4), score: 92, b2b: true, reasons: ["7 заказов за 6 мес.", "вал от 20 000 грн"], devices: ["МФУ", "ноутбук", "ИБП"],
      tickets: [ticket(2044, -4, "МФУ HP LaserJet", "Выдан"), ticket(1990, -21, "ноутбук Dell", "Выдан"), ticket(1902, -47, "ИБП APC", "Выдан")] },
    { phone: phone(202), name: "Олейник Наталья", orders: 4, gross: 8700, last_at: day(-9), score: 71, b2b: false, reasons: ["3 заказа за 60 дн."], devices: ["кофемашина", "пылесос"],
      tickets: [ticket(2021, -9, "кофемашина Philips", "Выдан"), ticket(1967, -33, "робот-пылесос Xiaomi", "Выдан")] },
    { phone: phone(203), name: "Аптека «Здоровье»", orders: 5, gross: 12100, last_at: day(-15), score: 66, b2b: true, reasons: ["5 заказов за 6 мес."], devices: ["принтер чеков", "МФУ"],
      tickets: [ticket(2001, -15, "принтер чеков Epson", "Выдан")] },
    { phone: phone(204), name: "Литвин Роман", orders: 4, gross: 5300, last_at: day(-27), score: 52, b2b: false, reasons: ["4 заказа за 6 мес."], devices: ["телефон", "планшет"],
      tickets: [ticket(1981, -27, "планшет Samsung Tab", "Выдан")] },
  ];

  const log = [
    { action: "touch", client_id: 1, channel: "call", text: "Звонок: обсудили продление, ждут КП" , off: 0, h: 10 },
    { action: "candidate_taken", client_id: 10, text: "Взят из базы CRM", off: -1, h: 15 },
    { action: "client_created", client_id: 9, text: "Коворкинг «Улей» · Найден", off: -2, h: 12 },
    { action: "touch", client_id: 5, channel: "email", text: "Отправлен акт за месяц", off: -3, h: 16 },
    { action: "stage_changed", client_id: 8, text: "Найден → Связались", off: -3, h: 11 },
    { action: "touch", client_id: 4, channel: "meeting", text: "Встреча: договорились о графике оплаты", off: -4, h: 14 },
    { action: "candidate_dismissed", client_id: null, text: "Кандидат: родственник сотрудника", off: -4, h: 10 },
    { action: "stage_changed", client_id: 6, text: "Предложение → Пробный заказ", off: -6, h: 13 },
    { action: "contract_created", client_id: 6, text: "№— · Черновик", off: -6, h: 13 },
    { action: "touch", client_id: 2, channel: "message", text: "Согласовали курьера на вторник", off: -8, h: 9 },
    { action: "stage_changed", client_id: 5, text: "Пробный заказ → Постоянный", off: -9, h: 17 },
    { action: "contract_updated", client_id: 5, text: "№21/25: Черновик → Действует", off: -9, h: 17 },
    { action: "stage_changed", client_id: 7, text: "Связались → Предложение", off: -14, h: 12 },
    { action: "client_created", client_id: 7, text: "Клиника «Добробут-Юг» · Найден", off: -20, h: 12 },
    { action: "touch", client_id: 3, channel: "call", text: "Не дозвонились", off: -41, h: 11 },
  ].map((l, i) => ({ id: 100 - i, at: at(l.off, l.h), login: i % 3 ? "manager1" : "manager2", contract_id: null, channel: l.channel || null, action: l.action, client_id: l.client_id, text: l.text }));

  return {
    ok: true,
    rights: { work: true, lead: true },
    login: "admin",
    clients: C,
    contracts,
    log,
    people: Object.fromEntries(MANAGERS.filter((m) => m.login).map((m) => [m.login, { name: m.name, color: m.color, sort: m.sort }])),
    decisions: [],
    conditions: CONDITIONS,
    settings: {
      requisites: { name: "ФОП Демо С. С.", full_name: "ФОП Демо Сервис", signer: "", basis: "", code: "", address: "", iban: "", bank: "", mfo: "", bank_code: "", phone: "", email: "", city: "Одеса" },
      thresholds: { months: 6, orders: 4, recent_days: 60, recent_orders: 3, gross: 20000 },
      excluded_phones: [],
      touch_every_days: 30,
    },
    plan: { candidates: 10, new_clients: 3, touches: 15, contracts: 1, updated_at: at(-30), updated_by: "admin" },
    templates: {
      legal: { body: "# Договір № {{номер_договору}}\n\nм. {{місто}} · {{дата_договору}}\n\n(демо-шаблон)", version: 1, is_default: true },
      person: { body: "# Договір № {{номер_договору}}\n\n(демо-шаблон)", version: 1, is_default: true },
    },
    defaults: { templates: {}, subject: "50310000-1 — Технічне обслуговування і ремонт офісної техніки" },
    crm: { generated_at: at(0, 7, 40), received_at: at(0, 7, 41), clients: crmClients, candidates, totals: { gross_90: 612000 } },
    now: new Date().toISOString(),
  };
}

const CONDITIONS = [
  { id: "discount_work", group: "Цена", name: "Скидка на работы", unit: "pct", auto: null, clause: "Знижка на вартість робіт — {value}%." },
  { id: "discount_parts", group: "Цена", name: "Скидка на запчасти", unit: "pct", auto: null, clause: "Знижка на запчастини та матеріали — {value}%." },
  { id: "pay_delay", group: "Оплата", name: "Отсрочка оплаты", unit: "days", auto: "pay_delay", clause: "Оплата протягом {value} календарних днів." },
  { id: "debt_limit", group: "Оплата", name: "Лимит долга", unit: "uah", auto: "debt_limit", clause: "Максимальна сума неоплачених робіт — {value} грн." },
  { id: "diag_days", group: "Сроки", name: "Срок диагностики", unit: "days", auto: "diag_days", clause: "Строк діагностики — не більше {value} робочих днів." },
  { id: "repair_days", group: "Сроки", name: "Срок ремонта", unit: "days", auto: "repair_days", clause: "Строк ремонту — не більше {value} робочих днів." },
  { id: "priority", group: "Сроки", name: "Приоритет в очереди", unit: "bool", auto: null, clause: "Пріоритетний ремонт." },
  { id: "courier", group: "Сервис", name: "Курьер: забрать и вернуть", unit: "text", auto: null, clause: "Кур'єр: {value}." },
  { id: "warranty", group: "Сервис", name: "Расширенная гарантия", unit: "months", auto: null, clause: "Гарантія — {value} міс." },
];

export default {
  "GET /clients/state": () => build(),
};
