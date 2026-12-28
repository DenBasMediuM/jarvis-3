// Демо-снимок «Финансов» (Карта роста) для скриншотов справки: выдуманные суммы, план и мастера.
// finance-demo.json собран функцией build_snapshot из modules/growth/service.py на вымышленных кассах и заказах.
import fs from "node:fs";
const DEMO = JSON.parse(fs.readFileSync(new URL("./finance-demo.json", import.meta.url), "utf8"));
export default {
  "GET /snapshot/finance": () => DEMO,
};
