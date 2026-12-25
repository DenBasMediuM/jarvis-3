// Демо «Расписание менеджеров»: 6 выдуманных менеджеров, 3 филиала + «Удалённо», смены на любую неделю.
import { MANAGERS, SETTINGS, REMOTE, todayKyiv, mondayOf, addDays, isoWeekday, weekShifts } from "./_demo.mjs";

const STATUSES = { active: "Активен", substitute: "Подменный", inactive: "Не работает" };
const PALETTE = ["#0f6e56", "#1f6fb2", "#c45c26", "#6b4fa0", "#b8860b", "#a12828", "#2e8b8b", "#7a5c3e", "#c2185b", "#455a64"];

function state(url) {
  const asked = url.searchParams.get("week");
  const weekStart = mondayOf(/^\d{4}-\d{2}-\d{2}$/.test(asked || "") ? asked : todayKyiv());
  const current = weekStart === mondayOf(todayKyiv());
  return {
    ok: true,
    rights: { view: true, lead: true },
    login: "admin",
    settings: SETTINGS,
    rows: [...SETTINGS.branches, REMOTE],
    weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"],
    week: {
      week_start: weekStart,
      status: current ? "approved" : "draft",
      approved_by: current ? "admin" : null,
      approved_at: current ? `${addDays(weekStart, -2)}T15:20:00.000Z` : null,
      dates: Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    },
    shifts: weekShifts(weekStart),
    managers: MANAGERS.map((m) => ({ ...m, created_by: "admin", created_at: "2026-11-01T09:00:00.000Z", updated_at: "2026-11-01T09:00:00.000Z", deleted_at: null, photo_at: null })),
    me: null,
    statuses: STATUSES,
    shapes: { circle: "Круг", square: "Квадрат" },
    palette: PALETTE,
    logins: ["admin", "manager1", "manager2", "manager3", "manager4"],
    log: [],
    now: new Date().toISOString(),
  };
}

const DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

/** Расписание за период в формате getSchedule (как GET /schedule/shifts Worker'а), с дежурными по умолчанию. */
function entries(url) {
  const from = url.searchParams.get("from") || todayKyiv();
  const to = url.searchParams.get("to") || from;
  const out = [];
  const rows = [...SETTINGS.branches, REMOTE];
  const curWeek = mondayOf(todayKyiv());
  for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) {
    const shifts = weekShifts(w).filter((s) => s.date >= from && s.date <= to);
    for (const s of shifts) {
      const m = MANAGERS.find((x) => x.id === s.manager_id);
      const row = rows.find((r) => r.id === s.branch_id);
      const h = row?.hours?.[isoWeekday(s.date)];
      out.push({
        date: s.date, weekday: DAYS[isoWeekday(s.date) - 1], branch_id: s.branch_id, branch_name: row?.name || s.branch_id, remote: s.branch_id === "remote",
        manager_id: m.id, manager_name: m.name, login: m.login, color: m.color,
        start: s.start_time || h?.[0] || null, end: s.end_time || h?.[1] || null, custom_time: !!s.start_time,
        week_start: w, week_status: w === curWeek ? "approved" : "draft", shift_id: s.id, default: false, role: "менеджер",
      });
    }
    // дежурный по умолчанию на Левитане, если менеджер не поставлен
    for (let i = 0; i < 7; i++) {
      const d = addDays(w, i);
      const lev = SETTINGS.branches.find((b) => b.id === "levitan");
      const h = lev.hours[isoWeekday(d)];
      if (d < from || d > to || !h || shifts.some((s) => s.date === d && s.branch_id === "levitan")) continue;
      out.push({ date: d, weekday: DAYS[isoWeekday(d) - 1], branch_id: "levitan", branch_name: lev.name, remote: false, manager_id: null, manager_name: lev.fallback.name, login: null, color: null, start: h[0], end: h[1], custom_time: false, week_start: w, week_status: w === curWeek ? "approved" : "draft", shift_id: null, default: true, role: lev.fallback.role });
    }
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || rows.findIndex((r) => r.id === a.branch_id) - rows.findIndex((r) => r.id === b.branch_id));
  return { ok: true, from, to, include_draft: url.searchParams.get("include_draft") === "1", entries: out };
}

/** История изменений недели (несколько выдуманных записей). */
function log() {
  const w = mondayOf(todayKyiv());
  const at = (d, t) => `${addDays(w, d)}T${t}:00.000Z`;
  const items = [
    { id: 9, at: at(3, "07:40"), login: "admin", action: "shift_time", week_start: w, shift_id: 1016, manager_id: 2, after_approval: 1, before_json: null, after_json: null, text: "Коваль Ирина · Удалённо · Чт: 12:00–16:00" },
    { id: 8, at: at(-2, "15:20"), login: "admin", action: "week_approve", week_start: w, shift_id: null, manager_id: null, after_approval: 0, before_json: null, after_json: null, text: "Неделя утверждена" },
    { id: 7, at: at(-2, "15:12"), login: "admin", action: "shift_move", week_start: w, shift_id: 1010, manager_id: 3, after_approval: 0, before_json: null, after_json: null, text: "Мельник Анна: Сегедская → Каретный, Ср" },
    { id: 6, at: at(-2, "15:05"), login: "admin", action: "week_copy", week_start: w, shift_id: null, manager_id: null, after_approval: 0, before_json: null, after_json: null, text: "Скопирована прошлая неделя: 23 смены" },
    { id: 5, at: at(-9, "11:30"), login: "admin", action: "manager_edit", week_start: null, shift_id: null, manager_id: 6, after_approval: 0, before_json: JSON.stringify({ status: "active" }), after_json: JSON.stringify({ status: "substitute" }), text: "Руденко Сергей" },
  ];
  return { ok: true, items, more: false };
}

export default {
  "GET /schedule/shifts": ({ url }) => entries(url),
  "GET /schedule/log": () => log(),
  "GET /schedule/state": ({ url }) => state(url),
  "GET /schedule/photos": () => ({ ok: true, photos: {} }),
  "GET /monitor/links": () => ({
    ok: true,
    managers: MANAGERS.map((m, i) => ({ id: m.id, name: m.name, color: m.color, status: m.status, gincore_name: i < 5 ? m.name : null, tg_user_id: i < 4 ? 900 + m.id : null, updated_by: "admin", updated_at: "2026-12-01T10:00:00.000Z" })),
    tg_users: MANAGERS.slice(0, 4).map((m) => ({ user_id: 900 + m.id, name: m.name, username: null, is_bot: 0, last_at: new Date().toISOString(), messages_30d: 120 })),
    gincore_authors: MANAGERS.slice(0, 5).map((m) => ({ name: m.name, events: 300, last_day: todayKyiv() })),
    gincore_authors_at: new Date().toISOString(),
  }),
};
