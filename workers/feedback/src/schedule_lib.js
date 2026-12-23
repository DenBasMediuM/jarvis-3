/**
 * Расписание менеджеров — чистые функции: права, справочник менеджеров, проверка ввода.
 * Без D1. Тесты: test/schedule.test.mjs
 */

export const SCHEDULE_ACCESS = { view: "processes.schedule", lead: "processes.schedule_lead" };

export const MANAGER_STATUSES = { active: "Активен", substitute: "Подменный", inactive: "Не работает" };
export const PHOTO_SHAPES = { circle: "Круг", square: "Квадрат" };

/** Цвета карточек по умолчанию — различимые между собой. */
export const PALETTE = ["#0f6e56", "#1f6fb2", "#c45c26", "#6b4fa0", "#b8860b", "#a12828", "#2e8b8b", "#7a5c3e", "#c2185b", "#455a64"];

/** Предел фото в base64 (256×256 JPEG обычно 15–40 тыс. символов). */
export const PHOTO_MAX_CHARS = 200_000;

export class ScheduleInputError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/** lead — полный доступ (Аля, admin); view — только своё расписание. */
export function scheduleRights(access) {
  const list = Array.isArray(access) ? access : [];
  const lead = list.includes(SCHEDULE_ACCESS.lead);
  const view = lead || list.includes(SCHEDULE_ACCESS.view);
  return { lead, view };
}

const str = (v, max) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/**
 * Карточка менеджера из тела запроса.
 * partial — только переданные поля (правка). logins — логины витрины, к которым можно привязать.
 */
export function normalizeManager(body, { partial = false, logins = null } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  const has = (k) => !partial || Object.prototype.hasOwnProperty.call(b, k);

  if (has("name")) {
    const name = str(b.name, 60);
    if (!name) throw new ScheduleInputError("name_required", "Укажите имя");
    out.name = name;
  }
  if (has("color")) {
    const color = str(b.color, 7).toLowerCase();
    if (!color && !partial) out.color = PALETTE[0];
    else if (!/^#[0-9a-f]{6}$/.test(color)) throw new ScheduleInputError("bad_color", "Цвет — в формате #rrggbb");
    else out.color = color;
  }
  if (has("status")) {
    const status = str(b.status, 20) || "active";
    if (!MANAGER_STATUSES[status]) throw new ScheduleInputError("bad_status", "Статус: активен, подменный или не работает");
    out.status = status;
  }
  if (has("login")) {
    const login = str(b.login, 60).toLowerCase();
    if (login && logins && !logins.some((l) => String(l).toLowerCase() === login)) {
      throw new ScheduleInputError("unknown_login", `Логина «${login}» нет среди пользователей витрины`);
    }
    out.login = login || null;
  }
  if (has("photo_shape")) {
    const shape = str(b.photo_shape, 10) || "circle";
    if (!PHOTO_SHAPES[shape]) throw new ScheduleInputError("bad_shape", "Форма фото: круг или квадрат");
    out.photo_shape = shape;
  }
  if (has("sort")) {
    const n = b.sort === undefined || b.sort === null || b.sort === "" ? 100 : Number(b.sort);
    if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new ScheduleInputError("bad_sort", "Порядок — целое число 0–10000");
    out.sort = n;
  }
  return out;
}

/** Фото: data URL JPEG/WebP/PNG, сжатое в браузере. null — удалить фото. */
export function normalizePhoto(data) {
  if (data === null || data === undefined || data === "") return null;
  const s = String(data);
  if (!/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/]+=*$/.test(s)) {
    throw new ScheduleInputError("bad_photo", "Фото должно быть картинкой JPEG, WebP или PNG");
  }
  if (s.length > PHOTO_MAX_CHARS) throw new ScheduleInputError("photo_too_big", "Фото слишком большое — загрузите заново, оно сожмётся");
  return s;
}

/** Какие поля реально меняются: { key: [было, стало] }. */
export function changedFields(before, patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch || {})) {
    const was = before?.[k] ?? null;
    if (was !== (v ?? null)) out[k] = [was, v ?? null];
  }
  return out;
}

/** Логин занят другой (не удалённой) карточкой? */
export function loginTaken(managers, login, exceptId = null) {
  if (!login) return false;
  const l = String(login).toLowerCase();
  return (managers || []).some(
    (m) => !m.deleted_at && Number(m.id) !== Number(exceptId) && String(m.login || "").toLowerCase() === l,
  );
}

/** Следующий цвет палитры, который ещё не занят. */
export function nextColor(managers) {
  const used = new Set((managers || []).filter((m) => !m.deleted_at).map((m) => String(m.color || "").toLowerCase()));
  return PALETTE.find((c) => !used.has(c)) || PALETTE[(managers || []).length % PALETTE.length];
}

// ---------- недели, смены, филиалы ----------

