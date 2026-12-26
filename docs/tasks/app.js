/* Распределение задач (только processes.tasks): кто что делает, через какой раздел витрины, выданы ли права,
   пользуется ли человек разделом (монитор Jarvis, 14 дней). Данные — GET /tasks Worker'а. */
(() => {
  const $ = (s, root = document) => root.querySelector(s);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const auth = () => window.JarvisVitrineAuth;

  const FREQ = { day: "каждый день", week: "раз в неделю", month: "раз в месяц", event: "по событию" };
  const STATUS = {
    ok: { label: "работает", cls: "is-ok" },
    idle: { label: "не пользуется", cls: "is-idle" },
    noright: { label: "нет права", cls: "is-noright" },
    nouser: { label: "нет исполнителя", cls: "is-noright" },
    out: { label: "вне витрины", cls: "is-out" },
  };
  // «Полный доступ» раздела — отдельное право, которое тоже открывает раздел
  const LEAD = {
    "processes.outsource": "processes.outsource_lead",
    "processes.clients": "processes.clients_lead",
    "processes.diag": "processes.diag_lead",
    "processes.tech": "processes.tech_lead",
    "processes.schedule": "processes.schedule_lead",
    "processes.reviews": "processes.reviews_lead",
  };
  // Под каким названием раздел пишется в журнале монитора Jarvis (кроме названия пункта меню)
  const AREA_ALIAS = { "processes.schedule": ["Расписание"], "processes.monitor_jarvis": ["Монитор СЦ"] };
  const PALETTE = ["#0f6e56", "#2f6fb3", "#7a5af8", "#c0267f", "#b26a00", "#229ed9", "#5d6b7c", "#15803d"];

  let DATA = null;
  let MODULES = [];
  let EDIT = null; // id задачи в форме или 0 — новая
  const F = { q: "", status: "", module: "", user: "" };

  function modules() {
    const nav = (auth()?.navItems?.() || []).filter((it) => !it.soon).map((it) => ({ id: it.id, label: it.label, group: it.group }));
    return nav.concat(
      { id: "processes.monitor_jarvis", label: "Монитор Jarvis", group: "Команда" },
      { id: "feedback", label: "Предложить улучшение", group: "Общее", free: true },
    );
  }
  const modOf = (id) => MODULES.find((m) => m.id === id) || null;
  const areasOf = (id) => [modOf(id)?.label, ...(AREA_ALIAS[id] || [])].filter(Boolean);
  const needLabel = (t) => {
    const m = modOf(t.module);
    if (!m) return "—";
    if (m.free) return "у всех";
    return t.need && t.need !== t.module ? `${m.label} — полный доступ` : m.label;
  };
  const userOf = (login) => DATA.users.find((u) => u.login === login) || { login, access: [], name: null };
  const nameOf = (login) => userOf(login).name || login;
  const colorOf = (u) => u.color || PALETTE[DATA.users.indexOf(u) % PALETTE.length];

  // ---------- статусы ----------
  const trackingYoung = () => !DATA.tracking_since || Date.now() - Date.parse(DATA.tracking_since) < (DATA.usage_days || 14) * 86400_000;
  function lastUse(login, module) {
    const u = DATA.usage?.[login] || {};
    const from = new Date(Date.now() - (DATA.usage_days || 14) * 86400_000).toISOString();
    return areasOf(module).map((a) => u[a]).filter((at) => at && at >= from).sort().at(-1) || null;
  }
  /** Статус задачи у одного исполнителя: ok | idle | noright (раздел есть). */
  function personStatus(t, login) {
    const m = modOf(t.module);
    const right = m?.free || auth().hasAccess(userOf(login).access, t.need || t.module);
    if (!right) return { s: "noright" };
    const at = lastUse(login, t.module);
    if (at) return { s: "ok", at };
    return trackingYoung() ? { s: "ok", fresh: true } : { s: "idle" };
  }
  const RANK = { noright: 3, idle: 2, ok: 1 };
  function taskStatus(t) {
    if (!t.module) return { s: "out" };
    if (!modOf(t.module)) return { s: "noright", text: "раздел не найден" };
    if (!t.logins.length) return { s: "nouser" };
    const per = t.logins.map((l) => ({ login: l, ...personStatus(t, l) }));
    const worst = per.reduce((a, b) => (RANK[b.s] > RANK[a.s] ? b : a));
    return { s: worst.s, per };
  }
  const ago = (iso) => {
    const d = Math.floor((Date.now() - Date.parse(iso)) / 86400_000);
    return d <= 0 ? "сегодня" : d === 1 ? "вчера" : `${d} дн. назад`;
  };
  const sinceDay = () => (DATA.tracking_since ? new Date(DATA.tracking_since).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Kyiv" }) : "");
  function statusText(st) {
    if (st.s === "out") return "вне витрины";
    if (st.s === "nouser") return "нет исполнителя";
    if (st.text) return st.text;
    if (st.s === "noright") return `нет права у ${st.per.filter((p) => p.s === "noright").map((p) => nameOf(p.login)).join(", ")}`;
    if (st.s === "idle") return `не открывал раздел ${DATA.usage_days || 14} дн.${st.per.length > 1 ? `: ${st.per.filter((p) => p.s === "idle").map((p) => nameOf(p.login)).join(", ")}` : ""}`;
    const last = st.per.map((p) => p.at).filter(Boolean).sort().at(-1);
    return last ? `открывал ${ago(last)}` : `право есть · журнал с ${sinceDay()}`;
  }
  const chip = (st) => `<span class="ts-chip ${STATUS[st.s].cls}">${esc(statusText(st))}</span>`;

  // ---------- отрисовка ----------
  function showError(e) {
    const b = $("#ts-banner");
    b.hidden = !e;
    b.textContent = e ? e.message || String(e) : "";
  }

  function renderKpis() {
    const list = DATA.tasks.map(taskStatus);
    const n = (s) => list.filter((x) => [].concat(s).includes(x.s)).length;
    const total = list.length;
    const out = n("out");
    const ok = n("ok");
    const idle = n("idle");
    const bad = n(["noright", "nouser"]);
    const pct = total ? Math.round(((total - out) / total) * 100) : 0;
    const people = new Set(DATA.tasks.flatMap((t) => t.logins)).size;
    const w = (k) => (total ? `${((k / total) * 100).toFixed(1)}%` : "0");
    const card = (cls, label, value, sub, extra = "") => `<div class="ts-kpi ${cls}"><small>${label}</small><b>${value}</b><span>${sub}</span>${extra}</div>`;
    $("#ts-kpis").innerHTML = [
      card("", "Задач", total, esc(`у ${people} чел.${n("nouser") ? ` · без исполнителя ${n("nouser")}` : ""}`)),
      card(ok ? "is-ok" : "", "Через витрину и работает", ok, "раздел есть, право есть, пользуется"),
      card(idle ? "is-warn" : "", "Право есть, не пользуется", idle, `не открывали раздел ${DATA.usage_days || 14} дней`),
      card(bad ? "is-bad" : "", "Нет права или исполнителя", bad, "права — Jarvis → «Пользователи витрины»"),
      card(
        "",
        "Вне витрины",
        out,
        esc(`в витрине: ${pct}% задач`),
        `<div class="ts-bar"><i class="is-ok" style="width:${w(ok)}"></i><i class="is-idle" style="width:${w(idle)}"></i><i class="is-noright" style="width:${w(bad)}"></i><i class="is-out" style="width:${w(out)}"></i></div>`,
      ),
    ].join("");
  }

  function renderPeople() {
    const box = $("#ts-people");
    box.innerHTML = DATA.users
      .map((u) => {
        const mine = DATA.tasks.filter((t) => t.logins.includes(u.login));
        const items = mine
          .map((t) => {
            const st = t.module ? (modOf(t.module) ? personStatus(t, u.login) : { s: "noright" }) : { s: "out" };
            const tag = st.s === "noright" ? "нужно право" : !t.module ? "вне витрины" : FREQ[t.freq] || "";
            return `<li data-ts-edit="${t.id}" title="${esc(statusText(taskStatus(t)))}"><i class="ts-st ${STATUS[st.s].cls}"></i><span>${esc(t.title)}</span><em>${esc(tag)}</em></li>`;
          })
          .join("");
        const sub = [u.gincore_name ? `Gincore: «${u.gincore_name}»` : u.card ? "Gincore не привязан" : "", u.status === "substitute" ? "подменный" : ""].filter(Boolean).join(" · ");
        return `<div class="ts-person" style="--mc:${colorOf(u)}">
          <h4>${esc(u.name || u.login)}${u.name ? ` <small>· ${esc(u.login)}</small>` : ""}</h4>
          ${sub ? `<small>${esc(sub)}</small>` : ""}
          ${u.card ? "" : `<div class="ts-warn">нет карточки в «Расписании» — имя и Gincore не связаны</div>`}
          ${items ? `<ul>${items}</ul>` : `<p class="ts-none">задач нет</p>`}
        </div>`;
      })
      .join("");
  }

  function fillFilters() {
    const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
    $("#ts-f-status").innerHTML = opt("", "Все статусы", F.status) + ["ok", "idle", "noright", "nouser", "out"].map((s) => opt(s, STATUS[s].label, F.status)).join("");
    $("#ts-f-module").innerHTML = opt("", "Все разделы", F.module) + opt("-", "вне витрины", F.module) + MODULES.map((m) => opt(m.id, m.label, F.module)).join("");
    $("#ts-f-user").innerHTML = opt("", "Все люди", F.user) + opt("-", "без исполнителя", F.user) + DATA.users.map((u) => opt(u.login, u.name || u.login, F.user)).join("");
  }

  function renderTable() {
    const q = F.q.toLowerCase();
    const rows = DATA.tasks
      .map((t) => ({ t, st: taskStatus(t) }))
      .filter(({ t, st }) => {
        if (q && !`${t.title} ${t.note || ""}`.toLowerCase().includes(q)) return false;
        if (F.status && st.s !== F.status) return false;
        if (F.module && (F.module === "-" ? t.module : t.module !== F.module)) return false;
        if (F.user && (F.user === "-" ? t.logins.length : !t.logins.includes(F.user))) return false;
        return true;
      })
      .map(
        ({ t, st }) => `<tr>
          <td><b>${esc(t.title)}</b>${t.note ? `<br><small class="ts-muted">${esc(t.note)}</small>` : ""}</td>
          <td>${t.logins.length ? t.logins.map((l) => esc(nameOf(l))).join("<br>") : `<span class="ts-muted">не назначен</span>`}</td>
          <td>${t.module ? `<span class="ts-mod">${esc(modOf(t.module)?.label || t.module)}</span>` : `<span class="ts-muted">вне витрины</span>`}</td>
          <td>${esc(needLabel(t))}</td>
          <td class="ts-nowrap">${esc(FREQ[t.freq] || "")}</td>
          <td>${chip(st)}</td>
          <td class="ts-nowrap"><button type="button" class="ts-icon" data-ts-edit="${t.id}" title="Изменить">✎</button></td>
        </tr>`,
      )
      .join("");
    $("#ts-table").innerHTML = `<thead><tr><th>Задача</th><th>Исполнители</th><th>Раздел витрины</th><th>Нужное право</th><th>Как часто</th><th>Статус</th><th></th></tr></thead><tbody>${
      rows || `<tr><td colspan="7" class="ts-muted">${DATA.tasks.length ? "Ничего не найдено — измените фильтры." : "Задач пока нет — нажмите «+ Задача»."}</td></tr>`
    }</tbody>`;
    const used = new Set(DATA.tasks.map((t) => t.module).filter(Boolean));
    const free = MODULES.filter((m) => !m.free && !used.has(m.id));
    $("#ts-free").innerHTML = free.length ? `Разделы витрины без задач: <b>${free.map((m) => esc(m.label)).join(", ")}</b>.` : "Все разделы витрины закреплены за задачами.";
  }

  function renderMeta() {
    const since = sinceDay();
    $("#ts-meta").textContent = `Права — по «Пользователям витрины». «Пользуется» — монитор Jarvis за ${DATA.usage_days || 14} дней${since ? ` (журнал с ${since})` : ""}.`;
  }

  function render() {
    renderMeta();
    renderKpis();
    renderPeople();
    fillFilters();
    renderTable();
  }

  // ---------- данные ----------
  async function api(path, method = "GET", body) {
    const base = auth()?.feedbackUrl?.() || "";
    const token = auth()?.feedbackToken?.() || "";
    if (!token) throw new Error("Нет токена облака — выйдите и войдите на витрину заново");
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return data;
  }
  async function load() {
    try {
      DATA = await api("/tasks");
      showError(null);
      render();
    } catch (e) {
      showError(e);
    }
  }

  // ---------- форма ----------
  function fillNeed(module, need) {
    const sel = $("#ts-form-need");
    const m = modOf(module);
    if (!m) {
      sel.innerHTML = `<option value="">—</option>`;
      sel.disabled = true;
      return;
    }
    if (m.free) {
      sel.innerHTML = `<option value="">у всех</option>`;
      sel.disabled = true;
      return;
    }
    const opts = [[m.id, m.label]];
    if (LEAD[m.id]) opts.push([LEAD[m.id], `${m.label} — полный доступ`]);
    sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}"${v === need ? " selected" : ""}>${esc(l)}</option>`).join("");
    sel.disabled = opts.length < 2;
  }
  function openForm(id) {
    const t = id ? DATA.tasks.find((x) => x.id === id) : { title: "", note: "", module: "", need: "", freq: "day", logins: [] };
    if (!t) return;
    EDIT = id || 0;
    const f = $("#ts-form");
    $("#ts-form-title").textContent = id ? "Изменить задачу" : "Новая задача";
    f.title.value = t.title;
    f.note.value = t.note || "";
    f.freq.value = t.freq || "event";
    const groups = [...new Set(MODULES.map((m) => m.group))];
    $("#ts-form-module").innerHTML =
      `<option value="">вне витрины (пока не через витрину)</option>` +
      groups.map((g) => `<optgroup label="${esc(g)}">${MODULES.filter((m) => m.group === g).map((m) => `<option value="${esc(m.id)}"${m.id === t.module ? " selected" : ""}>${esc(m.label)}</option>`).join("")}</optgroup>`).join("");
    fillNeed(t.module, t.need);
    $("#ts-form-users").innerHTML = DATA.users
      .map((u) => `<label class="ts-user"><input type="checkbox" value="${esc(u.login)}"${t.logins.includes(u.login) ? " checked" : ""} /><span>${esc(u.name || u.login)}</span><small class="ts-user-right" data-login="${esc(u.login)}"></small></label>`)
      .join("");
    markRights();
    $("#ts-form-delete").hidden = !id;
    $("#ts-form-msg").textContent = "";
    $("#ts-dialog").showModal();
    f.title.focus();
  }
  /** Подсказка в форме: у кого из людей нет нужного права. */
  function markRights() {
    const f = $("#ts-form");
    const t = { module: f.module.value || null, need: f.need.value || f.module.value || null };
    const m = modOf(t.module);
    document.querySelectorAll(".ts-user-right").forEach((el) => {
      const ok = !m || m.free || auth().hasAccess(userOf(el.dataset.login).access, t.need);
      el.textContent = ok ? "" : "нет права";
    });
  }
  async function saveForm(ev) {
    ev.preventDefault();
    const f = $("#ts-form");
    const body = {
      title: f.title.value,
      note: f.note.value,
      module: f.module.value || null,
      need: f.need.value || null,
      freq: f.freq.value,
      logins: [...document.querySelectorAll("#ts-form-users input:checked")].map((x) => x.value),
    };
    $("#ts-form-msg").textContent = "Сохранение…";
    try {
      DATA = await api(EDIT ? `/tasks/${EDIT}` : "/tasks", EDIT ? "PUT" : "POST", body);
      $("#ts-dialog").close();
      render();
    } catch (e) {
      $("#ts-form-msg").textContent = e.message || String(e);
    }
  }
  async function deleteTask() {
    const t = DATA.tasks.find((x) => x.id === EDIT);
    if (!t || !confirm(`Удалить задачу «${t.title}»?`)) return;
    try {
      DATA = await api(`/tasks/${EDIT}`, "DELETE");
      $("#ts-dialog").close();
      render();
    } catch (e) {
      $("#ts-form-msg").textContent = e.message || String(e);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const a = auth();
    if (!a?.session?.()?.login || !a.hasAccess(a.session().access, "processes.tasks")) return;
    MODULES = modules();
    load();
    if (a.embed) return; // блок на главной — только смотреть
    document.addEventListener("click", (ev) => {
      const e = ev.target.closest("[data-ts-edit]");
      if (e && DATA) openForm(Number(e.dataset.tsEdit));
    });
    $("#ts-add").addEventListener("click", () => DATA && openForm(0));
    $("#ts-q").addEventListener("input", (e) => {
      F.q = e.target.value;
      renderTable();
    });
    for (const [id, key] of [["#ts-f-status", "status"], ["#ts-f-module", "module"], ["#ts-f-user", "user"]]) {
      $(id).addEventListener("change", (e) => {
        F[key] = e.target.value;
        renderTable();
      });
    }
    $("#ts-form").addEventListener("submit", saveForm);
    $("#ts-form-module").addEventListener("change", (e) => {
      fillNeed(e.target.value, "");
      markRights();
    });
    $("#ts-form-need").addEventListener("change", markRights);
    $("#ts-form-cancel").addEventListener("click", () => $("#ts-dialog").close());
    $("#ts-form-delete").addEventListener("click", deleteTask);
  });
})();
