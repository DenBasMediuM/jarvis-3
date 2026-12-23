/* Вход на витрину Pages: PBKDF2 по docs/auth/users.json */
(function () {
  const SESSION_KEY = "jarvis.vitrine.session";
  // Cloudflare Worker модуля «Улучшения» (серверная проверка пароля + заявки)
  const FEEDBACK_URL = "https://jarvis-feedback.isaev-denis-igorevih.workers.dev";
  const FEEDBACK_V = "20261223-monitor1";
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
    if (id === "processes.monitor") return hasAccess(accessList, "processes.monitor");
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

  function applyShellNav(active) {
    const s = session();
    const mods = document.querySelector(".shell-mods");
    if (!mods || !s) return;
    const access = s.access || [];
    const base = document.querySelector(".shell-brand")?.getAttribute("href") || "../";
    const root = base.endsWith("/") ? base : `${base}/`;
    // Только верхний уровень. Подразделы Процессов — вкладки на странице, не в шапке.
    const items = [
      { id: "quality", href: `${root}quality/`, label: "Качество" },
      { id: "processes", href: `${root}vyrobotka/`, label: "Процессы" },
      { id: "finance", href: `${root}finance/`, label: "Финансы" },
    ];

    const html = items
      .filter((it) => canSeeNav(access, it.id))
      .map((it) => {
        const isActive =
          active === it.id ||
          (it.id === "processes" && String(active || "").startsWith("processes"));
        return `<a class="shell-mod ${isActive ? "is-active" : ""}" href="${it.href}">${it.label}</a>`;
      })
      .join("");

    mods.innerHTML = `${html}
      <div class="shell-user">
        <span class="shell-user-name">${escapeHtml(s.login)}</span>
        <button type="button" class="shell-logout" id="jarvis-vitrine-logout">Выйти</button>
      </div>`;

    document.getElementById("jarvis-vitrine-logout")?.addEventListener("click", () => {
      clearSession();
      location.href = loginPath();
    });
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
    hasAccess,
    canSeeNav,
    filterProcessesTabs,
    loadUsers,
    feedbackUrl,
    feedbackToken,
    setFeedbackToken,
    fetchFeedbackToken,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadFeedbackModule);
  } else {
    loadFeedbackModule();
  }
})();
