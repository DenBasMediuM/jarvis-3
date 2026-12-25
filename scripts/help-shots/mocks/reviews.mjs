// Демо «Сбор отзывов» (воркер reviews-inbox): общая очередь — одна квитанция «в работе» у другого
// менеджера, одна отложена; рейтинг Google за сегодня ещё не внесён (страница открывается на шаге 1).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs/reviews/data.json");

function tickets() {
  let list = [];
  try {
    const d = JSON.parse(fs.readFileSync(DATA, "utf8"));
    list = (d.batch?.tickets || (d.cards || []).map((c) => c.ticket)).map(String);
  } catch {
    /* нет снимка — пустая очередь */
  }
  const at = new Date(Date.now() - 25 * 60000).toISOString();
  const out = {};
  if (list[1]) out[list[1]] = { s: "claimed", by: "manager2", at };
  if (list[4]) out[list[4]] = { s: "deferred", by: "manager1", at };
  return out;
}

export default {
  "GET /queue-state": () => ({ ok: true, tickets: tickets(), google_last: null, now: new Date().toISOString() }),
  "POST /queue-state": () => ({ ok: true, tickets: tickets() }),
  "POST /google-stats": () => ({ ok: true }),
  "POST /result": () => ({ ok: true }),
};