/** Строка «Удалённо / задачи без филиала» — не филиал, часов работы у неё нет. */
export const REMOTE_ID = "remote";
export const REMOTE_NAME = "Удалённо / задачи без филиала";
export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

/**
 * Филиалы по умолчанию. hours: 1 (пн) … 7 (вс) → [с, до] или null — выходной / не задано.
 * fallback — кто на точке по умолчанию, если менеджер не поставлен (не менеджер, в справочник не входит).
 */
export const DEFAULT_SETTINGS = {
  branches: [
    { id: "karetny", name: "Каретный", hours: {}, fallback: null },
    { id: "segedska", name: "Сегедская", hours: {}, fallback: null },
    { id: "levitan", name: "Левитан (Таирова)", hours: {}, fallback: { name: "Юра", role: "мастер" } },
  ],
};

export function isoDay(v, { required = true } = {}) {
  const s = String(v ?? "").slice(0, 10);
  if (!s && !required) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new ScheduleInputError("bad_date", "Дата — в формате ГГГГ-ММ-ДД");
  }
  return s;
}

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** День недели ISO: 1 — понедельник … 7 — воскресенье. */
export function isoWeekday(day) {
  return ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

/** Понедельник недели, в которую входит день. */
export function mondayOf(day) {
  return addDays(day, 1 - isoWeekday(day));
}

export function weekDates(weekStart) {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/** «9:00», «09.30», «930» → «09:00» / «09:30»; пусто → null. */
export function normalizeTime(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2})[:.]?(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new ScheduleInputError("bad_time", "Время — в формате ЧЧ:ММ");
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/** Пара «с–до»: обе пустые (часы филиала) или обе заданы, и «до» позже «с». */
export function normalizeRange(start, end) {
  const a = normalizeTime(start);
  const b = normalizeTime(end);
  if (!a && !b) return [null, null];
  if (!a || !b) throw new ScheduleInputError("time_pair", "Укажите время «с» и «до» или оставьте оба пустыми");
  if (b <= a) throw new ScheduleInputError("time_order", "Время «до» должно быть позже «с»");
  return [a, b];
}

export function normalizeSettings(body) {
  const list = Array.isArray(body?.branches) ? body.branches : [];
  if (!list.length) throw new ScheduleInputError("no_branches", "Нужен хотя бы один филиал");
  const seen = new Set();
  const branches = list.slice(0, 20).map((b) => {
    const id = str(b?.id, 30).toLowerCase();
    if (!/^[a-z0-9_-]{2,30}$/.test(id) || id === REMOTE_ID) throw new ScheduleInputError("bad_branch", "Неверный код филиала");
    if (seen.has(id)) throw new ScheduleInputError("dup_branch", "Филиалы повторяются");
    seen.add(id);
    const name = str(b?.name, 60);
    if (!name) throw new ScheduleInputError("branch_name", "Укажите название филиала");
    const hours = {};
    for (let d = 1; d <= 7; d++) {
      const h = b?.hours?.[d] ?? b?.hours?.[String(d)];
      if (!h) continue;
      const [s, e] = normalizeRange(h[0], h[1]);
      if (s) hours[d] = [s, e];
    }
    const fbName = str(b?.fallback?.name, 60);
    const fallback = fbName ? { name: fbName, role: str(b?.fallback?.role, 40) || null } : null;
    return { id, name, hours, fallback };
  });
  return { branches };
}

/** Рабочий ли день у филиала: по часам из настроек; если часы не заданы вовсе — пн–сб. */
export function isWorkday(branch, day) {
  const hours = branch?.hours || {};
  if (!Object.keys(hours).length) return isoWeekday(day) <= 6;
  return !!hours[isoWeekday(day)];
}

/** Филиалы из meta + строка «Удалённо» в конце (для сетки). */
export function rowsFor(settings) {
  return [...(settings?.branches || []), { id: REMOTE_ID, name: REMOTE_NAME, hours: {}, remote: true }];
}

/** Часы смены: свои или часы филиала в этот день (null — не заданы). */
export function effectiveHours(shift, settings) {
  if (shift.start_time && shift.end_time) return { start: shift.start_time, end: shift.end_time, custom: true };
  const b = (settings?.branches || []).find((x) => x.id === shift.branch_id);
  const h = b?.hours?.[isoWeekday(shift.date)];
  return h ? { start: h[0], end: h[1], custom: false } : { start: null, end: null, custom: false };
}

/** Смена из тела запроса. partial — правка (date / branch_id / время). */
export function normalizeShift(body, { branchIds, partial = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  const has = (k) => !partial || Object.prototype.hasOwnProperty.call(b, k);
  if (has("date")) out.date = isoDay(b.date);
  if (has("branch_id")) {
    const id = str(b.branch_id, 30).toLowerCase();
    if (id !== REMOTE_ID && !(branchIds || []).includes(id)) throw new ScheduleInputError("bad_branch", "Нет такого филиала");
    out.branch_id = id;
  }
  if (!partial) {
    const mid = Number(b.manager_id);
    if (!Number.isInteger(mid) || mid <= 0) throw new ScheduleInputError("bad_manager", "Не выбран менеджер");
    out.manager_id = mid;
  }
  if (has("start_time") || has("end_time")) {
    const [s, e] = normalizeRange(b.start_time, b.end_time);
    out.start_time = s;
    out.end_time = e;
  }
  if (has("note")) out.note = String(b.note ?? "").trim().slice(0, 300) || null;
  return out;
}

/** Короткое описание смены для истории: «Вика · Каретный · 22.12 · 10:00–19:00». */
export function describeShift(shift, { managers, settings } = {}) {
  const m = (managers || []).find((x) => Number(x.id) === Number(shift.manager_id));
  const row = rowsFor(settings).find((x) => x.id === shift.branch_id);
  const [y, mo, d] = String(shift.date).split("-");
  const time = shift.start_time ? ` · ${shift.start_time}–${shift.end_time}` : "";
  return `${m?.name || `#${shift.manager_id}`} · ${row?.name || shift.branch_id} · ${d}.${mo}.${y}${time}`;
}

// ---------- выдача расписания другим модулям ----------

export const RANGE_MAX_DAYS = 62;

/** Период from..to (включительно), не длиннее RANGE_MAX_DAYS. */
export function normalizeRangeDays(from, to) {
  const a = isoDay(from);
  const b = to ? isoDay(to) : a;
  if (b < a) throw new ScheduleInputError("bad_range", "Дата «по» раньше даты «с»");
  const days = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000) + 1;
  if (days > RANGE_MAX_DAYS) throw new ScheduleInputError("range_too_long", `Не больше ${RANGE_MAX_DAYS} дней за раз`);
  return [a, b];
}

/**
 * Дежурные по умолчанию (например, мастер на Левитане): рабочий день филиала, в который туда
 * не поставлен ни один менеджер. Нужен период from..to; shifts — все смены периода.
 */
export function fallbackEntries(shifts, { settings, weeks = {}, from, to } = {}) {
  if (!from || !to) return [];
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const b of settings?.branches || []) {
      if (!b.fallback?.name || !isWorkday(b, d)) continue;
      if ((shifts || []).some((sh) => sh.date === d && sh.branch_id === b.id)) continue;
      const h = b.hours?.[isoWeekday(d)];
      const wk = mondayOf(d);
      out.push({
        date: d,
        weekday: WEEKDAYS[isoWeekday(d) - 1],
        branch_id: b.id,
        branch_name: b.name,
        remote: false,
        manager_id: null,
        manager_name: b.fallback.name,
        login: null,
        color: null,
        start: h ? h[0] : null,
        end: h ? h[1] : null,
        custom_time: false,
        week_start: wk,
        week_status: weeks[wk] || "draft",
        shift_id: null,
        default: true,
        role: b.fallback.role || null,
      });
    }
  }
  return out;
}

