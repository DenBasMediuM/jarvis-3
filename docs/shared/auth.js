/* Вход на витрину Pages: PBKDF2 по docs/auth/users.json */
(function () {
  const SESSION_KEY = "jarvis.vitrine.session";
  // Cloudflare Worker модуля «Улучшения» (серверная проверка пароля + заявки)
  const FEEDBACK_URL = "https://jarvis-feedback.isaev-denis-igorevih.workers.dev";
  const FEEDBACK_V = "20261227-cal1";
  // Зафиксировать базу при загрузке скрипта: currentScript пуст в DOMContentLoaded.
  const scriptBase = (() => {
    try {
      const script = document.currentScript;
      if (script?.src) return script.src;
    } catch {
      /* ignore */
    }
    const el = document.querySelector('script[src*="shared/auth.js"]');
    return el?.src || "";
  })();
  // auth.js лежит в shared/ → users.json в auth/, login.html рядом с docs/
  const usersUrlFromHere = scriptBase
    ? new URL("../auth/users.json", scriptBase).href
    : "./auth/users.json";
  const loginUrlFromHere = scriptBase
    ? new URL("../login.html", scriptBase).href
    : "./login.html";

  // Встраивание на главную: ?embed=<id элемента> — страница показывает только этот блок (график раздела,
  // блок монитора), без меню и кнопок. Ставит главная (docs/home.js) в карточку-iframe.
  const EMBED_ID = (() => {
    try {
      return window.self !== window.top ? new URLSearchParams(location.search).get("embed") || "" : "";
    } catch {
      return "";
    }
  })();
  if (EMBED_ID) {
    document.documentElement.classList.add("is-embed");
    // Снимки разделов (data.json): каждый встроенный график не качает файл заново, а сверяет версию
    // с сервером (ETag) и берёт из кэша, если файл не менялся. Сами разделы при этом не меняются.
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      try {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        if (url.origin === location.origin && url.pathname.endsWith("/data.json")) {
          url.searchParams.delete("t");
          return nativeFetch(url.href, { ...(init || {}), cache: "no-cache" });
        }
      } catch {
        /* не адрес — как есть */
      }
      return nativeFetch(input, init);
    };
  }
  function applyEmbed() {
    const el = document.getElementById(EMBED_ID);
    if (!el) return;
    const target = el.closest(".card") || el;
    target.classList.add("embed-target");
    for (let p = target.parentElement; p && p !== document.documentElement; p = p.parentElement) p.classList.add("embed-path");
    // &embed_tab=<вкладка> — раздел рисует график только при открытии вкладки («Качество»): нажимаем её,
    // пока график не появится (данные раздела грузятся не сразу), но не дольше 15 с
    const tab = new URLSearchParams(location.search).get("embed_tab");
    if (!tab || el.tagName !== "CANVAS") return;
    let tries = 0;
    const tick = () => {
      if (window.Chart?.getChart?.(el) || tries++ > 30) return;
      document.querySelector(`[data-tab="${CSS.escape(tab)}"]`)?.click();
      setTimeout(tick, 500);
    };
    setTimeout(tick, 300);
  }

  function session() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function setSession(data) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
  }

  function hasAccess(accessList, need) {
    if (!need) return true;
    const list = accessList || [];
    if (list.includes(need)) return true;
    // руководитель аутсорса видит и рабочие вкладки раздела
    if (need === "processes.outsource" && list.includes("processes.outsource_lead")) return true;
    if (need === "processes.clients" && list.includes("processes.clients_lead")) return true;
    if (need === "processes.diag" && list.includes("processes.diag_lead")) return true;
    if (need === "processes.tech" && list.includes("processes.tech_lead")) return true;
    if (need === "processes.schedule" && list.includes("processes.schedule_lead")) return true;
    // родительский блок, если есть любой подблок
    if (need === "processes") {
      return list.some((a) => a === "processes" || String(a).startsWith("processes."));
    }
    return false;
  }

  function canSeeNav(accessList, id) {
    if (id === "quality") return hasAccess(accessList, "quality");
    if (id === "processes") return hasAccess(accessList, "processes");
    if (id === "processes.upsell") return hasAccess(accessList, "processes.upsell");
    if (id === "processes.debt") return hasAccess(accessList, "processes.debt");
    if (id === "processes.branch_kpi") return hasAccess(accessList, "processes.branch_kpi");
    if (id === "processes.reviews") return hasAccess(accessList, "processes.reviews");
    if (id === "processes.reviews_stats") {
      return hasAccess(accessList, "processes.reviews_stats");
    }
    if (id === "processes.buffer_quality") {
      return hasAccess(accessList, "processes.buffer_quality");
    }
    if (id === "processes.outsource") return hasAccess(accessList, "processes.outsource");
    if (id === "processes.clients") return hasAccess(accessList, "processes.clients");
    if (id === "processes.diag") return hasAccess(accessList, "processes.diag");
    if (id === "processes.logistics") return hasAccess(accessList, "processes.logistics");
    if (id === "processes.tech") return hasAccess(accessList, "processes.tech");
    if (id === "processes.schedule") return hasAccess(accessList, "processes.schedule");
    if (id === "processes.monitor") return hasAccess(accessList, "processes.monitor") || hasAccess(accessList, "processes.monitor_jarvis");
    if (id === "processes.tasks") return hasAccess(accessList, "processes.tasks");
    if (id === "finance") return hasAccess(accessList, "finance");
    return false;
  }

  async function pbkdf2Hex(password, saltHex, iters) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const salt = new Uint8Array(saltHex.match(/.{1,2}/g).map((b) => parseInt(b, 16)));
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: iters || 200000, hash: "SHA-256" },
      keyMaterial,
      256,
    );
    return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function loadUsers() {
    const url = `${usersUrlFromHere}${usersUrlFromHere.includes("?") ? "&" : "?"}t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`users.json: ${res.status}`);
    return res.json();
  }

  async function login(loginName, password) {
    const data = await loadUsers();
    const users = data.users || [];
    if (!users.length) {
      throw new Error("Пользователи витрины не настроены. Создайте их в Jarvis → Пользователи витрины.");
    }
    const user = users.find(
      (u) => String(u.login || "").toLowerCase() === String(loginName || "").trim().toLowerCase(),
    );
    if (!user) throw new Error("Неверный логин или пароль");
    const hash = await pbkdf2Hex(password, user.salt, user.iters || data.pbkdf2_iterations || 200000);
    if (hash !== user.hash) throw new Error("Неверный логин или пароль");
    const sess = {
      login: user.login,
      access: user.access || [],
      at: Date.now(),
    };
    setSession(sess);
    // токен для модуля «Улучшения»; если Worker недоступен — вход на витрину всё равно проходит
    await fetchFeedbackToken(user.login, password, data).catch(() => null);
    return session() || sess;
  }

  function feedbackUrl() {
    return FEEDBACK_URL;
  }

  function feedbackToken() {
    return session()?.fb_token || "";
  }

  function setFeedbackToken(token) {
    const s = session();
    if (!s) return;
    if (token) s.fb_token = token;
    else delete s.fb_token;
    setSession(s);
  }

  /** Запрос в облако витрины по входу (Response как у fetch). */
  function cloudFetch(path, method = "GET", body) {
    const token = feedbackToken();
    if (!token) {
      const e = new Error("Нет входа в облако — выйдите и войдите на витрину заново");
      e.code = "no_token";
      return Promise.reject(e);
    }
    return fetch(`${FEEDBACK_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-cache", // снимок: браузер сверяет ETag и берёт из кэша, если не менялся
    });
  }

  /** Снимок раздела с личными данными клиентов («reviews», «vyrobotka») — из облака, только по входу и праву. */
  async function loadSnapshot(name) {
    const res = await cloudFetch(`/snapshot/${encodeURIComponent(name)}`);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      const e = new Error(data?.message || data?.error || `облако: ${res.status}`);
      e.code = data?.error;
      e.status = res.status;
      throw e;
    }
    return data;
  }

  async function fetchFeedbackToken(loginName, password, usersData) {
    // Пароль Worker'у не отправляем: считаем proof = PBKDF2(password, fb_salt) здесь,
    // Worker сверяет sha256(proof) с fb_verifier из users.json.
    const data0 = usersData || (await loadUsers());
    const name = String(loginName || "").trim().toLowerCase();
    const user = (data0.users || []).find((u) => String(u.login || "").toLowerCase() === name);
    if (!user?.fb_salt) {
      throw new Error("Для «Улучшений» администратору нужно заново задать вам пароль в Jarvis");
    }
    const proof = await pbkdf2Hex(password, user.fb_salt, user.iters || data0.pbkdf2_iterations || 200000);
    const res = await fetch(`${FEEDBACK_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: user.login, proof }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) throw new Error(data.message || "Не удалось подтвердить вход");
    setFeedbackToken(data.token);
    return data.token;
  }

  // Кнопки справа внизу: «Справка» (help*.js) и «Предложить улучшение» (feedback.js)
  function loadFeedbackModule() {
    if (EMBED_ID) return; // встроенный блок на главной — без кнопок справки и заявок
    if (!session()?.login || document.getElementById("login-form")) return;
    if (document.querySelector("script[data-jarvis-feedback]")) return;
    const asset = (name) =>
      scriptBase
        ? new URL(`./${name}?v=${FEEDBACK_V}`, scriptBase).href
        : `./shared/${name}?v=${FEEDBACK_V}`;
    for (const name of ["help.css", "feedback.css"]) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = asset(name);
      document.head.appendChild(css);
    }
    for (const name of ["help-content.js", "help.js", "feedback.js"]) {
      const js = document.createElement("script");
      js.src = asset(name);
      js.async = false; // сохранить порядок: контент справки → справка → заявки
      if (name === "feedback.js") js.dataset.jarvisFeedback = "1";
      document.body.appendChild(js);
    }
  }

  function loginPath() {
    return loginUrlFromHere;
  }

  // Монитор Jarvis: что человек делает на витрине — открыл раздел или вкладку, справку, вышел; раз в минуту —
  // «вкладка на экране» (a) или «открыта в фоне / без действий 5 мин» (b). Пачкой в облако (POST /activity).
  // Встроенные на главную графики не считаются. Вход, заявки, свою главную облако пишет само.
  const TRACK_MS = 60_000;
  const IDLE_MS = 5 * 60_000;
  let trackQueue = [];
  let trackArea = "";
  let trackTimer = null;
  let lastInput = Date.now();
  function track(kind, area, action, detail) {
    if (EMBED_ID || !feedbackToken()) return;
    trackQueue.push({ at: new Date().toISOString(), kind, area: area || trackArea || null, action: action || null, detail: detail || null });
    if (trackQueue.length >= 20) flushTrack(null);
  }
  function beatNow() {
    return document.visibilityState === "visible" && Date.now() - lastInput < IDLE_MS ? "a" : "b";
  }
  function flushTrack(beat, keepalive) {
    const token = feedbackToken();
    if (EMBED_ID || !token || (!trackQueue.length && !beat)) return;
    const events = trackQueue.splice(0, 50);
    // уход со страницы / выход: fetch keepalive с заголовком на другой домен Chrome не шлёт — sendBeacon, токен в теле
    if (keepalive && navigator.sendBeacon) {
      const sent = navigator.sendBeacon(`${FEEDBACK_URL}/activity`, new Blob([JSON.stringify({ token, events, beat: beat || null })], { type: "text/plain" }));
      if (sent) return;
    }
    fetch(`${FEEDBACK_URL}/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events, beat: beat || null }),
    }).catch(() => {});
  }
  function navLabel(id) {
    if (id === "home") return "Главная";
    return NAV_GROUPS.flatMap((g) => g.items).find((it) => it.id === id)?.label || "";
  }
  /** Нажатая вкладка: вкладка «Процессов» — это свой раздел меню, иначе — вкладка внутри раздела. */
  function trackTab(btn) {
    const label = (btn.textContent || "").replace(/\s+/g, " ").trim();
    const area = navLabel(`processes.${btn.getAttribute("data-tab")}`);
    if (btn.hasAttribute("data-tab") && area) {
      trackArea = area;
      track("view", area, "открыл раздел");
    } else if (label) track("view", trackArea, `вкладка «${label}»`);
  }
  function startTracking(current) {
    if (EMBED_ID || !feedbackToken()) return;
    trackArea = navLabel(current) || document.title.replace(/\s*·.*$/, "");
    track("view", trackArea, "открыл раздел");
    flushTrack(beatNow());
    if (trackTimer) return;
    for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.addEventListener(ev, () => (lastInput = Date.now()), { passive: true, capture: true });
    }
    document.addEventListener(
      "click",
      (ev) => {
        const btn = ev.isTrusted && ev.target.closest?.(".mod-tab");
        if (btn) trackTab(btn);
      },
      true,
    );
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") lastInput = Date.now();
      flushTrack(beatNow(), document.visibilityState === "hidden");
    });
    window.addEventListener("pagehide", () => flushTrack(null, true)); // переход в другой раздел — очередь не теряем
    trackTimer = setInterval(() => flushTrack(beatNow()), TRACK_MS);
  }

  function requireAuth(need) {
    const s = session();
    if (!s?.login) {
      const next = encodeURIComponent(location.pathname + location.search + location.hash);
      const sep = loginPath().includes("?") ? "&" : "?";
      location.href = `${loginPath()}${sep}next=${next}`;
      return null;
    }
    if (need && !hasAccess(s.access, need)) {
      const sep = loginPath().includes("?") ? "&" : "?";
      location.href = `${loginPath()}${sep}denied=1`;
      return null;
    }
    return s;
  }

  // Меню витрины: группы по смыслу. Пункт виден, только если есть доступ (hasAccess — те же правила, что раньше).
  // Вкладки «Процессов» — ссылки vyrobotka/?tab=…: страница сама открывает вкладку и проверяет доступ.
  const NAV_GROUPS = [
    {
      title: "Сервис",
      items: [
        { id: "quality", path: "quality/", label: "Качество", text: "сроки и KPI заказов в работе" },
        { id: "processes.tech", path: "tech/", label: "Техотдел", text: "выработка и скорость ремонта" },
        { id: "processes.buffer_quality", path: "vyrobotka/?tab=buffer_quality", tab: "buffer_quality", label: "Качество буфера", text: "квитанции без мастера" },
        { id: "processes.logistics", path: "vyrobotka/?tab=logistics", tab: "logistics", label: "Логистика", text: "проводки курьера и склада" },
      ],
    },
    {
      title: "Клиенты",
      items: [
        { id: "processes.upsell", path: "vyrobotka/?tab=upsell", tab: "upsell", label: "Досогласования", text: "доля и суммы по неделям" },
        { id: "processes.diag", path: "diag/", label: "Платная диагностика", text: "кандидаты из буфера" },
        { id: "processes.clients", path: "clients/", label: "Постоянные клиенты", text: "договоры и воронка" },
        { id: "processes.reviews", path: "reviews/", label: "Сбор отзывов", text: "рейтинг Google и прозвон" },
        { id: "processes.reviews_stats", path: "vyrobotka/?tab=reviews_stats", tab: "reviews_stats", label: "Статистика отзывов", text: "звонки по дням и менеджерам" },
      ],
    },
    {
      title: "Деньги",
      items: [
        { id: "processes.debt", path: "vyrobotka/?tab=debt", tab: "debt", label: "Дебиторка", text: "долги и решения по ним" },
        { id: "processes.branch_kpi", path: "vyrobotka/?tab=branch_kpi", tab: "branch_kpi", label: "КПД филиалов", text: "выручка и возвраты по филиалам" },
        { id: "finance", path: "finance/", label: "Финансы", text: "раздел в подготовке", soon: true },
      ],
    },
    {
      title: "Команда",
      items: [
        { id: "processes.schedule", path: "schedule/", label: "Расписание менеджеров", text: "смены на неделю" },
        { id: "processes.outsource", path: "outsource/", label: "Аутсорс мастера", text: "заказы у внешних мастеров" },
        { id: "processes.monitor", also: "processes.monitor_jarvis", path: "monitor/", label: "Монитор СЦ", text: "день менеджеров на шкале" },
        { id: "processes.tasks", path: "tasks/", label: "Распределение задач", text: "кто что делает и что уже в витрине" },
      ],
    },
  ];

  function navRoot() {
    const base = document.querySelector(".shell-brand")?.getAttribute("href") || "../";
    return base.endsWith("/") ? base : `${base}/`;
  }

  /** Группы меню с пунктами, доступными этому сотруднику (пустые группы убраны). */
  function navGroups(access) {
    return NAV_GROUPS.map((g) => ({
      title: g.title,
      items: g.items.filter((it) => hasAccess(access || [], it.id) || (it.also && hasAccess(access || [], it.also))),
    })).filter((g) => g.items.length);
  }

  function setActiveNav(id) {
    document.querySelectorAll(".sn-link[data-nav]").forEach((a) => {
      const on = a.getAttribute("data-nav") === id;
      a.classList.toggle("is-active", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    // На странице «Процессов» заголовок — название открытой вкладки
    const title = document.querySelector("[data-nav-title]");
    if (title) {
      const item = NAV_GROUPS.flatMap((g) => g.items).find((it) => it.id === id);
      if (item) title.textContent = item.label;
    }
  }

  function applyShellNav(active) {
    const s = session();
    const nav = document.querySelector(".shell-nav");
    const mods = document.querySelector(".shell-mods");
    if (!mods || !s) return;
    const access = s.access || [];
    const root = navRoot();
    const link = (it) =>
      `<a class="sn-link${it.soon ? " is-soon" : ""}" data-nav="${it.id}"${it.tab ? ` data-tab-link="${it.tab}"` : ""} href="${root}${it.path}">${escapeHtml(it.label)}</a>`;
    const groups = navGroups(access)
      .map(
        (g) => `<div class="sn-group" role="group" aria-label="${escapeHtml(g.title)}">
          <span class="sn-title">${escapeHtml(g.title)}</span>
          ${g.items.map(link).join("")}
        </div>`,
      )
      .join("");

    mods.innerHTML = `
      <div class="sn-group">${link({ id: "home", path: "", label: "Главная" })}</div>
      ${groups}
      <div class="sn-foot">
        <button type="button" class="sn-link sn-action" data-dock="hp-fab">Справка</button>
        <button type="button" class="sn-link sn-action" data-dock="fb-fab">Предложить улучшение <span class="sn-badge" hidden></span></button>
        <div class="shell-user">
          <span class="shell-user-name">${escapeHtml(s.login)}</span>
          <button type="button" class="shell-logout" id="jarvis-vitrine-logout">Выйти</button>
        </div>
      </div>`;

    // Кнопка «Меню» для телефона (на компьютере скрыта стилями)
    if (nav && !nav.querySelector(".sn-toggle")) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "sn-toggle";
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "Меню";
      toggle.addEventListener("click", () => {
        const open = !nav.classList.contains("is-open");
        nav.classList.toggle("is-open", open);
        toggle.setAttribute("aria-expanded", String(open));
      });
      nav.insertBefore(toggle, mods);
    }
    document.body.classList.add("has-sidebar");
    // На «Процессах» вкладка могла уже открыться (запомненная) — подсвечиваем её, а не стартовую
    let current = active === null || active === undefined ? "home" : active;
    const openTab = document.querySelector(".mod-tab.is-active[data-tab]");
    if (openTab && String(current).startsWith("processes")) current = `processes.${openTab.getAttribute("data-tab")}`;
    setActiveNav(current);
    startTracking(current);

    // Вкладка «Процессов» при открытой странице «Процессов» — без перезагрузки: нажимаем её кнопку
    mods.querySelectorAll("a[data-tab-link]").forEach((a) =>
      a.addEventListener("click", (e) => {
        const btn = document.querySelector(`.mod-tab[data-tab="${a.getAttribute("data-tab-link")}"]`);
        if (!btn || btn.hidden) return;
        e.preventDefault();
        btn.click();
        trackTab(btn);
        try {
          history.replaceState(null, "", a.href);
        } catch {
          /* ignore */
        }
        nav?.classList.remove("is-open");
      }),
    );

    // «Справка» и «Предложить улучшение» — нажимают кнопки модулей справки и заявок (их число непрочитанного — сюда же)
    mods.querySelectorAll("[data-dock]").forEach((b) =>
      b.addEventListener("click", () => {
        document.querySelector(`.${b.getAttribute("data-dock")}`)?.click();
        nav?.classList.remove("is-open");
      }),
    );
    mirrorFeedbackBadge(mods);

    document.getElementById("jarvis-vitrine-logout")?.addEventListener("click", () => {
      track("logout", "Вход", "вышел из витрины");
      flushTrack(null, true);
      clearSession();
      location.href = loginPath();
    });
  }

  function mirrorFeedbackBadge(mods) {
    const target = mods.querySelector('[data-dock="fb-fab"] .sn-badge');
    if (!target || typeof MutationObserver === "undefined") return;
    const sync = () => {
      const src = document.querySelector(".fb-fab .fb-fab-badge");
      const text = src && !src.hidden ? src.textContent.trim() : "";
      target.textContent = text;
      target.hidden = !text;
    };
    // Кнопка заявок появляется позже (модуль грузится после страницы): ждём её, затем следим только за её счётчиком
    const attach = () => {
      const src = document.querySelector(".fb-fab .fb-fab-badge");
      if (!src) return false;
      sync();
      new MutationObserver(sync).observe(src, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
      return true;
    };
    if (attach()) return;
    const wait = new MutationObserver(() => {
      if (attach()) wait.disconnect();
    });
    wait.observe(document.body, { subtree: true, childList: true });
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function filterProcessesTabs(access) {
    const needByTab = {
      upsell: "processes.upsell",
      debt: "processes.debt",
      branch_kpi: "processes.branch_kpi",
      reviews: "processes.reviews",
      reviews_stats: "processes.reviews_stats",
      buffer_quality: "processes.buffer_quality",
      outsource: "processes.outsource",
      clients: "processes.clients",
      diag: "processes.diag",
      logistics: "processes.logistics",
      tech: "processes.tech",
      schedule: "processes.schedule",
      monitor: "processes.monitor",
    };
    document.querySelectorAll(".mod-tab[data-tab]").forEach((btn) => {
      const tab = btn.getAttribute("data-tab");
      const need = needByTab[tab] || "processes.upsell";
      const ok = hasAccess(access, need);
      btn.hidden = !ok;
      if (!ok && btn.classList.contains("is-active")) btn.classList.remove("is-active");
    });
    // Не «кликать» вкладки отдельных страниц (отзывы, аутсорс, клиенты, диагностика, расписание, монитор) — клик по ним уводит со страницы
    const separate = new Set(["reviews", "outsource", "clients", "diag", "tech", "schedule", "monitor"]);
    const visible = [...document.querySelectorAll(".mod-tab[data-tab]:not([hidden])")].filter(
      (b) => !separate.has(b.getAttribute("data-tab")),
    );
    if (visible.length && !visible.some((b) => b.classList.contains("is-active"))) {
      visible[0].click();
    }
  }

  window.JarvisVitrineAuth = {
    session,
    login,
    logout: clearSession,
    requireAuth,
    applyShellNav,
    setActiveNav,
    navGroups,
    navItems: () => NAV_GROUPS.flatMap((g) => g.items.map((it) => ({ ...it, group: g.title }))),
    hasAccess,
    canSeeNav,
    filterProcessesTabs,
    loadUsers,
    feedbackUrl,
    feedbackToken,
    setFeedbackToken,
    fetchFeedbackToken,
    cloudFetch,
    loadSnapshot,
    track,
    embed: EMBED_ID,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadFeedbackModule);
    if (EMBED_ID) document.addEventListener("DOMContentLoaded", applyEmbed);
  } else {
    loadFeedbackModule();
    if (EMBED_ID) applyEmbed();
  }
})();
