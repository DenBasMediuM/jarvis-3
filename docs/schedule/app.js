/* Расписание менеджеров — витрина.
 * Данные — Worker jarvis-feedback (D1) по токену входа. Полный доступ (processes.schedule_lead) — Аля и admin,
 * processes.schedule — только своё расписание. Фото хранятся в облаке и кэшируются в браузере по версии.
 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const STATUS_ORDER = ["active", "substitute", "inactive"];
const STATUS_GROUPS = { active: "Активные", substitute: "Подменные", inactive: "Не работают" };
const PHOTO_SIZE = 256; // px, итоговое фото
const PHOTO_CACHE_KEY = "jarvis.pages.schedule.photos";

let STATE = null;
let RIGHTS = { lead: false, view: false };
let LOGIN = "";
let PHOTOS = {}; // id → { at, data }
let WEEK = null; // понедельник показанной недели, ГГГГ-ММ-ДД
let activeTab = "week";
let MONITOR = null; // привязки монитора СЦ (только доступ processes.monitor)

// ---------- утилиты ----------
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}
function initials(name) {
  const words = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "?";
  return words
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}
/** Аватар: фото (круг/квадрат) или инициалы на цвете карточки. size — px. */
function avatarHtml(m, size = 48, photoOverride) {
  const shape = (photoOverride?.shape || m.photo_shape) === "square" ? "is-square" : "is-circle";
  const data = photoOverride ? photoOverride.data : m.photo_at ? PHOTOS[m.id]?.data : null;
  const style = `width:${size}px;height:${size}px;--ava-color:${esc(m.color || "#5d6b7c")};font-size:${Math.round(size * 0.38)}px`;
  if (data) return `<img class="sc-ava ${shape}" style="${style}" src="${esc(data)}" alt="${esc(m.name)}" />`;
  return `<span class="sc-ava sc-ava-initials ${shape}" style="${style}" aria-label="${esc(m.name)}">${esc(initials(m.name))}</span>`;
}
function dayKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
const todayKey = () => dayKey(new Date());
function addDaysKey(key, n) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}
function mondayKey(key) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(d);
}
const isoWeekday = (key) => ((new Date(`${key}T12:00:00`).getDay() + 6) % 7) + 1;
const ddmm = (key) => `${key.slice(8, 10)}.${key.slice(5, 7)}`;
function weekLabel(start) {
  const a = new Date(`${start}T12:00:00`);
  const b = new Date(`${addDaysKey(start, 6)}T12:00:00`);
  const fm = (d) => d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()}–${fm(b)} ${b.getFullYear()}`
    : `${fm(a)} – ${fm(b)} ${b.getFullYear()}`;
}
function showError(e) {
  const banner = $("#sc-banner");
  banner.classList.remove("is-info");
  banner.hidden = false;
  banner.textContent = e?.message || String(e);
}

// ---------- данные ----------
const auth = () => window.JarvisVitrineAuth;
async function api(method, path, body) {
  const base = auth()?.feedbackUrl?.() || "";
  const token = auth()?.feedbackToken?.() || "";
  if (!base) throw new Error("облако не настроено");
  if (!token) throw new Error("Нет токена облака — выйдите и войдите на витрину заново");
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const e = new Error(data.message || data.error || `HTTP ${res.status}`);
    e.code = data.error;
    throw e;
  }
  return data;
}

function loadPhotoCache() {
  try {
    PHOTOS = JSON.parse(localStorage.getItem(PHOTO_CACHE_KEY) || "{}") || {};
  } catch {
    PHOTOS = {};
  }
}
function savePhotoCache() {
  try {
    localStorage.setItem(PHOTO_CACHE_KEY, JSON.stringify(PHOTOS));
  } catch {
    /* хранилище переполнено — фото просто будут загружаться заново */
  }
}
/** Догружает только новые или изменённые фото (версия — photo_at). */
async function syncPhotos() {
  const managers = STATE?.managers || [];
  const keep = {};
  const need = [];
  for (const m of managers) {
    if (!m.photo_at) continue;
    if (PHOTOS[m.id]?.at === m.photo_at) keep[m.id] = PHOTOS[m.id];
    else need.push(m.id);
  }
  PHOTOS = keep;
  if (need.length) {
    const r = await api("GET", `/schedule/photos?ids=${need.join(",")}`);
    Object.assign(PHOTOS, r.photos || {});
  }
  savePhotoCache();
}

function applyState(data) {
  STATE = {
    managers: data.managers || [],
    me: data.me ?? null,
    statuses: data.statuses || {},
    palette: data.palette || [],
    logins: data.logins || [],
    log: data.log || [],
    settings: data.settings || { branches: [] },
    rows: data.rows || [],
    weekdays: data.weekdays || ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"],
    week: data.week || null,
    shifts: data.shifts || [],
  };
  if (data.week?.week_start) WEEK = data.week.week_start;
  if (data.rights) RIGHTS = data.rights;
  if (data.login) LOGIN = data.login;
  $$("[data-lead]").forEach((el) => (el.hidden = !RIGHTS.lead));
}

async function refresh(data) {
  applyState(data);
  renderAll();
  try {
    await syncPhotos();
    renderAll();
  } catch (e) {
    showError(`Фото не загрузились: ${e.message || e}`);
  }
}

async function loadAll() {
  try {
    const data = await api("GET", withWeek("/schedule/state"));
    $("#sc-banner").hidden = true;
    $("#sc-meta").textContent = RIGHTS.lead || data.rights?.lead ? "Полный доступ" : "Просмотр своего расписания";
    await refresh(data);
  } catch (err) {
    showError(`Не удалось загрузить: ${err.message || err}`);
    $("#sc-meta").textContent = "Ошибка загрузки";
  }
}

function withWeek(path) {
  return WEEK ? `${path}${path.includes("?") ? "&" : "?"}week=${WEEK}` : path;
}
/** Тихо перечитать неделю (правки коллеги с другого устройства); не мешает перетаскиванию и сохранению. */
async function refreshQuiet() {
  if (pending || drag.el) return;
  try {
    const data = await api("GET", withWeek("/schedule/state"));
    if (pending || drag.el) return;
    applyState(data);
    renderAll();
  } catch {
    /* сеть моргнула — останутся текущие данные */
  }
}
async function mutate(method, path, body) {
  const data = await api(method, withWeek(path), body);
  await refresh(data);
  return data;
}

// ---------- справочник менеджеров ----------
function renderManagers() {
  const box = $("#sc-managers");
  const list = STATE.managers;
  $("#sc-managers-sub").textContent = RIGHTS.lead
    ? "Карточки для расписания: фото, цвет, статус и логин витрины. Нажмите на карточку, чтобы изменить."
    : "Ваша карточка в расписании. Менять карточки могут Аля и admin.";
  if (!list.length) {
    box.innerHTML = `<p class="sc-muted">${
      RIGHTS.lead ? "Карточек пока нет — добавьте первого менеджера." : "Ваш логин не привязан к карточке менеджера. Обратитесь к Але."
    }</p>`;
    return;
  }
  box.innerHTML = STATUS_ORDER.map((st) => {
    const group = list.filter((m) => m.status === st);
    if (!group.length) return "";
    return `<h4 class="sc-group">${esc(STATUS_GROUPS[st])} <span class="sc-muted">${group.length}</span></h4>
      <div class="sc-mgrid">${group
        .map(
          (m) => `<${RIGHTS.lead ? `button type="button" data-edit="${m.id}"` : "div"} class="sc-mcard${m.status === "inactive" ? " is-off" : ""}" style="--ava-color:${esc(m.color)}">
            ${avatarHtml(m, 64)}
            <span class="sc-mcard-text">
              <b>${esc(m.name)}</b>
              <span class="sc-muted">${esc(STATE.statuses[m.status] || m.status)}${m.login ? ` · ${esc(m.login)}` : " · без логина"}</span>
            </span>
          </${RIGHTS.lead ? "button" : "div"}>`,
        )
        .join("")}</div>`;
  }).join("");
}

// ---------- форма карточки ----------
let editing = null; // карточка, которую правим (null — новая)
let form = null; // { status, color, shape }
let pendingPhoto = undefined; // undefined — без изменений, null — убрать, { data, shape } — новое

function formPreviewManager() {
  return {
    id: editing?.id,
    name: $("#sc-form [name=name]").value || "?",
    color: form.color,
    photo_shape: form.shape,
    photo_at: pendingPhoto === null ? null : editing?.photo_at,
  };
}
function renderFormPreview() {
  const m = formPreviewManager();
  $("#sc-form-ava").innerHTML = avatarHtml(m, 88, pendingPhoto ? pendingPhoto : undefined);
  const hasPhoto = pendingPhoto ? true : pendingPhoto === null ? false : !!editing?.photo_at;
  $("#sc-photo-del").hidden = !hasPhoto;
}
function renderFormControls() {
  $("#sc-status").innerHTML = STATUS_ORDER.map(
    (st) => `<button type="button" data-status="${st}" class="${form.status === st ? "is-on" : ""}">${esc(STATE.statuses[st] || st)}</button>`,
  ).join("");
  const palette = STATE.palette.includes(form.color) ? STATE.palette : [...STATE.palette, form.color];
  $("#sc-swatches").innerHTML =
    palette
      .map(
        (c) =>
          `<button type="button" class="sc-swatch${c === form.color ? " is-on" : ""}" data-color="${esc(c)}" style="background:${esc(c)}" aria-label="Цвет ${esc(c)}"></button>`,
      )
      .join("") + `<label class="sc-swatch sc-swatch-custom" title="Свой цвет"><input type="color" id="sc-color" value="${esc(form.color)}" />＋</label>`;
  renderFormPreview();
}
function openForm(m = null) {
  editing = m;
  pendingPhoto = undefined;
  const used = new Set(STATE.managers.filter((x) => !m || x.id !== m.id).map((x) => x.color));
  form = {
    status: m?.status || "active",
    color: m?.color || STATE.palette.find((c) => !used.has(c)) || STATE.palette[0] || "#0f6e56",
    shape: m?.photo_shape || "circle",
  };
  $("#sc-form-title").textContent = m ? "Карточка менеджера" : "Новый менеджер";
  $("#sc-form [name=name]").value = m?.name || "";
  const taken = new Map(STATE.managers.filter((x) => x.login && (!m || x.id !== m.id)).map((x) => [x.login.toLowerCase(), x.name]));
  $("#sc-login").innerHTML =
    `<option value="">— нет логина —</option>` +
    STATE.logins
      .map((l) => {
        const who = taken.get(String(l).toLowerCase());
        return `<option value="${esc(l)}"${who ? " disabled" : ""}>${esc(l)}${who ? ` (${esc(who)})` : ""}</option>`;
      })
      .join("");
  $("#sc-login").value = m?.login || "";
  $("#sc-delete").hidden = !m;
  $("#sc-err").hidden = true;
  renderFormControls();
  openMonitorBlock(m);
  $("#sc-sheet").showModal();
  if (!m) setTimeout(() => $("#sc-form [name=name]").focus(), 50);
}
async function saveForm() {
  const body = {
    name: $("#sc-form [name=name]").value,
    status: form.status,
    color: form.color,
    login: $("#sc-login").value || null,
  };
  let id = editing?.id;
  if (editing) await api("PATCH", `/schedule/managers/${id}`, body);
  else id = (await api("POST", "/schedule/managers", { ...body, photo_shape: form.shape })).id;
  if (pendingPhoto !== undefined) {
    await api("PUT", `/schedule/managers/${id}/photo`, pendingPhoto ? { data: pendingPhoto.data, shape: pendingPhoto.shape } : { data: null });
  } else if (editing && form.shape !== editing.photo_shape) {
    await api("PATCH", `/schedule/managers/${id}`, { photo_shape: form.shape });
  }
  await saveMonitorBlock(id);
  await refresh(await api("GET", withWeek("/schedule/state")));
}

// ---------- монитор СЦ: привязка карточки к следам (только processes.monitor) ----------
function canMonitor() {
  const a = auth();
  return !!a?.session?.() && (a.session().access || []).includes("processes.monitor");
}
function fillMonitorBlock(m) {
  const link = m && MONITOR?.managers?.find((x) => x.id === m.id);
  const others = (MONITOR?.managers || []).filter((x) => !m || x.id !== m.id);
  const gcTaken = new Map(others.filter((x) => x.gincore_name).map((x) => [x.gincore_name, x.name]));
  const tgTaken = new Map(others.filter((x) => x.tg_user_id != null).map((x) => [Number(x.tg_user_id), x.name]));
  $("#sc-gc-authors").innerHTML = (MONITOR?.gincore_authors || [])
    .filter((a) => !gcTaken.has(a.name))
    .map((a) => `<option value="${esc(a.name)}">${a.events} событий${a.last_day ? `, последнее ${esc(a.last_day)}` : ""}</option>`)
    .join("");
  $("#sc-gc-name").value = link?.gincore_name || "";
  $("#sc-tg-user").innerHTML =
    `<option value="">— не привязан —</option>` +
    (MONITOR?.tg_users || [])
      .map((u) => {
        const who = tgTaken.get(Number(u.user_id));
        const label = `${u.name || "без имени"}${u.username ? ` (@${u.username})` : ""} · ${u.messages_30d} сообщ. за 30 дн.${who ? ` — уже: ${who}` : ""}`;
        return `<option value="${u.user_id}"${who ? " disabled" : ""}>${esc(label)}</option>`;
      })
      .join("");
  $("#sc-tg-user").value = link?.tg_user_id != null ? String(link.tg_user_id) : "";
  const at = MONITOR?.gincore_authors_at;
  $("#sc-monitor-hint").textContent =
    `Имена Gincore — из лент квитанций${at ? ` (обновлено ${fmtDateTime(at)})` : " (ещё не выгружены из Jarvis)"}; авторы Telegram — кого видел бот в рабочих чатах.`;
}
function openMonitorBlock(m) {
  const box = $("#sc-monitor");
  box.hidden = !canMonitor();
  if (box.hidden) return;
  fillMonitorBlock(m);
  api("GET", "/monitor/links")
    .then((d) => {
      MONITOR = d;
      if ($("#sc-sheet").open && editing === m) fillMonitorBlock(m);
    })
    .catch((e) => {
      $("#sc-monitor-hint").textContent = `Монитор: ${e.message || e}`;
    });
}
async function saveMonitorBlock(id) {
  if (!canMonitor() || !MONITOR || !id) return;
  const cur = MONITOR.managers?.find((x) => x.id === id) || {};
  const gincore_name = $("#sc-gc-name").value.trim() || null;
  const tgv = $("#sc-tg-user").value;
  const tg_user_id = tgv ? Number(tgv) : null;
  if ((cur.gincore_name || null) === gincore_name && (cur.tg_user_id ?? null) === tg_user_id) return;
  MONITOR = { ...MONITOR, ...(await api("PUT", `/monitor/links/${id}`, { gincore_name, tg_user_id })) };
}

// ---------- обрезка и сжатие фото ----------
const crop = { img: null, w: 0, h: 0, scale: 1, min: 1, x: 0, y: 0, shape: "circle", pointers: new Map(), pinch: null };
const CROP_VIEW = 600; // внутренний размер холста (CSS ужимает)

function cropClamp() {
  const s = crop.scale;
  crop.x = Math.min(0, Math.max(CROP_VIEW - crop.w * s, crop.x));
  crop.y = Math.min(0, Math.max(CROP_VIEW - crop.h * s, crop.y));
}
function cropDraw() {
  const cv = $("#sc-crop-canvas");
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, CROP_VIEW, CROP_VIEW);
  ctx.drawImage(crop.img, crop.x, crop.y, crop.w * crop.scale, crop.h * crop.scale);
  // затемнение вне круга — так фото будет выглядеть в карточке
  if (crop.shape === "circle") {
    ctx.save();
    ctx.fillStyle = "rgba(20, 24, 32, 0.5)";
    ctx.beginPath();
    ctx.rect(0, 0, CROP_VIEW, CROP_VIEW);
    ctx.arc(CROP_VIEW / 2, CROP_VIEW / 2, CROP_VIEW / 2, 0, Math.PI * 2, true);
    ctx.fill("evenodd");
    ctx.restore();
  }
  $$("#sc-shape [data-shape]").forEach((b) => b.classList.toggle("is-on", b.dataset.shape === crop.shape));
}
function cropZoomTo(scale, cx = CROP_VIEW / 2, cy = CROP_VIEW / 2) {
  const next = Math.min(crop.min * 4, Math.max(crop.min, scale));
  // держим точку под пальцем/центром на месте
  crop.x = cx - ((cx - crop.x) * next) / crop.scale;
  crop.y = cy - ((cy - crop.y) * next) / crop.scale;
  crop.scale = next;
  cropClamp();
  $("#sc-zoom").value = String(crop.scale / crop.min);
  cropDraw();
}
async function decodeImage(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file);
    } catch {
      /* старый Safari — через <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
async function openCrop(file) {
  const img = await decodeImage(file);
  crop.img = img;
  crop.w = img.width || img.naturalWidth;
  crop.h = img.height || img.naturalHeight;
  if (!crop.w || !crop.h) throw new Error("Не удалось прочитать картинку");
  crop.min = Math.max(CROP_VIEW / crop.w, CROP_VIEW / crop.h);
  crop.scale = crop.min;
  crop.x = (CROP_VIEW - crop.w * crop.scale) / 2;
  crop.y = (CROP_VIEW - crop.h * crop.scale) / 2;
  crop.shape = form.shape;
  crop.pointers.clear();
  crop.pinch = null;
  $("#sc-zoom").value = "1";
  $("#sc-crop").showModal();
  cropDraw();
}
function cropExport() {
  const out = document.createElement("canvas");
  out.width = PHOTO_SIZE;
  out.height = PHOTO_SIZE;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#fff"; // JPEG без прозрачности
  ctx.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  ctx.imageSmoothingQuality = "high";
  const k = PHOTO_SIZE / CROP_VIEW;
  ctx.drawImage(crop.img, crop.x * k, crop.y * k, crop.w * crop.scale * k, crop.h * crop.scale * k);
  let q = 0.85;
  let data = out.toDataURL("image/jpeg", q);
  while (data.length > 90_000 && q > 0.45) {
    q -= 0.1;
    data = out.toDataURL("image/jpeg", q);
  }
  return data;
}
function canvasPoint(ev) {
  const r = $("#sc-crop-canvas").getBoundingClientRect();
  return { x: ((ev.clientX - r.left) * CROP_VIEW) / r.width, y: ((ev.clientY - r.top) * CROP_VIEW) / r.height };
}
function bindCrop() {
  const cv = $("#sc-crop-canvas");
  cv.addEventListener("pointerdown", (ev) => {
    cv.setPointerCapture(ev.pointerId);
    crop.pointers.set(ev.pointerId, canvasPoint(ev));
    if (crop.pointers.size === 2) {
      const [a, b] = [...crop.pointers.values()];
      crop.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: crop.scale };
    }
  });
  cv.addEventListener("pointermove", (ev) => {
    if (!crop.pointers.has(ev.pointerId)) return;
    const prev = crop.pointers.get(ev.pointerId);
    const p = canvasPoint(ev);
    crop.pointers.set(ev.pointerId, p);
    if (crop.pointers.size === 2 && crop.pinch) {
      const [a, b] = [...crop.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      cropZoomTo((crop.pinch.scale * dist) / (crop.pinch.dist || 1), (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    crop.x += p.x - prev.x;
    crop.y += p.y - prev.y;
    cropClamp();
    cropDraw();
  });
  const up = (ev) => {
    crop.pointers.delete(ev.pointerId);
    if (crop.pointers.size < 2) crop.pinch = null;
  };
  cv.addEventListener("pointerup", up);
  cv.addEventListener("pointercancel", up);
  cv.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const p = canvasPoint(ev);
      cropZoomTo(crop.scale * (ev.deltaY < 0 ? 1.08 : 1 / 1.08), p.x, p.y);
    },
    { passive: false },
  );
  $("#sc-zoom").addEventListener("input", (ev) => cropZoomTo(crop.min * Number(ev.target.value)));
  $("#sc-shape").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-shape]");
    if (!b) return;
    crop.shape = b.dataset.shape;
    cropDraw();
  });
  $("#sc-crop-ok").addEventListener("click", () => {
    pendingPhoto = { data: cropExport(), shape: crop.shape };
    form.shape = crop.shape;
    $("#sc-crop").close();
    renderFormPreview();
  });
}

// ---------- недельная сетка ----------
let selectedMid = null; // выбранная карточка (режим «нажать карточку → нажать ячейку»)
let openShiftId = null;
let LAST_CHECKS = null;
let pending = 0; // запросов в полёте
let tmpSeq = 0;

const managerById = (id) => STATE.managers.find((m) => Number(m.id) === Number(id));
const rowById = (id) => STATE.rows.find((r) => r.id === id);
function hoursOf(rowId, date) {
  const h = rowById(rowId)?.hours?.[isoWeekday(date)];
  return h ? { start: h[0], end: h[1] } : null;
}
function rowHasHours(row) {
  return !!row && Object.keys(row.hours || {}).length > 0;
}
/** Рабочий день филиала: по часам из настроек; если часы не заданы — пн–сб (как в Worker). */
function isWorkday(row, date) {
  if (!row || row.remote) return false;
  return rowHasHours(row) ? !!hoursOf(row.id, date) : isoWeekday(date) <= 6;
}
/** Дежурный по умолчанию (например, мастер), если в рабочий день на точку не поставлен менеджер. */
function fallbackFor(row, date) {
  return row?.fallback?.name && isWorkday(row, date) && !cellShifts(date, row.id).length ? row.fallback : null;
}
function fallbackChip(fb) {
  return `<div class="sc-fallback" title="По умолчанию, если менеджер не поставлен">
    <span class="sc-ava sc-ava-initials is-circle" style="width:26px;height:26px;font-size:10px;--ava-color:#9aa3ae">${esc(initials(fb.name))}</span>
    <span class="sc-shift-text"><b>${esc(fb.name)}</b><span>${esc(fb.role || "по умолчанию")}</span></span>
  </div>`;
}
function shiftTime(sh) {
  if (sh.start_time && sh.end_time) return { text: `${sh.start_time}–${sh.end_time}`, custom: true };
  const h = hoursOf(sh.branch_id, sh.date);
  return h ? { text: `${h.start}–${h.end}`, custom: false } : { text: "", custom: false };
}
function weekdayLabel(date) {
  return STATE.weekdays[isoWeekday(date) - 1];
}
function cellShifts(date, rowId) {
  return STATE.shifts.filter((s) => s.date === date && s.branch_id === rowId);
}

function shiftChip(sh, checks) {
  const m = managerById(sh.manager_id) || { id: sh.manager_id, name: "?", color: "#5d6b7c" };
  const t = shiftTime(sh);
  const conflict = checks?.shifts.has(String(sh.id));
  return `<div class="sc-shift${String(sh.id).startsWith("tmp") ? " is-pending" : ""}${conflict ? " is-conflict" : ""}" data-sid="${esc(sh.id)}" ${RIGHTS.lead ? 'data-drag="move"' : ""} style="--ava-color:${esc(m.color)}">
    ${avatarHtml(m, 26)}
    <span class="sc-shift-text"><b>${esc(m.name)}</b>${t.text ? `<span class="${t.custom ? "is-custom" : ""}">${esc(t.text)}</span>` : ""}</span>
  </div>`;
}

// ---------- проверки (предупреждения, не запрет) ----------
const HM = (t) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
/** Интервал смены в минутах; null — время неизвестно и это «удалённо» (не проверяем). */
function shiftInterval(sh) {
  if (sh.start_time && sh.end_time) return { a: HM(sh.start_time), b: HM(sh.end_time), known: true };
  const row = rowById(sh.branch_id);
  if (row?.remote) return null;
  const h = hoursOf(sh.branch_id, sh.date);
  return h ? { a: HM(h.start), b: HM(h.end), known: true } : { a: 0, b: 24 * 60, known: false };
}
function computeChecks() {
  const out = { items: [], cells: new Map(), shifts: new Set(), managers: new Set(), assumed: [] };
  if (!STATE?.week) return out;
  const dates = STATE.week.dates;
  const mark = (date, branch, text) => {
    const k = `${date}|${branch}`;
    if (!out.cells.has(k)) out.cells.set(k, []);
    out.cells.get(k).push(text);
  };
  // 1. один человек в один день в двух местах с пересекающимся временем
  for (const d of dates) {
    const byMgr = new Map();
    STATE.shifts.filter((x) => x.date === d).forEach((x) => {
      if (!byMgr.has(x.manager_id)) byMgr.set(x.manager_id, []);
      byMgr.get(x.manager_id).push(x);
    });
    for (const [mid, list] of byMgr) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const x = list[i];
          const y = list[j];
          const ix = shiftInterval(x);
          const iy = shiftInterval(y);
          if (!ix || !iy || !(ix.a < iy.b && iy.a < ix.b)) continue;
          const name = managerById(mid)?.name || "?";
          const tx = shiftTime(x).text || "весь день";
          const ty = shiftTime(y).text || "весь день";
          const text = `${name}: ${weekdayLabel(d)} ${ddmm(d)} — ${rowById(x.branch_id)?.name} (${tx}) и ${rowById(y.branch_id)?.name} (${ty})`;
          out.items.push({ kind: "overlap", text, date: d, branch: x.branch_id });
          mark(d, x.branch_id, `${name} в это время стоит и в другом месте`);
          mark(d, y.branch_id, `${name} в это время стоит и в другом месте`);
          out.shifts.add(String(x.id));
          out.shifts.add(String(y.id));
        }
      }
    }
  }
  // 2. рабочий день филиала без менеджера
  for (const b of STATE.settings.branches) {
    const configured = rowHasHours(b);
    if (!configured) out.assumed.push(b.name);
    for (const d of dates) {
      const workday = configured ? !!hoursOf(b.id, d) : isoWeekday(d) <= 6;
      if (!workday || cellShifts(d, b.id).length || b.fallback?.name) continue; // на точке дежурный по умолчанию
      out.items.push({ kind: "empty", text: `${b.name}: ${weekdayLabel(d)} ${ddmm(d)} — нет ни одного менеджера`, date: d, branch: b.id });
      mark(d, b.id, "Рабочий день, но нет ни одного менеджера");
    }
  }
  // 3. у менеджера в неделе нет ни одного выходного
  const days = new Map();
  STATE.shifts.forEach((x) => {
    if (!days.has(x.manager_id)) days.set(x.manager_id, new Set());
    days.get(x.manager_id).add(x.date);
  });
  for (const [mid, set] of days) {
    if (set.size < 7) continue;
    out.items.push({ kind: "nodayoff", text: `${managerById(mid)?.name || "?"}: нет ни одного выходного на неделе`, mid });
    out.managers.add(Number(mid));
  }
  return out;
}
const CHECK_ICONS = { overlap: "⇄", empty: "∅", nodayoff: "7/7" };
function renderChecks(checks) {
  const box = $("#sc-warn");
  if (!RIGHTS.lead) {
    box.hidden = true;
    return;
  }
  const n = checks.items.length;
  box.hidden = false;
  box.classList.toggle("is-ok", n === 0);
  if (!n) {
    box.innerHTML = '<span class="sc-warn-head">✓ Предупреждений нет</span>';
    return;
  }
  const word = n % 10 === 1 && n % 100 !== 11 ? "предупреждение" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "предупреждения" : "предупреждений";
  box.innerHTML = `<details ${n <= 6 ? "open" : ""}><summary class="sc-warn-head">⚠ ${n} ${word}</summary>
    <ul>${checks.items
      .map(
        (it) =>
          `<li><button type="button" class="sc-warn-item" ${it.date ? `data-goto="${it.date}|${esc(it.branch)}"` : `data-goto-m="${it.mid}"`}><span class="sc-warn-ico is-${it.kind}">${CHECK_ICONS[it.kind]}</span>${esc(it.text)}</button></li>`,
      )
      .join("")}</ul>
    ${checks.assumed.length ? `<p class="sc-muted">Часы не заданы (${esc(checks.assumed.join(", "))}) — рабочими считаю пн–сб. Задайте часы во вкладке «Настройки».</p>` : ""}
  </details>`;
}

function renderWeek() {
  if (!STATE.week) return;
  const checks = RIGHTS.lead ? computeChecks() : { items: [], cells: new Map(), shifts: new Set(), managers: new Set(), assumed: [] };
  LAST_CHECKS = checks;
  const dates = STATE.week.dates;
  const today = todayKey();
  $("#sc-week-label").textContent = weekLabel(dates[0]);
  const st = $("#sc-week-status");
  st.textContent = STATE.week.status === "approved" ? "Утверждено" : "Черновик";
  st.className = `sc-status ${STATE.week.status === "approved" ? "is-approved" : "is-draft"}`;
  const approved = STATE.week.status === "approved";
  $("#sc-approve").hidden = approved;
  $("#sc-to-draft").hidden = !approved;
  const ap = $("#sc-approved");
  ap.hidden = !approved;
  if (approved) {
    ap.textContent = `Утверждено: ${STATE.week.approved_by || "—"}, ${fmtDateTime(STATE.week.approved_at)}.${RIGHTS.lead ? " Изменения можно вносить — каждое попадает в историю." : ""}`;
  }
  renderChecks(checks);
  $$('[data-week="0"]').forEach((b) => (b.disabled = mondayKey(today) === dates[0]));

  // панель карточек (полный доступ)
  if (RIGHTS.lead) {
    const count = {};
    STATE.shifts.forEach((s) => (count[s.manager_id] = (count[s.manager_id] || 0) + 1));
    const group = (st) => STATE.managers.filter((m) => m.status === st);
    const chip = (m) => `<div class="sc-chip${Number(selectedMid) === Number(m.id) ? " is-selected" : ""}${checks.managers.has(Number(m.id)) ? " is-warn" : ""}" data-mid="${m.id}" data-drag="new" style="--ava-color:${esc(m.color)}">
        ${avatarHtml(m, 36)}<span class="sc-chip-name">${esc(m.name)}</span><span class="sc-chip-n" title="Смен на неделе">${count[m.id] || 0}</span>
      </div>`;
    const subs = group("substitute");
    $("#sc-side-list").innerHTML =
      group("active").map(chip).join("") +
      (subs.length ? `<span class="sc-side-sep">Подмены</span>${subs.map(chip).join("")}` : "") ||
      '<p class="sc-muted">Нет активных карточек — добавьте во вкладке «Менеджеры».</p>';
  }
  const pick = $("#sc-pick");
  const sel = selectedMid && managerById(selectedMid);
  pick.hidden = !sel;
  if (sel) pick.innerHTML = `${avatarHtml(sel, 28)} <span>Выбрана <b>${esc(sel.name)}</b> — нажмите на ячейку, чтобы поставить. </span><button type="button" class="sc-btn sc-btn-muted" data-unpick>Готово</button>`;

  const head = `<div class="sc-gh sc-gh-corner"></div>${dates
    .map((d) => `<div class="sc-gh${d === today ? " is-today" : ""}"><b>${weekdayLabel(d)}</b> ${ddmm(d)}</div>`)
    .join("")}`;
  const body = STATE.rows
    .map((row) => {
      const hint =
        (row.remote || rowHasHours(row) ? "" : '<span class="sc-muted">часы не заданы</span>') +
        (row.fallback?.name ? `<span class="sc-muted">по умолчанию: ${esc(row.fallback.name)}${row.fallback.role ? ` (${esc(row.fallback.role)})` : ""}</span>` : "");
      return `<div class="sc-rh${row.remote ? " is-remote" : ""}"><b>${esc(row.name)}</b>${hint}</div>${dates
        .map((d) => {
          const closed = !row.remote && rowHasHours(row) && !hoursOf(row.id, d);
          const warns = checks.cells.get(`${d}|${row.id}`);
          return `<div class="sc-cell${d === today ? " is-today" : ""}${closed ? " is-closed" : ""}${row.remote ? " is-remote" : ""}${warns ? " is-warn" : ""}" data-cell data-date="${d}" data-branch="${esc(row.id)}">
            ${warns ? `<span class="sc-cell-warn" title="${esc(warns.join("; "))}">⚠</span>` : ""}
            ${cellShifts(d, row.id).map((x) => shiftChip(x, checks)).join("")}${fallbackFor(row, d) ? fallbackChip(row.fallback) : ""}${closed ? '<span class="sc-closed">выходной</span>' : ""}
          </div>`;
        })
        .join("")}`;
    })
    .join("");
  $("#sc-grid").innerHTML = head + body;
  $("#sc-week").classList.toggle("is-view", !RIGHTS.lead);
  if (!RIGHTS.lead && !STATE.shifts.length) {
    $("#sc-grid").insertAdjacentHTML("beforeend", '<p class="sc-muted sc-grid-empty">На этой неделе у вас нет смен.</p>');
  }
}

function setSaving(delta) {
  pending = Math.max(0, pending + delta);
  $("#sc-saving").hidden = pending === 0;
}
/** Изменение смены: сразу показываем, потом заменяем ответом облака; при ошибке — перечитываем неделю. */
async function shiftMutation(localChange, method, path, body) {
  localChange();
  renderWeek();
  setSaving(1);
  try {
    const data = await api(method, withWeek(path), body);
    setSaving(-1);
    if (pending === 0) {
      applyState(data);
      renderAll();
    }
    return data;
  } catch (e) {
    setSaving(-1);
    showError(e);
    try {
      applyState(await api("GET", withWeek("/schedule/state")));
    } catch {
      /* останется локальное состояние */
    }
    renderAll();
    return null;
  }
}
function flash(text, info = false) {
  const b = $("#sc-banner");
  b.hidden = false;
  b.textContent = text;
  b.classList.toggle("is-info", info);
  clearTimeout(flash.t);
  flash.t = setTimeout(() => {
    b.hidden = true;
    b.classList.remove("is-info");
  }, 3500);
}
function addShift(mid, date, branchId) {
  if (cellShifts(date, branchId).some((s) => Number(s.manager_id) === Number(mid))) {
    flash(`${managerById(mid)?.name || "Менеджер"} уже стоит в этой ячейке`);
    return;
  }
  const tmp = { id: `tmp${++tmpSeq}`, date, branch_id: branchId, manager_id: Number(mid), start_time: null, end_time: null };
  shiftMutation(() => STATE.shifts.push(tmp), "POST", "/schedule/shifts", { date, branch_id: branchId, manager_id: Number(mid) });
}
function moveShift(sid, date, branchId) {
  const sh = STATE.shifts.find((s) => String(s.id) === String(sid));
  if (!sh || String(sh.id).startsWith("tmp")) return;
  if (sh.date === date && sh.branch_id === branchId) return;
  if (cellShifts(date, branchId).some((s) => Number(s.manager_id) === Number(sh.manager_id))) {
    flash(`${managerById(sh.manager_id)?.name || "Менеджер"} уже стоит в этой ячейке`);
    return;
  }
  shiftMutation(
    () => {
      sh.date = date;
      sh.branch_id = branchId;
      if (!STATE.week.dates.includes(date)) STATE.shifts = STATE.shifts.filter((s) => s !== sh);
    },
    "PATCH",
    `/schedule/shifts/${sid}`,
    { date, branch_id: branchId },
  );
}
function removeShift(sid) {
  if (String(sid).startsWith("tmp")) return;
  shiftMutation(() => (STATE.shifts = STATE.shifts.filter((s) => String(s.id) !== String(sid))), "POST", `/schedule/shifts/${sid}/delete`);
}

// ---------- перетаскивание: мышь и палец (Pointer Events) ----------
const drag = { el: null, kind: null, id: null, x0: 0, y0: 0, pid: null, touch: false, started: false, timer: null, ghost: null, over: null };
let suppressClickUntil = 0;

function dropTargetAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const cell = el.closest("[data-cell]");
  if (cell) return { type: "cell", el: cell };
  if (el.closest("#sc-side")) return { type: "side", el: $("#sc-side") };
  return null;
}
function dragStart() {
  drag.started = true;
  const r = drag.el.getBoundingClientRect();
  const g = drag.el.cloneNode(true);
  g.classList.add("sc-ghost");
  g.style.width = `${Math.min(r.width, 200)}px`;
  // слой на весь экран с обрезкой: «призрак» у края не расширяет страницу на телефоне
  let layer = $("#sc-drag-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "sc-drag-layer";
    document.body.appendChild(layer);
  }
  layer.appendChild(g);
  drag.ghost = g;
  drag.el.classList.add("is-dragging");
  document.body.classList.add("sc-is-dragging");
  if (drag.touch) navigator.vibrate?.(15);
  dragMove(drag.x0, drag.y0);
}
function dragMove(x, y) {
  drag.ghost.style.transform = `translate(${x - 20}px, ${y - 20}px)`;
  const t = dropTargetAt(x, y);
  const over = t?.el || null;
  if (over !== drag.over) {
    drag.over?.classList.remove("is-over");
    over?.classList.add("is-over");
    drag.over = over;
  }
  // автопрокрутка у краёв: сетка по горизонтали, страница по вертикали
  const wrap = $("#sc-gridwrap");
  const wr = wrap.getBoundingClientRect();
  if (y > wr.top && y < wr.bottom) {
    if (x > wr.right - 40) wrap.scrollLeft += 14;
    else if (x < wr.left + 40) wrap.scrollLeft -= 14;
  }
  if (y > window.innerHeight - 50) window.scrollBy(0, 12);
  else if (y < 50) window.scrollBy(0, -12);
}
function dragEnd(x, y, cancelled) {
  clearTimeout(drag.timer);
  if (drag.started) {
    const t = cancelled ? null : dropTargetAt(x, y);
    drag.over?.classList.remove("is-over");
    drag.ghost?.remove();
    drag.el?.classList.remove("is-dragging");
    document.body.classList.remove("sc-is-dragging");
    suppressClickUntil = Date.now() + 80; // только «хвостовой» клик после отпускания
    if (t?.type === "cell") {
      const { date, branch } = t.el.dataset;
      if (drag.kind === "new") addShift(drag.id, date, branch);
      else moveShift(drag.id, date, branch);
    } else if (t?.type === "side" && drag.kind === "move") removeShift(drag.id);
  }
  Object.assign(drag, { el: null, started: false, ghost: null, over: null, pid: null, timer: null });
}

async function copyWeek(mode) {
  try {
    const data = await api("POST", withWeek(`/schedule/weeks/${WEEK}/copy`), mode ? { mode } : {});
    applyState(data);
    renderAll();
    const c = data.copied || {};
    flash(`Скопировано смен: ${c.added || 0}${c.removed ? `, заменено: ${c.removed}` : ""}${c.skipped ? `, пропущено: ${c.skipped} (уже стоят или карточка «Не работает»)` : ""}`, true);
  } catch (e) {
    if (e.code === "not_empty") {
      $("#sc-copy-text").textContent = `${e.message} «Заменить» — текущие смены уберутся и встанут смены прошлой недели. «Добавить» — к текущим добавятся недостающие.`;
      $("#sc-copy-dlg").showModal();
    } else showError(e);
  }
}

function bindWeek() {
  $("#sc-copy").addEventListener("click", () => copyWeek(null));
  $("#sc-copy-dlg").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-copy-mode]");
    if (!b) return;
    $("#sc-copy-dlg").close();
    copyWeek(b.dataset.copyMode);
  });
  $("#sc-approve").addEventListener("click", async () => {
    const n = LAST_CHECKS?.items.length || 0;
    if (n && !window.confirm(`Есть предупреждения: ${n}. Всё равно утвердить неделю?`)) return;
    try {
      await mutate("POST", `/schedule/weeks/${WEEK}/approve`, {});
      flash("Неделя утверждена", true);
    } catch (e) {
      showError(e);
    }
  });
  $("#sc-to-draft").addEventListener("click", async () => {
    if (!window.confirm("Вернуть неделю в черновик?")) return;
    try {
      await mutate("POST", `/schedule/weeks/${WEEK}/draft`, {});
    } catch (e) {
      showError(e);
    }
  });
  $("#sc-warn").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-goto], [data-goto-m]");
    if (!b) return;
    const el = b.dataset.goto
      ? $(`[data-cell][data-date="${b.dataset.goto.split("|")[0]}"][data-branch="${b.dataset.goto.split("|")[1]}"]`)
      : $(`#sc-side-list [data-mid="${b.dataset.gotoM}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    el.classList.remove("is-flash");
    void el.offsetWidth;
    el.classList.add("is-flash");
  });
  $$("[data-week]").forEach((b) =>
    b.addEventListener("click", async () => {
      const d = Number(b.dataset.week);
      WEEK = d === 0 ? mondayKey(todayKey()) : addDaysKey(WEEK, d * 7);
      history.replaceState(null, "", `#week=${WEEK}`);
      selectedMid = null;
      try {
        applyState(await api("GET", withWeek("/schedule/state")));
        renderAll();
      } catch (e) {
        showError(e);
      }
    }),
  );

  document.addEventListener("pointerdown", (ev) => {
    if (!RIGHTS.lead || ev.button > 0) return;
    const el = ev.target.closest("[data-drag]");
    if (!el) return;
    Object.assign(drag, {
      el,
      kind: el.dataset.drag,
      id: el.dataset.drag === "new" ? el.dataset.mid : el.dataset.sid,
      x0: ev.clientX,
      y0: ev.clientY,
      pid: ev.pointerId,
      touch: ev.pointerType !== "mouse",
      started: false,
    });
    // палец: держать ~0,25 с, иначе это прокрутка; мышь — сдвинуть на несколько пикселей
    if (drag.touch) drag.timer = setTimeout(() => drag.el && dragStart(), 250);
  });
  document.addEventListener("pointermove", (ev) => {
    if (!drag.el || ev.pointerId !== drag.pid) return;
    const dist = Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0);
    if (!drag.started) {
      if (drag.touch) {
        if (dist > 8) dragEnd(0, 0, true); // палец поехал раньше — прокрутка
      } else if (dist > 5) dragStart();
      return;
    }
    ev.preventDefault();
    dragMove(ev.clientX, ev.clientY);
  });
  document.addEventListener("pointerup", (ev) => drag.el && ev.pointerId === drag.pid && dragEnd(ev.clientX, ev.clientY, false));
  document.addEventListener("pointercancel", (ev) => drag.el && ev.pointerId === drag.pid && dragEnd(0, 0, true));
  // пока тащим пальцем — страница не прокручивается
  document.addEventListener("touchmove", (ev) => drag.started && ev.preventDefault(), { passive: false });
  document.addEventListener("contextmenu", (ev) => ev.target.closest?.("[data-drag]") && ev.preventDefault());

  // нажатия: карточка → ячейка; смена → окно смены
  $("#sc-panel-week").addEventListener("click", (ev) => {
    if (Date.now() < suppressClickUntil || !RIGHTS.lead) return;
    if (ev.target.closest("[data-unpick]")) {
      selectedMid = null;
      renderWeek();
      return;
    }
    const chip = ev.target.closest("[data-mid]");
    if (chip) {
      selectedMid = Number(selectedMid) === Number(chip.dataset.mid) ? null : Number(chip.dataset.mid);
      renderWeek();
      return;
    }
    const cell = ev.target.closest("[data-cell]");
    const sh = ev.target.closest("[data-sid]");
    if (selectedMid && cell) {
      addShift(selectedMid, cell.dataset.date, cell.dataset.branch);
      return;
    }
    if (sh && !String(sh.dataset.sid).startsWith("tmp")) openShift(sh.dataset.sid);
  });

  // окно смены
  $("#sc-shift-reset").addEventListener("click", () => {
    $("#sc-shift-form [name=start_time]").value = "";
    $("#sc-shift-form [name=end_time]").value = "";
  });
  $("#sc-shift-del").addEventListener("click", () => {
    const id = openShiftId;
    $("#sc-shift").close();
    removeShift(id);
  });
  $("#sc-shift-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const sh = STATE.shifts.find((s) => String(s.id) === String(openShiftId));
    if (!sh) return $("#sc-shift").close();
    const f = ev.currentTarget;
    const body = {};
    const start = f.start_time.value || null;
    const end = f.end_time.value || null;
    if ((start || null) !== (sh.start_time || null) || (end || null) !== (sh.end_time || null)) {
      body.start_time = start;
      body.end_time = end;
    }
    if (f.date.value !== sh.date || f.branch_id.value !== sh.branch_id) {
      if (cellShifts(f.date.value, f.branch_id.value).some((s) => s !== sh && Number(s.manager_id) === Number(sh.manager_id))) {
        $("#sc-shift-err").hidden = false;
        $("#sc-shift-err").textContent = "Этот менеджер уже стоит в выбранной ячейке";
        return;
      }
      body.date = f.date.value;
      body.branch_id = f.branch_id.value;
    }
    if (!Object.keys(body).length) return $("#sc-shift").close();
    try {
      await api("PATCH", withWeek(`/schedule/shifts/${sh.id}`), body).then((data) => {
        applyState(data);
        renderAll();
      });
      $("#sc-shift").close();
    } catch (e) {
      $("#sc-shift-err").hidden = false;
      $("#sc-shift-err").textContent = e.message || String(e);
    }
  });
}

