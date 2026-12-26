/* Монитор Jarvis — что пользователи витрины делали в Jarvis: входы, просмотры разделов, изменения, время на экране.
   Только право processes.monitor_jarvis; данные — GET /monitor/jarvis Worker'а. Переключатель «Сервисный центр | Jarvis»
   тоже здесь: вкладки видны, только если есть оба права. Монитор СЦ (app.js) не меняется. */
(() => {
  const $ = (s, root = document) => root.querySelector(s);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const auth = () => window.JarvisVitrineAuth;

  const C_VIEW = "#2f6fb3";
  const C_CHANGE = "#c4561f";
  const C_ENTRY = "#1c2430";
  const KINDS = {
    login: { label: "Вход", color: C_ENTRY },
    logout: { label: "Выход", color: C_ENTRY },
    view: { label: "Просмотр", color: C_VIEW },
    change: { label: "Изменение", color: C_CHANGE },
  };
  const FILTERS = [
    ["", "Все"],
    ["change", "Изменения"],
    ["view", "Просмотры"],
    ["login+logout", "Входы и выходы"],
  ];
  const PALETTE = ["#0f6e56", "#2f6fb3", "#7a5af8", "#c0267f", "#b26a00", "#229ed9", "#5d6b7c", "#15803d"];
  const VIEW_KEY = "jv_monitor_view";
  const SCALE_KEY = "jv_monitor_scale"; // общий с монитором СЦ
  const AUTO_MS = 60_000;

  let DAY = null;
  let DATA = null;
  let SELECTED = null; // логин
  let FILTER = "";
  let autoTimer = null;
  let loadedAt = 0;
  let SCALE = (() => {
    try {
      return localStorage.getItem(SCALE_KEY) === "day" ? "day" : "now";
    } catch {
      return "now";
    }
  })();

  // ---------- время (Киев) ----------
  const kyivFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hour12: false });
  const kyivDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });
  const minutesOf = (iso) => {
    const [h, m] = kyivFmt.format(new Date(iso)).split(":").map(Number);
    return (h % 24) * 60 + m;
  };
  const hhmm = (iso) => kyivFmt.format(new Date(iso));
  const fmtMin = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const fmtDur = (n) => (n >= 60 ? `${Math.floor(n / 60)} ч${n % 60 ? ` ${n % 60} мин` : ""}` : `${n} мин`);
  const todayKyiv = () => kyivDayFmt.format(new Date());
  const isToday = () => DAY === todayKyiv();
  const nowMinute = () => minutesOf(new Date().toISOString());
  function addDays(key, n) {
    const d = new Date(`${key}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const dayTitle = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

  // ---------- данные ----------
  async function api(path) {
    const base = auth()?.feedbackUrl?.() || "";
    const token = auth()?.feedbackToken?.() || "";
    if (!base) throw new Error("облако не настроено");
    if (!token) throw new Error("Нет токена облака — выйдите и войдите на витрину заново");
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return data;
  }
  function showError(e) {
    const b = $("#jv-banner");
    b.hidden = !e;
    b.textContent = e ? e.message || String(e) : "";
  }

  /** Промежутки присутствия в минутах дня (переход через полночь — до конца дня). */
  const spansOf = (u) =>
    (u.presence || []).map((p) => {
      const a = minutesOf(p.from);
      let b = minutesOf(p.to);
      if (b <= a) b = 24 * 60;
      return { s: p.s, a, b };
    });
  const activeMin = (u) => spansOf(u).filter((x) => x.s === "a").reduce((s, x) => s + (x.b - x.a), 0);
  const backMin = (u) => spansOf(u).filter((x) => x.s === "b").reduce((s, x) => s + (x.b - x.a), 0);
  const countOf = (u, key) => key.split("+").reduce((s, k) => s + u.events.filter((e) => e.kind === k).length, 0);
  const isActive = (u) => u.events.length || (u.presence || []).length;
  /** Сейчас на экране: последнее «на экране» закончилось не раньше 2 минут назад. */
  const onScreenNow = (u) => isToday() && (u.presence || []).some((p) => p.s === "a" && Date.now() - Date.parse(p.to) < 2 * 60_000);
  function topAreas(u) {
    const by = {};
    for (const e of u.events) if (e.area && e.kind !== "login" && e.kind !== "logout") by[e.area] = (by[e.area] || 0) + 1;
    return Object.entries(by).sort((a, b) => b[1] - a[1]);
  }
  const plural = (n, one, few, many) => {
    const a = n % 10;
    const b = n % 100;
    return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
  };
  const colorOf = (login) => PALETTE[Math.max(0, (DATA?.users || []).findIndex((u) => u.login === login)) % PALETTE.length];
  const eventText = (e) => [e.area, e.action].filter(Boolean).join(": ") + (e.detail ? ` · ${e.detail}` : "");
  const eventTitle = (e) => `${hhmm(e.at)} · ${KINDS[e.kind]?.label || e.kind} · ${eventText(e)}`;

  function axisRange(users) {
    let lo = 9 * 60;
    let hi = 19 * 60;
    for (const u of users) {
      for (const e of u.events) {
        const x = minutesOf(e.at);
        lo = Math.min(lo, x);
        hi = Math.max(hi, x + 1);
      }
      for (const x of spansOf(u)) {
        lo = Math.min(lo, x.a);
        hi = Math.max(hi, x.b);
      }
    }
    lo = Math.floor(lo / 60) * 60;
    hi = Math.min(24 * 60, Math.ceil(hi / 60) * 60);
    if (isToday() && SCALE === "now") hi = Math.min(hi, Math.max(lo + 180, Math.ceil((nowMinute() + 60) / 60) * 60));
    return [lo, hi];
  }

  // ---------- отрисовка ----------
  function renderLegend() {
    $("#jv-legend").innerHTML = [
      `<span class="mn-chip"><i class="jv-chip-a"></i>В Jarvis, на экране</span>`,
      `<span class="mn-chip"><i class="jv-chip-b"></i>В фоне или без действий</span>`,
      `<span class="mn-chip"><i style="background:${C_VIEW}"></i>Просмотр</span>`,
      `<span class="mn-chip"><i style="background:${C_CHANGE}"></i>Изменение</span>`,
      `<span class="mn-chip"><i class="jv-chip-entry"></i>Вход / выход</span>`,
    ].join("");
  }

  function renderKpis() {
    const users = DATA.users;
    const came = users.filter(isActive);
    const idle = users.filter((u) => !isActive(u));
    const now = users.filter(onScreenNow);
    const active = came.reduce((s, u) => s + activeMin(u), 0);
    const back = came.reduce((s, u) => s + backMin(u), 0);
    const changes = users.reduce((s, u) => s + countOf(u, "change"), 0);
    const views = users.reduce((s, u) => s + countOf(u, "view"), 0);
    const logins = users.reduce((s, u) => s + countOf(u, "login"), 0);
    const by = {};
    for (const u of users) for (const e of u.events) if (e.kind === "view" && e.area) by[e.area] = (by[e.area] || 0) + 1;
    const top = Object.entries(by).sort((a, b) => b[1] - a[1]);
    const comeSub = isToday() && now.length ? `сейчас на экране: ${now.map((u) => u.login).join(", ")}` : idle.length ? `не заходили: ${idle.map((u) => u.login).join(", ")}` : "заходили все";
    const card = (cls, label, value, sub, small) =>
      `<div class="mn-kpi ${cls}"><small>${label}</small><b${small ? ' class="jv-kpi-text"' : ""}>${esc(value)}</b><span>${esc(sub)}</span></div>`;
    $("#jv-kpis").innerHTML = [
      card(came.length ? "is-ok" : "", isToday() ? "Заходили сегодня" : "Заходили", `${came.length} из ${users.length}`, comeSub),
      card("", "Время в Jarvis", active ? fmtDur(active) : "—", `на экране, всего по людям${back ? ` · в фоне ещё ${fmtDur(back)}` : ""}`),
      card("", "Изменений", changes, `просмотров ${views} · входов ${logins}`),
      card("", "Чаще всего открывали", top[0]?.[0] || "—", top[0] ? `${top[0][1]} ${plural(top[0][1], "раз", "раза", "раз")}${top[1] ? ` · дальше ${top[1][0]} ${top[1][1]}` : ""}` : "просмотров нет", true),
    ].join("");
  }

  function renderTimeline() {
    const box = $("#jv-timeline");
    const users = DATA.users.filter(isActive);
    const idle = DATA.users.filter((u) => !isActive(u));
    const note = $("#jv-idle");
    note.hidden = !idle.length;
    note.textContent = idle.length ? `Не заходили: ${idle.map((u) => u.login).join(", ")}.` : "";
    const sc = $("#jv-scale");
    sc.hidden = !isToday();
    sc.querySelectorAll("[data-jv-scale]").forEach((b) => b.classList.toggle("is-on", b.dataset.jvScale === SCALE));
    if (!users.length) {
      box.innerHTML = `<p class="mn-muted">В этот день на витрину никто не заходил.</p>`;
      return;
    }
    const [lo, hi] = axisRange(users);
    const span = hi - lo;
    const pct = (x) => `${(((Math.min(Math.max(x, lo), hi) - lo) / span) * 100).toFixed(3)}%`;
    const width = (a, b) => `${(((Math.min(b, hi) - Math.max(a, lo)) / span) * 100).toFixed(3)}%`;
    const hours = [];
    for (let h = lo; h <= hi; h += 60) hours.push(h);
    const ticksHead = hours.map((h) => `<span class="mn-hour${h === lo ? " is-first" : h === hi ? " is-last" : ""}" style="left:${pct(h)}">${fmtMin(h).slice(0, 2)}</span>`).join("");
    const half = span <= 6 * 60 ? hours.slice(0, -1).map((h) => `<span class="mn-gridline is-half" style="left:${pct(h + 30)}"></span>`).join("") : "";
    const grid = hours.map((h) => `<span class="mn-gridline" style="left:${pct(h)}"></span>`).join("") + half;
    const bands = [0, 1, 2].map((i) => `<span class="mn-lane" style="top:${5 + i * 20}px;height:16px"></span>`).join("");
    const n = isToday() ? nowMinute() : null;
    const showNow = n != null && n >= lo && n <= hi;
    const nowLine = showNow ? `<span class="mn-future" style="left:${pct(n)}"></span><span class="mn-now" style="left:${pct(n)}" title="Сейчас ${fmtMin(n)}"></span>` : "";
    const nowLabel = showNow ? `<span class="mn-nowlbl" style="left:${pct(n)}">${fmtMin(n)}</span>` : "";

    const rows = users.map((u) => {
      const pres = spansOf(u)
        .filter((x) => x.b > lo && x.a < hi)
        .map((x) => `<span class="jv-pres is-${x.s}" style="left:${pct(x.a)};width:${width(x.a, x.b)}" title="${esc(`${x.s === "a" ? "На экране" : "В фоне или без действий"} ${fmtMin(x.a)}–${fmtMin(x.b)} (${fmtDur(x.b - x.a)})`)}"></span>`)
        .join("");
      const evs = u.events
        .map((e, i) => `<button type="button" class="jv-ev is-${e.kind}" style="left:${pct(minutesOf(e.at))};background:${KINDS[e.kind]?.color || "#888"}" data-jv-user="${esc(u.login)}" data-jv-i="${i}" title="${esc(eventTitle(e))}"></button>`)
        .join("");
      const act = activeMin(u);
      const sub = [act ? `${fmtDur(act)} на экране` : "", `${u.events.length} ${plural(u.events.length, "действие", "действия", "действий")}`].filter(Boolean).join(" · ");
      return `<div class="mn-row ${SELECTED === u.login ? "is-selected" : ""}" style="--mc:${colorOf(u.login)}">
        <button type="button" class="mn-name" data-jv-pick="${esc(u.login)}"><b>${esc(u.login)}</b><small>${esc(sub)}</small></button>
        <div class="mn-track">${grid}${bands}${pres}${nowLine}${evs}</div>
      </div>`;
    });
    box.innerHTML = `<div class="mn-row mn-axis"><span></span><div class="mn-track mn-track-head">${ticksHead}${nowLabel}</div></div>${rows.join("")}`;
  }

  const zero = `<span class="mn-zero">—</span>`;
  function renderSummary() {
    const head = `<thead><tr><th>Пользователь</th><th>Был в Jarvis</th><th class="mn-num" title="Вкладка на экране и человек что-то делал за последние 5 минут">На экране</th><th class="mn-num">Входов</th><th class="mn-num">Просмотров</th><th class="mn-num">Изменений</th><th>Разделы</th><th>Последнее</th></tr></thead>`;
    const body = DATA.users
      .map((u) => {
        const sp = spansOf(u);
        const times = u.events.map((e) => minutesOf(e.at)).concat(sp.flatMap((x) => [x.a, x.b]));
        const range = times.length ? `${fmtMin(Math.min(...times))}–${fmtMin(Math.min(24 * 60 - 1, Math.max(...times)))}` : "";
        const act = activeMin(u);
        const back = backMin(u);
        const areas = topAreas(u).slice(0, 3);
        const last = u.events.at(-1);
        const c = (k) => countOf(u, k) || zero;
        return `<tr class="${SELECTED === u.login ? "is-selected" : ""}" data-jv-pick="${esc(u.login)}">
          <td class="mn-nowrap"><span class="mn-dot" style="background:${colorOf(u.login)}"></span><b>${esc(u.login)}</b></td>
          <td class="mn-nowrap">${range || `<span class="mn-muted">не заходил</span>`}</td>
          <td class="mn-num mn-nowrap"${back ? ` title="ещё в фоне ${fmtDur(back)}"` : ""}>${act ? `<b>${fmtDur(act)}</b>` : zero}</td>
          <td class="mn-num">${c("login")}</td><td class="mn-num">${c("view")}</td><td class="mn-num"><b>${countOf(u, "change") || zero}</b></td>
          <td><div class="jv-areas">${areas.map(([a, k]) => `<span title="${k}">${esc(a)}</span>`).join("")}</div></td>
          <td class="mn-muted">${last ? `${hhmm(last.at)} ${esc(eventText(last))}` : "—"}</td>
        </tr>`;
      })
      .join("");
    $("#jv-summary").innerHTML = head + `<tbody>${body}</tbody>`;
  }

  function renderDetail(focus) {
    const card = $("#jv-detail-card");
    const u = DATA.users.find((x) => x.login === SELECTED);
    card.hidden = !u;
    if (!u) return;
    $("#jv-detail-title").textContent = `${u.login}: действия за день (${u.events.length})`;
    $("#jv-filters").innerHTML = FILTERS.map(([k, label]) => {
      const n = k ? countOf(u, k) : u.events.length;
      if (k && !n) return "";
      const dot = k ? `<i style="background:${KINDS[k.split("+")[0]].color}"></i>` : "";
      return `<button type="button" class="mn-chip ${FILTER === k ? "is-on" : ""}" data-jv-filter="${k}">${dot}${label} ${n}</button>`;
    }).join("");
    const rows = u.events
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => !FILTER || FILTER.split("+").includes(e.kind))
      .map(
        ({ e, i }) =>
          `<tr id="jv-ev-${i}"><td class="mn-time">${hhmm(e.at)}</td><td class="mn-nowrap"><span class="mn-dot" style="background:${KINDS[e.kind]?.color || "#888"}"></span>${esc(KINDS[e.kind]?.label || e.kind)}</td><td>${esc(e.area || "—")}</td><td>${esc(e.action || "")}${e.detail ? ` <span class="mn-muted">· ${esc(e.detail)}</span>` : ""}</td></tr>`,
      )
      .join("");
    $("#jv-events").innerHTML = rows ? `<thead><tr><th>Время</th><th>Тип</th><th>Раздел</th><th>Что сделал</th></tr></thead><tbody>${rows}</tbody>` : `<tr><td class="mn-muted">Действий нет — только время на экране.</td></tr>`;
    if (focus != null) {
      const tr = $(`#jv-ev-${focus}`);
      if (tr) {
        tr.classList.add("is-focus");
        tr.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  }

  function render(focus) {
    renderKpis();
    renderTimeline();
    renderSummary();
    renderDetail(focus);
    const at = new Date().toLocaleTimeString("ru-RU", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" });
    $("#jv-note").textContent = `Обновлено в ${at}${isToday() ? ", сегодня — само раз в минуту" : ""}. Только витрина Jarvis. Журнал хранится ${DATA.keep_days || 90} дней; входы, просмотры и время на экране пишутся с запуска монитора Jarvis, изменения облачных разделов — и раньше.`;
  }

  function scheduleAuto(ms) {
    clearTimeout(autoTimer);
    autoTimer = null;
    if (!isToday() || document.hidden || $("#mn-jv").hidden) return;
    autoTimer = setTimeout(() => load(DAY), ms);
  }

  async function load(day) {
    DAY = day;
    loadedAt = Date.now();
    $("#jv-date").value = day;
    $("#jv-daytitle").textContent = dayTitle(day);
    $("#jv-today").disabled = day === todayKyiv();
    try {
      const data = await api(`/monitor/jarvis?date=${encodeURIComponent(day)}`);
      if (DAY !== day) return;
      DATA = data;
      if (SELECTED && !DATA.users.some((u) => u.login === SELECTED && isActive(u))) SELECTED = null;
      showError(null);
      render();
    } catch (e) {
      showError(e);
    }
    scheduleAuto(AUTO_MS);
  }

  function pick(login, focus) {
    if (focus != null || login !== SELECTED) FILTER = "";
    SELECTED = SELECTED === login && focus == null ? null : login;
    render(focus);
    if (focus == null && SELECTED) $("#jv-detail-card").scrollIntoView({ block: "start", behavior: "smooth" });
  }

  // ---------- вкладки «Сервисный центр | Jarvis» ----------
  const SUB_SC = $(".mod-sub")?.textContent || "";
  const SUB_JV = "Что и когда делали пользователи витрины Jarvis: входы, просмотры разделов и вкладок, изменения, время на экране";
  function setView(v, canSc) {
    const jv = v === "jv";
    $("#mn-sc").hidden = jv;
    $("#mn-jv").hidden = !jv;
    document.querySelectorAll("[data-mview]").forEach((b) => b.classList.toggle("is-active", b.dataset.mview === v));
    const meta = $("#mn-meta");
    if (meta) meta.hidden = jv;
    if (jv) $("#mn-banner").hidden = true;
    const sub = $(".mod-sub");
    if (sub) sub.textContent = jv ? SUB_JV : SUB_SC;
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* ignore */
    }
    if (jv) {
      if (!DATA || Date.now() - loadedAt >= AUTO_MS || DAY !== todayKyiv()) load(DAY && DAY !== todayKyiv() ? DAY : todayKyiv());
      else scheduleAuto(AUTO_MS);
    } else {
      clearTimeout(autoTimer);
      if (canSc) $("#mn-reload")?.click(); // монитор СЦ стоял — обновить
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const a = auth();
    const s = a?.session?.();
    const embedJv = String(a?.embed || "").startsWith("jv-"); // блок монитора Jarvis на главной
    if (!s?.login || (a.embed && !embedJv)) return; // встроенный на главную блок монитора СЦ — без вкладок
    const canSc = a.hasAccess(s.access, "processes.monitor");
    const canJv = a.hasAccess(s.access, "processes.monitor_jarvis");
    if (!canJv) return;
    if (embedJv) {
      $("#mn-sc").hidden = true;
      $("#mn-jv").hidden = false;
      renderLegend();
      document.addEventListener("click", (ev) => {
        const sc = ev.target.closest("[data-jv-scale]");
        if (!sc) return;
        SCALE = sc.dataset.jvScale;
        if (DATA) renderTimeline();
      });
      document.addEventListener("visibilitychange", () => !document.hidden && isToday() && Date.now() - loadedAt >= AUTO_MS && load(DAY));
      return load(todayKyiv());
    }
    renderLegend();
    $("#mn-views").hidden = !canSc;
    document.querySelectorAll("[data-mview]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.mview, canSc)));
    document.addEventListener("click", (ev) => {
      if ($("#mn-jv").hidden) return;
      const evBtn = ev.target.closest(".jv-ev");
      if (evBtn) return pick(evBtn.dataset.jvUser, Number(evBtn.dataset.jvI));
      const p = ev.target.closest("[data-jv-pick]");
      if (p) return pick(p.dataset.jvPick);
      const scBtn = ev.target.closest("[data-jv-scale]");
      if (scBtn) {
        SCALE = scBtn.dataset.jvScale;
        try {
          localStorage.setItem(SCALE_KEY, SCALE);
        } catch {
          /* ignore */
        }
        return DATA && renderTimeline();
      }
      const f = ev.target.closest("[data-jv-filter]");
      if (f) {
        FILTER = f.dataset.jvFilter;
        return renderDetail();
      }
      const d = ev.target.closest("[data-jv-day]");
      if (d) return load(addDays(DAY, Number(d.dataset.jvDay)));
    });
    $("#jv-date").addEventListener("change", (e) => e.target.value && load(e.target.value));
    $("#jv-today").addEventListener("click", () => load(todayKyiv()));
    $("#jv-reload").addEventListener("click", () => load(DAY));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || $("#mn-jv").hidden) return scheduleAuto(0);
      if (isToday()) Date.now() - loadedAt >= AUTO_MS ? load(DAY) : scheduleAuto(AUTO_MS - (Date.now() - loadedAt));
    });
    const q = new URLSearchParams(location.search);
    const want = q.get("date");
    if (/^\d{4}-\d{2}-\d{2}$/.test(want || "")) DAY = want;
    let saved = "";
    try {
      saved = localStorage.getItem(VIEW_KEY) || "";
    } catch {
      /* ignore */
    }
    const view = !canSc || q.get("view") === "jarvis" || (q.get("view") !== "sc" && saved === "jv") ? "jv" : "sc";
    if (view === "jv") setView("jv", canSc);
    else if (!DAY) DAY = todayKyiv();
  });
})();
