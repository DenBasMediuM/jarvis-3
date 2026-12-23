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
