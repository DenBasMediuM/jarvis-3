/* Финансы → «Карта роста прибыли».
 * Данные — снимок Jarvis в облаке (`/snapshot/finance`, право «Финансы»): только итоги — прибыль по месяцам
 * (этот и прошлый год), рычаги (факт, план, деньги), разбивки отказов и пустых квитанций. Ничего не пишет.
 * Порядок страницы — порядок вопросов: успеваем ли → как идёт месяц и год против прошлого года и плана →
 * почему (деньги рычагов) → рычаги подробно → где действовать → сам план («карта»).
 */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
  const MONTHS_FROM = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const MONTHS_IN = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
  const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const LEVER_ORDER = ["diag", "refusals", "point", "warranty", "zero_pay", "outsource"]; // как на карте
  const COLORS = {
    base: "#9aa4ac", diag: "#2a9d8f", refusals: "#f2a33a", point: "#3d5a80",
    warranty: "#7fb7c4", zero_pay: "#e07a5f", outsource: "#6d597a",
    prev: "#b9c1c8", plan: "#2a9d8f", fact: "#1f2a33", proj: "#f2a33a",
  };
  const LEVER_INFO = {
    diag: { what: "выручка платной диагностики в рабочий день (только подтверждённая Gincore)", unit: "day" },
    refusals: { what: "доля заказов, выданных без ремонта", unit: "pct" },
    zero_pay: { what: "доля выданных квитанций, по которым ничего не оплачено", unit: "pct" },
    warranty: { what: "доля ремонтов с проданной допгарантией", unit: "pct" },
    outsource: { what: "аутсорс-мастеров, которые брали заказы в месяце", unit: "people" },
    point: { what: "приёмок в день через точку самоприёма", unit: "perday" },
  };
  const RED_SHARE = 0.36;
  const NOISE = 2000; // грн: меньшие отклонения рычага от плана не называем «тянет вниз / лучше плана»
  const STALE_H = 36;

  let S = null;
  let V = null;
  const charts = {};
  const view = { by: "engineer", period: "month", sort: "refusal_rate", why: null, cum: "cum", rate: "refusal_rate" };

  const esc = (v) =>
    String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const num = (v, d = 0) => (isNum(v) ? v.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d }) : "—");
  const k = (v) => (isNum(v) ? Math.round(v / 1000).toLocaleString("ru-RU").replace("-", "−") : "—"); // тыс.
  const money = (v) => {
    // «1,83 млн» от миллиона, иначе «245 тыс.»
    if (!isNum(v)) return "—";
    if (Math.abs(v) >= 1e6) return `${(v / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 2, minimumFractionDigits: 2 }).replace("-", "−")} млн`;
    return `${k(v)} тыс.`;
  };
  const pct = (v, d = 1) => (isNum(v) ? `${(v * 100).toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: d })}%` : "—");
  const pct0 = (v) => (isNum(v) ? `${Math.round(v * 100)}%` : "—");
  const signK = (v) => (isNum(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v / 1000)).toLocaleString("ru-RU")} тыс.` : "—");
  const signPct = (v) => (isNum(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v * 100))}%` : "—");
  const sum = (arr) => (arr || []).reduce((a, b) => a + (isNum(b) ? b : 0), 0);
  const titleOf = (key) => (S.lever_titles || {})[key] || key;
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  function fmtLever(key, v) {
    if (!isNum(v)) return "—";
    switch (LEVER_INFO[key]?.unit) {
      case "pct": return pct(v);
      case "day": return `${num(v)} грн`;
      case "people": return num(v);
      case "perday": return num(v, 1);
      default: return num(v, 1);
    }
  }

  const TONE_TEXT = { green: "в плане", yellow: "чуть ниже плана", red: "отстаёт" };
  function chip(color, text) {
    return `<span class="gr-chip is-${color || "none"}">${esc(text || TONE_TEXT[color] || "—")}</span>`;
  }
  function trendHtml(t, lowerBetter) {
    const tip = { up: "лучше, чем в прошлом месяце", down: "хуже, чем в прошлом месяце", flat: "как в прошлом месяце" }[t];
    if (!tip) return "";
    // стрелка показывает направление числа, цвет — хорошо это или плохо
    const better = t === "up";
    const arrowUp = lowerBetter ? !better : better;
    const arrow = t === "flat" ? "→" : arrowUp ? "↑" : "↓";
    return `<span class="gr-trend ${t === "flat" ? "" : better ? "up" : "down"}" title="${tip}">${arrow}</span>`;
  }

  function planProfit() {
    const rows = (S.plan || {}).profit || {};
    const byMonth = Array.from({ length: 12 }, (_, i) => sum(Object.values(rows).map((r) => (r || [])[i]))); // уже в грн
    const byLever = {};
    for (const [key, arr] of Object.entries(rows)) byLever[key] = sum(arr);
    return { byMonth, byLever, total: sum(byMonth) };
  }

  // ---------- 1. Вывод ----------
  function renderVerdict() {
    const el = $("#gr-verdict");
    const y = V.ytd || {};
    const m = V.month || {};
    const fc = (S.profit || {}).forecast || {};
    const py = V.prev_year;
    let tone = V.state;
    let title = "";
    const lines = [];

    if (V.state === "before_year") {
      tone = "none";
      title = `${S.year} год начнётся 1 января`;
      const x = isNum(V.prev_total) && V.prev_total > 0 ? V.plan_total / V.prev_total : null;
      lines.push(`План на ${S.year} — <b>${money(V.plan_total)}</b> прибыли${x ? `, в ${num(x, 1)} раза больше, чем в ${py} (${money(V.prev_total)})` : ""}.`);
      lines.push(`Первые цифры — 2 января. Оценка «успеваем или нет» — после закрытия января; до этого страница сравнивает текущий месяц с ${py} годом на ту же дату.`);
      lines.push(`Ниже уже видно, с какого уровня ${py} года стартуем по каждому рычагу и какие цели на декабрь.`);
    } else {
      if (V.state === "first_month") {
        tone = m.early ? "none" : m.color || "none";
        title = m.early ? `${cap(MONTHS[m.month - 1])} только начался` : `${cap(MONTHS[m.month - 1])}: ${m.color === "green" ? "идём по плану" : m.color === "yellow" ? "немного ниже плана" : "ниже плана"}`;
      } else {
        title = { green: "Идём по плану", yellow: "Немного отстаём от плана", red: "Отстаём от плана" }[V.state] || "Как идём";
        // год и текущий месяц расходятся — говорим об обоих
        const mName = MONTHS[m.month - 1];
        if (m.running && !m.early && m.color && m.color !== V.state) {
          const yearPart = { green: "По году — в плане", yellow: "По году — чуть ниже плана", red: "По году — отстаём" }[V.state];
          const monthPart = { green: `${mName} идёт лучше`, yellow: `${mName} немного ниже плана`, red: `${mName} пока отстаёт` }[m.color];
          title = `${yearPart}, ${monthPart}`;
        }
        const vs = isNum(y.vs_prev) ? ` и <b>${signPct(y.vs_prev)}</b> к тому же периоду ${py}` : "";
        lines.push(`За ${y.months} ${plural(y.months, "закрытый месяц", "закрытых месяца", "закрытых месяцев")} — <b>${money(y.fact)}</b> прибыли: <b>${pct0(y.done)}</b> плана (${money(y.plan)})${vs}.`);
      }
      lines.push(monthLine(m));
      const pace = isNum(fc.by_pace) ? fc.by_pace : null;
      if (pace !== null) {
        lines.push(`Год: если темп останется как сейчас — <b>≈ ${money(pace)}</b> при плане ${money(V.plan_total)}${isNum(V.prev_total) ? ` (${py} — ${money(V.prev_total)})` : ""}.`);
      }
    }

    // «тянет вниз» / «лучше плана» — по закрытым месяцам, а в первом месяце — по текущему
    const useYtd = (y.months || 0) > 0;
    const gapOf = (l) => (useYtd ? l.gap_ytd : m.early ? null : l.gap_month);
    const tracked = (V.levers || []).filter((l) => l.tracked && isNum(gapOf(l)));
    const items = tracked.map((l) => ({ name: titleOf(l.key), gap: gapOf(l) }));
    const other = useYtd ? y.other_gap : m.early ? null : m.other_gap;
    if (isNum(other)) items.push({ name: "остальная работа", gap: other });
    const down = items.filter((x) => x.gap < -NOISE).sort((a, b) => a.gap - b.gap);
    const up = items.filter((x) => x.gap > NOISE).sort((a, b) => b.gap - a.gap);
    const untracked = (V.levers || []).filter((l) => !l.tracked).map((l) => titleOf(l.key));
    const period = useYtd ? "за закрытые месяцы" : "в этом месяце";
    const chips = [];
    if (down.length) chips.push(`<div class="gr-v-row"><span class="gr-v-label">Недодали против плана ${period}:</span>${down.map((x) => `<span class="gr-v-item is-down">${esc(x.name)} <b>${signK(x.gap)}</b></span>`).join("")}</div>`);
    if (up.length) chips.push(`<div class="gr-v-row"><span class="gr-v-label">Принесли больше плана:</span>${up.map((x) => `<span class="gr-v-item is-up">${esc(x.name)} <b>${signK(x.gap)}</b></span>`).join("")}</div>`);
    if (untracked.length && V.state !== "before_year") chips.push(`<div class="gr-v-row"><span class="gr-v-label">Пока не отслеживаем:</span>${untracked.map((n) => `<span class="gr-v-item">${esc(n)}</span>`).join("")}<span class="gr-v-note">в Gincore это не отмечается</span></div>`);

    el.className = `gr-verdict is-${tone || "none"}`;
    el.innerHTML = `
      <div class="gr-v-mark"></div>
      <div class="gr-v-body">
        <div class="gr-v-kicker">Карта роста прибыли · ${esc(S.year)}</div>
        <h2>${esc(title)}</h2>
        ${lines.filter(Boolean).map((t) => `<p>${t}</p>`).join("")}
        ${chips.join("")}
      </div>`;
  }

  function monthLine(m) {
    if (!m || !m.month) return "";
    const name = cap(MONTHS[m.month - 1]);
    const py = V.prev_year;
    if (!m.running) {
      return `${name} закрыт: <b>${money(m.fact)}</b> при плане ${money(m.plan)} (${pct0(m.done)})${isNum(m.prev_full) ? `, в ${py} — ${money(m.prev_full)}` : ""}.`;
    }
    const prevTd = isNum(m.prev_to_date) ? ` (в ${py} на эту дату — ${money(m.prev_to_date)})` : "";
    if (m.early) {
      return `${name}: идёт ${m.day}-й день, на сегодня ${money(m.fact)}${prevTd}. Судить рано — аренда и зарплаты платятся в начале месяца.`;
    }
    return `${name}: на сегодня ${money(m.fact)}${prevTd}. К концу месяца <b>≈ ${money(m.projection)}</b> при плане ${money(m.plan)} — ${pct0(m.done)}.`;
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }

  // ---------- 2. Три карточки ----------
  function bars(rows) {
    const max = Math.max(...rows.map((r) => (isNum(r.v) ? Math.abs(r.v) : 0)), 1);
    return `<div class="gr-cmp">${rows
      .map(
        (r) => `<div class="gr-cmp-row ${r.cls || ""}" title="${esc(r.tip || "")}">
          <span class="gr-cmp-label">${esc(r.label)}</span>
          <span class="gr-cmp-track"><i style="width:${isNum(r.v) && r.v > 0 ? (r.v / max) * 100 : 0}%;background:${r.color}"></i></span>
          <span class="gr-cmp-val">${r.text ?? money(r.v)}</span>
        </div>`,
      )
      .join("")}</div>`;
  }

  function renderCards() {
    const y = V.ytd || {};
    const m = V.month || {};
    const fc = (S.profit || {}).forecast || {};
    const py = V.prev_year;
    const plan = planProfit();
    const cards = [];

    // с начала года — только закрытые месяцы
    if ((y.months || 0) > 0) {
      cards.push(`<article class="card gr-kcard is-${y.color || "none"}">
        <div class="gr-k-label">С начала года · ${y.months} ${plural(y.months, "закрытый месяц", "закрытых месяца", "закрытых месяцев")}</div>
        <div class="gr-k-big">${money(y.fact)}</div>
        <div class="gr-k-sub">${chip(y.color, `${pct0(y.done)} плана`)} ${isNum(y.vs_prev) ? `<span class="gr-k-yoy ${y.vs_prev >= 0 ? "up" : "down"}">${signPct(y.vs_prev)} к ${py}</span>` : ""}</div>
        ${bars([
          { label: `${py}`, v: y.prev, color: COLORS.prev, tip: `Прибыль за те же месяцы ${py}` },
          { label: "план", v: y.plan, color: "rgba(42,157,143,0.45)" },
          { label: "факт", v: y.fact, color: COLORS.fact },
        ])}
      </article>`);
    } else {
      const first = V.state === "before_year" ? 0 : (m.month || 1) - 1;
      cards.push(`<article class="card gr-kcard is-none">
        <div class="gr-k-label">С начала года</div>
        <div class="gr-k-big gr-k-muted">—</div>
        <div class="gr-k-sub">Закрытых месяцев ещё нет — первая оценка после ${esc(MONTHS_FROM[first])}.</div>
      </article>`);
    }

    // текущий месяц
    if (V.state === "before_year") {
      cards.push(`<article class="card gr-kcard is-none">
        <div class="gr-k-label">Январь ${esc(S.year)} · план</div>
        <div class="gr-k-big">${money(plan.byMonth[0])}</div>
        <div class="gr-k-sub">В январе ${py} было ${money((S.prev?.profit || [])[0])}.</div>
        ${bars([
          { label: `янв ${py}`, v: (S.prev?.profit || [])[0], color: COLORS.prev },
          { label: "план", v: plan.byMonth[0], color: "rgba(42,157,143,0.45)" },
        ])}
      </article>`);
    } else {
      const name = cap(MONTHS[m.month - 1]);
      const label = m.running ? `${name} · ${m.day}-й день из ${m.days}` : `${name} · закрыт`;
      const big = m.running && !m.early ? `≈ ${money(m.projection)}` : money(m.fact);
      const sub = m.running
        ? m.early
          ? `на сегодня · прогноз — с 6-го числа: в первые дни аренда и зарплаты искажают картину`
          : `прогноз на конец месяца · на сегодня ${money(m.fact)}${isNum(m.prev_to_date) ? `, в ${py} на эту дату ${money(m.prev_to_date)}` : ""}`
        : "";
      cards.push(`<article class="card gr-kcard is-${m.color || "none"}">
        <div class="gr-k-label">${esc(label)}</div>
        <div class="gr-k-big">${big}</div>
        <div class="gr-k-sub">${m.color ? chip(m.color, `${pct0(m.done)} плана`) : ""} ${esc(sub)}</div>
        ${bars([
          { label: `${MONTHS_SHORT[m.month - 1]} ${py}`, v: m.prev_full, color: COLORS.prev },
          { label: "план", v: m.plan, color: "rgba(42,157,143,0.45)" },
          m.running && !m.early
            ? { label: "прогноз", v: m.projection, color: COLORS.proj }
            : { label: m.running ? "на сегодня" : "факт", v: m.fact, color: COLORS.fact },
        ])}
      </article>`);
    }

    // год целиком
    const pace = isNum(fc.by_pace) ? fc.by_pace : null;
    cards.push(`<article class="card gr-kcard is-none">
      <div class="gr-k-label">Год целиком · прогноз</div>
      <div class="gr-k-big">${pace !== null ? `≈ ${money(pace)}` : money(V.plan_total)}</div>
      <div class="gr-k-sub">${
        pace !== null
          ? `если темп последних закрытых месяцев (${pct0(fc.pace)} плана) сохранится`
          : "пока равен плану — темп появится после первого закрытого месяца"
      }</div>
      ${bars([
        { label: `${py}`, v: V.prev_total, color: COLORS.prev },
        { label: "план", v: V.plan_total, color: "rgba(42,157,143,0.45)" },
        ...(pace !== null ? [{ label: "прогноз", v: pace, color: COLORS.proj }] : []),
      ])}
    </article>`);
    $("#gr-cards").innerHTML = cards.join("");
  }

  // ---------- 3. Почему ----------
  function renderWhy() {
    const el = $("#gr-why");
    const y = V.ytd || {};
    const m = V.month || {};
    el.hidden = V.state === "before_year"; // до начала года объяснять нечего — график на всю ширину
    el.parentElement.classList.toggle("is-single", el.hidden);
    if (el.hidden) return;
    const hasYtd = (y.months || 0) > 0;
    if (!view.why) view.why = hasYtd ? "ytd" : "month";
    const mode = view.why;
    const gapKey = mode === "ytd" ? "gap_ytd" : "gap_month";
    const rows = (V.levers || [])
      .filter((l) => l.tracked && isNum(l[gapKey]))
      .map((l) => ({ name: titleOf(l.key), v: l[gapKey], color: COLORS[l.key] }));
    const other = mode === "ytd" ? y.other_gap : m.other_gap;
    if (isNum(other)) rows.push({ name: "Остальная работа", v: other, color: COLORS.base, other: true });
    const total = mode === "ytd" ? y.gap : m.gap;
    const max = Math.max(...rows.map((r) => Math.abs(r.v)), Math.abs(total || 0), 1);
    const segs = [];
    if (hasYtd) segs.push(["ytd", `закрытые месяцы (${y.months})`]);
    segs.push(["month", m.running ? `${MONTHS[m.month - 1]} на сегодня` : MONTHS[m.month - 1]]);
    const early = mode === "month" && m.early;
    el.innerHTML = `
      <div class="gr-card-head">
        <h3>Почему: деньги против плана</h3>
        <div class="gr-seg" data-why>${segs.map(([v, t]) => `<button type="button" data-v="${v}" class="${mode === v ? "is-active" : ""}">${esc(t)}</button>`).join("")}</div>
      </div>
      <p class="card-sub">Сколько каждый рычаг дал сверх плана (+) или недодал (−) за период. «Остальная работа» — всё, что рычаги не объясняют: обычные ремонты, сезон, расходы, допгарантия и точка самоприёма (пока не отмечаются в Gincore).</p>
      ${
        early
          ? `<p class="gr-note">Первые ${m.day} дн. месяца: деньги ещё не показательны.</p>`
          : `<div class="gr-why">${rows
              .sort((a, b) => a.v - b.v)
              .map(
                (r) => `<div class="gr-why-row${r.other ? " is-other" : ""}">
                  <span class="gr-why-name"><i style="background:${r.color}"></i>${esc(r.name)}</span>
                  <span class="gr-why-axis">
                    <span class="gr-why-neg">${r.v < 0 ? `<b style="width:${(Math.abs(r.v) / max) * 100}%"></b>` : ""}</span>
                    <span class="gr-why-pos">${r.v > 0 ? `<b style="width:${(r.v / max) * 100}%"></b>` : ""}</span>
                  </span>
                  <span class="gr-why-val ${r.v < 0 ? "down" : "up"}">${signK(r.v)}</span>
                </div>`,
              )
              .join("")}
              <div class="gr-why-total"><span>Итого прибыль против плана</span><b class="${(total || 0) < 0 ? "down" : "up"}">${signK(total)}</b></div>
            </div>`
      }`;
    el.querySelectorAll("[data-why] button").forEach((b) =>
      b.addEventListener("click", () => {
        view.why = b.dataset.v;
        renderWhy();
      }),
    );
  }

  // ---------- 4. Рычаги ----------
  function pathBar(l) {
    const { start, target } = l;
    if (!isNum(start) || !isNum(target) || start === target) return "";
    const pos = (v) => (isNum(v) ? Math.max(0, Math.min(1, (v - start) / (target - start))) : null);
    const f = pos(l.fact);
    const p = pos(l.plan);
    const color = { green: "var(--gr-green)", yellow: "#d9a400", red: "var(--gr-red)" }[l.color] || "#8a949c";
    return `<div class="gr-path" title="Путь от ${esc(fmtLever(l.key, start))} к цели ${esc(fmtLever(l.key, target))}${isNum(p) ? `; по плану сейчас — ${Math.round(p * 100)}% пути` : ""}">
      ${f !== null ? `<b style="width:${f * 100}%;background:${color}"></b>` : ""}
      ${p !== null ? `<i style="left:${p * 100}%"></i>` : ""}
    </div>`;
  }

  function statusOf(l) {
    if (!l.tracked) return chip("none", "нет данных");
    if (V.month?.early) return chip("none", "рано судить");
    if (l.not_launched) return chip("red", "не запущен");
    if (l.done === "start") return chip("none", "старт");
    if (!l.color) return chip("none", "—");
    return chip(l.color);
  }

  function renderLeverTable() {
    const m = V.month || {};
    const py = V.prev_year;
    const before = V.state === "before_year";
    const rank = (l) => (!l.tracked ? 5 : l.not_launched ? 0 : { red: 1, yellow: 2, green: 4 }[l.color] ?? 3);
    const rows = (V.levers || []).slice().sort((a, b) => rank(a) - rank(b));
    const mon = before ? "январь" : MONTHS[m.month - 1];
    const prevHead = before ? `${py} в среднем` : `${MONTHS_SHORT[m.month - 1]} ${py}`;
    $("#gr-lever-table").innerHTML = `
      <h3>Рычаги: ${esc(py)} → сейчас → цель</h3>
      <p class="card-sub">Отстающие — сверху. Полоска — путь от уровня ${esc(py)} года к цели на декабрь; закрашено — где мы сейчас, чёрточка — где должны быть по плану. Стрелка — изменение к прошлому месяцу (зелёная — к лучшему).</p>
      <div class="gr-lt">
        <div class="gr-lt-head"><span>Рычаг</span><span>${esc(prevHead)}</span><span>Сейчас</span><span>План · ${esc(mon)}</span><span>Цель · дек</span><span>Путь к цели</span><span>Статус</span></div>
        ${rows
          .map((l) => {
            const moneyLine =
              l.tracked && isNum(l.money) && !before
                ? `<span class="gr-lt-money">деньги за месяц ${signK(l.money)}${isNum(l.money_plan) ? ` · план ${signK(l.money_plan)}` : ""}</span>`
                : `<span class="gr-lt-money">план года ${signK(l.plan_year_money)}</span>`;
            const now = !l.tracked
              ? `<span class="gr-nodata">не отмечается в Gincore</span>`
              : before
                ? "—"
                : `<b>${fmtLever(l.key, l.fact)}</b> ${trendHtml(l.trend, l.lower_better)}${l.key === "diag" && l.issues ? ` <span class="gr-tag" title="Записи «согласовано», которых Gincore не подтверждает — см. «Проверить»">${l.issues} не подтв.</span>` : ""}`;
            return `<div class="gr-lt-row is-${l.tracked ? l.color || "none" : "off"}">
              <span class="gr-lt-name"><i style="background:${COLORS[l.key]}"></i><span><b>${esc(titleOf(l.key))}</b><small>${esc(LEVER_INFO[l.key]?.what || "")}</small></span></span>
              <span data-h="${esc(prevHead)}">${l.key === "warranty" || l.key === "point" ? "—" : fmtLever(l.key, l.prev)}</span>
              <span data-h="Сейчас">${now}</span>
              <span data-h="План · ${esc(mon)}">${fmtLever(l.key, l.plan)}</span>
              <span data-h="Цель · дек">${fmtLever(l.key, l.target)}</span>
              <span data-h="Путь к цели">${l.tracked && !before ? pathBar(l) : ""}</span>
              <span data-h="Статус" class="gr-lt-status">${before ? chip("none", "с января") : statusOf(l)}${moneyLine}</span>
            </div>`;
          })
          .join("")}
      </div>`;
  }

  // ---------- 5. Графики ----------
  function chartOpts(yFmt, extra = {}) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false, // сводка: графики сразу, без «вырастания»
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 14, usePointStyle: false } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${isNum(c.raw) ? yFmt(c.raw) : "—"}` } },
      },
      scales: { y: { ticks: { callback: (v) => yFmt(v) } } },
      ...extra,
    };
  }

  function draw(id, cfg) {
    if (!window.Chart) return;
    if (charts[id]) charts[id].destroy();
    const c = $(`#${id}`);
    if (c) charts[id] = new window.Chart(c, cfg);
  }

  function renderCum() {
    const p = S.profit || {};
    const months = p.months || [];
    const plan = planProfit().byMonth;
    const prev = (S.prev?.profit || []).map((v) => (isNum(v) ? v : null));
    const m = V.month || {};
    const lastFull = months.filter((x) => isNum(x.fact) && x.month < (m.running ? m.month : 13) && (V.state !== "before_year")).map((x) => x.month);
    const nFull = lastFull.length ? Math.max(...lastFull) : 0;
    const factFull = months.map((x) => (x.month <= nFull ? x.fact : null));
    const projCur = m.running && !m.early && isNum(m.projection) ? m.projection : null;
    const K = (v) => (isNum(v) ? v / 1000 : null);
    const tk = (v) => `${Math.round(v).toLocaleString("ru-RU")} тыс.`;
    const py = V.prev_year;
    $("#gr-cum-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.v === view.cum));
    if (view.cum === "cum") {
      const cum = (arr, upto = 12) => {
        let s = 0;
        return arr.map((v, i) => (i < upto ? (s += v || 0) : null));
      };
      // в начале года вся ось до декабря сжимает картину: показываем до текущего месяца + 2 (не меньше полугода)
      const N = V.state === "before_year" ? 12 : Math.min(12, Math.max((m.month || 1) + 2, 6));
      const cut = (arr) => arr.slice(0, N);
      const prevC = prev.some(isNum) ? cum(prev) : [];
      const planC = cum(plan);
      const factC = nFull ? cum(factFull, nFull) : [];
      const projC = projCur !== null ? Array.from({ length: 12 }, (_, i) => (i === nFull - 1 ? factC[i] ?? 0 : i === m.month - 1 ? (nFull ? factC[nFull - 1] : 0) + projCur : null)) : [];
      if (projC.length && !nFull) projC[m.month - 1] = projCur;
      $("#gr-cum-sub").textContent = `Сколько прибыли накоплено с начала года, тыс. грн. Если тёмная линия выше бирюзовой — опережаем план, выше серой — зарабатываем больше, чем в ${py}.${N < 12 ? ` Показано до ${MONTHS_FROM[N - 1]}; весь год — «по месяцам».` : ""}`;
      draw("gr-cum", {
        type: "line",
        data: {
          labels: cut(MONTHS_SHORT),
          datasets: [
            { label: `${py}`, data: cut(prevC.map(K)), borderColor: COLORS.prev, backgroundColor: COLORS.prev, borderWidth: 2, pointRadius: 0, tension: 0.25 },
            { label: "План", data: cut(planC.map(K)), borderColor: COLORS.plan, backgroundColor: COLORS.plan, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, tension: 0.25 },
            { label: `Факт ${S.year}`, data: cut(factC.map(K)), borderColor: COLORS.fact, backgroundColor: COLORS.fact, borderWidth: 3, pointRadius: 3, tension: 0.25 },
            ...(projC.length ? [{ label: "Прогноз месяца", data: cut(projC.map(K)), borderColor: COLORS.proj, backgroundColor: COLORS.proj, borderDash: [4, 4], borderWidth: 2, pointRadius: 4, spanGaps: true }] : []),
          ],
        },
        options: chartOpts(tk),
      });
    } else {
      $("#gr-cum-sub").textContent = `Прибыль каждого месяца, тыс. грн: серый — ${py}, бирюзовый — план, тёмный — факт; оранжевый — прогноз текущего месяца.`;
      draw("gr-cum", {
        type: "bar",
        data: {
          labels: MONTHS_SHORT,
          datasets: [
            { label: `${py}`, data: prev.map(K), backgroundColor: COLORS.prev, borderRadius: 4 },
            { label: "План", data: plan.map(K), backgroundColor: "rgba(42,157,143,0.4)", borderRadius: 4 },
            {
              label: `Факт ${S.year}`,
              data: months.map((x, i) => (i + 1 === m.month && m.running ? (projCur !== null ? projCur / 1000 : null) : x.month <= nFull ? K(x.fact) : null)),
              backgroundColor: months.map((x, i) => (i + 1 === m.month && m.running ? COLORS.proj : COLORS.fact)),
              borderRadius: 4,
            },
          ],
        },
        options: chartOpts(tk),
      });
    }
    const warn = months.filter((x) => x.remainder_warning);
    $("#gr-remainder").innerHTML = warn.length
      ? `<div class="gr-warn">По плану прибыли не хватит на выплаты собственникам: ${warn
          .map((x) => `${MONTHS[x.month - 1]} ${signK(x.remainder_plan)}`)
          .join(", ")} — нужен запас в кассах или меньшие выплаты в эти месяцы.</div>`
      : "";
  }

  function renderRates() {
    const key = view.rate;
    const planKey = key === "refusal_rate" ? "refusal_rate" : "empty_rate";
    const prev = (S.prev?.[key] || []).map((v) => (isNum(v) ? v * 100 : null));
    const plan = ((S.plan || {})[planKey] || []).map((v) => (isNum(v) ? v * 100 : null));
    const fact = Array.from({ length: 12 }, (_, i) => {
      const mo = (S.months || []).find((x) => x.month === i + 1);
      const v = mo?.orders?.[key];
      return isNum(v) ? v * 100 : null;
    });
    const py = V.prev_year;
    $("#gr-rates-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.v === key));
    $("#gr-rates-sub").textContent =
      key === "refusal_rate"
        ? `Доля заказов, выданных без ремонта. Чем ниже, тем лучше. Серый — ${py}, бирюзовый — план, тёмный — ${S.year}.`
        : `Доля выданных квитанций без единой оплаты. Чем ниже, тем лучше. Серый — ${py}, бирюзовый — план, тёмный — ${S.year}.`;
    const tp = (v) => `${(Math.round(v * 10) / 10).toLocaleString("ru-RU")}%`;
    draw("gr-rates", {
      type: "line",
      data: {
        labels: MONTHS_SHORT,
        datasets: [
          { label: `${py}`, data: prev, borderColor: COLORS.prev, backgroundColor: COLORS.prev, borderWidth: 2, pointRadius: 2 },
          { label: "План", data: plan, borderColor: COLORS.plan, backgroundColor: COLORS.plan, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, stepped: true },
          { label: `${S.year}`, data: fact, borderColor: COLORS.fact, backgroundColor: COLORS.fact, borderWidth: 3, pointRadius: 3 },
        ],
      },
      options: chartOpts(tp),
    });
  }

  // ---------- 6. Где действовать ----------
  function renderBreakdown() {
    const labels = { engineer: "Мастера", accepter: "Приёмщики", channel: "Каналы", category: "Категории техники" };
    const rows = ((((S.breakdowns || {})[view.period]) || {})[view.by] || []).slice();
    rows.sort((a, b) => (b[view.sort] ?? -1) - (a[view.sort] ?? -1) || b.closed - a.closed);
    const seg = (name, opts) =>
      `<div class="gr-seg" data-seg="${name}">${Object.entries(opts)
        .map(([v, t]) => `<button type="button" data-v="${v}" class="${view[name] === v ? "is-active" : ""}">${t}</button>`)
        .join("")}</div>`;
    const m = V.month || {};
    const py = V.prev_year;
    const cmp = (cur, prev) => {
      if (!isNum(cur) || !isNum(prev)) return `<span class="gr-muted">—</span>`;
      const d = (cur - prev) * 100; // п.п.; ниже доля — лучше
      const cls = Math.abs(d) < 0.5 ? "" : d < 0 ? "up" : "down";
      const dt = Math.abs(d) < 0.5 ? "как было" : `${d < 0 ? "−" : "+"}${Math.abs(d).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} п.п.`;
      return `<span title="в ${py}: ${pct(prev)}">${pct(prev)} <span class="gr-delta ${cls}">${dt}</span></span>`;
    };
    $("#gr-breakdown").innerHTML = `
      <h3>Где теряем: отказы и пустые квитанции</h3>
      <p class="card-sub">Закрытые заказы по дате выдачи. Красным — отказов больше ${Math.round(RED_SHARE * 100)}%. «В ${py}» — та же доля у того же человека или канала за тот же период прошлого года и разница в процентных пунктах (зелёная — сейчас лучше).</p>
      <div class="gr-controls">
        ${seg("by", labels)}
        ${seg("period", { month: m.month ? `${MONTHS[m.month - 1]}` : "месяц", ytd: "с начала года" })}
        ${seg("sort", { refusal_rate: "по отказам", empty_rate: "по пустым" })}
      </div>
      ${
        rows.length
          ? `<div class="gr-table-scroll"><table class="gr-table"><thead><tr><th>${esc(labels[view.by])}</th><th>Закрыто</th><th>Без ремонта</th><th>% отказов</th><th>в ${esc(py)}</th><th>Пустых</th><th>% пустых</th><th>в ${esc(py)}</th></tr></thead><tbody>${rows
              .map(
                (r) => `<tr><td>${esc(r.name)}</td><td>${num(r.closed)}</td><td>${num(r.no_repair)}</td><td class="${
                  isNum(r.refusal_rate) && r.refusal_rate > RED_SHARE ? "is-red" : ""
                }">${pct(r.refusal_rate)}</td><td class="gr-prev">${cmp(r.refusal_rate, r.prev_refusal_rate)}</td><td>${num(r.empty)}</td><td>${pct(r.empty_rate)}</td><td class="gr-prev">${cmp(r.empty_rate, r.prev_empty_rate)}</td></tr>`,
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
    const cur = (S.months || []).slice(-1)[0];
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
          : `<p class="card-sub">${V.state === "before_year" ? "Появится с заказами нового года." : "Нет."}</p>`
      }
      <p class="card-sub" style="margin-top:14px"><b>Платная диагностика не подтверждена Gincore</b> (${issues.length}) — в «Платной диагностике» отмечено «согласовано», а в Gincore квитанция не выдана или оплачено меньше цены. В прибыль такие не засчитываются.</p>
      ${
        issues.length
          ? `<ul class="gr-list">${Object.entries(
              issues.reduce((acc, i) => ((acc[i.reason] = acc[i.reason] || []).push(i), acc), {}),
            )
              .map(([reason, list]) => `<li><b>${esc(cap(reason))}</b> (${list.length}): ${list
                .slice(0, 12)
                .map((i) => `№${esc(i.ticket)}`)
                .join(", ")}${list.length > 12 ? ` и ещё ${list.length - 12}` : ""}</li>`)
              .join("")}</ul>`
          : `<p class="card-sub">${V.state === "before_year" ? "—" : "Все записи «согласовано» подтверждены."}</p>`
      }`;
  }

  // ---------- 7. План на год (карта) ----------
  function renderHero() {
    const p = S.profit || {};
    const plan = planProfit();
    const base = p.base_avg;
    const target = p.target_avg ?? plan.total / 12;
    const ratio = isNum(base) && base > 0 && isNum(target) ? target / base : null;
    $("#gr-plan-title").textContent = `План на ${S.year} год`;
    $("#gr-hero").innerHTML = `
      <div>
        <div class="gr-kicker">Карта роста прибыли · ${esc(S.year)}</div>
        <div class="gr-big">
          <span class="gr-was" title="Было: средняя прибыль в месяц ${esc(S.year - 1)}">${k(base)}</span>
          <span class="gr-arrow">→</span>
          <span class="gr-goal" title="Цель: средняя прибыль в месяц по плану ${esc(S.year)}">${k(target)}</span>
          <span class="gr-unit">тыс. грн прибыли в месяц</span>
        </div>
        <div class="gr-hero-sub">${esc(S.year - 1)} год → ${esc(S.year)} год с шестью рычагами · за год ${money(isNum(V.prev_total) ? V.prev_total : isNum(base) ? base * 12 : null)} → ${money(plan.total)}</div>
      </div>
      ${ratio ? `<div class="gr-circle"><b>×${ratio.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}</b><span>при тех же приёмках</span></div>` : ""}`;
  }

  function renderBar() {
    const plan = planProfit();
    const parts = [["base", `База ${S.year - 1}`], ...LEVER_ORDER.map((key) => [key, titleOf(key)])]
      .map(([key, label]) => ({ key, label, v: plan.byLever[key] || 0 }))
      .filter((x) => x.v > 0);
    const total = sum(parts.map((x) => x.v)) || 1;
    $("#gr-bar").innerHTML = `
      <div class="gr-bar-head"><span>Из чего складывается ${money(plan.total)}</span><span>прибыль за ${esc(S.year)} год, до выплат собственникам</span></div>
      <div class="gr-bar">${parts
        .map((x) => `<i style="width:${(x.v / total) * 100}%;background:${COLORS[x.key]}" title="${esc(x.label)}: ${money(x.v)}">${x.key === "base" ? `${esc(x.label)} · ${money(x.v)}` : ""}</i>`)
        .join("")}</div>`;
  }

  function firstPlanMonth(key) {
    const arr = (((S.plan || {}).profit || {})[key]) || [];
    const i = arr.findIndex((v) => isNum(v) && v > 0);
    return i >= 0 ? i + 1 : null;
  }

  function leverSub(key) {
    const pl = S.plan || {};
    const vals = (arr) => (arr || []).filter(isNum);
    const from = firstPlanMonth(key);
    const fromTxt = from ? `с ${MONTHS_FROM[from - 1]}` : "";
    const last = (arr) => vals(arr).slice(-1)[0];
    const first = (arr) => vals(arr)[0];
    switch (key) {
      case "diag": return `до ${num(last(pl.diag_per_day))} грн в день · ${fromTxt}`;
      case "refusals": return `${pct(first(pl.refusal_rate), 0)} → ${pct(last(pl.refusal_rate), 0)} · ${fromTxt}`;
      case "zero_pay": return `${pct(first(pl.empty_rate), 0)} → ${pct(last(pl.empty_rate), 0)} · ${fromTxt}`;
      case "warranty": return `до ${pct(last(pl.warranty_share), 0)} ремонтов · ${fromTxt}`;
      case "outsource": return `до ${num(Math.max(...vals(pl.outsource_active), 0))} мастеров · ${fromTxt}`;
      case "point": return `до ${num(last(pl.point_per_day), 1)} приёмок в день · ${fromTxt}`;
      default: return "";
    }
  }

  function renderPlanTiles() {
    const plan = planProfit();
    $("#gr-levers").innerHTML = LEVER_ORDER.map((key) => {
      const full = (S.full_power || {})[key];
      return `<div class="gr-lever">
        <h4><span class="gr-dot" style="background:${COLORS[key]}"></span>${esc(titleOf(key))}</h4>
        <div class="gr-lever-plan" title="План на год, вклад в прибыль">${signK(plan.byLever[key] || 0).replace(" тыс.", "")} <small>тыс.</small></div>
        <div class="gr-lever-sub">${esc(leverSub(key))}${full ? `<br>в полную силу с ${esc(MONTHS_FROM[full - 1])}` : ""}</div>
      </div>`;
    }).join("");
  }

  function renderReserve() {
    const cur = (S.months || []).slice(-1)[0];
    const r = cur ? cur.reserve || {} : {};
    const py = V.prev_year;
    const prevYear = (arr) => {
      const closed = S.prev?.closed || [];
      let n = 0;
      let s = 0;
      (arr || []).forEach((v, i) => {
        if (isNum(v) && closed[i]) {
          n += closed[i];
          s += v * closed[i];
        }
      });
      return n ? s / n : null;
    };
    const prevEmpty = prevYear(S.prev?.empty_rate);
    const prevRef = prevYear(S.prev?.refusal_rate);
    const empty = isNum(r.empty_rate) ? r.empty_rate : prevEmpty;
    const zeros = isNum(empty) ? Math.max(0, Math.min(6, Math.round(empty * 6))) : 2;
    const slots = Array.from({ length: 6 }, () => false);
    let left = zeros;
    for (const idx of [2, 5, 0, 3, 1, 4]) if (left-- > 0) slots[idx] = true;
    const share = isNum(empty) && empty > 0 ? Math.round(1 / empty) : 3;
    const word = { 2: "второй", 3: "третий", 4: "четвёртый", 5: "пятый", 6: "шестой" }[share] || `${share}-й`;
    const plan = S.plan || {};
    const last = (arr) => (arr || []).filter(isNum).slice(-1)[0];
    const line = (name, now, prevV, target) =>
      `<p>${name}: ${isNum(now) ? `сейчас <b>${pct(now)}</b> · ` : ""}в ${py} ${pct(prevV)} · цель на декабрь ${pct(target)}</p>`;
    $("#gr-reserve").innerHTML = `
      <h4>Главный резерв</h4>
      <div class="gr-title">Каждый ${esc(word)} заказ уходит без денег</div>
      <div class="gr-receipts">${slots.map((z) => `<span class="gr-receipt${z ? " is-zero" : ""}">${z ? "0" : "₴"}</span>`).join("")}</div>
      ${line("Пустые квитанции", r.empty_rate, prevEmpty, last(plan.empty_rate))}
      ${line("Отказы", r.refusal_rate, prevRef, last(plan.refusal_rate))}
      ${isNum(r.gap_money) && r.gap_money > 0 ? `<p>До цели по отказам в этом месяце не хватает <b>~${k(r.gap_money)} тыс.</b></p>` : ""}`;
  }

  function renderDecisions() {
    const list = S.decisions || [];
    const el = $("#gr-decisions");
    el.hidden = !list.length;
    el.innerHTML = `<h4>Что решаем вместе</h4><ol>${list.map((t, i) => `<li><b>${i + 1}</b>${esc(t)}</li>`).join("")}</ol>`;
    $("#gr-sheet .gr-row").classList.toggle("is-single", !list.length);
  }

  function renderFoot() {
    const d = S.today ? new Date(`${S.today}T12:00:00`) : new Date();
    $("#gr-foot").innerHTML = `<span>Прибыль — по кассам Gincore (без выплат собственникам, кассы «Пушкинская», инвестиций и переводов); заказы — по дате выдачи.</span><span>${d.toLocaleDateString("ru-RU")}</span>`;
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
    const incomplete = Object.entries(S.orders_complete || {}).filter(([, ok]) => !ok).map(([mm]) => mm);
    if (incomplete.length) parts.push(`<span class="is-warn">заказы скачаны не полностью: ${incomplete.join(", ")}</span>`);
    const loaded = q.loaded_at ? new Date(q.loaded_at).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
    parts.push(`данные Gincore загружены: ${esc(loaded)}`);
    $("#gr-quality").innerHTML = `Проверки данных: ${parts.join(" · ")}`;
  }

  // ---------- сборка ----------
  function render() {
    V = S.view || { state: "before_year", levers: [] };
    if (!V.prev_year) V.prev_year = S.year - 1;
    $("#gr-main").hidden = false;
    renderVerdict();
    renderCards();
    renderWhy();
    renderLeverTable();
    renderCum();
    renderRates();
    renderChecks();
    renderBreakdown();
    renderOutsource();
    renderHero();
    renderBar();
    renderPlanTiles();
    renderReserve();
    renderDecisions();
    renderFoot();
    renderQuality();
    const at = S.exported_at ? new Date(S.exported_at) : null;
    $("#gr-meta").textContent = at ? `Обновлено ${at.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "";
    if (at && Date.now() - at.getTime() > STALE_H * 3600_000) {
      banner(`Данные от ${at.toLocaleDateString("ru-RU")} — Jarvis давно не обновлял «Карту роста», цифры могут быть устаревшими.`);
    }
  }

  function bindSegs() {
    $("#gr-cum-seg").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || !S) return;
      view.cum = b.dataset.v;
      renderCum();
    });
    $("#gr-rates-seg").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || !S) return;
      view.rate = b.dataset.v;
      renderRates();
    });
  }

  function banner(text) {
    const el = $("#gr-banner");
    el.hidden = !text;
    el.textContent = text || "";
  }

  async function boot() {
    const auth = window.JarvisVitrineAuth;
    if (!auth || !auth.loadSnapshot) return;
    bindSegs();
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
      if (err.status === 404) banner("Данных пока нет: Jarvis ещё не выгружал «Карту роста». Нажмите в админке Jarvis «Финансы → Карта роста → Обновить из Gincore».");
      else if (err.status === 403) banner("Нет доступа к разделу «Финансы».");
      else banner(`Не удалось загрузить данные: ${err.message || err}`);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
  window.addEventListener("load", () => {
    if (S && window.Chart && !charts["gr-cum"]) {
      renderCum();
      renderRates();
    }
  });
})();
