// «Распределение задач»: выдуманные люди, права, задачи и журнал пользования.
import { MANAGERS } from "./_demo.mjs";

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

export default {
  "GET /tasks": state,
};
