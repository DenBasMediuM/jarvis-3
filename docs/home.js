/* Главная витрины: плитки разделов по группам. С правом «Настройка главной» (home.custom) — своя раскладка:
   блоки, порядок и размер карточек, графики и блоки разделов. График встраивается страницей раздела с ?embed=<id>
   (auth.js показывает только этот блок), поэтому он такой же, как в разделе. Раскладка — в облаке (/home/layout). */
(() => {
  const HOME_ACCESS = "home.custom";
  // Графики и блоки разделов: page — ссылка на раздел, embed — id элемента на его странице.
  const CATALOG = [
    { id: "chart.debt", group: "Деньги", need: "processes.debt", page: "vyrobotka/?tab=debt", embed: "chart-debt", title: "Динамика дебиторки" },
    { id: "block.debt_kpis", group: "Деньги", need: "processes.debt", page: "vyrobotka/?tab=debt", embed: "debt-kpis", title: "Дебиторка: плашки", block: true, s: 4 },
    { id: "chart.bk_accept", group: "Деньги", need: "processes.branch_kpi", page: "vyrobotka/?tab=branch_kpi", embed: "chart-bk-accept", title: "КПД филиалов: приёмки" },
    { id: "chart.bk_gross", group: "Деньги", need: "processes.branch_kpi", page: "vyrobotka/?tab=branch_kpi", embed: "chart-bk-gross", title: "КПД филиалов: валовая прибыль" },
    { id: "chart.bk_net", group: "Деньги", need: "processes.branch_kpi", page: "vyrobotka/?tab=branch_kpi", embed: "chart-bk-net", title: "КПД филиалов: чистая прибыль" },
    { id: "chart.bk_return", group: "Деньги", need: "processes.branch_kpi", page: "vyrobotka/?tab=branch_kpi", embed: "chart-bk-return", title: "КПД филиалов: коэффициент возврата" },
    { id: "block.bk_kpis", group: "Деньги", need: "processes.branch_kpi", page: "vyrobotka/?tab=branch_kpi", embed: "branch-kpi-kpis", title: "КПД филиалов: плашки", block: true, s: 4 },
    { id: "block.gr_verdict", group: "Деньги", need: "finance", page: "finance/", embed: "gr-verdict", title: "Карта роста: успеваем ли (вывод)", block: true, s: 4 },
    { id: "block.gr_cards", group: "Деньги", need: "finance", page: "finance/", embed: "gr-cards", title: "Карта роста: год, месяц, прогноз против прошлого года", block: true, s: 4 },
    { id: "block.gr_why", group: "Деньги", need: "finance", page: "finance/", embed: "gr-why", title: "Карта роста: деньги рычагов против плана" },
    { id: "chart.gr_cum", group: "Деньги", need: "finance", page: "finance/", embed: "gr-cum-card", title: "Карта роста: прибыль — прошлый год, план, факт" },
    { id: "block.gr_lever_table", group: "Деньги", need: "finance", page: "finance/", embed: "gr-lever-table", title: "Карта роста: рычаги — прошлый год, сейчас, цель", block: true, s: 4 },
    { id: "chart.gr_rates", group: "Деньги", need: "finance", page: "finance/", embed: "gr-rates-card", title: "Карта роста: отказы и пустые по месяцам" },
    { id: "block.gr_breakdown", group: "Деньги", need: "finance", page: "finance/", embed: "gr-breakdown", title: "Карта роста: где теряем (мастера, приёмщики)", block: true, s: 4 },
    { id: "block.gr_sheet", group: "Деньги", need: "finance", page: "finance/", embed: "gr-sheet", title: "Карта роста: план на год (карта)", block: true, s: 4 },
    { id: "chart.upsell_money", group: "Клиенты", need: "processes.upsell", page: "vyrobotka/?tab=upsell", embed: "chart-money", title: "Досогласования: суммы" },
    { id: "chart.upsell_volume", group: "Клиенты", need: "processes.upsell", page: "vyrobotka/?tab=upsell", embed: "chart-volume", title: "Досогласования: объёмы и доля" },
    { id: "chart.upsell_who", group: "Клиенты", need: "processes.upsell", page: "vyrobotka/?tab=upsell", embed: "chart-upsell-who", title: "Кто проводил досогласования" },
    { id: "block.upsell_kpis", group: "Клиенты", need: "processes.upsell", page: "vyrobotka/?tab=upsell", embed: "upsell-kpis", title: "Досогласования: плашки", block: true, s: 4 },
    { id: "chart.rs_outcomes", group: "Клиенты", need: "processes.reviews_stats", page: "vyrobotka/?tab=reviews_stats", embed: "chart-rs-outcomes", title: "Отзывы: исходы звонков" },
    { id: "chart.rs_google", group: "Клиенты", need: "processes.reviews_stats", page: "vyrobotka/?tab=reviews_stats", embed: "chart-rs-google", title: "Текущий рейтинг Google" },
    { id: "chart.rs_google_dyn", group: "Клиенты", need: "processes.reviews_stats", page: "vyrobotka/?tab=reviews_stats", embed: "chart-rs-google-dyn", title: "Динамика рейтинга Google" },
    { id: "chart.rs_calls_dyn", group: "Клиенты", need: "processes.reviews_stats", page: "vyrobotka/?tab=reviews_stats", embed: "chart-rs-calls-dyn", title: "Отзывы: обработка пула по дням" },
    { id: "block.rs_kpis", group: "Клиенты", need: "processes.reviews_stats", page: "vyrobotka/?tab=reviews_stats", embed: "reviews-stats-kpis", title: "Статистика отзывов: плашки", block: true, s: 4 },
    { id: "block.cl_sum_kpis", group: "Клиенты", need: "processes.clients_lead", page: "clients/?tab=summary", embed: "cl-sum-kpis", title: "Постоянные клиенты: плашки сводки", block: true, s: 4 },
    { id: "block.cl_sum_funnel", group: "Клиенты", need: "processes.clients_lead", page: "clients/?tab=summary", embed: "cl-sum-funnel", title: "Постоянные клиенты: воронка" },
    { id: "block.cl_sum_alerts", group: "Клиенты", need: "processes.clients_lead", page: "clients/?tab=summary", embed: "cl-sum-alerts", title: "Постоянные клиенты: требует внимания" },
    { id: "block.cl_sum_trend", group: "Клиенты", need: "processes.clients_lead", page: "clients/?tab=summary", embed: "cl-sum-trend", title: "Постоянные клиенты: растут и падают" },
    { id: "block.cl_act_kpis", group: "Клиенты", need: "processes.clients", page: "clients/?tab=activity", embed: "cl-act-kpis", title: "Постоянные клиенты: активность (плашки)", block: true, s: 4 },
    { id: "chart.cl_days", group: "Клиенты", need: "processes.clients", page: "clients/?tab=activity", embed: "cl-act-days", title: "Постоянные клиенты: действия по дням" },
    { id: "block.dg_kpis", group: "Клиенты", need: "processes.diag_lead", page: "diag/?tab=stats", embed: "dg-kpis", title: "Платная диагностика: плашки", block: true, s: 4 },
    { id: "chart.dg_days", group: "Клиенты", need: "processes.diag_lead", page: "diag/?tab=stats", embed: "dg-days", title: "Платная диагностика: согласовано по дням" },
    { id: "block.dg_by_cat", group: "Клиенты", need: "processes.diag_lead", page: "diag/?tab=stats", embed: "dg-by-cat", title: "Платная диагностика: по категориям техники" },
    { id: "chart.quality_masters", group: "Сервис", need: "quality", page: "quality/", embed: "chart-masters", tab: "summary", title: "Качество: средний KPI по мастерам" },
    { id: "chart.quality_kpi", group: "Сервис", need: "quality", page: "quality/", embed: "chart-kpi", tab: "dynamics", title: "Качество: KPI по дням" },
    { id: "chart.quality_days", group: "Сервис", need: "quality", page: "quality/", embed: "chart-days", tab: "dynamics", title: "Качество: сроки, дни" },
    { id: "chart.tech_month", group: "Сервис", need: "processes.tech", page: "tech/", embed: "tc-chart", title: "Техотдел: выработка по месяцам" },
    { id: "chart.tech_speed", group: "Сервис", need: "processes.tech", page: "tech/", embed: "tc-speed-card", title: "Техотдел: скорость ремонта" },
    { id: "block.tech_kpis", group: "Сервис", need: "processes.tech", page: "tech/", embed: "tc-kpis", title: "Техотдел: плашки месяца", block: true, s: 4 },
    { id: "chart.bq_buffer", group: "Сервис", need: "processes.buffer_quality", page: "vyrobotka/?tab=buffer_quality", embed: "chart-bq-buffer", title: "Динамика буфера" },
    { id: "chart.bq_dispatch", group: "Сервис", need: "processes.buffer_quality", page: "vyrobotka/?tab=buffer_quality", embed: "chart-bq-dispatch", title: "Качество раздачи из буфера" },
    { id: "chart.bq_masters", group: "Сервис", need: "processes.buffer_quality", page: "vyrobotka/?tab=buffer_quality", embed: "chart-bq-masters", title: "Раздача из буфера по дням" },
    { id: "block.bq_kpis", group: "Сервис", need: "processes.buffer_quality", page: "vyrobotka/?tab=buffer_quality", embed: "buffer-quality-kpis", title: "Качество буфера: плашки", block: true, s: 4 },
    { id: "chart.lg_weeks", group: "Сервис", need: "processes.logistics", page: "vyrobotka/?tab=logistics", embed: "chart-lg-weeks", title: "Логистика: затраты по неделям" },
    { id: "chart.lg_days", group: "Сервис", need: "processes.logistics", page: "vyrobotka/?tab=logistics", embed: "chart-lg-days", title: "Логистика: дни поездок в неделю" },
    { id: "chart.lg_months", group: "Сервис", need: "processes.logistics", page: "vyrobotka/?tab=logistics", embed: "chart-lg-months", title: "Логистика: затраты по месяцам" },
    { id: "block.lg_kpis", group: "Сервис", need: "processes.logistics", page: "vyrobotka/?tab=logistics", embed: "logistics-kpis", title: "Логистика: плашки", block: true, s: 4 },
    { id: "chart.os_days", group: "Команда", need: "processes.outsource", page: "outsource/?tab=activity", embed: "os-act-days", title: "Аутсорс: действия по дням" },
    { id: "block.os_act_kpis", group: "Команда", need: "processes.outsource", page: "outsource/?tab=activity", embed: "os-act-kpis", title: "Аутсорс: активность за неделю (плашки)", block: true, s: 4 },
    { id: "block.os_sum_kpis", group: "Команда", need: "processes.outsource_lead", page: "outsource/?tab=summary", embed: "os-sum-kpis", title: "Аутсорс: плашки сводки", block: true, s: 4 },
    { id: "block.os_sum_progress", group: "Команда", need: "processes.outsource_lead", page: "outsource/?tab=summary", embed: "os-sum-progress", title: "Аутсорс: прогресс к цели и воронка" },
    { id: "block.monitor_kpis", group: "Команда", need: "processes.monitor", page: "monitor/", embed: "mn-kpis", title: "Монитор СЦ: плашки дня", block: true, s: 4 },
    { id: "block.monitor_attn", group: "Команда", need: "processes.monitor", page: "monitor/", embed: "mn-attn", title: "Монитор СЦ: требует внимания", block: true, s: 4 },
    { id: "block.monitor_timeline", group: "Команда", need: "processes.monitor", page: "monitor/", embed: "mn-timeline", title: "Монитор СЦ: день по менеджерам", block: true, s: 4 },
    { id: "block.monitor_summary", group: "Команда", need: "processes.monitor", page: "monitor/", embed: "mn-summary", title: "Монитор СЦ: сводка", block: true, s: 4 },
    { id: "block.jarvis_kpis", group: "Команда", need: "processes.monitor_jarvis", page: "monitor/?view=jarvis", embed: "jv-kpis", title: "Монитор Jarvis: плашки дня", block: true, s: 4 },
    { id: "block.jarvis_timeline", group: "Команда", need: "processes.monitor_jarvis", page: "monitor/?view=jarvis", embed: "jv-timeline", title: "Монитор Jarvis: день по пользователям", block: true, s: 4 },
    { id: "block.jarvis_summary", group: "Команда", need: "processes.monitor_jarvis", page: "monitor/?view=jarvis", embed: "jv-summary", title: "Монитор Jarvis: сводка", block: true, s: 4 },
    { id: "block.tasks_kpis", group: "Команда", need: "processes.tasks", page: "tasks/", embed: "ts-kpis", title: "Распределение задач: плашки", block: true, s: 4 },
    { id: "block.tasks_calendar", group: "Команда", need: "processes.tasks", page: "tasks/", embed: "ts-cal", title: "Распределение задач: кто что делал по задачам", block: true, s: 4 },
    { id: "block.tasks_people", group: "Команда", need: "processes.tasks", page: "tasks/", embed: "ts-people", title: "Распределение задач: люди", block: true, s: 4 },
  ];
  const CATALOG_GROUPS = ["Деньги", "Клиенты", "Сервис", "Команда"];
  const SIZES = [
    [1, "S", "Узкая — четверть ряда"],
    [2, "M", "Половина ряда"],
    [4, "L", "Во всю ширину"],
  ];

  const $ = (sel) => document.querySelector(sel);
  const esc = (v) =>
    String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  let auth = null;
  let S = null;
  let CAN = false;
  let TILE_BY = new Map(); // "tile:<id раздела>" → пункт меню + группа
  let WIDGET_BY = new Map(); // id графика → описание из CATALOG (только доступные)
  let LAYOUT = null;
  let EDIT = false;
  let sortables = [];
  let catalogSortables = [];
  const groupsEl = () => document.getElementById("home-groups");
  const tileId = (it) => `tile:${it.id}`;
  const embedUrl = (w) =>
    `./${w.page}${w.page.includes("?") ? "&" : "?"}embed=${encodeURIComponent(w.embed)}${w.tab ? `&embed_tab=${encodeURIComponent(w.tab)}` : ""}`;
  const defSize = (id) => (TILE_BY.has(id) ? 1 : WIDGET_BY.get(id)?.s || 2);
  const onHome = (id) => !!groupsEl().querySelector(`[data-item="${CSS.escape(id)}"]`);

  // ---------- облако ----------
  async function cloudReq(path, method = "GET", body) {
    const base = auth.feedbackUrl?.() || "";
    const token = auth.feedbackToken?.() || "";
    if (!base || !token) throw new Error("нет облака — выйдите и войдите заново");
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.message || String(res.status));
    return data;
  }
  // Данные плиток: один запрос на путь за время жизни страницы (после перестановки карточек не качаем заново)
  const memo = new Map();
  const once = (key, fn) => {
    if (!memo.has(key)) memo.set(key, fn().catch((e) => (memo.delete(key), Promise.reject(e))));
    return memo.get(key);
  };
  const load = (path) =>
    once(`f:${path}`, async () => {
      const res = await fetch(`./${path}?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    });
  const cloud = (path) => once(`c:${path}`, () => cloudReq(path));

  // ---------- раскладка ----------
  function defaultLayout() {
    return {
      v: 1,
      blocks: auth
        .navGroups(S.access)
        .filter((g) => g.items.length)
        .map((g) => ({ t: g.title, items: g.items.map((it) => ({ id: tileId(it), s: 1 })) })),
      known: [...TILE_BY.keys()],
    };
  }
  /** Сохранённая раскладка: без недоступного и повторов; разделы, которых не было при сохранении, — в блок своей группы. */
  function prepare(raw) {
    if (!raw?.blocks?.length) return defaultLayout();
    const seen = new Set();
    const blocks = raw.blocks.map((b) => ({
      t: String(b.t || "Блок"),
      items: (b.items || [])
        .filter((it) => (TILE_BY.has(it.id) || WIDGET_BY.has(it.id)) && !seen.has(it.id) && seen.add(it.id))
        .map((it) => ({ id: it.id, s: [1, 2, 4].includes(Number(it.s)) ? Number(it.s) : defSize(it.id) })),
    }));
    const known = new Set(raw.known || []);
    for (const [id, t] of TILE_BY) {
      if (seen.has(id) || known.has(id)) continue;
      (blocks.find((b) => b.t === t.group) || blocks[blocks.length - 1]).items.push({ id, s: 1 });
    }
    return { v: 1, blocks, known: raw.known || [] };
  }
  function collect() {
    return {
      v: 1,
      blocks: [...groupsEl().querySelectorAll("[data-block]")].map((sec) => ({
        t: sec.querySelector(".hb-input").value.replace(/\s+/g, " ").trim() || "Блок",
        items: [...sec.querySelectorAll("[data-item]")].map((el) => ({ id: el.dataset.item, s: Number(el.dataset.s) || 1 })),
      })),
      known: [...TILE_BY.keys()],
    };
  }

  // ---------- отрисовка ----------
  function toolsHtml(s) {
    return `<span class="hi-tools">${SIZES.map(([n, l, t]) => `<button type="button" data-size="${n}" class="${n === s ? "is-on" : ""}" title="${t}">${l}</button>`).join("")}<button type="button" data-remove title="Убрать с главной">✕</button></span>`;
  }
  function itemHtml(id, s) {
    const t = TILE_BY.get(id);
    if (t) {
      return `<a class="home-tile is-s${s}${t.soon ? " is-soon" : ""}" href="./${t.path}" data-tile="${t.id}" data-item="${id}" data-s="${s}" draggable="false">${toolsHtml(s)}
        <strong>${esc(t.label)}</strong>
        <span class="home-tile-value" hidden></span>
        <span class="home-tile-text">${esc(t.text)}</span>
      </a>`;
    }
    const w = WIDGET_BY.get(id);
    if (!w) return "";
    return `<div class="home-widget is-s${s}" data-item="${id}" data-s="${s}">${toolsHtml(s)}
        <div class="hw-head"><strong>${esc(w.title)}</strong><a href="./${w.page}">открыть раздел →</a></div>
        <iframe class="hw-frame is-loading" title="${esc(w.title)}" data-src="${esc(embedUrl(w))}"></iframe>
        <span class="hw-cover"></span>
      </div>`;
  }
  function blockHtml(b) {
    return `<section class="home-group" data-block aria-label="${esc(b.t)}">
        <div class="hb-head">
          <span class="hb-grip" title="Перетащить блок">⠿</span>
          <h2>${esc(b.t)}</h2>
          <input class="hb-input" value="${esc(b.t)}" maxlength="60" aria-label="Название блока" />
          <span class="hb-tools"><button type="button" data-block-move="-1" title="Выше">▲</button><button type="button" data-block-move="1" title="Ниже">▼</button><button type="button" data-block-remove>Удалить блок</button></span>
        </div>
        <div class="home-grid">${b.items.map((it) => itemHtml(it.id, it.s)).join("")}</div>
      </section>`;
  }
  function markEmpty() {
    groupsEl().querySelectorAll("[data-block]").forEach((sec) => sec.classList.toggle("is-empty", !sec.querySelector("[data-item]")));
  }
  function render(layout) {
    groupsEl().innerHTML = layout.blocks.map(blockHtml).join("") + `<button type="button" class="home-addblock" id="home-addblock">+ Новый блок</button>`;
    markEmpty();
    watchFrames();
    fillTiles();
  }

  // ---------- графики разделов: грузим, только когда видны, по 2 за раз; высота — по содержимому ----------
  let io = null;
  const queue = [];
  let active = 0;
  function watchFrames() {
    io?.disconnect();
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          queue.push(e.target);
        }
        pump();
      },
      { rootMargin: "300px" },
    );
    groupsEl().querySelectorAll("iframe.hw-frame[data-src]").forEach((f) => io.observe(f));
  }
  function pump() {
    while (active < 2 && queue.length) {
      const f = queue.shift();
      if (!f.isConnected || !f.dataset.src) continue;
      active += 1;
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        setTimeout(() => {
          active -= 1;
          pump();
        }, 500);
      };
      // load приходит и после переноса карточки в другой блок (iframe перезагружается) — подгоняем высоту каждый раз
      f.addEventListener("load", () => fitFrame(f));
      f.addEventListener("load", release, { once: true });
      setTimeout(release, 8000);
      f.src = f.dataset.src;
      delete f.dataset.src;
    }
  }
  function fitFrame(f) {
    let doc = null;
    try {
      doc = f.contentDocument;
    } catch {
      doc = null;
    }
    if (!doc?.body) return;
    const fit = () => {
      const h = Math.ceil(doc.body.getBoundingClientRect().height);
      if (h > 24) {
        f.style.height = `${h}px`;
        f.classList.remove("is-loading");
        f.parentElement?.querySelector(".hw-empty")?.remove();
      }
    };
    new ResizeObserver(fit).observe(doc.body);
    fit();
    setTimeout(() => {
      if (!f.isConnected || !f.classList.contains("is-loading")) return;
      f.classList.remove("is-loading");
      f.style.height = "0px";
      f.insertAdjacentHTML("afterend", `<p class="home-empty hw-empty">Нет данных для графика — откройте раздел.</p>`);
    }, 15000);
  }

  // ---------- цифры плиток (те же снимки и облачные состояния, что читают разделы) ----------
  function fillTiles() {
    const box = groupsEl();
    // Мини-сводка плитки: крупная цифра + одна строка. Данные — те же снимки и облачные состояния,
    // что читают разделы; нет данных или нет связи — остаётся описание раздела.
    const fmt = (n) => Number(n || 0).toLocaleString("ru-RU", { maximumFractionDigits: 0 });
    const num1 = (n) => Number(n).toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const pad = (n) => String(n).padStart(2, "0");
    const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today = dayKey(new Date());
    const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
    const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
    const MONTHS_PREP = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
    const FORMS = { gen: MONTHS_GEN, prep: MONTHS_PREP };
    const monthOf = (ym, form) => (FORMS[form] || MONTHS)[Number(String(ym).slice(5, 7)) - 1] || "";
    // часть строки: текст или {t, tone: "bad" | "warn"} — подсвечивается только то, что требует внимания
    const part = (p) => (typeof p === "string" ? esc(p) : `<b class="home-tone-${p.tone}">${esc(p.t)}</b>`);
    const setTile = (id, value, parts, title) => {
      const tile = box.querySelector(`[data-tile="${id}"]`);
      if (!tile || value === null || value === undefined || value === "") return;
      const v = tile.querySelector(".home-tile-value");
      v.textContent = value;
      v.hidden = false;
      if (parts) tile.querySelector(".home-tile-text").innerHTML = [].concat(parts).filter(Boolean).map(part).join(" · ");
      if (title) tile.title = title;
    };
    const has = (id) => !!box.querySelector(`[data-tile="${id}"]`);
    const run = (ids, fn) => {
      if ([].concat(ids).some(has)) fn().catch(() => {});
    };
    const warnIf = (cond, t) => (cond ? { t, tone: "warn" } : t);
    const badIf = (cond, t) => (cond ? { t, tone: "bad" } : t);

    // ---- снимки (как раньше, без облака) ----
    run("quality", async () => {
      const d = await load("quality/data.json");
      const a = d.analysis || {};
      const urgent = Number(a.urgent_total) || 0;
      const kpi = a.portfolio?.avg_order_kpi;
      setTile("quality", fmt(d.counts?.orders ?? (d.orders || []).length), [
        "заказов в работе",
        badIf(urgent > 0, `срочных ${fmt(urgent)}`),
        kpi != null ? `KPI ${fmt(kpi)}` : "",
      ]);
    });
    run("processes.buffer_quality", async () => {
      const d = await load("buffer-quality/data.json");
      const l = d.live || d.latest;
      if (!l) return;
      const over = Number(l.buffer_over_3d) || 0;
      setTile("processes.buffer_quality", `${fmt(l.buffer_count)} в буфере`, [
        warnIf(over > 0, `дольше 3 дн. ${fmt(over)}`),
        d.latest?.assigned_from_buffer != null ? `мастерам ${fmt(d.latest.assigned_from_buffer)}` : "",
      ]);
    });
    run("processes.logistics", async () => {
      const d = await load("logistics/data.json");
      const s = d.summary;
      if (!s || s.month_total == null) return;
      setTile("processes.logistics", `${fmt(s.month_total)} грн`, [
        `за ${monthOf(s.month)}`,
        s.prev_month_total != null ? `в ${monthOf(s.prev_month, "prep")} ${fmt(s.prev_month_total)}` : "",
      ]);
    });
    run(["processes.debt", "processes.upsell"], async () => {
      const d = await cloud("/snapshot/vyrobotka"); // телефоны клиентов — только из облака по входу
      const debt = (d.debt_daily || []).slice(-1)[0];
      if (debt) {
        const red = Number(d.debt_table_counts?.red) || 0;
        const pending = Number(d.debt_table_counts?.pending ?? d.counts?.pending) || 0;
        setTile("processes.debt", `${fmt(debt.crm_debt_sum)} грн`, [
          badIf(red > 0, `красных ${fmt(red)}`),
          warnIf(pending > 0, `на модерации ${fmt(pending)}`),
        ]);
      }
      const sheet = (d.upsell_sheets || []).slice(-1)[0];
      const weekLabel = (x) => {
        const m = String(x.sort_ym || "").slice(4, 6);
        if (!x.sort_a || !x.sort_b || !m) return x.sheet_title || "";
        return x.sort_a <= x.sort_b ? `${pad(x.sort_a)}–${pad(x.sort_b)}.${m}` : `${pad(x.sort_a)}–${pad(x.sort_b)}`;
      };
      if (sheet && sheet.upsell_ratio != null) {
        setTile("processes.upsell", `${(sheet.upsell_ratio * 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%`, [
          `неделя ${weekLabel(sheet)}`,
          `ср. ${fmt(sheet.avg_upsell)} грн`,
        ]);
      }
    });
    run(["processes.reviews", "processes.reviews_stats"], async () => {
      const d = await cloud("/snapshot/reviews");
      const names = Object.fromEntries((d.branches || []).map((b) => [b.id, b.name]));
      const rows = (d.google_latest || []).filter((r) => r.rating != null);
      const pool = d.counts?.pool ?? (d.cards || []).length;
      setTile(
        "processes.reviews",
        `${fmt(pool)} к звонку`,
        rows.length ? `Google ★ ${rows.map((r) => num1(r.rating)).join(" · ")}` : "кандидатов в пуле",
        rows.length ? `Рейтинг Google: ${rows.map((r) => `${names[r.branch_id] || r.branch_id} ${num1(r.rating)}`).join(", ")}` : "",
      );
      if (d.will_review_rate != null && d.calls_total) {
        setTile("processes.reviews_stats", `${Math.round(d.will_review_rate * 100)}%`, ["оставят отзыв", `звонков ${fmt(d.calls_total)}`]);
      }
    });
    run("processes.branch_kpi", async () => {
      const d = await load("branch-kpi/data.json");
      const rows = d.months || [];
      if (!rows.length) return;
      const key = (r) => r.year * 100 + r.month;
      const last = Math.max(...rows.map(key));
      const cur = rows.filter((r) => key(r) === last);
      const acc = cur.reduce((x, r) => x + (Number(r.acceptances) || 0), 0);
      const net = cur.reduce((x, r) => x + (Number(r.net_profit) || 0), 0);
      setTile("processes.branch_kpi", `${fmt(acc)} приёмок`, [MONTHS[(last % 100) - 1] || "", badIf(net < 0, `чистая ${fmt(net)} грн`)]);
    });
    run("processes.outsource", async () => {
      const d = await load("outsource/data.json");
      const list = Object.values(d.outsourcers || {});
      if (!list.length) return;
      const sum = (k) => list.reduce((x, o) => x + (Number(o[k]) || 0), 0);
      const long = sum("long_at_master");
      setTile("processes.outsource", `${fmt(sum("in_work"))} устр.`, [warnIf(long > 0, `долго у мастера ${fmt(long)}`), `готово ${fmt(sum("ready"))}`]);
    });

    // ---- облако (только разделы, к которым есть доступ; ошибка — плитка остаётся с описанием) ----
    run("processes.tech", async () => {
      const d = await cloud("/tech/state");
      const months = d.pay_months || [];
      const m = months.find((x) => x.in_progress) || months[months.length - 1];
      if (!m) return;
      setTile("processes.tech", `${fmt(m.total)} грн`, [`выработка ${monthOf(m.month, "gen")}`, m.pct != null ? `ступень ${String(m.pct).replace(".", ",")}%` : ""]);
    });
    run("processes.diag", async () => {
      const d = await cloud("/diag/state");
      const cases = d.cases || [];
      const plan = Number(d.plan?.daily_agreed) || 1;
      const t = new Date();
      const monday = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7));
      const ws = dayKey(monday);
      const agreed = cases.filter((c) => c.status === "agreed" && (c.status_at || c.updated_at)).map((c) => dayKey(new Date(c.status_at || c.updated_at)));
      const todayN = agreed.filter((x) => x === today).length;
      const weekN = agreed.filter((x) => x >= ws).length;
      setTile("processes.diag", `${todayN} / ${plan}`, [warnIf(todayN < plan, "согласовано сегодня"), `за неделю ${fmt(weekN)}`]);
    });
    run("processes.clients", async () => {
      const d = await cloud("/clients/state");
      const cl = d.clients || [];
      const regular = cl.filter((c) => c.stage === "active").length;
      const funnel = cl.filter((c) => ["found", "contacted", "offer", "trial"].includes(c.stage)).length;
      const contracts = (d.contracts || []).filter((c) => c.status === "active" && (!c.valid_to || c.valid_to >= today)).length;
      setTile("processes.clients", `${fmt(regular)} постоянных`, [`в воронке ${fmt(funnel)}`, `договоров ${fmt(contracts)}`]);
    });
    run("processes.schedule", async () => {
      const d = await cloud("/schedule/state");
      const shifts = (d.shifts || []).filter((x) => x.date === today);
      const people = new Set(shifts.map((x) => x.manager_id)).size;
      const rows = (d.rows || [])
        .map((r) => ({ name: r.name, n: new Set(shifts.filter((x) => x.branch_id === r.id).map((x) => x.manager_id)).size }))
        .filter((r) => r.n);
      setTile("processes.schedule", `${fmt(people)} сегодня`, rows.length ? rows.map((r) => `${r.name} ${r.n}`) : "смен на сегодня нет");
    });
    run("processes.monitor", async () => {
      const d = await cloud("/monitor/day");
      const mgr = d.managers || [];
      const total = mgr.reduce((x, m) => x + (Number(m.summary?.total) || 0), 0);
      const onShift = mgr.filter((m) => (m.shifts || []).length).length;
      setTile("processes.monitor", fmt(total), ["действий сегодня", `на смене ${fmt(onShift)}`]);
    });
    run("processes.tasks", async () => {
      const d = await cloud("/tasks");
      const tasks = d.tasks || [];
      const out = tasks.filter((t) => !t.module).length;
      const pct = tasks.length ? Math.round(((tasks.length - out) / tasks.length) * 100) : 0;
      setTile("processes.tasks", `${fmt(tasks.length)} задач`, [`в витрине ${pct}%`, warnIf(out > 0, `вне витрины ${fmt(out)}`)]);
    });
  }

  // ---------- режим настройки ----------
  let sortableP = null;
  function loadSortable() {
    if (window.Sortable) return Promise.resolve(true);
    sortableP ||= new Promise((resolve) => {
      const js = document.createElement("script");
      js.src = "https://cdn.jsdelivr.net/npm/sortablejs@1.15.6/Sortable.min.js";
      js.onload = () => resolve(true);
      js.onerror = () => {
        sortableP = null;
        resolve(false);
      };
      document.head.appendChild(js);
    });
    return sortableP;
  }
  // forceFallback — перетаскивание своими силами Sortable: над графиками-iframe и на телефоне работает одинаково
  const DRAG = { animation: 150, forceFallback: true, fallbackTolerance: 4, ghostClass: "home-ghost", chosenClass: "home-chosen", filter: "button, input", preventOnFilter: false };
  function bindGrid(grid) {
    if (!window.Sortable) return;
    sortables.push(
      new window.Sortable(grid, {
        ...DRAG,
        group: { name: "home", pull: true, put: true },
        draggable: "[data-item]",
        onAdd: (ev) => {
          if (ev.item.classList.contains("hc-item")) placeNew(ev.item.dataset.add, ev.item);
          markEmpty();
        },
        onRemove: markEmpty,
      }),
    );
  }
  function bindSortables() {
    sortables.forEach((x) => x.destroy());
    sortables = [];
    if (!window.Sortable) return;
    sortables.push(new window.Sortable(groupsEl(), { ...DRAG, draggable: "[data-block]", handle: ".hb-grip" }));
    groupsEl().querySelectorAll(".home-grid").forEach(bindGrid);
  }
  function renderCatalog() {
    const q = ($("#hc-search").value || "").trim().toLowerCase();
    const groups = [["Карточки разделов", [...TILE_BY.entries()].map(([id, t]) => ({ id, title: t.label, icon: "▦" }))]];
    for (const g of CATALOG_GROUPS) {
      const list = [...WIDGET_BY.values()].filter((w) => w.group === g).map((w) => ({ id: w.id, title: w.title, icon: w.block ? "▤" : "📈" }));
      if (list.length) groups.push([`Графики и блоки · ${g}`, list]);
    }
    const html = groups
      .map(([title, list]) => {
        const items = list.filter((x) => !q || x.title.toLowerCase().includes(q));
        if (!items.length) return "";
        return `<div class="hc-group">${esc(title)}</div><div class="hc-list">${items
          .map((x) => {
            const used = onHome(x.id);
            return `<div class="hc-item${used ? " is-used" : ""}" data-add="${x.id}" role="button" tabindex="0"><i>${x.icon}</i>${esc(x.title)}${used ? "<em>на главной</em>" : ""}</div>`;
          })
          .join("")}</div>`;
      })
      .join("");
    $("#hc-lists").innerHTML = html || `<p>Ничего не нашлось.</p>`;
    catalogSortables.forEach((x) => x.destroy());
    catalogSortables = [];
    if (!window.Sortable) return;
    $("#hc-lists")
      .querySelectorAll(".hc-list")
      .forEach((l) => catalogSortables.push(new window.Sortable(l, { group: { name: "home", pull: "clone", put: false }, sort: false, animation: 150, forceFallback: true, fallbackTolerance: 4, filter: ".is-used" })));
  }
  /** Карточка из каталога: на месте заготовки (перетащили) или в конец первого блока (нажали). */
  function placeNew(id, placeholder) {
    const existing = groupsEl().querySelector(`[data-item="${CSS.escape(id)}"]`);
    if (existing && existing !== placeholder) {
      placeholder?.remove();
      existing.scrollIntoView({ block: "center", behavior: "smooth" });
      existing.classList.add("home-flash");
      setTimeout(() => existing.classList.remove("home-flash"), 1300);
      return;
    }
    let grid = placeholder?.parentElement;
    if (!grid) {
      grid = groupsEl().querySelector("[data-block] .home-grid");
      if (!grid) {
        addBlock("Новый блок");
        grid = groupsEl().querySelector("[data-block] .home-grid");
      }
    }
    const tmp = document.createElement("div");
    tmp.innerHTML = itemHtml(id, defSize(id)).trim();
    const el = tmp.firstElementChild;
    if (!el) return placeholder?.remove();
    if (placeholder) placeholder.replaceWith(el);
    else grid.appendChild(el);
    const frame = el.querySelector("iframe[data-src]");
    if (frame) io?.observe(frame);
    if (!placeholder) el.scrollIntoView({ block: "center", behavior: "smooth" });
    markEmpty();
    fillTiles();
    renderCatalog();
  }
  function addBlock(title) {
    $("#home-addblock").insertAdjacentHTML("beforebegin", blockHtml({ t: title, items: [] }));
    const sec = $("#home-addblock").previousElementSibling;
    bindGrid(sec.querySelector(".home-grid"));
    markEmpty();
    return sec;
  }
  function setEditUi(on) {
    EDIT = on;
    document.body.classList.toggle("home-editing", on);
    $("#home-editbar").hidden = !on;
    $("#home-catalog").hidden = !on;
    $("#home-edit").hidden = on;
    $("#home-edit-msg").textContent = "";
  }
  async function startEdit() {
    setEditUi(true);
    $("#hc-search").value = "";
    const ok = await loadSortable();
    if (!ok) $("#home-edit-msg").textContent = "Перетаскивание не загрузилось (нет интернета?) — работают кнопки ▲▼, размеры и ✕.";
    bindSortables();
    renderCatalog();
  }
  function stopEdit() {
    sortables.forEach((x) => x.destroy());
    catalogSortables.forEach((x) => x.destroy());
    sortables = [];
    catalogSortables = [];
    setEditUi(false);
  }
  async function save() {
    const btn = $("#home-save");
    btn.disabled = true;
    $("#home-edit-msg").textContent = "Сохраняю…";
    try {
      const d = await cloudReq("/home/layout", "PUT", { layout: collect() });
      LAYOUT = prepare(d.layout);
      groupsEl()
        .querySelectorAll("[data-block]")
        .forEach((sec) => {
          const t = sec.querySelector(".hb-input").value.replace(/\s+/g, " ").trim() || "Блок";
          sec.querySelector("h2").textContent = t;
          sec.setAttribute("aria-label", t);
        });
      stopEdit();
      markEmpty();
    } catch (e) {
      $("#home-edit-msg").textContent = `Не сохранилось: ${e.message || e}`;
    } finally {
      btn.disabled = false;
    }
  }
  function cancel() {
    const changed = JSON.stringify(collect().blocks) !== JSON.stringify(LAYOUT.blocks);
    stopEdit();
    if (changed) render(LAYOUT);
  }
  function reset() {
    render(defaultLayout());
    bindSortables();
    renderCatalog();
    $("#home-edit-msg").textContent = "Раскладка как у всех — нажмите «Сохранить», чтобы оставить.";
  }

  function onClick(ev) {
    const t = ev.target;
    if (t.closest("#home-edit")) return startEdit();
    if (!EDIT) return;
    if (t.closest("#home-save")) return save();
    if (t.closest("#home-cancel")) return cancel();
    if (t.closest("#home-reset")) return reset();
    if (t.closest("#home-addblock")) {
      const sec = addBlock("Новый блок");
      const input = sec.querySelector(".hb-input");
      input.focus();
      input.select();
      return;
    }
    const add = t.closest("[data-add]");
    if (add && !add.classList.contains("is-used")) return placeNew(add.dataset.add, null);
    const item = t.closest("[data-item]");
    const size = t.closest("[data-size]");
    if (item && size) {
      ev.preventDefault();
      const n = Number(size.dataset.size);
      item.dataset.s = String(n);
      item.classList.remove("is-s1", "is-s2", "is-s4");
      item.classList.add(`is-s${n}`);
      item.querySelectorAll("[data-size]").forEach((b) => b.classList.toggle("is-on", b === size));
      return;
    }
    if (item && t.closest("[data-remove]")) {
      ev.preventDefault();
      item.remove();
      markEmpty();
      renderCatalog();
      return;
    }
    const sec = t.closest("[data-block]");
    const move = t.closest("[data-block-move]");
    if (sec && move) {
      const sib = Number(move.dataset.blockMove) < 0 ? sec.previousElementSibling : sec.nextElementSibling;
      if (sib?.matches("[data-block]")) Number(move.dataset.blockMove) < 0 ? sib.before(sec) : sib.after(sec);
      return;
    }
    if (sec && t.closest("[data-block-remove]")) {
      const n = sec.querySelectorAll("[data-item]").length;
      const name = sec.querySelector(".hb-input").value || "Блок";
      if (n && !confirm(`Удалить блок «${name}»? Карточки из него (${n}) вернутся в каталог.`)) return;
      sec.remove();
      renderCatalog();
      return;
    }
    // в режиме настройки карточки не открывают раздел
    if (t.closest("a[href]") && t.closest("#home-groups")) ev.preventDefault();
  }

  document.addEventListener("DOMContentLoaded", async () => {
    auth = window.JarvisVitrineAuth;
    if (!auth?.requireAuth()) return;
    S = auth.session();
    auth.applyShellNav(null);
    const h = new Date().getHours();
    $("#home-hello").textContent = h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
    $("#home-date").textContent = new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
    const groups = auth.navGroups(S.access);
    TILE_BY = new Map(groups.flatMap((g) => g.items.map((it) => [tileId(it), { ...it, group: g.title }])));
    CAN = auth.hasAccess(S.access, HOME_ACCESS);
    WIDGET_BY = new Map(CAN ? CATALOG.filter((w) => auth.hasAccess(S.access, w.need)).map((w) => [w.id, w]) : []);
    if (!TILE_BY.size && !WIDGET_BY.size) {
      groupsEl().innerHTML = `<p class="home-empty">В вашей учётной записи не отмечены разделы. Обратитесь к администратору Jarvis.</p>`;
      return;
    }
    LAYOUT = defaultLayout();
    if (CAN) {
      document.addEventListener("click", onClick);
      $("#hc-search").addEventListener("input", renderCatalog);
      $("#home-edit").hidden = false;
      // своя раскладка из облака; облако молчит дольше 3 с — показываем по умолчанию и подменим, когда ответит
      const got = cloudReq("/home/layout")
        .then((d) => (d.layout ? prepare(d.layout) : null))
        .catch(() => null);
      const first = await Promise.race([got, new Promise((r) => setTimeout(() => r(undefined), 3000))]);
      if (first) LAYOUT = first;
      render(LAYOUT);
      if (first === undefined) {
        const late = await got;
        if (late && !EDIT) {
          LAYOUT = late;
          render(LAYOUT);
        }
      }
      return;
    }
    render(LAYOUT);
  });
})();
