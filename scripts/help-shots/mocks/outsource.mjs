// Демо-данные облака для «Аутсорс мастера» (GET /outsource/state). Кандидаты 1–4 совпадают по id
// с docs/outsource/data.json (CRM-снимок: устройства, возвраты, деньги), остальные — только в облаке.
// Имена, контакты и квитанции выдуманы; даты — относительно сегодняшнего дня (Europe/Kyiv).
import { MANAGERS } from "./_demo.mjs";
const pad = (n) => String(n).padStart(2, "0");
const kyivNow = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
const day = (offset) => {
  const d = kyivNow();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const at = (offset, hh = 11, mm = 0) => `${day(offset)}T${pad(hh - 2)}:${pad(mm)}:00.000Z`;

function build() {
  const cand = (id, o) => ({
    id,
    kind: "master_home",
    contact: "+38 000 000 00 00",
    source_url: null,
    area: "",
    devices: "",
    terms: "",
    stage: "found",
    stage_at: at(-3),
    lost_reason: null,
    crm_engineer: null,
    cash_contractor: null,
    notes: "",
    created_by: "admin",
    created_at: at(-60),
    updated_at: at(-2),
    ...o,
  });
  const candidates = [
    cand(1, { name: "Мастерская «Плата-Сервис»", kind: "master_sc", area: "Таирова", devices: "ноутбуки, платы, видеокарты", terms: "50/50 от работ", stage: "regular", stage_at: at(-80), crm_engineer: "Демченко Олег", cash_contractor: "Демченко Олег" }),
    cand(2, { name: "Коваль Игорь", area: "Черёмушки", devices: "телевизоры, мониторы", terms: "фикс. по прайсу", stage: "trial", stage_at: at(-9), crm_engineer: "Коваль Игорь" }),
    cand(3, { name: "Мельник Андрей", area: "Поселок Котовского", devices: "кофемашины, мелкая техника", terms: "40% от работ", stage: "regular", stage_at: at(-50), crm_engineer: "Мельник Андрей", cash_contractor: "Мельник" }),
    cand(4, { name: "СЦ «Электрон-Плюс»", kind: "service", area: "Центр", devices: "стиральные машины, бойлеры", terms: "по договорённости", stage: "trial", stage_at: at(-4) }),
    cand(5, { name: "Шевчук Виктор", area: "Молдаванка", devices: "игровые приставки, геймпады", terms: "обсуждаем", stage: "contacted", stage_at: at(-8), source_url: "https://example.com/ad/123" }),
    cand(6, { name: "Мастер по ИБП «Вольт»", kind: "master_sc", devices: "ИБП, инверторы, зарядные станции", stage: "found", stage_at: at(-1), source_url: "https://example.com/ad/456" }),
    cand(7, { name: "Гончар Богдан", devices: "ноутбуки", stage: "found", stage_at: at(-2) }),
    cand(8, { name: "Ремонт-Экспресс", kind: "service", devices: "телефоны", stage: "lost", stage_at: at(-30), lost_reason: "сорвал сроки по пробнику" }),
    cand(9, { name: "Литвин Роман", devices: "аудиотехника", stage: "paused", stage_at: at(-20), lost_reason: null, notes: "уехал до весны" }),
  ];
  const trial = (id, o) => ({ id, source: "client", comment: "", created_by: "admin", created_at: at(-10), result_quality: null, result_on_time: null, result_decision: null, result_comment: null, result_by: null, result_at: null, ...o });
  const trials = [
    trial(1, { candidate_id: 1, ticket: "D-1820", device: "ноутбук HP Pavilion", issue: "не включается", handed_at: day(-95), due_at: day(-88), price: 1800, result_quality: 5, result_on_time: 1, result_decision: "take", result_comment: "аккуратно и быстро", result_at: at(-86) }),
    trial(2, { candidate_id: 3, ticket: "D-1902", device: "кофемашина DeLonghi", issue: "течёт", handed_at: day(-60), due_at: day(-55), price: 1200, result_quality: 4, result_on_time: 1, result_decision: "take", result_at: at(-54) }),
    trial(3, { candidate_id: 2, ticket: "D-2031", device: "телевизор LG 43\"", issue: "нет подсветки", source: "donor", handed_at: day(-9), due_at: day(-2), price: 900 }),
    trial(4, { candidate_id: 2, ticket: "D-2052", device: "монитор Samsung 27\"", issue: "полосы на экране", handed_at: day(-3), due_at: day(4), price: 700 }),
    trial(5, { candidate_id: 4, ticket: "D-2055", device: "бойлер Ariston", issue: "не греет", handed_at: day(-4), due_at: day(3), price: 1100 }),
    trial(6, { candidate_id: 8, ticket: "D-1960", device: "iPhone 12", issue: "замена экрана", handed_at: day(-38), due_at: day(-34), price: 600, result_quality: 2, result_on_time: 0, result_decision: "reject", result_comment: "сорвал срок на неделю", result_at: at(-30) }),
  ];
  const L = [
    ["candidate_created", 6, "Мастер по ИБП «Вольт» · Найден", -1, 16],
    ["candidate_created", 7, "Гончар Богдан · Найден", -2, 12],
    ["trial_created", 4, "№D-2055 · бойлер Ariston · срок " + day(3), -4, 15],
    ["stage_changed", 4, "Связались → Пробник (передан №D-2055)", -4, 15],
    ["trial_created", 2, "№D-2052 · монитор Samsung 27\"", -3, 11],
    ["note", 5, "Созвонились: берёт приставки, ждёт условия", -8, 10],
    ["stage_changed", 5, "Найден → Связались", -8, 10],
    ["trial_created", 2, "№D-2031 · телевизор LG 43\"", -9, 13],
    ["stage_changed", 2, "Связались → Пробник (передан №D-2031)", -9, 13],
    ["stage_changed", 9, "Постоянный → Пауза", -20, 9],
    ["trial_result", 8, "№D-1960: качество 2, не в срок — Отказ", -30, 18],
    ["stage_changed", 8, "Пробник → Отказ (по итогам №D-1960)", -30, 18],
    ["stage_changed", 3, "Пробник → Постоянный (по итогам №D-1902)", -54, 12],
  ];
  const log = [...L].sort((a, b) => b[3] - a[3] || b[4] - a[4]).map(([action, candidate_id, text, off, h], i) => ({ id: 200 - i, at: at(off, h), login: i % 3 ? "manager1" : "manager2", action, candidate_id, trial_id: null, text }));
  return {
    ok: true,
    rights: { work: true, lead: true },
    login: "admin",
    candidates,
    trials,
    log,
    people: Object.fromEntries(MANAGERS.filter((m) => m.login).map((m) => [m.login, { name: m.name, color: m.color, sort: m.sort }])),
    plan: { candidates: 10, trials: 3, regular: 1, target_min: 5, target_max: 10, updated_by: "admin", updated_at: at(-25) },
    now: new Date().toISOString(),
  };
}

export default {
  "GET /outsource/state": () => build(),
};
