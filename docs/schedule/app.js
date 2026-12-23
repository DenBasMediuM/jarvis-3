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
function showError(e) {
  const banner = $("#sc-banner");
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
  };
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
    const data = await api("GET", "/schedule/state");
    $("#sc-banner").hidden = true;
    $("#sc-meta").textContent = RIGHTS.lead || data.rights?.lead ? "Полный доступ" : "Просмотр своего расписания";
    await refresh(data);
  } catch (err) {
    showError(`Не удалось загрузить: ${err.message || err}`);
    $("#sc-meta").textContent = "Ошибка загрузки";
  }
}

async function mutate(method, path, body) {
  const data = await api(method, path, body);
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
  await refresh(await api("GET", "/schedule/state"));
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

// ---------- отрисовка и события ----------
function renderAll() {
  if (!STATE) return;
  renderManagers();
}

function bind() {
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
  bind();
  await loadAll();
});

// для отладки и будущих видов сетки
window.JarvisScheduleUi = { avatarHtml, initials, fmtDateTime };
