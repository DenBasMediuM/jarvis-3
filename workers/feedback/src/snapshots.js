/**
 * Снимки разделов с личными данными (клиенты, деньги) и запись в «почтовые ящики» — только по входу на витрину.
 *   PUT  /admin/snapshot/:name        — Jarvis (ADMIN_KEY): снимок целиком (JSON); ключи записи вырезаются
 *   GET  /snapshot/:name              — витрина: снимок по праву раздела (ETag, 304 если не менялся)
 *   POST /reviews-inbox/result        — результат звонка → jarvis-reviews-inbox (manager = логин входа)
 *   POST /reviews-inbox/google-stats  — рейтинг Google → jarvis-reviews-inbox (manager = логин входа)
 *   GET  /reviews-inbox/queue-state   — общая очередь прозвона
 *   POST /reviews-inbox/queue-state   — взять / отложить / отпустить квитанцию (by = логин входа)
 *   POST /debt-inbox/decision         — решение по дебиторке → jarvis-debt-inbox (decision_by = логин входа)
 * Ящики получают запрос через привязки REVIEWS_INBOX / DEBT_INBOX с ключом записи из секретов
 * REVIEWS_INBOX_WRITE_KEY / DEBT_INBOX_WRITE_KEY — в браузер ключи больше не попадают.
 */

/** Какой снимок кому: любое из прав. */
export const SNAPSHOT_ACCESS = {
  reviews: ["processes.reviews", "processes.reviews_stats"],
  vyrobotka: ["processes.debt", "processes.upsell"],
  finance: ["finance"], // «Карта роста»: прибыль, выплаты собственникам, план
};
export const REVIEWS_WRITE_ACCESS = "processes.reviews";
export const DEBT_WRITE_ACCESS = "processes.debt";
export const MAX_SNAPSHOT_BYTES = 1_900_000; // строка D1 — до 2 МБ

const SECRET_FIELDS = ["write_key", "read_key"];
const REVIEWS_ROUTES = new Set(["POST /result", "POST /google-stats", "GET /queue-state", "POST /queue-state"]);

export function snapshotAllowed(name, access) {
  const need = SNAPSHOT_ACCESS[name];
  return !!need && Array.isArray(access) && need.some((a) => access.includes(a));
}

/** Убрать ключи ящиков из снимка (верхний уровень и вложенные объекты первого уровня: inbox, debt_inbox). */
export function stripSecrets(data) {
  const out = { ...data };
  for (const f of SECRET_FIELDS) delete out[f];
  for (const [k, v] of Object.entries(out)) {
    if (v && typeof v === "object" && !Array.isArray(v) && SECRET_FIELDS.some((f) => f in v)) {
      const copy = { ...v };
      for (const f of SECRET_FIELDS) delete copy[f];
      out[k] = copy;
    }
  }
  return out;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const jsonResponse = (status, body, extra = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });

async function userRecord(request, env, requireUser, loadUsers) {
  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const login = String(tokenUser.login || "").toLowerCase();
  return (users?.users || []).find((u) => String(u.login || "").toLowerCase() === login) || null;
}

/** Переслать запрос в ящик; ответ ящика (код и тело) отдаётся витрине как есть. */
async function forward(binding, key, method, sub, body) {
  const res = await binding.fetch(`https://inbox${sub}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return jsonResponse(res.status, await res.text());
}

export async function handleSnapshots({ request, env, path, method, requireUser, requireAdmin, loadUsers, readJson, HttpError }) {
  let m;

  // ---------- Jarvis кладёт снимок ----------
  if ((m = path.match(/^\/admin\/snapshot\/([a-z_]+)$/))) {
    if (method !== "PUT") return undefined;
    requireAdmin(request, env);
    const name = m[1];
    if (!SNAPSHOT_ACCESS[name]) throw new HttpError(404, "unknown_snapshot", "Нет такого снимка");
    const data = await readJson(request);
    if (Array.isArray(data)) throw new HttpError(400, "invalid_json");
    const text = JSON.stringify(stripSecrets(data));
    const size = new TextEncoder().encode(text).length;
    if (size > MAX_SNAPSHOT_BYTES) throw new HttpError(413, "too_large", `Снимок ${size} байт — больше ${MAX_SNAPSHOT_BYTES}`);
    const etag = `"${(await sha256Hex(text)).slice(0, 32)}"`;
    const at = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO snapshots (name, json, etag, size, exported_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET json = excluded.json, etag = excluded.etag, size = excluded.size,
         exported_at = excluded.exported_at, updated_at = excluded.updated_at`,
    )
      .bind(name, text, etag, size, data.exported_at ? String(data.exported_at).slice(0, 40) : null, at)
      .run();
    return { ok: true, name, size, etag, updated_at: at };
  }

  // ---------- витрина берёт снимок ----------
  if ((m = path.match(/^\/snapshot\/([a-z_]+)$/))) {
    if (method !== "GET") return undefined;
    const name = m[1];
    if (!SNAPSHOT_ACCESS[name]) throw new HttpError(404, "unknown_snapshot", "Нет такого снимка");
    const record = await userRecord(request, env, requireUser, loadUsers);
    if (!snapshotAllowed(name, record?.access)) throw new HttpError(403, "forbidden", "Нет права на этот раздел");
    const row = await env.DB.prepare("SELECT json, etag FROM snapshots WHERE name = ?").bind(name).first();
    if (!row) throw new HttpError(404, "no_snapshot", "Снимок ещё не выгружен из Jarvis");
    const cache = { ETag: row.etag, "Cache-Control": "private, no-cache" };
    const inm = request.headers?.get?.("If-None-Match") || "";
    if (inm && inm.split(",").map((s) => s.trim()).includes(row.etag)) return new Response(null, { status: 304, headers: cache });
    return jsonResponse(200, row.json, cache);
  }

  // ---------- запись в ящик «Сбора отзывов» ----------
  if (path.startsWith("/reviews-inbox/")) {
    const sub = path.slice("/reviews-inbox".length);
    if (!REVIEWS_ROUTES.has(`${method} ${sub}`)) return undefined;
    const record = await userRecord(request, env, requireUser, loadUsers);
    if (!record?.access?.includes?.(REVIEWS_WRITE_ACCESS)) throw new HttpError(403, "forbidden", "Нет права на «Сбор отзывов»");
    if (!env.REVIEWS_INBOX || !env.REVIEWS_INBOX_WRITE_KEY) throw new HttpError(503, "not_configured", "Ящик отзывов не подключён");
    let body;
    if (method === "POST") {
      body = await readJson(request);
      // кто сделал — из входа, а не из браузера
      if (sub === "/queue-state") body.by = record.login;
      else body.manager = record.login;
    }
    return forward(env.REVIEWS_INBOX, env.REVIEWS_INBOX_WRITE_KEY, method, sub, body);
  }

  // ---------- запись в ящик дебиторки ----------
  if (path === "/debt-inbox/decision") {
    if (method !== "POST") return undefined;
    const record = await userRecord(request, env, requireUser, loadUsers);
    if (!record?.access?.includes?.(DEBT_WRITE_ACCESS)) throw new HttpError(403, "forbidden", "Нет права на «Дебиторку»");
    if (!env.DEBT_INBOX || !env.DEBT_INBOX_WRITE_KEY) throw new HttpError(503, "not_configured", "Ящик дебиторки не подключён");
    const body = await readJson(request);
    body.decision_by = record.login;
    return forward(env.DEBT_INBOX, env.DEBT_INBOX_WRITE_KEY, "POST", "/decision", body);
  }

  return undefined;
}