function openShift(sid) {
  const sh = STATE.shifts.find((s) => String(s.id) === String(sid));
  if (!sh) return;
  openShiftId = sh.id;
  const m = managerById(sh.manager_id) || { name: "?", color: "#5d6b7c" };
  const row = rowById(sh.branch_id);
  $("#sc-shift-who").innerHTML = `${avatarHtml(m, 40)}<span><b>${esc(m.name)}</b><span class="sc-muted">${esc(row?.name || sh.branch_id)} · ${weekdayLabel(sh.date)} ${ddmm(sh.date)}</span></span>`;
  const h = hoursOf(sh.branch_id, sh.date);
  $("#sc-shift-default").textContent = row?.remote
    ? "Удалённо: время необязательно."
    : h
      ? `Часы филиала в этот день: ${h.start}–${h.end}. Оставьте поля пустыми, если смена на весь день.`
      : "Часы филиала на этот день не заданы (вкладка «Настройки»). Можно указать время смены.";
  const f = $("#sc-shift-form");
  f.start_time.value = sh.start_time || "";
  f.end_time.value = sh.end_time || "";
  $("#sc-shift-date").innerHTML = STATE.week.dates
    .map((d) => `<option value="${d}">${weekdayLabel(d)} ${ddmm(d)}</option>`)
    .join("");
  $("#sc-shift-date").value = sh.date;
  $("#sc-shift-branch").innerHTML = STATE.rows.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("");
  $("#sc-shift-branch").value = sh.branch_id;
  $("#sc-shift-err").hidden = true;
  $("#sc-shift").showModal();
}

