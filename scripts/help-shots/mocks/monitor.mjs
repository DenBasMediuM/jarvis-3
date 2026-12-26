// Демо «Монитор СЦ»: день по менеджерам — смены из демо-расписания и выдуманные события
// (звонки Binotel, действия в Gincore, сообщения Telegram, действия на витрине).
import { MANAGERS, SETTINGS, todayKyiv, mondayOf, weekShifts, kyivIso, rng } from "./_demo.mjs";

const LINES = { karetny: "902", segedska: "907", levitan: "911" };
const STATUSES = ["Принят в ремонт", "На диагностике", "Ожидает запчасти", "Готов", "Согласовано с клиентом", "В процессе ремонта"];
const COMMENTS = ["Клиент просит позвонить после 15:00", "Согласовали замену разъёма", "Ждём запчасть до пятницы", "Клиент заберёт завтра", "Нужна предоплата 50%"];
const CHATS = ["Каретный — менеджеры", "Сегедская — смена", "Запчасти"];
const TG_TEXTS = ["Кто заберёт ноутбук с Левитана?", "Запчасть пришла, передал мастеру", "Клиент по 1258 приедет в 16:00", "Принял 3 устройства", "Курьер будет в 14:30"];
const VITRINE = [
  ["Платная диагностика", "status_agreed", "Согласована платная диагностика"],
  ["Постоянные клиенты", "client_touch", "Звонок клиенту: обсудили договор"],
  ["Аутсорс мастера", "trial_created", "Передано устройство на пробу"],
];
const PHONE = "+380 00 000 00 00";
const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

function day(url) {
  const asked = url.searchParams.get("date");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked || "") ? asked : todayKyiv();
  const wd = ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const shifts = weekShifts(mondayOf(date)).filter((s) => s.date === date);
  const rand = rng(Number(date.replace(/-/g, "")));
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const order = () => String(125800 + Math.floor(rand() * 600));
  let ev = 0;
  const managers = [];
  for (const m of MANAGERS) {
    const my = shifts.filter((s) => s.manager_id === m.id);
    if (m.status === "substitute" && !my.length) continue;
    const sh = my.map((s) => {
      const b = SETTINGS.branches.find((x) => x.id === s.branch_id);
      const h = b?.hours?.[wd];
      return { branch_id: s.branch_id, branch_name: b?.name || "Удалённо / задачи без филиала", start: s.start_time || h?.[0] || null, end: s.end_time || h?.[1] || null, week_status: "approved" };
    });
    const events = [];
    for (const s of sh) {
      if (!s.start || !s.end) continue;
      const a = toMin(s.start);
      const b = toMin(s.end);
      const remote = s.branch_id === "remote";
      // «без следов» — у второго менеджера длинный перерыв после обеда
      const gap = m.id === 2 ? [toMin("14:10"), toMin("15:30")] : null;
      for (let t = a + 4 + Math.floor(rand() * 8); t < b - 3; t += 6 + Math.floor(rand() * 16)) {
        if (gap && t >= gap[0] && t < gap[1]) continue;
        const at = kyivIso(date, hm(t));
        const r = rand();
        if (!remote && r < 0.22) {
          const out = rand() < 0.4;
          events.push({ at, source: "binotel", kind: out ? "call_out" : "call_in", detail: out && rand() < 0.2 ? "NOANSWER" : "ANSWER", line: LINES[s.branch_id] || "902", duration_sec: 40 + Math.floor(rand() * 400), wait_sec: 3 + Math.floor(rand() * 20), phone: PHONE, text: null });
        } else if (!remote && r < 0.62) {
          const kind = pick(["accepted", "issued", "status", "status", "master", "comment", "comment_private", "sms", "review_call"]);
          events.push({ at, source: "gincore", kind, order_id: order(), detail: kind === "status" ? pick(STATUSES) : null, text: kind.startsWith("comment") || kind === "sms" ? pick(COMMENTS) : null });
        } else if (r < 0.86) {
          events.push({ at, source: "telegram", kind: "tg_message", detail: rand() < 0.15 ? "photo" : "text", chat: pick(CHATS), text: pick(TG_TEXTS), length: 30 + Math.floor(rand() * 60) });
        } else if (m.login) {
          const [area, action, text] = pick(VITRINE);
          events.push({ at, source: "vitrine", kind: "vitrine_action", detail: `${area}: ${action}`, text });
        }
      }
    }
    events.sort((x, y) => (x.at < y.at ? -1 : 1));
    ev += events.length;
    const byKind = {};
    for (const e of events) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
    managers.push({
      id: m.id,
      name: m.name,
      color: m.color,
      status: m.status,
      login: m.login,
      gincore_name: m.name,
      linked: { gincore: true, telegram: m.id !== 5, login: !!m.login },
      shifts: sh,
      events,
      summary: { total: events.length, by_kind: byKind, first_at: events[0]?.at || null, last_at: events.at(-1)?.at || null },
    });
  }
  // пропущенные звонки: часть перезвонили, часть — нет
  const missed = ["10:12", "11:47", "13:05", "16:38", "18:21"].map((t, i) => ({
    at: kyivIso(date, t),
    source: "binotel",
    kind: "call_missed",
    detail: "NOANSWER",
    line: i % 2 ? "907" : "902",
    duration_sec: 0,
    wait_sec: 25 + i * 9,
    phone: PHONE,
    text: null,
    callback_at: i === 3 ? null : kyivIso(date, hm(toMin(t) + 6 + i * 3)),
    callback_line: i % 2 ? "907" : "902",
    callback_kind: i === 2 ? "call_in" : "call_out",
  }));
  const answered = {};
  for (const m of managers) for (const e of m.events) if (e.kind === "call_in") answered[e.line] = (answered[e.line] || 0) + 1;
  const incoming = Object.values(answered).reduce((s, n) => s + n, 0) + missed.length + 2;
  return {
    ok: true,
    date,
    range: { from: kyivIso(date, "00:00"), to: kyivIso(date, "23:59") },
    synced_at: kyivIso(date, "08:05"),
    managers,
    hidden_off_shift: 0,
    calls: { incoming, answered_by_line: answered, missed, unassigned: { levitan: 2 } },
    unlinked: { gincore: [{ name: "Мастер Остапчук", events: 18 }, { name: "Склад", events: 6 }], telegram: [{ user_id: 7001, name: "Курьер", events: 4 }] },
    total_events: ev,
  };
}

