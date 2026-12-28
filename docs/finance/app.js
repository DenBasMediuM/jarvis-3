/* Финансы → «Карта роста прибыли».
 * Данные — снимок Jarvis в облаке (`/snapshot/finance`, право «Финансы»): только итоги — прибыль по месяцам,
 * рычаги (факт, план, статус), разбивки отказов и пустых квитанций, прогноз. Ничего не пишет.
 */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
  const MONTHS_FROM = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const LEVER_ORDER = ["diag", "refusals", "point", "warranty", "zero_pay", "outsource"]; // как на карте
  const COLORS = {
    base: "#9aa4ac", diag: "#2a9d8f", refusals: "#f2a33a", point: "#3d5a80",
    warranty: "#7fb7c4", zero_pay: "#e07a5f", outsource: "#6d597a",
  };
  const RED_SHARE = 0.36;

  let S = null;
  let chart = null;
  const view = { by: "engineer", period: "month", sort: "refusal_rate" };

  const esc = (v) =>
    String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const num = (v, d = 0) => (isNum(v) ? v.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }) : "—");
  const k = (v) => (isNum(v) ? Math.round(v / 1000).toLocaleString("ru-RU") : "—"); // тыс.
  const mln = (v) => (isNum(v) ? (v / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : "—");
  const pct = (v, d = 1) => (isNum(v) ? `${(v * 100).toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d })}%` : "—");
  const signK = (v) => (isNum(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v / 1000)).toLocaleString("ru-RU")}` : "—");
  const sum = (arr) => (arr || []).reduce((a, b) => a + (isNum(b) ? b : 0), 0);

  function statusHtml(done, color) {
    if (done === "start") return `<span class="gr-status is-none">старт</span>`;
    if (!isNum(done)) return `<span class="gr-status is-none">нет оценки</span>`;
    return `<span class="gr-status is-${color || "none"}">${Math.round(done * 100)}% плана</span>`;
  }
  function trendHtml(t) {
    if (t === "up") return `<span class="gr-trend up" title="лучше, чем в прошлом месяце">↑</span>`;
    if (t === "down") return `<span class="gr-trend down" title="хуже, чем в прошлом месяце">↓</span>`;
    if (t === "flat") return `<span class="gr-trend" title="как в прошлом месяце">→</span>`;
    return "";
  }

  // ---------- данные ----------
  function curMonth() {
    const ms = S.months || [];
    return ms.length ? ms[ms.length - 1] : null;
  }
  function planProfit() {
    const rows = (S.plan || {}).profit || {};
    const byMonth = Array.from({ length: 12 }, (_, i) => sum(Object.values(rows).map((r) => (r || [])[i]))); // уже в грн
    const byLever = {};
    for (const [key, arr] of Object.entries(rows)) byLever[key] = sum(arr);
    return { byMonth, byLever, total: sum(byMonth) };
  }
  function firstPlanMonth(key) {
    const arr = (((S.plan || {}).profit || {})[key]) || [];
    const i = arr.findIndex((v) => isNum(v) && v > 0);
    return i >= 0 ? i + 1 : null;
  }

  // ---------- блоки ----------
  function renderHero() {
    const p = S.profit || {};
    const plan = planProfit();
    const base = p.base_avg;
    const target = p.target_avg ?? plan.total / 12;
    const cur = curMonth();
    const m = cur ? (p.months || [])[cur.month - 1] : null;
    const factFull = m ? m.fact_full_month : null;
    const ratio = isNum(base) && base > 0 && isNum(target) ? target / base : null;
    const baseYear = isNum(base) ? base * 12 : null;
    let factHtml = "";
    if (m && isNum(factFull)) {
      factHtml = `<span class="gr-fact" title="Факт ${esc(MONTHS[cur.month - 1])} с пересчётом на полный месяц">факт ${esc(MONTHS[cur.month - 1])}: <b>${k(factFull)}</b> ${statusHtml(m.done, m.color)}</span>`;
    }
    const ytd = isNum(p.ytd_fact) && cur
      ? ` · с начала года ${k(p.ytd_fact)} тыс. из ${k(p.ytd_plan)} (${isNum(p.ytd_done) ? Math.round(p.ytd_done * 100) : "—"}%)`
      : " · факт появится с 1 января";
    $("#gr-hero").innerHTML = `
      <div>
        <div class="gr-kicker">Карта роста прибыли · ${esc(S.year)}</div>
        <div class="gr-big">
          <span class="gr-was" title="Было: средняя прибыль в месяц ${esc(S.year - 1)}">${k(base)}</span>
          <span class="gr-arrow">→</span>
          <span class="gr-goal" title="Цель: средняя прибыль в месяц по плану ${esc(S.year)}">${k(target)}</span>
          <span class="gr-unit">тыс. грн прибыли в месяц</span>
          ${factHtml}
        </div>
        <div class="gr-hero-sub">${esc(S.year - 1)} год → ${esc(S.year)} год с шестью рычагами · за год ${k(baseYear)} тыс. → ${mln(plan.total)} млн${ytd}</div>
      </div>
      ${ratio ? `<div class="gr-circle"><b>×${ratio.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}</b><span>при тех же приёмках</span></div>` : ""}`;
  }

  function renderBar() {
    const plan = planProfit();
    const titles = S.lever_titles || {};
    const parts = [["base", `База ${S.year - 1}`], ...LEVER_ORDER.map((key) => [key, titles[key] || key])]
      .map(([key, label]) => ({ key, label, v: plan.byLever[key] || 0 }))
      .filter((x) => x.v > 0);
    const total = sum(parts.map((x) => x.v)) || 1;
    const p = S.profit || {};
    const factShare = isNum(p.ytd_fact) && plan.total > 0 ? Math.max(0, Math.min(1, p.ytd_fact / plan.total)) : 0;
    const planShare = isNum(p.ytd_plan) && plan.total > 0 ? Math.max(0, Math.min(1, p.ytd_plan / plan.total)) : 0;
    $("#gr-bar").innerHTML = `
      <div class="gr-bar-head"><span>Из чего складывается ${mln(plan.total)} млн</span><span>прибыль за ${esc(S.year)} год, до выплат собственникам</span></div>
      <div class="gr-bar">${parts
        .map((x) => `<i style="width:${(x.v / total) * 100}%;background:${COLORS[x.key]}" title="${esc(x.label)}: ${k(x.v)} тыс.">${x.key === "base" ? `${esc(x.label)} · ${k(x.v)} тыс.` : ""}</i>`)
        .join("")}</div>
      <div class="gr-bar-fact" title="Факт с начала года против всего годового плана"><b style="width:${factShare * 100}%;background:${COLORS.diag}"></b></div>
      <div class="gr-bar-note">Факт с начала года: ${k(p.ytd_fact)} тыс. (${Math.round(factShare * 100)}% годового плана; по плану на сегодня — ${Math.round(planShare * 100)}%)</div>`;
  }

  function leverNow(key, lv) {
    if (!lv) return `<span class="gr-nodata">старт с января</span>`;
    if (lv.no_data && !isNum(lv.fact)) return `<span class="gr-nodata">нет данных: ${esc(lv.no_data)}</span>`;
    const fmt = {
      diag: (v) => `${num(v)} грн/день`,
      refusals: (v) => pct(v),
      zero_pay: (v) => pct(v),
      warranty: (v) => pct(v),
      outsource: (v) => `${num(v)} мастеров`,
      point: (v) => `${num(v, 1)} в день`,
    }[key];
    const extra = [];
    if (key === "diag" && isNum(lv.count)) extra.push(`${lv.count} шт.${isNum(lv.avg_check) ? `, ср. чек ${num(lv.avg_check)} грн` : ""}`);
    if (key === "diag" && (lv.issues || []).length) extra.push(`<span class="gr-tag" title="Записи «согласовано», которых Gincore не подтверждает">не подтверждено: ${lv.issues.length}</span>`);
    if (key === "outsource" && isNum(lv.orders_per_outsourcer_max) && lv.orders_per_outsourcer_max > 12) extra.push(`<span class="gr-tag">у кого-то > 12 заказов</span>`);
    if (lv.not_launched) extra.push(`<span class="gr-tag">не запущен</span>`);
    const money = isNum(lv.money) ? ` · ${signK(lv.money)} тыс.` : "";
    return `Сейчас <b>${fmt(lv.fact)}</b> ${trendHtml(lv.trend)}<br>план ${isNum(lv.plan) ? fmt(lv.plan) : "—"}${money}<br>${statusHtml(lv.done, lv.color)}${
      extra.length ? `<br>${extra.join(" ")}` : ""
    }`;
  }

  function leverSub(key) {
    const pl = S.plan || {};
    const cfgConst = (arr) => (arr || []).filter(isNum);
    const from = firstPlanMonth(key);
    const fromTxt = from ? `с ${MONTHS_FROM[from - 1]}` : "";
    const full = (S.full_power || {})[key];
    const fullTxt = full ? `в полную силу с ${MONTHS_FROM[full - 1]}` : "";
    const last = (arr) => cfgConst(arr).slice(-1)[0];
    const firstV = (arr) => cfgConst(arr)[0];
    switch (key) {
      case "diag": return `до ${num(last(pl.diag_per_day))} грн в день · ${fromTxt}`;
      case "refusals": return `${pct(firstV(pl.refusal_rate), 0)} → ${pct(last(pl.refusal_rate), 0)} · ${fromTxt}`;
      case "zero_pay": return `${pct(firstV(pl.empty_rate), 0)} → ${pct(last(pl.empty_rate), 0)} · ${fromTxt}`;
      case "warranty": return `до ${pct(last(pl.warranty_share), 0)} ремонтов · ${fromTxt}`;
      case "outsource": return `до ${num(Math.max(...cfgConst(pl.outsource_active), 0))} мастеров · ${fromTxt}`;
      case "point": return `до ${num(last(pl.point_per_day), 1)} приёмок в день · ${fromTxt}`;
      default: return fullTxt;
    }
  }

  function renderLevers() {
    const plan = planProfit();
    const titles = S.lever_titles || {};
    const cur = curMonth();
    $("#gr-levers").innerHTML = LEVER_ORDER.map((key) => {
      const lv = cur ? (cur.levers || {})[key] : null;
      const full = (S.full_power || {})[key];
      return `<div class="gr-lever">
        <h4><span class="gr-dot" style="background:${COLORS[key]}"></span>${esc(titles[key] || key)}</h4>
        <div class="gr-lever-plan" title="План на год, вклад в прибыль">${signK(plan.byLever[key] || 0)} <small>тыс.</small></div>
        <div class="gr-lever-sub">${esc(leverSub(key))}${full ? `<br>в полную силу с ${esc(MONTHS_FROM[full - 1])}` : ""}</div>
        <div class="gr-lever-now">${leverNow(key, lv)}</div>
      </div>`;
    }).join("");
  }

  function renderReserve() {
    const cur = curMonth();
    const r = cur ? cur.reserve || {} : {};
    const empty = r.empty_rate;
    const zeros = isNum(empty) ? Math.round(empty * 6) : 2;
    const slots = Array.from({ length: 6 }, () => false);
    let left = zeros;
    for (const idx of [2, 5, 0, 3, 1, 4]) if (left-- > 0) slots[idx] = true;
    const share = isNum(empty) ? Math.round(1 / Math.max(empty, 0.01)) : 3;
    const title = isNum(empty)
      ? `Каждый ${share === 2 ? "второй" : share === 3 ? "третий" : share === 4 ? "четвёртый" : share === 5 ? "пятый" : `${share}-й`} заказ уходит без денег`
      : "Каждый третий заказ уходит без денег";
    const gap = isNum(r.gap_money) && r.gap_money > 0 ? `<p>До цели по отказам не хватает <b>~${k(r.gap_money)} тыс.</b> в месяц.</p>` : "";
    $("#gr-reserve").innerHTML = `
      <h4>Главный резерв</h4>
      <div class="gr-title">${esc(title)}</div>
      <div class="gr-receipts">${slots.map((z) => `<span class="gr-receipt${z ? " is-zero" : ""}">${z ? "0" : "₴"}</span>`).join("")}</div>
      <p>Пустые квитанции <b>${pct(empty)}</b> · цель ${pct(r.empty_target)}</p>
      <p>Отказы <b>${pct(r.refusal_rate)}</b> · цель ${pct(r.refusal_target)}</p>
      ${gap}
      ${cur ? "" : `<p>Факт месяца появится с 1 января.</p>`}`;
  }

  function renderDecisions() {
    const list = S.decisions || [];
    const el = $("#gr-decisions");
    el.hidden = !list.length;
    el.innerHTML = `<h4>Что решаем вместе</h4><ol>${list.map((t, i) => `<li><b>${i + 1}</b>${esc(t)}</li>`).join("")}</ol>`;
  }

  function renderFoot() {
    const fc = (S.profit || {}).forecast || {};
    const d = S.today ? new Date(`${S.today}T12:00:00`) : new Date();
    $("#gr-foot").innerHTML = `<span>Расчёт по кассам Gincore и выданным заказам · прогноз: по плану ${mln(fc.by_plan)} млн${
      isNum(fc.by_pace) ? ` · если темп как сейчас ${mln(fc.by_pace)} млн` : ""
    }</span><span>${d.toLocaleDateString("ru-RU")}</span>`;
  }

  function renderProfitChart() {
    const p = S.profit || {};
    const months = p.months || [];
    const plan = months.map((m) => (isNum(m.plan) ? m.plan / 1000 : null));
    const fact = months.map((m) => (isNum(m.fact) ? m.fact / 1000 : null));
    const full = months.map((m) => (isNum(m.fact_full_month) && m.fact_full_month !== m.fact ? m.fact_full_month / 1000 : null));
    const canvas = $("#gr-profit");
    if (!window.Chart || !canvas) return;
    if (chart) chart.destroy();
    chart = new window.Chart(canvas, {
      type: "bar",
      data: {
        labels: MONTHS_SHORT,
        datasets: [
          { label: "План", data: plan, backgroundColor: "rgba(42,157,143,0.22)", borderRadius: 6, order: 2 },
          { label: "Факт", data: fact, backgroundColor: "#1f2a33", borderRadius: 6, order: 1 },
          { label: "Факт на полный месяц", data: full, type: "line", borderColor: "#f2a33a", borderDash: [5, 4], pointRadius: 5, pointBackgroundColor: "#f2a33a", showLine: false, order: 0 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom" },
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${isNum(c.raw) ? Math.round(c.raw).toLocaleString("ru-RU") : "—"} тыс.` } },
        },
        scales: { y: { ticks: { callback: (v) => `${v}` } } },
      },
    });
    const warn = months.filter((m) => m.remainder_warning);
    $("#gr-remainder").innerHTML = warn.length
      ? `<div class="gr-warn">Остаток после выплат собственникам по плану отрицательный: ${warn
          .map((m) => `${MONTHS[m.month - 1]} ${signK(m.remainder_plan)} тыс.`)
          .join(", ")} — нужен запас в кассах или меньшие выплаты.</div>`
      : "";
  }

  function renderForecast() {
    const p = S.profit || {};
    const fc = p.forecast || {};
    const plan = planProfit();
    $("#gr-forecast").innerHTML = `
      <h3>Прогноз на конец года</h3>
      <p class="card-sub">Факт полных месяцев + план остальных; «темп как сейчас» — план остальных, умноженный на выполнение последних (до трёх) полных месяцев.</p>
      <div class="gr-fc">
        <div class="gr-fc-row"><span>План года</span><b>${mln(plan.total)} млн</b></div>
        <div class="gr-fc-row"><span>Если дальше по плану</span><b>${mln(fc.by_plan)} млн</b></div>
        <div class="gr-fc-row"><span>Если темп как сейчас${isNum(fc.pace) ? ` (${Math.round(fc.pace * 100)}% плана)` : ""}</span><b>${isNum(fc.by_pace) ? `${mln(fc.by_pace)} млн` : "—"}</b></div>
        <div class="gr-fc-row"><span>Факт полных месяцев</span><b>${k(fc.fact_ytd)} тыс.</b></div>
      </div>`;
  }

  function renderBreakdown() {
    const labels = { engineer: "Мастера", accepter: "Приёмщики", channel: "Каналы", category: "Категории техники" };
    const rows = ((((S.breakdowns || {})[view.period]) || {})[view.by] || []).slice();
    rows.sort((a, b) => (b[view.sort] ?? -1) - (a[view.sort] ?? -1) || b.closed - a.closed);
    const seg = (name, opts) =>
      `<div class="gr-seg" data-seg="${name}">${Object.entries(opts)
        .map(([v, t]) => `<button type="button" data-v="${v}" class="${view[name] === v ? "is-active" : ""}">${t}</button>`)
        .join("")}</div>`;
    const cur = curMonth();
    $("#gr-breakdown").innerHTML = `
      <h3>Отказы и пустые квитанции — разбор</h3>
      <p class="card-sub">Закрытые заказы (по дате выдачи). Красным — доля отказов выше ${Math.round(RED_SHARE * 100)}%. Заказы без мастера — отдельной строкой «не указан».</p>
      <div class="gr-controls">
        ${seg("by", labels)}
        ${seg("period", { month: cur ? `${MONTHS[cur.month - 1]}` : "месяц", ytd: "с начала года" })}
        ${seg("sort", { refusal_rate: "по отказам", empty_rate: "по пустым" })}
      </div>
      ${
        rows.length
          ? `<div class="gr-table-scroll"><table class="gr-table"><thead><tr><th>${esc(labels[view.by])}</th><th>Закрыто</th><th>Без ремонта</th><th>% отказов</th><th>Пустых</th><th>% пустых</th></tr></thead><tbody>${rows
              .map(
                (r) => `<tr><td>${esc(r.name)}</td><td>${num(r.closed)}</td><td>${num(r.no_repair)}</td><td class="${
                  isNum(r.refusal_rate) && r.refusal_rate > RED_SHARE ? "is-red" : ""
                }">${pct(r.refusal_rate)}</td><td>${num(r.empty)}</td><td>${pct(r.empty_rate)}</td></tr>`,
              )
              .join("")}</tbody></table></div>`
          : `<p class="card-sub">Закрытых заказов за период пока нет.</p>`
      }`;
    $("#gr-breakdown").querySelectorAll("[data-seg] button").forEach((b) =>
      b.addEventListener("click", () => {
        view[b.closest("[data-seg]").dataset.seg] = b.dataset.v;
        renderBreakdown();
      }),
    );
  }

  function renderOutsource() {
    const rows = S.outsource_table || [];
    $("#gr-outsource").innerHTML = `
      <h3>Аутсорс-мастера</h3>
      <p class="card-sub">Из раздела «Аутсорс мастера» (за всё время работы). Красным — отказов больше ${Math.round(RED_SHARE * 100)}% или больше 12 заказов на руках. Логистика по аутсорсу пока не учитывается.</p>
      ${
        rows.length
          ? `<div class="gr-table-scroll"><table class="gr-table"><thead><tr><th>Мастер</th><th>Взял</th><th>Отремонт.</th><th>Без ремонта</th><th>На руках</th><th>% отказов</th><th>Выплачено</th></tr></thead><tbody>${rows
              .map(
                (r) => `<tr><td>${esc(r.name)}</td><td>${num(r.taken)}</td><td>${num(r.repaired)}</td><td>${num(r.no_repair)}</td><td class="${
                  r.in_work > 12 ? "is-red" : ""
                }">${num(r.in_work)}</td><td class="${isNum(r.refusal_rate) && r.refusal_rate > RED_SHARE ? "is-red" : ""}">${pct(r.refusal_rate)}</td><td>${
                  isNum(r.paid_out) ? `${num(r.paid_out)} грн` : "—"
                }</td></tr>`,
              )
              .join("")}</tbody></table></div>`
          : `<p class="card-sub">Нет привязанных аутсорсеров.</p>`
      }`;
  }

  function renderChecks() {
    const cur = curMonth();
    const unpaid = S.repaired_unpaid || [];
    const issues = cur ? ((cur.levers || {}).diag || {}).issues || [] : [];
    $("#gr-checks").innerHTML = `
      <h3>Проверить</h3>
      <p class="card-sub"><b>Отремонтирован, но оплачено 0</b> (${unpaid.length}) — гарантия или долг?</p>
      ${
        unpaid.length
          ? `<div class="gr-table-scroll" style="max-height:220px"><table class="gr-table"><thead><tr><th>Квитанция</th><th>Устройство</th><th>Мастер</th><th>Стоимость</th></tr></thead><tbody>${unpaid
              .map((r) => `<tr><td>${esc(r.order_id)}</td><td>${esc(r.device)}</td><td>${esc(r.engineer || "—")}</td><td>${num(r.cost)}</td></tr>`)
              .join("")}</tbody></table></div>`
          : `<p class="card-sub">Нет.</p>`
      }
      <p class="card-sub" style="margin-top:14px"><b>Платная диагностика не подтверждена Gincore</b> (${issues.length})</p>
      ${
        issues.length
          ? `<ul class="gr-list">${issues
              .slice(0, 10)
              .map((i) => `<li>№${esc(i.ticket)} · ${num(i.price)} грн — ${esc(i.reason)}${isNum(i.gincore_paid) ? ` (оплачено ${num(i.gincore_paid)})` : ""}</li>`)
              .join("")}${issues.length > 10 ? `<li>…и ещё ${issues.length - 10}</li>` : ""}</ul>`
          : `<p class="card-sub">Все записи «согласовано» подтверждены.</p>`
      }`;
  }

  function renderQuality() {
    const q = S.quality || {};
    const parts = [];
    if (q.orders_without_master) {
      parts.push(`<span class="${q.orders_without_master > 10 ? "is-warn" : ""}">заказов без мастера: ${q.orders_without_master}${
        isNum(q.orders_without_master_empty_rate) ? ` (пустых ${pct(q.orders_without_master_empty_rate, 0)})` : ""
      }</span>`);
    }
    if (q.cash_without_category) parts.push(`<span class="is-warn">операций касс без статьи: ${q.cash_without_category}</span>`);
    const incomplete = Object.entries(S.orders_complete || {}).filter(([, ok]) => !ok).map(([m]) => m);
    if (incomplete.length) parts.push(`<span class="is-warn">заказы скачаны не полностью: ${incomplete.join(", ")}</span>`);
    (S.warnings || []).forEach((w) => parts.push(`<span class="is-warn">${esc(w)}</span>`));
    const loaded = q.loaded_at ? new Date(q.loaded_at).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
    parts.push(`данные Gincore загружены: ${esc(loaded)}`);
    $("#gr-quality").innerHTML = `Проверки данных: ${parts.join(" · ")}`;
  }

  function render() {
    $("#gr-main").hidden = false;
    renderHero();
    renderBar();
    renderLevers();
    renderReserve();
    renderDecisions();
    renderFoot();
    renderProfitChart();
    renderForecast();
    renderBreakdown();
    renderOutsource();
    renderChecks();
    renderQuality();
    const at = S.exported_at ? new Date(S.exported_at) : null;
    $("#gr-meta").textContent = at ? `Обновлено ${at.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "";
  }

  function banner(text) {
    const el = $("#gr-banner");
    el.hidden = !text;
    el.textContent = text || "";
  }

  async function boot() {
    const auth = window.JarvisVitrineAuth;
    if (!auth || !auth.loadSnapshot) return;
    if (!auth.feedbackToken?.()) {
      $("#gr-meta").textContent = "";
      banner("Войдите заново, чтобы открыть финансы (нужен вход в облако витрины).");
      return;
    }
    try {
      S = await auth.loadSnapshot("finance");
      banner("");
      render();
    } catch (err) {
      $("#gr-meta").textContent = "";
      if (err.status === 404) banner("Данных пока нет: Jarvis ещё не выгружал «Карту роста».");
      else if (err.status === 403) banner("Нет доступа к разделу «Финансы».");
      else banner(`Не удалось загрузить данные: ${err.message || err}`);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
  window.addEventListener("load", () => {
    if (S && window.Chart && !chart) renderProfitChart();
  });
})();
