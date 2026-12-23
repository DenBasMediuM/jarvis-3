/* Расписание менеджеров — получение данных для других разделов витрины (например, «Монитор деятельности»).
 *
 * Подключение (после shared/auth.js):
 *   <script src="../shared/schedule-api.js?v=…"></script>
 *
 * Использование:
 *   const rows = await JarvisSchedule.getSchedule("2026-12-21", "2026-12-27");   // только утверждённые недели
 *   const today = await JarvisSchedule.getSchedule(new Date(), null, { includeDraft: true });
 *   const map = JarvisSchedule.byDateAndBranch(rows);   // { "2026-12-23": { karetny: [запись, …], … } }
 *
 * Одна запись — одна смена:
 *   { date, weekday, branch_id, branch_name, remote, manager_id, manager_name, login, color,
 *     start, end, custom_time, week_start, week_status, shift_id }
 * Подробно — modules/schedule/README.md.
 *
 * Доступ — как у раздела: processes.schedule_lead — все менеджеры, processes.schedule — только свои смены.
 * Без доступа — ошибка с code "forbidden".
 */
(function () {
  const pad = (n) => String(n).padStart(2, "0");
  /** Date или «ГГГГ-ММ-ДД» → «ГГГГ-ММ-ДД» (Date — по местному времени браузера). */
  function toDay(v) {
    if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
    const s = String(v ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Дата — Date или строка ГГГГ-ММ-ДД");
    return s;
  }

  /**
   * Кто из менеджеров в какой день, в каком филиале и в какие часы работает.
   * @param {Date|string} dateFrom
   * @param {Date|string|null} [dateTo] — включительно; по умолчанию = dateFrom; период не длиннее 62 дней
   * @param {{includeDraft?: boolean}} [opts] — includeDraft: и неутверждённые недели (week_status = "draft")
   * @returns {Promise<Array<object>>} записи по дате, затем по филиалу
   */
  async function getSchedule(dateFrom, dateTo = null, opts = {}) {
    const auth = window.JarvisVitrineAuth;
    const base = auth?.feedbackUrl?.() || "";
    const token = auth?.feedbackToken?.() || "";
    if (!base || !token) throw Object.assign(new Error("Нет входа в облако — выйдите и войдите на витрину заново"), { code: "unauthorized" });
    const from = toDay(dateFrom);
    const to = dateTo ? toDay(dateTo) : from;
    const q = new URLSearchParams({ from, to });
    if (opts.includeDraft) q.set("include_draft", "1");
    const res = await fetch(`${base}/schedule/shifts?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw Object.assign(new Error(data.message || data.error || `HTTP ${res.status}`), { code: data.error || "http_error" });
    }
    return data.entries || [];
  }

  /** Записи → { дата: { branch_id: [записи] } }. */
  function byDateAndBranch(entries) {
    const out = {};
    for (const e of entries || []) {
      if (!out[e.date]) out[e.date] = {};
      if (!out[e.date][e.branch_id]) out[e.date][e.branch_id] = [];
      out[e.date][e.branch_id].push(e);
    }
    return out;
  }

  window.JarvisSchedule = { getSchedule, byDateAndBranch, toDay };
})();