// Монитор Jarvis: выдуманные пользователи витрины — время на экране, просмотры, изменения
const JV_USERS = [
  { login: "director", spans: [["09:05", "11:20", "a"], ["11:20", "12:10", "b"], ["12:10", "15:40", "a"]], areas: ["Дебиторка", "КПД филиалов", "Главная", "Монитор СЦ"], views: 22, changes: 9 },
  { login: "manager1", spans: [["09:00", "10:15", "a"], ["10:40", "13:50", "a"], ["14:20", "17:30", "a"]], areas: ["Аутсорс мастера", "Постоянные клиенты", "Сбор отзывов"], views: 30, changes: 14 },
  { login: "tech1", spans: [["10:05", "10:45", "a"], ["10:45", "13:00", "b"], ["13:00", "14:10", "a"]], areas: ["Техотдел"], views: 12, changes: 7 },
  { login: "manager2", spans: [["09:20", "09:40", "a"], ["11:00", "11:20", "a"], ["15:00", "15:30", "a"]], areas: ["Сбор отзывов", "Платная диагностика"], views: 9, changes: 5 },
  { login: "admin", spans: [["12:20", "16:10", "a"]], areas: ["Монитор СЦ", "Главная", "Качество"], views: 18, changes: 4 },
  { login: "manager3", spans: [], areas: [], views: 0, changes: 0 },
];
const JV_CHANGES = {
  "Дебиторка": [["решение по заказу №125912", "оплачено по факту"], ["решение по заказу №125877", "согласовано руководством"]],
  "Главная": [["сохранил свою главную", null]],
  "Аутсорс мастера": [["сменил этап", "кандидат → проба"], ["назначил пробный заказ", "№125833"]],
  "Постоянные клиенты": [["касание клиента", "звонок, обсудили договор"]],
  "Сбор отзывов": [["звонок по заказу №125801", "Оставит отзыв"], ["звонок по заказу №125790", "Не ответил"]],
  "Техотдел": [["вопрос мастеру", "№125844: проверить разъём"], ["новая запись", "№125811 · Зависший ремонт выведен"]],
  "Платная диагностика": [["новый случай", "№125866"]],
  "Монитор СЦ": [["изменил привязку", "Коваль Ирина"]],
  "КПД филиалов": [],
  "Качество": [],
};
const JV_TABS = { "КПД филиалов": "вкладка «Чистая прибыль»", "Монитор СЦ": "вкладка «Jarvis»", "Техотдел": "вкладка «Журнал»" };
function jarvisDay(url) {
  const asked = url.searchParams.get("date");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked || "") ? asked : todayKyiv();
  const rand = rng(Number(date.replace(/-/g, "")) + 7);
  const users = JV_USERS.map((u) => {
    const active = u.spans.filter((x) => x[2] === "a");
    const at = () => {
      const [a, b] = active[Math.floor(rand() * active.length)];
      return kyivIso(date, hm(toMin(a) + Math.floor(rand() * (toMin(b) - toMin(a)))));
    };
    const events = [];
    for (const [a] of active.slice(0, 2)) events.push({ at: kyivIso(date, a), kind: "login", area: "Вход", action: "вошёл в витрину", detail: null });
    for (let i = 0; i < u.views; i++) {
      const area = u.areas[Math.floor(rand() * u.areas.length)];
      const tab = JV_TABS[area] && rand() < 0.3;
      events.push({ at: at(), kind: "view", area, action: tab ? JV_TABS[area] : "открыл раздел", detail: null });
    }
    for (let i = 0; i < u.changes; i++) {
      const opts = u.areas.flatMap((a) => (JV_CHANGES[a] || []).map((c) => [a, ...c]));
      if (!opts.length) break;
      const [area, action, detail] = opts[Math.floor(rand() * opts.length)];
      events.push({ at: at(), kind: "change", area, action, detail });
    }
    if (u.login === "manager2") events.push({ at: kyivIso(date, "15:28"), kind: "logout", area: "Вход", action: "вышел из витрины", detail: null });
    events.sort((x, y) => (x.at < y.at ? -1 : 1));
    return { login: u.login, events, presence: u.spans.map(([a, b, s]) => ({ s, from: kyivIso(date, a), to: kyivIso(date, b) })) };
  });
  return { ok: true, date, keep_days: 90, users };
}

export default {
  "GET /monitor/day": ({ url }) => day(url),
  "GET /monitor/jarvis": ({ url }) => jarvisDay(url),
};
