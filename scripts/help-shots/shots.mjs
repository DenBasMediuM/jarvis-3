// Список скриншотов справки. name — файл docs/shared/help/img/<name>.webp, url — страница витрины,
// clip — что снимать (селектор; без него — весь экран), marks — метки [селектор, номер, "right"|"bottom"?].
// Номера меток совпадают с подписями под картинкой в docs/shared/help-content.js.
// Вкладки размечены по-разному (data-tab, data-tctab, data-cltab…) — tab() ищет по значению.
const tab = (t) => async (page) => {
  await page.evaluate((t) => {
    const b = [...document.querySelectorAll(".mod-tab, .tab")].find((x) => Object.values(x.dataset).includes(t));
    if (!b) throw new Error(`нет вкладки ${t}`);
    b.click();
  }, t);
  await page.waitForTimeout(700);
};
const clickText = (sel, text) => async (page) => {
  await page.locator(sel, { hasText: text }).first().click();
  await page.waitForTimeout(700);
};
// прошлый будний день (монитор за сегодня утром почти пустой)
const prevWorkday = () => {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const SHOTS = [
  // ---- общее ----
  {
    name: "home",
    url: "",
    // обычная главная — без права «Настройка главной» (своя раскладка — снимок home-edit)
    access: ["quality", "processes", "finance", "processes.upsell", "processes.debt", "processes.branch_kpi", "processes.reviews", "processes.reviews_stats", "processes.buffer_quality", "processes.logistics", "processes.diag", "processes.tech", "processes.clients", "processes.outsource", "processes.schedule", "processes.monitor"],
    marks: [[".shell-mods .sn-group", 1], [".home-tile", 2], [".home-tile .home-tile-text b", 3], [".sn-foot", 4]],
  },
  {
    name: "home-edit",
    url: "",
    wait: 2500,
    viewport: { width: 1440, height: 900 },
    before: async (page) => {
      await page.click("#home-edit");
      await page.waitForTimeout(1500);
    },
    marks: [["#home-editbar", 1], ["[data-block] .hb-head", 2], ['[data-item="tile:processes.debt"]', 3], ["#home-catalog .hc-group", 4, "right"]],
  },
  {
    name: "phone-menu",
    url: "",
    viewport: { width: 390, height: 760 },
    before: async (page) => {
      await page.click(".sn-toggle");
      await page.waitForTimeout(400);
    },
  },
  // ---- сервис ----
  {
    name: "quality-overview",
    url: "quality/",
    clip: ".app",
    maxHeight: 640,
    marks: [[".tab[data-tab=\"overview\"]", 1], ["#table-overview thead th", 2], ["#tbody-overview tr td:nth-child(10)", 3]],
  },
  { name: "quality-summary", url: "quality/", before: tab("summary"), clip: "#panel-summary", maxHeight: 700 },
  { name: "tech-month", url: "tech/", clip: "#tc-panel-month", maxHeight: 820, marks: [["#tc-goal", 1], ["#tc-kpis", 2], ["#tc-chart", 3]] },
  {
    name: "tech-history", url: "tech/", before: tab("history"), clip: "#tc-panel-history", maxHeight: 640,
    marks: [["#tc-history thead th:nth-child(2)", 1], ["#tc-history thead th:nth-child(4)", 2], ["#tc-history thead th:nth-child(5)", 3], ["#tc-history tr.is-incomplete td", 4]],
  },
  { name: "buffer", url: "vyrobotka/?tab=buffer_quality", clip: "#panel-buffer_quality", maxHeight: 760, marks: [["#buffer-quality-kpis .kpi", 1], ["#chart-bq-dispatch", 2]] },
  { name: "logistics", url: "vyrobotka/?tab=logistics", clip: "#panel-logistics", maxHeight: 640, marks: [["#logistics-range", 1], ["#logistics-kpis .kpi", 2], ["#chart-lg-weeks", 3]] },
  // ---- клиенты ----
  { name: "upsell", url: "vyrobotka/?tab=upsell", clip: "#panel-upsell", maxHeight: 760, marks: [["#upsell-month", 1], ["#upsell-kpis .kpi", 2], ["#chart-money", 3]] },
  { name: "diag", url: "diag/", clip: "#dg-panel-today", maxHeight: 1100, marks: [["#dg-goal", 1], ["#dg-open", 2], ["#dg-cand-sub", 3]] },
  { name: "clients", url: "clients/", clip: "#cl-panel-summary", maxHeight: 900, marks: [["#cl-sum-kpis .kpi", 1], ["#cl-sum-funnel", 2], ["#cl-sum-alerts", 3]] },
  {
    name: "reviews", url: "reviews/", clip: "main", maxHeight: 940,
    marks: [["#reviews-gate-branches a", 1, "right"], ["#reviews-gate-branches [data-rating]", 2], ["#reviews-start-btn", 3]],
  },
  { name: "reviews-stats", url: "vyrobotka/?tab=reviews_stats", clip: "#panel-reviews_stats", maxHeight: 520, marks: [["#reviews-stats-kpis", 1], ["#chart-rs-outcomes", 2]] },
  // ---- деньги ----
  { name: "debt", url: "vyrobotka/?tab=debt", clip: "#panel-debt", maxHeight: 780, marks: [["#debt-kpis .kpi", 1], ["#chart-debt", 2], ["#table-debt thead", 3]] },
  { name: "branch-kpi", url: "vyrobotka/?tab=branch_kpi", clip: "#panel-branch_kpi", maxHeight: 760, marks: [["#branch-kpi-kpis", 1], ["#chart-bk-accept", 2]] },
  // ---- команда ----
  { name: "schedule", url: "schedule/", clip: "#sc-panel-week", maxHeight: 820, marks: [["#sc-week-label", 1], ["#sc-gridwrap", 2], ["#sc-side", 3]] },
  { name: "finance", url: "finance/", wait: 3500, clip: "#gr-main", maxHeight: 1080, marks: [["#gr-verdict", 1], ["#gr-cards .gr-kcard:nth-child(2)", 2], ["#gr-why", 3], ["#gr-cum-card", 4]] },
  { name: "outsource-activity", url: "outsource/?tab=activity", clip: "#os-panel-activity", maxHeight: 900, marks: [["#os-act-kpis", 1], [".os-days", 2], ["#os-act-log", 3]] },
  { name: "outsource", url: "outsource/", before: tab("funnel"), clip: "#os-panel-funnel", maxHeight: 820, marks: [["#os-add-cand", 1], ["#os-todo", 2], ["#os-board", 3]] },
  { name: "monitor", url: () => `monitor/?view=sc&date=${prevWorkday()}`, clip: "main", maxHeight: 1200, marks: [["#mn-kpis", 1], ["#mn-attn", 2], ["#mn-timeline", 3], ["#mn-summary", 4]] },
  { name: "monitor-jarvis", url: () => `monitor/?view=jarvis&date=${prevWorkday()}`, clip: "#mn-jv", maxHeight: 1250, marks: [["#jv-kpis", 1], ["#jv-timeline", 2], ["#jv-summary", 3]] },
  { name: "tasks", url: "tasks/", clip: "main", maxHeight: 1800, marks: [["#ts-kpis", 1], ["#ts-cal", 2], ["#ts-people", 3], ["#ts-table", 4]] },
];
export { clickText };