// ---------- настройки: филиалы и часы ----------
let settingsDirty = false;
function renderSettings() {
  const f = $("#sc-settings-form");
  if (!RIGHTS.lead || !STATE?.settings) {
    f.innerHTML = "";
    return;
  }
  f.innerHTML =
    STATE.settings.branches
      .map(
        (b) => `<fieldset class="sc-branch" data-bid="${esc(b.id)}">
        <label>Филиал <input type="text" class="sc-input" data-bname value="${esc(b.name)}" maxlength="60" /></label>
        <div class="sc-hours">${STATE.weekdays
          .map((wd, i) => {
            const h = b.hours?.[i + 1];
            return `<div class="sc-hours-row" data-day="${i + 1}">
              <label class="sc-check"><input type="checkbox" data-on ${h ? "checked" : ""} /> ${wd}</label>
              <input type="time" class="sc-input" data-s value="${h ? h[0] : ""}" step="900" ${h ? "" : "disabled"} />
              <span>–</span>
              <input type="time" class="sc-input" data-e value="${h ? h[1] : ""}" step="900" ${h ? "" : "disabled"} />
            </div>`;
          })
          .join("")}</div>
        <button type="button" class="sc-btn sc-btn-muted" data-copy-mon>Как в понедельник на все рабочие дни</button>
        <div class="sc-time-row">
          <label>По умолчанию на точке <input type="text" class="sc-input" data-fb-name value="${esc(b.fallback?.name || "")}" maxlength="60" placeholder="Имя (если менеджер не поставлен)" /></label>
          <label>Кто это <input type="text" class="sc-input" data-fb-role value="${esc(b.fallback?.role || "")}" maxlength="40" placeholder="например, мастер" /></label>
        </div>
      </fieldset>`,
      )
      .join("") +
    `<p class="sc-err" id="sc-settings-err" hidden></p>
     <div class="sc-form-actions"><button type="submit" class="sc-btn">Сохранить</button></div>`;
}
function bindSettings() {
  const f = $("#sc-settings-form");
  f.addEventListener("input", () => (settingsDirty = true));
  f.addEventListener("change", (ev) => {
    settingsDirty = true;
    if (ev.target.matches("[data-on]")) {
      const row = ev.target.closest("[data-day]");
      $$("input[type=time]", row).forEach((i) => (i.disabled = !ev.target.checked));
      if (ev.target.checked && !$("[data-s]", row).value) {
        const mon = ev.target.closest("[data-bid]").querySelector('[data-day="1"]');
        $("[data-s]", row).value = $("[data-s]", mon).value || "10:00";
        $("[data-e]", row).value = $("[data-e]", mon).value || "19:00";
      }
    }
  });
  f.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-copy-mon]");
    if (!b) return;
    const fs = b.closest("[data-bid]");
    const mon = fs.querySelector('[data-day="1"]');
    $$("[data-day]", fs).forEach((row) => {
      if (!$("[data-on]", row).checked) return;
      $("[data-s]", row).value = $("[data-s]", mon).value;
      $("[data-e]", row).value = $("[data-e]", mon).value;
    });
    settingsDirty = true;
  });
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const branches = $$("[data-bid]", f).map((fs) => {
      const hours = {};
      $$("[data-day]", fs).forEach((row) => {
        if ($("[data-on]", row).checked) hours[row.dataset.day] = [$("[data-s]", row).value, $("[data-e]", row).value];
      });
      return {
        id: fs.dataset.bid,
        name: $("[data-bname]", fs).value,
        hours,
        fallback: { name: $("[data-fb-name]", fs).value, role: $("[data-fb-role]", fs).value },
      };
    });
    const err = $("#sc-settings-err");
    err.hidden = true;
    try {
      settingsDirty = false;
      await mutate("PUT", "/schedule/settings", { branches });
      flash("Часы работы сохранены", true);
    } catch (e) {
      settingsDirty = true;
      err.hidden = false;
      err.textContent = e.message || String(e);
    }
  });
}

