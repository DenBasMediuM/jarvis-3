/**
 * Маршруты раздела «Техотдел» (технический консультант, D1). Подключаются из index.js.
 *
 * Пользователь витрины (токен входа; processes.tech — консультант, processes.tech_lead — админы):
 *   GET   /tech/state                 — записи, ступени оплаты, оплата по месяцам, снимок Jarvis, «беру», кандидаты
 *   POST  /tech/entries               — новая запись журнала
 *   PATCH /tech/entries/:id           — правка (своя запись или админ)
 *   POST  /tech/entries/:id/delete    — удалить (своя запись или админ)
 *   POST  /tech/claims                — «беру» / снять отметку с зависшего ремонта
 *   PUT   /tech/tiers                 — новая версия ступеней с месяца (только админ)
 *   GET   /tech/questions?ticket=     — вопросы консультанту (Платная диагностика и Техотдел)
 *   POST  /tech/questions             — задать вопрос по квитанции (менеджер диагностики или Техотдел)
 *   POST  /tech/questions/:id/answer  — ответ консультанта → запись «Консультация» в журнале
 * Jarvis (ADMIN_KEY):
 *   PUT   /admin/tech/snapshot        — выработка, скорость, подсказки, справочник квитанций
 */
import {
  DEFAULT_TIERS,
  TechInputError,
  normalizeEntry,
  normalizeMonth,
  normalizeTiers,
  payFor,
  techRights,
  tiersFor,
  validateEntry,
} from "./tech_lib.js";
import { diagRights } from "./diag_lib.js";

const ENTRY_DAYS = 400;
const LOG_DAYS = 120;
const nowIso = () => new Date().toISOString();
const ENTRY_COLS = [
  "kind",
  "ticket",
  "device",
  "amount",
  "topic",
  "rating",
  "candidate_id",
  "candidate_name",
  "title",
  "idea_status",
  "comment",
  "entry_date",
];

function wrapInput(HttpError, fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof TechInputError) throw new HttpError(400, err.code, err.message);
    throw err;
  }
}

async function logAction(env, { login, action, entry_id = null, text = null }) {
  await env.DB.prepare("INSERT INTO tech_log (at, login, action, entry_id, text) VALUES (?, ?, ?, ?, ?)")
    .bind(nowIso(), login || null, action, entry_id, text ? String(text).slice(0, 1000) : null)
    .run();
}

async function tierVersions(env) {
  const r = await env.DB.prepare("SELECT id, effective_from, tiers, note, created_by, created_at FROM tech_tiers ORDER BY effective_from, id").all();
  const list = (r.results || []).map((x) => {
    let tiers = DEFAULT_TIERS;
    try {
      tiers = JSON.parse(x.tiers);
    } catch {
      tiers = DEFAULT_TIERS;
    }
    return { ...x, tiers };
  });
  return list.length ? list : [{ id: 0, effective_from: "2000-01", tiers: DEFAULT_TIERS, note: "по умолчанию", created_by: null, created_at: null }];
}

