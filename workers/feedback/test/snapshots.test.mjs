import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleSnapshots, stripSecrets, snapshotAllowed, MAX_SNAPSHOT_BYTES } from "../src/snapshots.js";

class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => db.prepare(sql).run(...args),
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { prepare: (sql) => stmt(sql) };
}
const USERS = {
  users: [
    { login: "Caller", access: ["processes.reviews"] },
    { login: "Stats", access: ["processes.reviews_stats"] },
    { login: "Money", access: ["processes.debt"] },
    { login: "Nobody", access: ["quality"] },
  ],
};
function fakeInbox() {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith("/queue-state") && init.method === "POST") return new Response(JSON.stringify({ ok: false, error: "claimed" }), { status: 409 });
      return new Response(JSON.stringify({ ok: true, tickets: {} }), { status: 200 });
    },
  };
}
function makeEnv() {
  return {
    DB: fakeD1(),
    REVIEWS_INBOX: fakeInbox(),
    DEBT_INBOX: fakeInbox(),
    REVIEWS_INBOX_WRITE_KEY: "rk",
    DEBT_INBOX_WRITE_KEY: "dk",
  };
}
function call(env, { login, admin = false, method, path, body, inm }) {
  const request = { json: async () => body, headers: new Headers(inm ? { "If-None-Match": inm } : {}) };
  return handleSnapshots({
    request,
    env,
    path,
    method,
    requireUser: async () => {
      if (!login) throw new HttpError(401, "unauthorized");
      return { login };
    },
    requireAdmin: () => {
      if (!admin) throw new HttpError(401, "unauthorized");
    },
    loadUsers: async () => USERS,
    readJson: async (r) => {
      const b = await r.json();
      if (!b || typeof b !== "object") throw new HttpError(400, "invalid_json");
      return b;
    },
    HttpError,
  });
}

test("stripSecrets: ключи ящиков вырезаются, остальное как было", () => {
  const out = stripSecrets({ a: 1, write_key: "x", inbox: { url: "u", write_key: "w", read_key: "r" }, cards: [{ phone: "1" }] });
  assert.deepEqual(out, { a: 1, inbox: { url: "u" }, cards: [{ phone: "1" }] });
});

test("snapshotAllowed: по праву раздела", () => {
  assert.equal(snapshotAllowed("reviews", ["processes.reviews_stats"]), true);
  assert.equal(snapshotAllowed("vyrobotka", ["processes.upsell"]), true);
  assert.equal(snapshotAllowed("vyrobotka", ["processes.reviews"]), false);
  assert.equal(snapshotAllowed("other", ["processes.reviews"]), false);
  assert.equal(snapshotAllowed("finance", ["finance"]), true);
  assert.equal(snapshotAllowed("finance", ["processes.debt", "processes.reviews"]), false);
});

test("снимок: Jarvis кладёт, витрина берёт по праву, ETag и 304", async () => {
  const env = makeEnv();
  const snap = { exported_at: "2026-12-27T10:00:00", inbox: { url: "u", write_key: "secret" }, cards: [{ phone: "+380000000000" }] };
  await assert.rejects(call(env, { method: "PUT", path: "/admin/snapshot/reviews", body: snap }), (e) => e.status === 401);
  const put = await call(env, { admin: true, method: "PUT", path: "/admin/snapshot/reviews", body: snap });
  assert.equal(put.ok, true);
  assert.ok(put.size > 0);

  await assert.rejects(call(env, { method: "GET", path: "/snapshot/reviews" }), (e) => e.status === 401);
  await assert.rejects(call(env, { login: "nobody", method: "GET", path: "/snapshot/reviews" }), (e) => e.status === 403);
  await assert.rejects(call(env, { login: "money", method: "GET", path: "/snapshot/reviews" }), (e) => e.status === 403);
  await assert.rejects(call(env, { login: "money", method: "GET", path: "/snapshot/vyrobotka" }), (e) => e.code === "no_snapshot");
  await assert.rejects(call(env, { admin: true, method: "PUT", path: "/admin/snapshot/other", body: snap }), (e) => e.status === 404);

  const res = await call(env, { login: "stats", method: "GET", path: "/snapshot/reviews" });
  assert.equal(res.status, 200);
  const etag = res.headers.get("ETag");
  assert.equal(etag, put.etag);
  const got = JSON.parse(await res.text());
  assert.deepEqual(got, { exported_at: snap.exported_at, inbox: { url: "u" }, cards: snap.cards });

  const again = await call(env, { login: "Caller", method: "GET", path: "/snapshot/reviews", inm: etag });
  assert.equal(again.status, 304);

  // новый снимок заменяет старый, ETag меняется
  const put2 = await call(env, { admin: true, method: "PUT", path: "/admin/snapshot/reviews", body: { ...snap, cards: [] } });
  assert.notEqual(put2.etag, put.etag);
  const res2 = await call(env, { login: "caller", method: "GET", path: "/snapshot/reviews", inm: etag });
  assert.equal(res2.status, 200);
  assert.deepEqual(JSON.parse(await res2.text()).cards, []);
});

