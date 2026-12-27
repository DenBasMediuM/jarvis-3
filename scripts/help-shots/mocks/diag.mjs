// Демо-данные «Платной диагностики» для скриншотов справки: выдуманные квитанции, мастера и цены.
// Вопросы консультанту (GET /tech/questions) отдаёт mocks/tech.mjs.
import { MANAGERS } from "./_demo.mjs";
const kyiv = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
const at = (daysAgo, h = 11, m = 20) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

const PRICES = {
  power_station: 1000, inverter_ups: 1000, laptop: 800, pc: 800, tv_monitor: 1000, console: 1500, printer: 750,
  coffee: 750, robot_vac: 750, audio: 750, tools: 600, appliances: 750, phone_tablet: 500, other: 500,
};

export function diagState() {
  const now = kyiv();
  const dow = (now.getDay() + 6) % 7; // 0 — понедельник
  const weekAgo = Math.min(dow, 2); // день внутри этой недели, но не раньше понедельника
  let id = 40;
  const C = (daysAgo, status, f) => {
    const t = at(daysAgo, 10 + (id % 6), (id * 7) % 60);
    return { id: id++, status, source: "buffer", prepay: 0, decline_reason: null, comment: null, consult_note: null, created_by: "manager1", created_at: at(daysAgo + 1, 15), updated_at: t, status_at: t, ...f };
  };
  const cases = [
    C(0, "agreed", { ticket: "205218", device: "зарядная станция EcoFlow Delta 2", category: "power_station", master: "Ткачук Сергей", consult_note: "плата BMS, без диагностики не понять", price: 1000, prepay: 1 }),
    C(0, "offered", { ticket: "205231", device: "ноутбук ASUS ROG Strix", category: "laptop", master: "Демченко Олег", consult_note: "не стартует, возможно мост", price: 800 }),
    C(0, "consult", { ticket: "205240", device: "телевизор Samsung 55\"", category: "tv_monitor", master: "Коваль Ирина", source: "undiagnosed" }),
    C(weekAgo, "agreed", { ticket: "205150", device: "инвертор Deye 5 кВт", category: "inverter_ups", master: "Ткачук Сергей", price: 1000 }),
    C(weekAgo + 1, "declined", { ticket: "205101", device: "кофемашина DeLonghi Dinamica", category: "coffee", master: "Мельник Павел", price: 750, decline_reason: "дорого, заберёт" }),
    C(3, "not_needed", { ticket: "205060", device: "принтер HP LaserJet", category: "printer", master: "Коваль Ирина", consult_note: "мастер: видно сразу, замена ролика" }),
    C(4, "agreed", { ticket: "204980", device: "приставка PlayStation 5", category: "console", master: "Руденко Артём", price: 1500, prepay: 1 }),
    C(6, "agreed", { ticket: "204870", device: "ноутбук Lenovo Legion 5", category: "laptop", master: "Демченко Олег", price: 800 }),
    C(8, "declined", { ticket: "204811", device: "монитор Dell 27\"", category: "tv_monitor", master: "Коваль Ирина", price: 1000, decline_reason: "купит новый" }),
    C(11, "agreed", { ticket: "204702", device: "робот-пылесос Roborock S7", category: "robot_vac", master: "Мельник Павел", price: 750 }),
  ];
  const STATUS = { offered: "Предложено клиенту", agreed: "Согласовано", declined: "Клиент отказался", not_needed: "Платная не нужна" };
  const ACT = { agreed: "status_agreed", offered: "status_offered", declined: "status_declined", not_needed: "status_not_needed", consult: null };
  const log = [];
  let lid = 500;
  for (const c of cases) {
    log.push({ id: lid++, at: c.created_at, login: c.created_by, action: "case_created", case_id: c.id, ticket: c.ticket, text: `№${c.ticket} · ${c.device}` });
    if (c.status === "agreed" || c.status === "declined") {
      log.push({ id: lid++, at: new Date(Date.parse(c.status_at) - 3600_000).toISOString(), login: c.created_by, action: "status_offered", case_id: c.id, ticket: c.ticket, text: `№${c.ticket}: Консультация с мастером → Предложено клиенту` });
    }
    const TAIL = { agreed: ` · ${c.price} грн${c.prepay ? " (предоплата)" : ""}`, declined: `: ${c.decline_reason}`, not_needed: `: ${c.consult_note || ""}`, offered: "" };
    const FROM = c.status === "agreed" || c.status === "declined" ? "Предложено клиенту" : "Консультация с мастером";
    if (ACT[c.status]) log.push({ id: lid++, at: c.status_at, login: c.created_by, action: ACT[c.status], case_id: c.id, ticket: c.ticket, text: `№${c.ticket}: ${FROM} → ${STATUS[c.status]}${TAIL[c.status]}` });
  }
  log.sort((a, b) => b.at.localeCompare(a.at));

  const candidates = [
    { ticket: "205262", device: "зарядная станция Bluetti AC180", status: "Принят в ремонт", source: "buffer", engineer: null, complexity: 3, category: "power_station", reasons: ["зарядные станции: 41% без ремонта", "в буфере 2 дн."] },
    { ticket: "205255", device: "ноутбук MSI Katana", status: "Принят в ремонт", source: "buffer", engineer: null, complexity: 3, category: "laptop", reasons: ["ноутбуки: долгая диагностика", "в буфере 1 дн."] },
    { ticket: "205247", device: "инвертор Must 3 кВт", status: "Принят в ремонт", source: "undiagnosed", engineer: "Ткачук Сергей", complexity: 3, category: "inverter_ups", reasons: ["у мастера 4 дн. без диагностики"] },
    { ticket: "205233", device: "телевизор LG OLED 55\"", status: "Принят в ремонт", source: "undiagnosed", engineer: "Коваль Ирина", complexity: 2, category: "tv_monitor", reasons: ["телевизоры: 35% без ремонта"] },
    { ticket: "205228", device: "приставка Xbox Series X", status: "Принят в ремонт", source: "buffer", engineer: null, complexity: 2, category: "console", reasons: ["в буфере 3 дн."] },
    { ticket: "205219", device: "кофемашина Philips 3200", status: "Принят в ремонт", source: "buffer", engineer: null, complexity: 2, category: "coffee", reasons: ["кофемашины: 28% без ремонта"] },
  ];
  const tickets = {
    205218: { status: "Принят в ремонт", closed: false },
    205231: { status: "На согласовании", closed: false },
    205150: { status: "В процессе ремонта", closed: false },
    205101: { status: "Выдан без ремонта", closed: true, paid: 750 },
    204980: { status: "Выдан", closed: true, paid: 4200 },
    204870: { status: "Выдан", closed: true, paid: 3600 },
    204811: { status: "Выдан без ремонта", closed: true, paid: 0 },
    204702: { status: "Выдан", closed: true, paid: 2100 },
  };
  const categories = {
    power_station: { label: "Зарядные станции", closed: 64, refusal_share: 0.41, avg_check: 3900 },
    tv_monitor: { label: "Телевизоры, мониторы, проекторы", closed: 118, refusal_share: 0.35, avg_check: 2700 },
    coffee: { label: "Кофемашины", closed: 92, refusal_share: 0.28, avg_check: 2300 },
    laptop: { label: "Ноутбуки", closed: 240, refusal_share: 0.24, avg_check: 3100 },
    inverter_ups: { label: "Инверторы, ИБП, стабилизаторы", closed: 57, refusal_share: 0.22, avg_check: 4400 },
    printer: { label: "Принтеры, МФУ, 3D-принтеры", closed: 81, refusal_share: 0.19, avg_check: 1500 },
    phone_tablet: { label: "Телефоны, планшеты", closed: 46, refusal_share: 0.12, avg_check: 1200 },
  };
  return {
    ok: true,
    rights: { work: true, lead: true, view: true },
    login: "admin",
    cases,
    log,
    people: Object.fromEntries(MANAGERS.filter((m) => m.login).map((m) => [m.login, { name: m.name, color: m.color, sort: m.sort }])),
    plan: { daily_agreed: 1, daily_offered: 2, updated_at: at(20), updated_by: "admin" },
    prices: PRICES,
    crm: {
      generated_at: at(0, 7, 35),
      pool: { buffer: 18, undiagnosed: 11 },
      candidates,
      tickets,
      categories,
      engineers: ["Демченко Олег", "Коваль Ирина", "Мельник Павел", "Ткачук Сергей", "Руденко Артём"],
      received_at: at(0, 7, 36),
    },
    now: new Date().toISOString(),
  };
}

export default {
  "GET /diag/state": () => diagState(),
};