// ---------- «Сегодня»: кто где работает в выбранный день ----------
let DAY = null; // показанный день, ГГГГ-ММ-ДД
async function loadToday() {
  if (!DAY) DAY = todayKey();
  const box = $("#sc-today");
  const d = new Date(`${DAY}T12:00:00`);
  const label = d.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
  $("#sc-today-label").textContent = DAY === todayKey() ? `Сегодня, ${label}` : label[0].toUpperCase() + label.slice(1);
  $$('[data-day="0"]').forEach((b) => (b.disabled = DAY === todayKey()));
  box.innerHTML = '<p class="sc-muted">Загрузка…</p>';
  let entries;
  try {
    // та же функция, что для других модулей (shared/schedule-api.js)
    entries = await window.JarvisSchedule.getSchedule(DAY, DAY, { includeDraft: true });
  } catch (e) {
    box.innerHTML = `<p class="sc-err">${esc(e.message || e)}</p>`;
    return;
  }
  const st = $("#sc-today-status");
  const real = entries.filter((e) => !e.default); // дежурный по умолчанию не влияет на статус недели
  const draft = real.some((e) => e.week_status !== "approved");
  st.hidden = !real.length;
  st.textContent = draft ? "Черновик — неделя ещё не утверждена" : "Утверждено";
  st.className = `sc-status ${draft ? "is-draft" : "is-approved"}`;
  if (!RIGHTS.lead) {
    box.innerHTML = entries.length
      ? entries.map((e) => todayPerson(e, true)).join("")
      : `<article class="card sc-today-off"><h3>Выходной</h3><p class="sc-muted">В этот день у вас нет смен.</p></article>`;
    return;
  }
  box.innerHTML = STATE.rows
    .map((row) => {
      const list = entries.filter((e) => e.branch_id === row.id);
      if (row.remote && !list.length) return "";
      const h = row.remote ? null : hoursOf(row.id, DAY);
      const closed = !row.remote && rowHasHours(row) && !h;
      return `<article class="card sc-today-branch${row.remote ? " is-remote" : ""}${!list.length && !closed ? " is-empty" : ""}">
        <div class="sc-today-head"><h3>${esc(row.name)}</h3><span class="sc-muted">${closed ? "выходной" : h ? `${h.start}–${h.end}` : row.remote ? "" : "часы не заданы"}</span></div>
        <div class="sc-today-people">${list.length ? list.map((e) => todayPerson(e)).join("") : `<p class="sc-muted">${closed ? "Филиал не работает" : "Никого нет"}</p>`}</div>
      </article>`;
    })
    .join("");
}
function todayPerson(e, withPlace = false) {
  const m = (e.manager_id && managerById(e.manager_id)) || { id: e.manager_id, name: e.manager_name || "?", color: e.color || "#9aa3ae" };
  const time = e.start ? `${e.start}–${e.end}` : "";
  return `<div class="sc-today-person${e.default ? " is-default" : ""}" style="--ava-color:${esc(m.color)}">
    ${avatarHtml(m, 92)}
    <b>${esc(m.name)}</b>
    ${e.default ? `<span class="sc-muted">${esc(e.role || "")}${e.role ? " · " : ""}по умолчанию</span>` : ""}
    ${withPlace ? `<span>${esc(e.branch_name)}</span>` : ""}
    ${time ? `<span class="${e.custom_time ? "is-custom" : "sc-muted"}">${esc(time)}</span>` : ""}
  </div>`;
}

