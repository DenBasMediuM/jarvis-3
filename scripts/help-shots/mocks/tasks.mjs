// «Распределение задач»: выдуманные люди, права, задачи и журнал пользования.
import { MANAGERS, todayKyiv, addDays, kyivIso, isoWeekday } from "./_demo.mjs";

const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString();
const card = (login) => {
  const m = MANAGERS.find((x) => x.login === login);
  return { login, name: m.name, color: m.color, status: m.status, gincore_name: m.name.split(" ")[1], card: true };
};
const USERS = [
  { ...card("manager1"), access: ["processes.outsource", "processes.diag", "processes.schedule", "processes.monitor"] },
  { ...card("manager2"), access: ["processes.clients", "processes.reviews", "processes.debt"] },
  { ...card("manager3"), access: ["processes.diag", "processes.reviews"] },
  { ...card("manager4"), access: ["processes.tech"] },
  { login: "admin", name: null, color: null, status: null, gincore_name: null, card: false, access: ["processes", "processes.tasks", "home.custom"] },
];
const T = (id, title, module, logins, freq = "day", need = null, note = null) => ({ id, title, note, module, need: module ? need || module : null, freq, sort: id * 10, logins });
const TASKS = [
  T(1, "Набор и ведение мастеров аутсорса", "processes.outsource", ["manager1"], "day"),
  T(2, "Согласование платной диагностики", "processes.diag", ["manager1", "manager3"], "day"),
  T(3, "Звонки по отзывам клиентов", "processes.reviews", ["manager3"], "day"),
  T(4, "Ведение постоянных клиентов и договоров", "processes.clients", ["manager2"], "week"),
  T(5, "Разбор дебиторки мастеров", "processes.debt", ["manager2"], "week"),
  T(6, "Выработка техотдела", "processes.tech", ["manager4"], "month"),
  T(7, "Составление расписания смен", "processes.schedule", ["manager1"], "week", "processes.schedule_lead"),
  T(8, "Контроль логистики", "processes.logistics", ["manager4"], "week"),
  T(9, "Приёмка и выдача устройств", null, ["manager1", "manager3"], "event", null, "сейчас в Gincore"),
  T(10, "Заказ запчастей", null, ["manager4"], "event", null, "таблица и Telegram"),
  T(11, "Ответы клиентам в Telegram", null, ["manager2"], "day"),
  T(12, "Контроль буфера ремонтов", "processes.buffer_quality", [], "day"),
];
const USAGE = {
  manager1: { "Аутсорс мастера": daysAgo(0.2), "Платная диагностика": daysAgo(1), "Расписание": daysAgo(3) },
  manager2: { "Постоянные клиенты": daysAgo(2), "Дебиторка": daysAgo(20) },
  manager3: { "Платная диагностика": daysAgo(0.5), "Сбор отзывов": daysAgo(0.3) },
  manager4: { "Техотдел": daysAgo(6) },
};
const state = () => ({ ok: true, users: USERS, tasks: TASKS, usage: USAGE, tracking_since: daysAgo(40), usage_days: 14 });

// Календарь: действия по дням за 14/28 дней (детерминированно по номеру дня)
function activity(url) {
  const n = url.searchParams.get("days") === "28" ? 28 : 14;
  const today = todayKyiv();
  const days = Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
  const views = [];
  const changes = [];
  const plan = [
    // логин, раздел, в какие дни (i — номер дня от начала), сколько изменений, действие
    ["manager1", "Аутсорс мастера", (i, wd) => wd !== 7 && i % 5 !== 3, (i) => 1 + (i % 3), "заметка", "созвонились, ждёт пробник"],
    ["manager1", "Платная диагностика", (i, wd) => wd !== 7 && i % 4 !== 1, (i) => 1 + (i % 2), "согласовано", "№205231 · ноутбук"],
    ["manager1", "Расписание менеджеров", (i, wd) => wd === 5, () => 0, null, null],
    ["manager2", "Постоянные клиенты", (i, wd) => wd === 2 || wd === 4, () => 2, "касание", "звонок по договору"],
    ["manager2", "Дебиторка", (i, wd) => wd === 1 && i > 7, () => 1, "решение", "ждём оплату до пятницы"],
    ["manager3", "Платная диагностика", (i, wd) => wd !== 7 && i % 3 !== 0, (i) => i % 2, "предложено клиенту", "№205240 · телевизор"],
    ["manager3", "Сбор отзывов", (i, wd) => wd !== 7 && i !== n - 4, (i) => 3 + (i % 4), "звонок", "оставит отзыв"],
    ["manager4", "Техотдел", (i, wd) => wd === 3 || wd === 6, () => 1, "новая запись", "ступени оплаты"],
  ];
  days.forEach((d, i) => {
    const wd = isoWeekday(d);
    for (const [login, area, on, cnt, action, detail] of plan) {
      if (!on(i, wd)) continue;
      views.push({ login, area, day: d, n: 2 + (i % 3), first: kyivIso(d, "09:40"), last: kyivIso(d, "16:15") });
      for (let k = 0; k < cnt(i); k++) changes.push({ login, area, day: d, at: kyivIso(d, `${10 + k}:${String((i * 7) % 60).padStart(2, "0")}`), action, detail });
    }
  });
  const tracking_day = addDays(today, -9);
  return { ok: true, days, tracking_since: kyivIso(tracking_day, "09:00"), tracking_day, views: views.filter((v) => v.day >= tracking_day), changes };
}

export default {
  "GET /tasks": state,
  "GET /tasks/activity": ({ url }) => activity(url),
};
