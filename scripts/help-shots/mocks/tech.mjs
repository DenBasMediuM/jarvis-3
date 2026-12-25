// Демо-данные «Техотдела» для скриншотов справки: выдуманные люди, квитанции и суммы.
const TIERS = [
  { from: 0, pct: 0.5 },
  { from: 550000, pct: 1 },
  { from: 600000, pct: 1.5 },
];
const pad = (n) => String(n).padStart(2, "0");
const kyiv = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const monthsBack = (d, n) => monthKey(new Date(d.getFullYear(), d.getMonth() - n, 15));

function payFor(total, tiers) {
  let idx = 0;
  tiers.forEach((x, i) => {
    if (total >= x.from) idx = i;
  });
  const cur = tiers[idx];
  const next = tiers[idx + 1] || null;
  return {
    pct: cur.pct,
    tier: idx + 1,
    tiers_total: tiers.length,
    pay: Math.round(total * cur.pct) / 100,
    next_from: next ? next.from : null,
    next_pct: next ? next.pct : null,
    to_next: next ? Math.max(0, next.from - total) : null,
  };
}

const MASTERS = ["Демченко Олег", "Коваль Ирина", "Мельник Павел", "Ткачук Сергей", "Руденко Артём"];

export function techState() {
  const now = kyiv();
  const today = dayKey(now);
  const cur = monthKey(now);
  const dom = now.getDate();
  const curTotal = 18500 * Math.max(3, dom - 2) + 42000;
  const forecast = Math.round((curTotal / Math.max(1, dom)) * 30);

  // выработка по месяцам: 8 прошлых + текущий
  const past = [512400, 468900, 574300, 538200, 611800, 489500, 556700, 497300];
  const months = {};
  past.forEach((total, i) => {
    const m = monthsBack(now, 8 - i);
    const incomplete = i === 2;
    months[m] = {
      total,
      count: Math.round(total / 1350),
      complete: !incomplete,
      reasons: incomplete ? ["нет листа за 3-ю неделю"] : [],
      sheets: [1, 2, 3, 4].map((w) => ({ title: `${m.replace("-", "")}(${pad(w * 7 - 6)}-${pad(w * 7)})`, start: `${m}-${pad(w * 7 - 6)}`, end: `${m}-${pad(w * 7)}`, rows: 90 + w * 7, null: w === 3 ? 2 : 0, sum: Math.round(total / 4) })),
      masters: MASTERS.map((name, k) => ({ name, rows: 60 - k * 8, sum: Math.round((total * (0.3 - k * 0.04)) ) })),
    };
  });
  months[cur] = {
    total: curTotal,
    count: Math.round(curTotal / 1350),
    complete: true,
    in_progress: true,
    reasons: [],
    sheets: [{ title: `${cur.replace("-", "")}(01-07)`, start: `${cur}-01`, end: `${cur}-07`, rows: 96, null: 0, sum: Math.round(curTotal * 0.6) }],
    masters: MASTERS.map((name, k) => ({ name, rows: 40 - k * 6, sum: Math.round(curTotal * (0.3 - k * 0.04)) })),
  };

  const workdaysLeft = Math.max(1, Math.round((30 - dom) * 0.85));
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const w = addDays(now, -i * 7 - ((now.getDay() + 6) % 7));
    weeks.push({ week: dayKey(w), count: 18 + ((i * 5) % 9), diag: 2.4 + ((i * 3) % 5) * 0.3, repair: 1.6 + ((i * 2) % 4) * 0.2, cycle: 6.8 - i * 0.15 + ((i * 7) % 3) * 0.4 });
  }
  const crm = {
    received_at: new Date(new Date().setHours(7, 40, 0, 0)).toISOString(),
    warnings: [],
    output: {
      current_month: cur,
      current: { total: curTotal, forecast, per_day: Math.round(curTotal / Math.max(1, dom - 2)), workdays_left: workdaysLeft, as_of: dayKey(addDays(now, -1)) },
      months,
    },
    speed: {
      last4_count: 74,
      last4: { diag: 2.8, repair: 1.9, cycle: 6.4 },
      last4_counts: { diag: 61, repair: 58, cycle: 74 },
      targets: { diag: 3, repair: 2, cycle: 5 },
      goals: { diag: 3.2, repair: 1.8, cycle: 7.1 },
      last4_goal_ok: { diag: 0.66, repair: 0.52, cycle: 0.71 },
      goal_base_month: monthsBack(now, 1),
      no_agreement: 9,
      reworks_excluded: 3,
      weeks,
    },
    hung_split: {
      save: [
        { ticket: "204517", cost: 6800, device: "ноутбук Lenovo IdeaPad 5", master: MASTERS[0], status: "Ожидает запчасть", status_days: 12, days: 27 },
        { ticket: "204602", cost: 5400, device: "кофемашина DeLonghi Magnifica", master: MASTERS[2], status: "В процессе ремонта", status_days: 9, days: 21 },
        { ticket: "204688", cost: 4200, device: "телевизор Samsung 50\"", master: MASTERS[1], status: "Ожидает запчасть", status_days: 15, days: 19 },
        { ticket: "204731", cost: 3100, device: "зарядная станция EcoFlow River 2", master: null, status: "Принят в ремонт", status_days: 11, days: 14 },
        { ticket: "204790", cost: 2600, device: "робот-пылесос Xiaomi S10", master: MASTERS[3], status: "На согласовании", status_days: 6, days: 12 },
      ],
      save_total: 14,
      save_sum: 51300,
      old: [
        { ticket: "203115", cost: 9200, device: "инвертор Must 3 кВт", master: MASTERS[4], status: "Ожидает запчасть", days: 74 },
        { ticket: "202988", cost: 3500, device: "принтер Canon G3410", master: MASTERS[1], status: "В процессе ремонта", days: 96 },
      ],
      old_total: 2,
      old_sum: 12700,
      old_over90: 1,
    },
    refusals: [
      { ticket: "205012", price: 3800, device: "ноутбук ASUS VivoBook 15", status: "Готов (отказ)", accepted_at: dayKey(addDays(now, -6)), refusal_at: dayKey(addDays(now, -2)), reason: "дорого, подумаю" },
      { ticket: "205047", price: 2400, device: "монитор LG 27\"", status: "Готов (отказ)", accepted_at: dayKey(addDays(now, -5)), refusal_at: dayKey(addDays(now, -1)), reason: "купит новый" },
      { ticket: "205090", price: 1700, device: "блендер Philips HR3655", status: "Готов (отказ)", accepted_at: dayKey(addDays(now, -4)), refusal_at: today, reason: "" },
    ],
  };

  // журнал: записи всех 7 типов, за текущий и прошлые месяцы
  let id = 900;
  const E = (daysAgo, kind, f) => ({ id: id++, kind, entry_date: dayKey(addDays(now, -daysAgo)), created_by: "tech1", created_at: addDays(now, -daysAgo).toISOString(), comment: null, ticket: null, device: null, amount: null, topic: null, rating: null, candidate_id: null, candidate_name: null, title: null, idea_status: null, ...f });
  const entries = [
    E(0, "consult", { ticket: "205101", device: "ноутбук HP Pavilion", topic: "send", comment: "диагностика платная, 600 грн" }),
    E(1, "hung", { ticket: "204455", device: "кофемашина Saeco", amount: 4600, comment: "нашёл запчасть у другого поставщика" }),
    E(1, "parts", { ticket: "204870", device: "ноутбук Acer Aspire 7", amount: 1200, topic: "analog" }),
    E(2, "refusal", { ticket: "204921", device: "телевизор LG 43\"", amount: 2900, comment: "предложили ремонт подсветки дешевле" }),
    E(3, "idea", { title: "Фото платы в карточке до ремонта", idea_status: "discuss" }),
    E(3, "rework", { ticket: "204300", device: "пылесос Dyson V11", comment: "повторная замена аккумулятора — брак партии" }),
    E(4, "candidate", { candidate_id: 31, candidate_name: "Литвин Роман (мастер на дому)", rating: 4, comment: "аккуратно, но долго" }),
    E(5, "parts", { ticket: "204610", device: "зарядная станция Bluetti", amount: 800, topic: "donor" }),
    E(6, "consult", { ticket: "204655", device: "принтер Epson L3150", topic: "price" }),
    E(8, "hung", { ticket: "204120", device: "ноутбук Dell Inspiron", amount: 5200 }),
    E(9, "refusal", { ticket: "204201", device: "микроволновка Samsung", amount: 1500 }),
    E(10, "idea", { title: "Шаблон ответа клиенту про сроки запчастей", idea_status: "accepted" }),
    E(12, "parts", { ticket: "203990", device: "монитор Dell 24\"", amount: 650, topic: "cheaper" }),
    E(16, "consult", { ticket: "203870", device: "робот-пылесос Roborock", topic: "photo" }),
    E(17, "idea", { title: "Полка «ждут запчасть» с датами", idea_status: "new" }),
    E(20, "hung", { ticket: "203701", device: "инвертор Deye", amount: 7800 }),
    E(24, "idea", { title: "Чек-лист приёмки ноутбуков", idea_status: "rejected" }),
    E(26, "parts", { ticket: "203540", device: "ноутбук Lenovo Legion", amount: 1900, topic: "faster" }),
    E(35, "refusal", { ticket: "203302", device: "телевизор Xiaomi 55\"", amount: 3400 }),
    E(38, "hung", { ticket: "203150", device: "кофемашина Philips", amount: 3900 }),
    E(45, "candidate", { candidate_id: 27, candidate_name: "СЦ «Электрон-Сервис»", rating: 3 }),
    E(52, "parts", { ticket: "202900", device: "ноутбук MSI", amount: 1100, topic: "analog" }),
    E(60, "rework", { ticket: "202710", device: "стиральная машина Bosch" }),
  ];

  const pay_months = Object.entries(months)
    .map(([month, m]) => {
      const complete = m.complete !== false;
      const base = { month, total: m.total, tiers: TIERS, complete, in_progress: !!m.in_progress, reasons: m.reasons || [] };
      if (!complete && !m.in_progress) return { ...base, pct: null, pay: null, tier: null };
      return { ...base, ...payFor(m.total, TIERS) };
    })
    .sort((a, b) => a.month.localeCompare(b.month));

  return {
    ok: true,
    rights: { work: true, lead: true, view: true },
    login: "admin",
    entries,
    log: [
      { at: addDays(now, 0).toISOString(), login: "tech1", action: "entry_consult", text: "№205101 · ноутбук HP Pavilion" },
      { at: addDays(now, -1).toISOString(), login: "tech1", action: "entry_hung", text: "№204455 · 4600 грн" },
      { at: addDays(now, -2).toISOString(), login: "admin", action: "tiers", text: "ступени с месяца: 0,5% · 1% от 550 000 · 1,5% от 600 000" },
    ],
    crm,
    claims: [{ ticket: "204602", login: "tech1", at: addDays(now, -1).toISOString() }],
    tiers_versions: [
      { id: 0, effective_from: "2000-01", tiers: [{ from: 0, pct: 0.5 }, { from: 600000, pct: 1 }], note: "по умолчанию", created_by: "system", created_at: null },
      { id: 1, effective_from: monthsBack(now, 5), tiers: TIERS, note: "добавлена ступень 1,5%", created_by: "admin", created_at: addDays(now, -150).toISOString() },
    ],
    tiers_current: TIERS,
    pay_months,
    candidates: [
      { id: 31, kind: "master", name: "Литвин Роман (мастер на дому)", area: "Левый берег", devices: "ноутбуки, ПК", stage: "trial", rated: true },
      { id: 34, kind: "service", name: "СЦ «Техно-Плюс»", area: "Оболонь", devices: "телевизоры, мониторы", stage: "contacted", rated: false },
      { id: 36, kind: "master", name: "Гончар Богдан", area: "Троещина", devices: "кофемашины", stage: "found", rated: false },
    ],
    questions: [
      { id: 71, ticket: "205133", device: "ноутбук Lenovo ThinkPad", question: "Клиент спрашивает, стоит ли менять матрицу или проще купить новый?", asked_by: "manager1", asked_at: addDays(now, 0).toISOString(), answered_at: null, answer: null },
      { id: 70, ticket: "205120", device: "зарядная станция EcoFlow", question: "Можно ли назвать цену диагностики 800?", asked_by: "manager2", asked_at: addDays(now, -1).toISOString(), answered_at: addDays(now, -1).toISOString(), answer: "Да, 800 — сложная плата" },
    ],
    now: new Date().toISOString(),
  };
}

export default {
  "GET /tech/state": () => techState(),
  "GET /tech/questions": () => ({ ok: true, questions: techState().questions }),
};