// ---------- «По менеджеру»: неделя одного человека ----------
let personId = null;
function renderPerson() {
  if (!STATE?.week) return;
  $("#sc-person-week").textContent = weekLabel(STATE.week.dates[0]);
  const box = $("#sc-person");
  const sel = $("#sc-person-select");
  const list = STATE.managers.filter((m) => m.status !== "inactive" || STATE.shifts.some((s) => Number(s.manager_id) === Number(m.id)));
  if (RIGHTS.lead) {
    if (!personId || !list.some((m) => Number(m.id) === Number(personId))) personId = list[0]?.id ?? null;
    sel.innerHTML = list.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("");
    if (personId) sel.value = String(personId);
  } else personId = STATE.me;
  const m = managerById(personId);
  if (!m) {
    box.innerHTML = `<p class="sc-muted">${RIGHTS.lead ? "Нет карточек менеджеров." : "Ваш логин не привязан к карточке менеджера. Обратитесь к Але."}</p>`;
    return;
  }
  const mine = STATE.shifts.filter((s) => Number(s.manager_id) === Number(m.id));
  const workDays = new Set(mine.map((s) => s.date)).size;
  let minutes = 0;
  let unknown = 0;
  mine.forEach((s) => {
    const iv = shiftInterval(s);
    if (iv?.known) minutes += iv.b - iv.a;
    else unknown++;
  });
  const hours = Math.round((minutes / 60) * 10) / 10;
  const today = todayKey();
  box.innerHTML = `<article class="card">
    <div class="sc-person-head">${avatarHtml(m, 64)}<div><h3>${esc(m.name)}</h3><span class="sc-muted">${esc(STATE.statuses[m.status] || m.status)}</span></div></div>
    <div class="sc-person-kpis">
      <div class="sc-kpi"><b>${mine.length}</b><span>смен</span></div>
      <div class="sc-kpi"><b>${workDays}</b><span>рабочих дней</span></div>
      <div class="sc-kpi${7 - workDays === 0 ? " is-warn" : ""}"><b>${7 - workDays}</b><span>выходных</span></div>
      <div class="sc-kpi"><b>${String(hours).replace(".", ",")}</b><span>часов${unknown ? ` (+${unknown} без времени)` : ""}</span></div>
    </div>
    <div class="sc-person-days">${STATE.week.dates
      .map((d) => {
        const ds = mine.filter((s) => s.date === d);
        return `<div class="sc-person-day${d === today ? " is-today" : ""}${ds.length ? "" : " is-off"}">
          <span class="sc-person-date"><b>${weekdayLabel(d)}</b> ${ddmm(d)}</span>
          <span class="sc-person-shifts">${
            ds.length
              ? ds
                  .map((s) => {
                    const t = shiftTime(s);
                    return `<span class="sc-person-shift${LAST_CHECKS?.shifts.has(String(s.id)) ? " is-conflict" : ""}"><b>${esc(rowById(s.branch_id)?.name || s.branch_id)}</b>${t.text ? ` <span class="${t.custom ? "is-custom" : "sc-muted"}">${esc(t.text)}</span>` : ""}</span>`;
                  })
                  .join("")
              : '<span class="sc-muted">выходной</span>'
          }</span>
        </div>`;
      })
      .join("")}</div>
  </article>`;
}