async function readState(env, { login, lead }) {
  const since = new Date(Date.now() - ENTRY_DAYS * 86400_000).toISOString().slice(0, 10);
  const logSince = new Date(Date.now() - LOG_DAYS * 86400_000).toISOString();
  const [entries, log, snap, claims, cands, rated, questions] = await Promise.all([
    // консультант видит только свои записи, админ — все
    lead
      ? env.DB.prepare("SELECT * FROM tech_entries WHERE deleted_at IS NULL AND entry_date >= ? ORDER BY entry_date DESC, id DESC LIMIT 3000").bind(since).all()
      : env.DB.prepare(
          "SELECT * FROM tech_entries WHERE deleted_at IS NULL AND entry_date >= ? AND lower(created_by) = lower(?) ORDER BY entry_date DESC, id DESC LIMIT 3000",
        )
          .bind(since, login)
          .all(),
    lead
      ? env.DB.prepare("SELECT * FROM tech_log WHERE at >= ? ORDER BY id DESC LIMIT 500").bind(logSince).all()
      : env.DB.prepare("SELECT * FROM tech_log WHERE at >= ? AND lower(login) = lower(?) ORDER BY id DESC LIMIT 300").bind(logSince, login).all(),
    env.DB.prepare("SELECT value, updated_at FROM tech_snapshot WHERE key = 'crm'").first(),
    env.DB.prepare("SELECT ticket, login, at FROM tech_claims").all(),
    env.DB.prepare(
      "SELECT id, kind, name, area, devices, stage, stage_at FROM outsource_candidates WHERE stage IN ('found','contacted','trial') ORDER BY stage_at DESC LIMIT 50",
    )
      .all()
      .catch(() => ({ results: [] })),
    env.DB.prepare("SELECT DISTINCT candidate_id FROM tech_entries WHERE kind = 'candidate' AND deleted_at IS NULL AND candidate_id IS NOT NULL").all(),
    env.DB.prepare("SELECT * FROM tech_questions WHERE answered_at IS NULL OR answered_at >= ? ORDER BY id DESC LIMIT 200")
      .bind(logSince)
      .all()
      .catch(() => ({ results: [] })),
  ]);
  let crm = null;
  if (snap?.value) {
    try {
      crm = { ...JSON.parse(snap.value), received_at: snap.updated_at };
    } catch {
      crm = null;
    }
  }
  const versions = await tierVersions(env);
  const months = Object.entries(crm?.output?.months || {})
    .map(([month, m]) => {
      const tiers = tiersFor(month, versions);
      const complete = m.complete !== false;
      const base = { month, total: Number(m.total) || 0, tiers, complete, in_progress: !!m.in_progress, reasons: m.reasons || [] };
      // неполный прошлый месяц: ступень и оплату не считаем
      if (!complete && !m.in_progress) return { ...base, pct: null, pay: null, tier: null };
      return { ...base, ...payFor(m.total, tiers) };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
  const ratedIds = new Set((rated.results || []).map((r) => Number(r.candidate_id)));
  const today = new Date().toISOString().slice(0, 7);
  return {
    entries: entries.results || [],
    log: log.results || [],
    crm,
    claims: claims.results || [],
    tiers_versions: versions,
    tiers_current: tiersFor(today, versions),
    pay_months: months,
    candidates: (cands.results || []).map((c) => ({ ...c, rated: ratedIds.has(Number(c.id)) })),
    questions: questions.results || [],
    now: nowIso(),
  };
}

export async function handleTech(ctx) {
  const { request, env, path, method, requireUser, requireAdmin, loadUsers, readJson, HttpError } = ctx;

  if (path === "/admin/tech/snapshot" && method === "PUT") {
    requireAdmin(request, env);
    const body = await readJson(request);
    const value = JSON.stringify(body).slice(0, 1_800_000);
    await env.DB.prepare(
      "INSERT INTO tech_snapshot (key, value, updated_at) VALUES ('crm', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(value, nowIso())
      .run();
    return { ok: true, bytes: value.length };
  }
  if (!path.startsWith("/tech/")) return undefined;

  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find((u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase());
  const rights = techRights(record?.access);

  // ---- вопросы консультанту: задают менеджеры диагностики и Техотдел, отвечает Техотдел ----
  if (path === "/tech/questions" || path.startsWith("/tech/questions/")) {
    const canAsk = rights.view || diagRights(record?.access).view;
    if (!canAsk) throw new HttpError(403, "forbidden", "Нет доступа к вопросам консультанту");
    const who = String(record?.login || tokenUser.login);
    const list = async (ticket) => {
      const r = ticket
        ? await env.DB.prepare("SELECT * FROM tech_questions WHERE ticket = ? ORDER BY id DESC LIMIT 50").bind(ticket).all()
        : await env.DB.prepare("SELECT * FROM tech_questions ORDER BY id DESC LIMIT 100").all();
      return { ok: true, questions: r.results || [] };
    };
    if (method === "GET" && path === "/tech/questions") {
      const ticket = new URL(request.url).searchParams.get("ticket");
      return list(ticket ? ticket.replace(/\D/g, "") : null);
    }
    if (method === "POST" && path === "/tech/questions") {
      const body = await readJson(request);
      const ticket = String(body.ticket ?? "").replace(/\D/g, "").slice(0, 12);
      const question = String(body.question ?? "").trim().slice(0, 1000);
      if (!/^\d{4,}$/.test(ticket)) throw new HttpError(400, "bad_ticket", "Укажите № квитанции");
      if (question.length < 3) throw new HttpError(400, "question_required", "Напишите вопрос");
      const device = String(body.device ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || null;
      await env.DB.prepare("INSERT INTO tech_questions (ticket, device, question, asked_by, asked_at) VALUES (?, ?, ?, ?, ?)")
        .bind(ticket, device, question, who, nowIso())
        .run();
      await logAction(env, { login: who, action: "question", text: `№${ticket}: ${question.slice(0, 200)}` });
      return list(ticket);
    }
    let qm;
    if (method === "POST" && (qm = path.match(/^\/tech\/questions\/(\d+)\/answer$/))) {
      if (!rights.work) throw new HttpError(403, "forbidden", "Отвечает технический консультант");
      const id = Number(qm[1]);
      const q = await env.DB.prepare("SELECT * FROM tech_questions WHERE id = ?").bind(id).first();
      if (!q) throw new HttpError(404, "not_found", "Вопрос не найден");
      if (q.answered_at) throw new HttpError(409, "answered", "На вопрос уже ответили");
      const body = await readJson(request);
      const answer = String(body.answer ?? "").trim().slice(0, 1000);
      if (answer.length < 2) throw new HttpError(400, "answer_required", "Напишите ответ");
      const e = wrapInput(HttpError, () =>
        validateEntry(
          normalizeEntry({
            kind: "consult",
            ticket: q.ticket,
            device: q.device,
            topic: body.topic || null,
            comment: `Вопрос (${q.asked_by}): ${q.question}\nОтвет: ${answer}`,
          }),
        ),
      );
      e.entry_date = new Date().toISOString().slice(0, 10);
      const at = nowIso();
      const res = await env.DB.prepare(
        `INSERT INTO tech_entries (${ENTRY_COLS.join(", ")}, created_by, created_at, updated_at)
         VALUES (${ENTRY_COLS.map(() => "?").join(", ")}, ?, ?, ?)`,
      )
        .bind(...ENTRY_COLS.map((k) => e[k] ?? null), who, at, at)
        .run();
      const entryId = res.meta?.last_row_id;
      await env.DB.prepare("UPDATE tech_questions SET answer = ?, topic = ?, answered_by = ?, answered_at = ?, entry_id = ? WHERE id = ?")
        .bind(answer, e.topic || null, who, at, entryId, id)
        .run();
      await logAction(env, { login: who, action: "answer", entry_id: entryId, text: `№${q.ticket}` });
      return { ok: true, rights, login: who, ...(await readState(env, { login: who, lead: rights.lead })) };
    }
    throw new HttpError(404, "not_found");
  }
  if (!rights.view) throw new HttpError(403, "forbidden", "Нет доступа к разделу «Техотдел»");
  const login = String(record?.login || tokenUser.login);
  const ok = async (extra = {}) => ({ ok: true, rights, login, ...extra, ...(await readState(env, { login, lead: rights.lead })) });
  const canEdit = (row) => rights.lead || String(row.created_by || "").toLowerCase() === login.toLowerCase();
  let m;

  if (method === "GET" && path === "/tech/state") return ok();

  if (method === "POST" && path === "/tech/entries") {
    const body = await readJson(request);
    const e = wrapInput(HttpError, () => validateEntry(normalizeEntry(body)));
    if (!e.entry_date) e.entry_date = new Date().toISOString().slice(0, 10);
    const at = nowIso();
    const res = await env.DB.prepare(
      `INSERT INTO tech_entries (${ENTRY_COLS.join(", ")}, created_by, created_at, updated_at)
       VALUES (${ENTRY_COLS.map(() => "?").join(", ")}, ?, ?, ?)`,
    )
      .bind(...ENTRY_COLS.map((k) => e[k] ?? null), login, at, at)
      .run();
    const id = res.meta?.last_row_id;
    if (e.kind === "hung" && e.ticket) await env.DB.prepare("DELETE FROM tech_claims WHERE ticket = ?").bind(e.ticket).run();
    await logAction(env, { login, action: `entry_${e.kind}`, entry_id: id, text: [e.ticket ? `№${e.ticket}` : null, e.title, e.amount ? `${e.amount} грн` : null].filter(Boolean).join(" · ") });
    return ok({ id });
  }

  if (method === "PATCH" && (m = path.match(/^\/tech\/entries\/(\d+)$/))) {
    const id = Number(m[1]);
    const before = await env.DB.prepare("SELECT * FROM tech_entries WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!before) throw new HttpError(404, "not_found", "Запись не найдена");
    if (!canEdit(before)) throw new HttpError(403, "forbidden", "Править можно только свои записи");
    const body = await readJson(request);
    const patch = wrapInput(HttpError, () => normalizeEntry(body, { partial: true }));
    delete patch.kind; // тип не меняем — новая запись
    wrapInput(HttpError, () => validateEntry({ ...before, ...patch }));
    const keys = Object.keys(patch).filter((k) => (before[k] ?? null) !== (patch[k] ?? null));
    if (!keys.length) return ok();
    await env.DB.prepare(`UPDATE tech_entries SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .bind(...keys.map((k) => patch[k]), nowIso(), id)
      .run();
    await logAction(env, { login, action: "entry_updated", entry_id: id, text: `изменены ${keys.join(", ")}` });
    return ok();
  }

  if (method === "POST" && (m = path.match(/^\/tech\/entries\/(\d+)\/delete$/))) {
    const id = Number(m[1]);
    const before = await env.DB.prepare("SELECT * FROM tech_entries WHERE id = ? AND deleted_at IS NULL").bind(id).first();
    if (!before) throw new HttpError(404, "not_found", "Запись не найдена");
    if (!canEdit(before)) throw new HttpError(403, "forbidden", "Удалять можно только свои записи");
    await env.DB.prepare("UPDATE tech_entries SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(nowIso(), nowIso(), id).run();
    await logAction(env, { login, action: "entry_deleted", entry_id: id, text: `${before.kind}${before.ticket ? ` №${before.ticket}` : ""}` });
    return ok();
  }

  if (method === "POST" && path === "/tech/claims") {
    const body = await readJson(request);
    const ticket = String(body.ticket ?? "").replace(/\D/g, "");
    if (!/^\d{4,}$/.test(ticket)) throw new HttpError(400, "bad_ticket", "Нужен № квитанции");
    if (body.on) {
      await env.DB.prepare("INSERT INTO tech_claims (ticket, login, at) VALUES (?, ?, ?) ON CONFLICT(ticket) DO UPDATE SET login = excluded.login, at = excluded.at")
        .bind(ticket, login, nowIso())
        .run();
      await logAction(env, { login, action: "claim", text: `№${ticket} — беру` });
    } else {
      await env.DB.prepare("DELETE FROM tech_claims WHERE ticket = ?").bind(ticket).run();
      await logAction(env, { login, action: "unclaim", text: `№${ticket} — снято` });
    }
    return ok();
  }

  if (method === "PUT" && path === "/tech/tiers") {
    if (!rights.lead) throw new HttpError(403, "forbidden", "Ступени оплаты меняют только админы");
    const body = await readJson(request);
    const month = wrapInput(HttpError, () => normalizeMonth(body.effective_from));
    const tiers = wrapInput(HttpError, () => normalizeTiers(body.tiers));
    await env.DB.prepare("INSERT INTO tech_tiers (effective_from, tiers, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(month, JSON.stringify(tiers), String(body.note ?? "").slice(0, 300) || null, login, nowIso())
      .run();
    await logAction(env, { login, action: "tiers_saved", text: `с ${month}: ${tiers.map((t) => `${t.pct}% от ${t.from}`).join(", ")}` });
    return ok();
  }

  throw new HttpError(404, "not_found");
}
