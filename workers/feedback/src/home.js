/**
 * Главная витрины: своя раскладка пользователя (только доступ home.custom).
 *   GET /home/layout — {layout | null, updated_at}; null — раскладка по умолчанию (разделы по группам)
 *   PUT /home/layout — {layout} сохранить; {layout: null} — вернуть раскладку по умолчанию
 * Раскладка: {v: 1, blocks: [{t: "название", items: [{id: "tile:quality" | "chart.debt", s: 1 | 2 | 4}]}], known: [id]}
 * known — какие карточки были при сохранении: новые разделы витрина добавит сама.
 */
import { logActivity } from "./activity.js";

export const HOME_ACCESS = "home.custom";

const ID_RE = /^[a-z0-9_.:-]{1,64}$/;
const SIZES = new Set([1, 2, 4]);
const MAX_BLOCKS = 20;
const MAX_ITEMS = 80;
const MAX_KNOWN = 200;

export function homeAllowed(access) {
  return Array.isArray(access) && access.includes(HOME_ACCESS);
}

/** Проверить и почистить раскладку: лишнее отбрасывается, повторы убираются; совсем негодная — 400. */
export function normalizeLayout(raw, HttpError) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.blocks)) throw new HttpError(400, "bad_layout", "Раскладка не распознана");
  if (raw.blocks.length > MAX_BLOCKS) throw new HttpError(400, "bad_layout", `Не больше ${MAX_BLOCKS} блоков`);
  const seen = new Set();
  const blocks = raw.blocks.map((b) => {
    const t = String(b?.t ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "Блок";
    const items = [];
    for (const it of Array.isArray(b?.items) ? b.items : []) {
      const id = String(it?.id ?? "");
      if (!ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, s: SIZES.has(Number(it?.s)) ? Number(it.s) : 1 });
    }
    return { t, items };
  });
  if (seen.size > MAX_ITEMS) throw new HttpError(400, "bad_layout", `Не больше ${MAX_ITEMS} карточек и графиков`);
  const known = [...new Set((Array.isArray(raw.known) ? raw.known : []).map(String).filter((x) => ID_RE.test(x)))].slice(0, MAX_KNOWN);
  return { v: 1, blocks, known };
}

export async function handleHome({ request, env, path, method, requireUser, loadUsers, readJson, HttpError }) {
  if (path !== "/home/layout") return undefined;
  const tokenUser = await requireUser(request, env);
  const users = await loadUsers(env);
  const record = (users?.users || []).find((u) => String(u.login || "").toLowerCase() === String(tokenUser.login || "").toLowerCase());
  if (!homeAllowed(record?.access)) throw new HttpError(403, "forbidden", "Нет права настраивать главную");
  const login = String(record.login).toLowerCase();

  if (method === "GET") {
    const row = await env.DB.prepare("SELECT layout_json, updated_at FROM home_layouts WHERE login = ?").bind(login).first();
    let layout = null;
    try {
      layout = row ? JSON.parse(row.layout_json) : null;
    } catch {
      layout = null; // испорченная запись — как по умолчанию
    }
    return { ok: true, layout, updated_at: row?.updated_at || null };
  }
  if (method === "PUT") {
    const body = await readJson(request);
    const at = new Date().toISOString();
    if (body.layout === null) {
      await env.DB.prepare("DELETE FROM home_layouts WHERE login = ?").bind(login).run();
      await logActivity(env, { login, kind: "change", area: "Главная", action: "вернул главную как у всех" });
      return { ok: true, layout: null, updated_at: at };
    }
    const layout = normalizeLayout(body.layout, HttpError);
    const json = JSON.stringify(layout);
    if (json.length > 32_000) throw new HttpError(400, "bad_layout", "Раскладка слишком большая");
    await env.DB.prepare(
      "INSERT INTO home_layouts (login, layout_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(login) DO UPDATE SET layout_json = excluded.layout_json, updated_at = excluded.updated_at",
    )
      .bind(login, json, at)
      .run();
    await logActivity(env, { login, kind: "change", area: "Главная", action: "сохранил свою главную" });
    return { ok: true, layout, updated_at: at };
  }
  throw new HttpError(405, "method_not_allowed");
}
