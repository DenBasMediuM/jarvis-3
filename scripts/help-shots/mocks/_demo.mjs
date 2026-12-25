// Общие демо-данные облачных моков: выдуманные менеджеры, филиалы, дата по Киеву.
// Файл с «_» в начале — не мок (shoot.mjs его тоже импортирует, но маршрутов в нём нет).
export const MANAGERS = [
  { id: 1, name: "Демченко Олег", color: "#0f6e56", status: "active", login: "manager1", photo_shape: "circle", sort: 10 },
  { id: 2, name: "Коваль Ирина", color: "#1f6fb2", status: "active", login: "manager2", photo_shape: "circle", sort: 20 },
  { id: 3, name: "Мельник Анна", color: "#c45c26", status: "active", login: "manager3", photo_shape: "square", sort: 30 },
  { id: 4, name: "Ткачук Павел", color: "#6b4fa0", status: "active", login: "manager4", photo_shape: "circle", sort: 40 },
  { id: 5, name: "Шевчук Марина", color: "#b8860b", status: "active", login: null, photo_shape: "circle", sort: 50 },
  { id: 6, name: "Руденко Сергей", color: "#2e8b8b", status: "substitute", login: null, photo_shape: "circle", sort: 60 },
];

export const SETTINGS = {
  branches: [
    { id: "karetny", name: "Каретный", hours: { 1: ["09:00", "18:00"], 2: ["09:00", "18:00"], 3: ["09:00", "18:00"], 4: ["09:00", "18:00"], 5: ["09:00", "18:00"], 6: ["10:00", "16:00"] }, fallback: null },
    { id: "segedska", name: "Сегедская", hours: { 1: ["09:00", "19:00"], 2: ["09:00", "19:00"], 3: ["09:00", "19:00"], 4: ["09:00", "19:00"], 5: ["09:00", "19:00"], 6: ["10:00", "17:00"] }, fallback: null },
    { id: "levitan", name: "Левитан", hours: { 1: ["10:00", "18:00"], 2: ["10:00", "18:00"], 3: ["10:00", "18:00"], 4: ["10:00", "18:00"], 5: ["10:00", "18:00"] }, fallback: { name: "Богдан", role: "мастер" } },
  ],
};
export const REMOTE = { id: "remote", name: "Удалённо / задачи без филиала", hours: {}, remote: true };

/** Сегодня по Киеву, ГГГГ-ММ-ДД. */
export function todayKyiv() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const isoWeekday = (day) => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
export const mondayOf = (day) => addDays(day, 1 - isoWeekday(day));

/** Местное время Киева (день + «ЧЧ:ММ») → UTC ISO. */
export function kyivIso(day, hm) {
  const [h, m] = hm.split(":").map(Number);
  const guess = Date.UTC(...day.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))), h, m);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return new Date(guess - (local - guess)).toISOString();
}

/** Детерминированный генератор случайных чисел (одинаковые картинки при каждом запуске). */
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Смены недели: кто где работает (одинаково для расписания и монитора). */
export function weekShifts(weekStart) {
  // [день недели 1..7, филиал, менеджер, с, до]
  const plan = [
    [1, "karetny", 1], [1, "segedska", 2], [1, "segedska", 3], [1, "levitan", 4], [1, "remote", 5, "10:00", "14:00"],
    [2, "karetny", 1], [2, "segedska", 2], [2, "segedska", 5], [2, "levitan", 4],
    [3, "karetny", 3], [3, "segedska", 2], [3, "segedska", 5], [3, "levitan", 4],
    [4, "karetny", 1], [4, "segedska", 3], [4, "segedska", 5], [4, "remote", 2, "12:00", "16:00"],
    [5, "karetny", 1], [5, "segedska", 2], [5, "segedska", 3], [5, "levitan", 4],
    [6, "karetny", 5], [6, "segedska", 6],
  ];
  return plan.map(([wd, branch_id, manager_id, start_time = null, end_time = null], i) => ({
    id: 1000 + i,
    week_start: weekStart,
    date: addDays(weekStart, wd - 1),
    branch_id,
    manager_id,
    start_time,
    end_time,
    note: null,
    created_by: "admin",
    created_at: `${weekStart}T08:00:00.000Z`,
    updated_at: `${weekStart}T08:00:00.000Z`,
  }));
}