/**
 * Смены → понятные записи «кто, когда, где, во сколько» (формат getSchedule).
 * from/to — период запроса: тогда добавляются и дежурные по умолчанию (default: true).
 * weeks: { 'ГГГГ-ММ-ДД' (понедельник): 'draft' | 'approved' }.
 */
export function scheduleEntries(shifts, { managers, settings, weeks = {}, from = null, to = null } = {}) {
  const rows = rowsFor(settings);
  const byId = new Map((managers || []).map((m) => [Number(m.id), m]));
  return (shifts || [])
    .map((sh) => {
      const m = byId.get(Number(sh.manager_id));
      const row = rows.find((r) => r.id === sh.branch_id);
      const h = effectiveHours(sh, settings);
      const wk = mondayOf(sh.date);
      return {
        date: sh.date,
        weekday: WEEKDAYS[isoWeekday(sh.date) - 1],
        branch_id: sh.branch_id,
        branch_name: row?.name || sh.branch_id,
        remote: sh.branch_id === REMOTE_ID,
        manager_id: Number(sh.manager_id),
        manager_name: m?.name || null,
        login: m?.login || null,
        color: m?.color || null,
        start: h.start,
        end: h.end,
        custom_time: h.custom,
        week_start: wk,
        week_status: weeks[wk] || "draft",
        shift_id: sh.id,
        default: false,
        role: "менеджер",
      };
    })
    .concat(fallbackEntries(shifts, { settings, weeks, from, to }))
    .sort((x, y) => x.date.localeCompare(y.date) || rows.findIndex((r) => r.id === x.branch_id) - rows.findIndex((r) => r.id === y.branch_id) || String(x.start || "").localeCompare(String(y.start || "")));
}
