// Демо «Главная»: своя раскладка пользователя (в памяти — на время съёмки).
// По умолчанию — блок «Утро руководителя» с плитками и графиками, затем разделы по группам.
let saved = {
  v: 1,
  blocks: [
    {
      t: "Утро руководителя",
      items: [
        { id: "tile:quality", s: 1 },
        { id: "tile:processes.debt", s: 1 },
        { id: "tile:processes.monitor", s: 1 },
        { id: "tile:processes.schedule", s: 1 },
        { id: "chart.debt", s: 2 },
        { id: "chart.bk_accept", s: 2 },
        { id: "block.monitor_attn", s: 4 },
      ],
    },
    { t: "Сервис", items: [{ id: "tile:processes.tech", s: 1 }, { id: "tile:processes.buffer_quality", s: 1 }, { id: "tile:processes.logistics", s: 1 }, { id: "chart.lg_weeks", s: 4 }] },
    {
      t: "Клиенты",
      items: [
        { id: "tile:processes.upsell", s: 1 },
        { id: "tile:processes.diag", s: 1 },
        { id: "tile:processes.clients", s: 1 },
        { id: "tile:processes.reviews", s: 1 },
        { id: "tile:processes.reviews_stats", s: 1 },
      ],
    },
  ],
  known: ["tile:quality", "tile:processes.tech", "tile:processes.buffer_quality", "tile:processes.logistics", "tile:processes.upsell", "tile:processes.diag", "tile:processes.clients", "tile:processes.reviews", "tile:processes.reviews_stats", "tile:processes.debt", "tile:processes.branch_kpi", "tile:finance", "tile:processes.schedule", "tile:processes.outsource", "tile:processes.monitor"],
};

export default {
  "GET /home/layout": () => ({ ok: true, layout: saved, updated_at: "2026-12-25T08:00:00Z" }),
  "PUT /home/layout": ({ body }) => {
    const b = JSON.parse(body || "{}");
    saved = b.layout;
    return { ok: true, layout: saved, updated_at: new Date().toISOString() };
  },
};
