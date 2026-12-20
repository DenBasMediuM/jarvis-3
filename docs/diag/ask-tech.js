/* Платная диагностика → «Спросить консультанта».
 * Вопрос по квитанции уходит техническому консультанту (раздел «Техотдел»);
 * его ответ показывается здесь и автоматически становится записью «Консультация» в журнале Техотдела.
 * Отдельный скрипт: основную логику страницы не трогает.
 */
(() => {
  const auth = () => window.JarvisVitrineAuth;
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const when = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
  };
  async function api(method, path, body) {
    const base = auth()?.feedbackUrl?.() || "";
    const token = auth()?.feedbackToken?.() || "";
    if (!base || !token) throw new Error("Нет связи с облаком — войдите на витрину заново");
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    return data;
  }
  function render(box, qs) {
    const list = box.querySelector(".at-list");
    const open = qs.filter((q) => !q.answered_at).length;
    box.querySelector(".at-count").textContent = qs.length ? `вопросов: ${qs.length}, ждут ответа: ${open}` : "";
    list.innerHTML = qs.length
      ? qs
          .slice(0, 15)
          .map(
            (q) => `<div class="at-q ${q.answered_at ? "is-done" : ""}">
              <div><b>№${esc(q.ticket)}</b>${q.device ? ` · ${esc(q.device)}` : ""} <span class="at-muted">${esc(q.asked_by)}, ${when(q.asked_at)}</span></div>
              <div>${esc(q.question)}</div>
              ${q.answered_at ? `<div class="at-a">Ответ (${esc(q.answered_by)}, ${when(q.answered_at)}): ${esc(q.answer)}</div>` : '<div class="at-muted">ждёт ответа консультанта</div>'}
            </div>`,
          )
          .join("")
      : '<p class="at-muted">Вопросов пока нет.</p>';
  }
  async function init() {
    const a = auth();
    const s = a?.session?.();
    if (!s || !a.hasAccess(s.access, "processes.diag")) return;
    const anchor = document.getElementById("dg-banner");
    if (!anchor) return;
    const box = document.createElement("details");
    box.className = "card at-card";
    box.innerHTML = `<summary><b>Спросить консультанта</b> <span class="at-muted at-count"></span></summary>
      <form class="at-form">
        <input class="os-input" name="ticket" inputmode="numeric" placeholder="№ квитанции" required />
        <input class="os-input" name="device" placeholder="Устройство (необязательно)" maxlength="160" />
        <textarea class="os-input" name="question" rows="2" placeholder="Вопрос: стоит ли брать, какую цену назвать, что ответить клиенту…" required></textarea>
        <button type="submit" class="os-btn">Отправить консультанту</button>
        <span class="at-err"></span>
      </form>
      <div class="at-list"></div>`;
    anchor.insertAdjacentElement("afterend", box);
    const load = async () => {
      try {
        render(box, (await api("GET", "/tech/questions")).questions || []);
      } catch (e) {
        box.querySelector(".at-list").innerHTML = `<p class="at-muted">${esc(e.message)}</p>`;
      }
    };
    box.addEventListener("toggle", () => box.open && load());
    load();
    box.querySelector("form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      const err = f.querySelector(".at-err");
      err.textContent = "";
      try {
        const r = await api("POST", "/tech/questions", { ticket: f.ticket.value, device: f.device.value, question: f.question.value });
        f.reset();
        await load();
        err.textContent = r.ok ? "Отправлено ✓" : "";
      } catch (e) {
        err.textContent = e.message;
      }
    });
    // открыть форму с готовым номером из любого места страницы
    window.JarvisAskTech = (ticket, device) => {
      box.open = true;
      const f = box.querySelector("form");
      f.ticket.value = ticket || "";
      f.device.value = device || "";
      f.question.focus();
      box.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
  document.addEventListener("DOMContentLoaded", () => setTimeout(init, 0));
})();