// ---------- «История» ----------
const ACTION_LABELS = {
  shift_add: "Смена добавлена",
  shift_move: "Смена перенесена",
  shift_time: "Время смены",
  shift_remove: "Смена убрана",
  week_copy: "Скопирована неделя",
  week_approve: "Неделя утверждена",
  week_draft: "Неделя в черновик",
  settings: "Настройки филиалов",
  manager_add: "Новая карточка",
  manager_edit: "Карточка изменена",
  manager_photo: "Фото",
  manager_delete: "Карточка удалена",
};
const FIELD_LABELS = { name: "имя", color: "цвет", status: "статус", login: "логин", photo_shape: "форма фото", sort: "порядок" };
let HISTORY = { items: [], more: false, loaded: false };
function historyQuery(beforeId) {
  const q = new URLSearchParams();
  if ($("#sc-h-week").value === "week" && WEEK) q.set("week", WEEK);
  if ($("#sc-h-manager").value) q.set("manager_id", $("#sc-h-manager").value);
  if ($("#sc-h-action").value) q.set("action", $("#sc-h-action").value);
  if (beforeId) q.set("before_id", beforeId);
  return `/schedule/log?${q}`;
}
async function loadHistory(more = false) {
  if (!RIGHTS.lead) return;
  const box = $("#sc-history");
  if (!more) box.innerHTML = '<p class="sc-muted">Загрузка…</p>';
  try {
    const last = more ? HISTORY.items[HISTORY.items.length - 1]?.id : null;
    const data = await api("GET", historyQuery(last));
    HISTORY = { items: more ? [...HISTORY.items, ...(data.items || [])] : data.items || [], more: !!data.more, loaded: true };
    renderHistory();
  } catch (e) {
    box.innerHTML = `<p class="sc-err">${esc(e.message || e)}</p>`;
  }
}
function parseJson(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
function historyDetails(l) {
  if (l.action === "manager_edit") {
    const b = parseJson(l.before_json) || {};
    const a = parseJson(l.after_json) || {};
    return Object.keys(a)
      .map((k) => {
        const fmt = (v) => (k === "status" ? STATE.statuses[v] || v : v === null || v === "" ? "—" : v);
        return `${FIELD_LABELS[k] || k}: ${esc(fmt(b[k]))} → ${esc(fmt(a[k]))}`;
      })
      .join("; ");
  }
  return "";
}
function renderHistory() {
  const sel = $("#sc-h-manager");
  const cur = sel.value;
  sel.innerHTML = `<option value="">Все менеджеры</option>${STATE.managers.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}`;
  sel.value = cur;
  const box = $("#sc-history");
  if (!HISTORY.items.length) {
    box.innerHTML = '<p class="sc-muted">Изменений пока нет.</p>';
  } else {
    box.innerHTML = `<div class="sc-hlist">${HISTORY.items
      .map((l) => {
        const det = historyDetails(l);
        return `<div class="sc-hrow">
          <span class="sc-hwhen">${fmtDateTime(l.at)}</span>
          <span class="sc-hwho">${esc(l.login || "—")}</span>
          <span class="sc-hwhat"><b>${esc(ACTION_LABELS[l.action] || l.action)}</b>${l.after_approval ? ' <span class="sc-hbadge">после утверждения</span>' : ""}
            <span>${esc(l.text || "")}</span>${det ? `<span class="sc-muted">${det}</span>` : ""}</span>
        </div>`;
      })
      .join("")}</div>`;
  }
  $("#sc-h-more").hidden = !HISTORY.more;
}
function bindViews() {
  $$("[data-day]").forEach((b) =>
    b.addEventListener("click", () => {
      const d = Number(b.dataset.day);
      DAY = d === 0 ? todayKey() : addDaysKey(DAY || todayKey(), d);
      loadToday();
    }),
  );
  $("#sc-person-select").addEventListener("change", (ev) => {
    personId = Number(ev.target.value);
    renderPerson();
  });
  ["#sc-h-week", "#sc-h-manager", "#sc-h-action"].forEach((s) => $(s).addEventListener("change", () => loadHistory()));
  $("#sc-h-more").addEventListener("click", () => loadHistory(true));
}

// ---------- отрисовка и события ----------
function renderAll() {
  if (!STATE) return;
  renderManagers();
  renderWeek();
  renderPerson();
  if (!settingsDirty) renderSettings();
  // история — одним запросом, даже если отрисовка шла дважды подряд (данные, потом фото)
  if (activeTab === "history") {
    clearTimeout(renderAll.h);
    renderAll.h = setTimeout(() => loadHistory(), 60);
  } else HISTORY.loaded = false;
}
function setTab(tab) {
  if ((tab === "settings" || tab === "history") && !RIGHTS.lead) tab = "week";
  activeTab = tab;
  $$(".mod-tab[data-sctab]").forEach((b) => b.classList.toggle("is-active", b.dataset.sctab === tab));
  $$(".sc-panel").forEach((p) => (p.hidden = p.id !== `sc-panel-${tab}`));
  try {
    localStorage.setItem("jarvis.pages.schedule.tab", tab);
  } catch {
    /* нет хранилища — не страшно */
  }
  if (!STATE) return;
  if (tab === "week" || tab === "person") refreshQuiet();
  if (tab === "today") refreshQuiet().then(loadToday); // часы филиалов и карточки — свежие
  if (tab === "history" && !HISTORY.loaded) loadHistory();
}

function bind() {
  $$(".mod-tab[data-sctab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.sctab)));
  bindWeek();
  bindViews();
  bindSettings();
  $("#sc-add").addEventListener("click", () => openForm(null));
  $("#sc-managers").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-edit]");
    if (!b || !RIGHTS.lead) return;
    const m = STATE.managers.find((x) => String(x.id) === b.dataset.edit);
    if (m) openForm(m);
  });
  document.addEventListener("click", (ev) => {
    const c = ev.target.closest("[data-close]");
    if (c) c.closest("dialog")?.close();
  });
  $("#sc-form [name=name]").addEventListener("input", renderFormPreview);
  $("#sc-status").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-status]");
    if (!b) return;
    form.status = b.dataset.status;
    renderFormControls();
  });
  $("#sc-swatches").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-color]");
    if (!b) return;
    form.color = b.dataset.color;
    renderFormControls();
  });
  $("#sc-swatches").addEventListener("change", (ev) => {
    if (ev.target.id !== "sc-color") return;
    form.color = ev.target.value.toLowerCase();
    renderFormControls();
  });
  $("#sc-file").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    try {
      await openCrop(file);
    } catch (e) {
      $("#sc-err").hidden = false;
      $("#sc-err").textContent = `Фото: ${e.message || e}`;
    }
  });
  $("#sc-photo-del").addEventListener("click", () => {
    pendingPhoto = editing?.photo_at ? null : undefined;
    renderFormPreview();
  });
  $("#sc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = $("#sc-err");
    err.hidden = true;
    $("#sc-save").disabled = true;
    try {
      await saveForm();
      $("#sc-sheet").close();
    } catch (e) {
      err.hidden = false;
      err.textContent = e.message || String(e);
    } finally {
      $("#sc-save").disabled = false;
    }
  });
  $("#sc-delete").addEventListener("click", async () => {
    if (!editing) return;
    if (!window.confirm(`Удалить карточку «${editing.name}»? Если человек больше не работает, лучше поставить статус «Не работает».`)) return;
    try {
      await mutate("POST", `/schedule/managers/${editing.id}/delete`);
      $("#sc-sheet").close();
    } catch (e) {
      $("#sc-err").hidden = false;
      $("#sc-err").textContent = e.message || String(e);
    }
  });
  bindCrop();
}

document.addEventListener("DOMContentLoaded", async () => {
  const a = auth();
  if (!a?.session?.() || !a.hasAccess(a.session().access, "processes.schedule")) return;
  loadPhotoCache();
  const fromHash = (location.hash.match(/week=(\d{4}-\d{2}-\d{2})/) || [])[1];
  WEEK = mondayKey(fromHash || todayKey());
  bind();
  let saved = "";
  try {
    saved = localStorage.getItem("jarvis.pages.schedule.tab") || "";
  } catch {
    saved = "";
  }
  setTab(["week", "today", "person", "history", "managers", "settings"].includes(saved) ? saved : "week");
  await loadAll();
  setTab(activeTab); // права известны только после загрузки
});

// для отладки и будущих видов
window.JarvisScheduleUi = { avatarHtml, initials, fmtDateTime };
