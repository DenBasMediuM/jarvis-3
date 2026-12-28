// Скриншоты для справки витрины на демо-данных.
//   cd scripts/help-shots && npm install && node shoot.mjs            — все снимки
//   node shoot.mjs debt quality                                        — только перечисленные
// Снимки данных (docs/*/data.json, «Отзывы» и «Дебиторка» — через облачный /snapshot/…) обезличиваются на лету
// (anonymize.mjs), облако отвечает выдуманными
// данными из mocks/*.mjs. Результат — docs/shared/help/img/<name>.webp. Нужен установленный Google Chrome
// (или путь в CHROME_PATH).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { makeAnonymizer } from "./anonymize.mjs";
import { SHOTS } from "./shots.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.resolve(HERE, "../../docs");
const OUT = path.join(DOCS, "shared/help/img");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const only = process.argv.slice(2);

// ---- обезличенные снимки ----
function findDataFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "masters-kpi" ? [] : findDataFiles(p);
    return e.name === "data.json" ? [p] : [];
  });
}
const anon = makeAnonymizer();
const raw = Object.fromEntries(findDataFiles(DOCS).map((f) => [f, JSON.parse(fs.readFileSync(f, "utf8"))]));
const bundle = anon.run(raw); // один словарь имён на все снимки
const data = Object.fromEntries(Object.entries(bundle).map(([f, j]) => [path.resolve(f), JSON.stringify(j)]));

// ---- облачные демо-ответы ----
const mocks = {};
for (const f of fs.readdirSync(path.join(HERE, "mocks")).filter((x) => x.endsWith(".mjs"))) {
  Object.assign(mocks, (await import(pathToFileURL(path.join(HERE, "mocks", f)).href)).default);
}

// ---- локальный сервер витрины ----
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = path.join(DOCS, p);
  if (!file.startsWith(DOCS)) return res.writeHead(403).end();
  if (data[file]) return res.writeHead(200, { "content-type": TYPES[".json"] }).end(data[file]);
  fs.readFile(file, (err, buf) => {
    if (err) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(buf);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const ACCESS = ["quality", "processes", "finance", "processes.upsell", "processes.debt", "processes.branch_kpi", "processes.reviews_lead", "processes.reviews", "processes.reviews_stats", "processes.outsource_lead", "processes.clients_lead", "processes.diag_lead", "processes.tech_lead", "processes.schedule_lead", "processes.logistics", "processes.monitor", "processes.monitor_jarvis", "processes.tasks", "processes.buffer_quality", "processes.diag", "processes.tech", "processes.clients", "processes.outsource", "processes.schedule", "home.custom"];

// ---- метки ①②③ ----
async function placeMarks(page, marks) {
  await page.evaluate((list) => {
    for (const [sel, n, pos] of list) {
      const el = [...document.querySelectorAll(sel)].find((e) => e.offsetParent || e.getClientRects().length);
      if (!el) throw new Error(`метка ${n}: не найден ${sel}`);
      const r = el.getBoundingClientRect();
      const b = document.createElement("div");
      b.textContent = n;
      const left = pos === "right" ? r.right - 14 : r.left - 10;
      const top = pos === "bottom" ? r.bottom - 14 : r.top - 10;
      Object.assign(b.style, {
        position: "absolute", left: `${Math.max(2, left + scrollX)}px`, top: `${Math.max(2, top + scrollY)}px`, zIndex: 99999,
        width: "26px", height: "26px", borderRadius: "50%", background: "#d9480f", color: "#fff", font: "700 14px/26px Inter, sans-serif",
        textAlign: "center", boxShadow: "0 0 0 3px #fff, 0 2px 8px rgba(0,0,0,.35)",
      });
      document.body.appendChild(b);
    }
  }, marks);
}

async function toWebp(page, png) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL("image/webp", 0.86).split(",")[1];
  }, png.toString("base64"));
}

const browser = await chromium.launch({ executablePath: CHROME });
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
for (const s of SHOTS.filter((x) => !only.length || only.includes(x.name))) {
  const ctx = await browser.newContext({ viewport: s.viewport || { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "ru-RU", timezoneId: "Europe/Kyiv" });
  await ctx.addInitScript(([access, login]) => {
    sessionStorage.setItem("jarvis.vitrine.session", JSON.stringify({ login, access, at: Date.now(), fb_token: "demo" }));
    try { localStorage.setItem("jarvis.help.seen", "1"); } catch {}
  }, [s.access || ACCESS, s.login || "admin"]);
  await ctx.route(/\.workers\.dev\//, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    // снимки «Отзывы» / «Дебиторка» витрина берёт из облака — отдаём тот же обезличенный docs/<name>/data.json
    const snap = u.pathname.match(/^\/snapshot\/([a-z_]+)$/);
    if (snap) {
      const mock = mocks[`GET ${u.pathname}`]; // снимок без data.json («Финансы») — демо из mocks/
      const body = data[path.join(DOCS, snap[1], "data.json")] || (mock ? JSON.stringify(await mock({ url: u })) : null);
      return route.fulfill({ status: body ? 200 : 404, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: body || '{"ok":false,"error":"no_snapshot"}' });
    }
    const key = `${req.method()} ${u.pathname}`;
    const h = mocks[key] || mocks[`${req.method()} ${u.pathname.replace(/\/\d+(?=\/|$)/g, "/:id")}`];
    const body = h ? await h({ url: u, body: req.postData() }) : { ok: true };
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(BASE + (typeof s.url === "function" ? s.url() : s.url));
    await page.waitForTimeout(s.wait ?? 1800);
    if (s.before) await s.before(page);
    await page.addStyleTag({ content: ".jv-dock, .fb-fab, .hp-fab, #tc-fab, .ro-note { visibility: hidden !important; } *, *::before, *::after { caret-color: transparent !important; }" });
    if (s.marks?.length) await placeMarks(page, s.marks);
    let clip;
    if (s.clip) {
      const el = await page.$(s.clip);
      if (!el) throw new Error(`нет области ${s.clip}`);
      const bb = await el.boundingBox();
      const pad = s.pad ?? 12;
      clip = { x: Math.max(0, bb.x - pad), y: Math.max(0, bb.y - pad), width: bb.width + pad * 2, height: Math.min(bb.height + pad * 2, s.maxHeight || 900) };
    }
    const png = await page.screenshot({ clip, fullPage: !!clip || !!s.full });
    fs.writeFileSync(path.join(OUT, `${s.name}.webp`), Buffer.from(await toWebp(page, png), "base64"));
    console.log(`✓ ${s.name}${errors.length ? `  (ошибки страницы: ${errors.join("; ")})` : ""}`);
  } catch (e) {
    failed += 1;
    console.log(`✗ ${s.name}: ${e.message}`);
  }
  await ctx.close();
}
await browser.close();
server.close();
console.log(`имён заменено: ${anon.names.size}, логинов: ${anon.logins.size}`);
process.exit(failed ? 1 : 0);