test("снимок: слишком большой — отказ", async () => {
  const env = makeEnv();
  const big = { blob: "x".repeat(MAX_SNAPSHOT_BYTES + 10) };
  await assert.rejects(call(env, { admin: true, method: "PUT", path: "/admin/snapshot/vyrobotka", body: big }), (e) => e.status === 413);
});

test("ящик отзывов: только с правом, кто — из входа, ключ из секрета, ответ ящика как есть", async () => {
  const env = makeEnv();
  await assert.rejects(call(env, { login: "stats", method: "POST", path: "/reviews-inbox/result", body: { ticket: "1234" } }), (e) => e.status === 403);
  await assert.rejects(call(env, { method: "GET", path: "/reviews-inbox/queue-state" }), (e) => e.status === 401);

  const r = await call(env, { login: "caller", method: "POST", path: "/reviews-inbox/result", body: { ticket: "1234", outcome: "happy", manager: "someone_else" } });
  assert.equal(r.status, 200);
  const c = env.REVIEWS_INBOX.calls.at(-1);
  assert.equal(c.url, "https://inbox/result");
  assert.equal(c.auth, "Bearer rk");
  assert.equal(c.body.manager, "Caller");
  assert.equal(c.body.outcome, "happy");

  await call(env, { login: "caller", method: "POST", path: "/reviews-inbox/google-stats", body: { day: "2026-12-27", branches: [] } });
  assert.equal(env.REVIEWS_INBOX.calls.at(-1).body.manager, "Caller");

  const g = await call(env, { login: "caller", method: "GET", path: "/reviews-inbox/queue-state" });
  assert.equal(g.status, 200);
  assert.equal(env.REVIEWS_INBOX.calls.at(-1).body, null);

  const busy = await call(env, { login: "caller", method: "POST", path: "/reviews-inbox/queue-state", body: { ticket: "1234", action: "claim", by: "x" } });
  assert.equal(busy.status, 409);
  assert.equal(JSON.parse(await busy.text()).error, "claimed");
  assert.equal(env.REVIEWS_INBOX.calls.at(-1).body.by, "Caller");

  // чужие пути ящика не пересылаются (чтение /inbox — только у Jarvis)
  assert.equal(await call(env, { login: "caller", method: "GET", path: "/reviews-inbox/inbox" }), undefined);
});

test("ящик дебиторки: только с правом, decision_by из входа; без секрета — 503", async () => {
  const env = makeEnv();
  await assert.rejects(call(env, { login: "caller", method: "POST", path: "/debt-inbox/decision", body: { ticket: "1234" } }), (e) => e.status === 403);
  const r = await call(env, { login: "money", method: "POST", path: "/debt-inbox/decision", body: { ticket: "1234", decision_code: "mgmt_ok", decision_by: "x" } });
  assert.equal(r.status, 200);
  const c = env.DEBT_INBOX.calls.at(-1);
  assert.equal(c.url, "https://inbox/decision");
  assert.equal(c.auth, "Bearer dk");
  assert.deepEqual(c.body, { ticket: "1234", decision_code: "mgmt_ok", decision_by: "Money" });

  delete env.DEBT_INBOX_WRITE_KEY;
  await assert.rejects(call(env, { login: "money", method: "POST", path: "/debt-inbox/decision", body: { ticket: "1" } }), (e) => e.status === 503);
});
