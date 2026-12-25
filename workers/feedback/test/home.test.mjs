import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleHome, normalizeLayout } from "../src/home.js";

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
const USERS = { users: [{ login: "Boss", access: ["home.custom", "quality"] }, { login: "manager", access: ["quality"] }] };
function call(env, login, method, body) {
  const request = { json: async () => body };
  return handleHome({
    request,
    env,
    path: "/home/layout",
    method,
    requireUser: async () => ({ login }),
    loadUsers: async () => USERS,
    readJson: async (r) => r.json(),
    HttpError,
  });
}

test("normalizeLayout: повторы, размеры, мусор", () => {
  const l = normalizeLayout(
    {
      blocks: [
        { t: "  Утро   руководителя ", items: [{ id: "tile:quality", s: 4 }, { id: "tile:quality", s: 1 }, { id: "chart.debt", s: 3 }, { id: "<script>" }] },
        { t: "", items: "x" },
      ],
      known: ["tile:quality", "tile:quality", "BAD ID"],
    },
    HttpError,
  );
  assert.deepEqual(l, {
    v: 1,
    blocks: [
      { t: "Утро руководителя", items: [{ id: "tile:quality", s: 4 }, { id: "chart.debt", s: 1 }] },
      { t: "Блок", items: [] },
    ],
    known: ["tile:quality"],
  });
  assert.throws(() => normalizeLayout({ blocks: "x" }, HttpError), /не распознана/);
  assert.throws(() => normalizeLayout({ blocks: Array(21).fill({ t: "a", items: [] }) }, HttpError), /20 блоков/);
});

test("раскладка: только с правом home.custom, сохранить, прочитать, сбросить", async () => {
  const env = { DB: fakeD1() };
  await assert.rejects(call(env, "manager", "GET"), (e) => e.status === 403);
  assert.deepEqual((await call(env, "boss", "GET")).layout, null);
  const saved = await call(env, "boss", "PUT", { layout: { blocks: [{ t: "Деньги", items: [{ id: "chart.debt", s: 2 }] }] } });
  assert.equal(saved.layout.blocks[0].items[0].id, "chart.debt");
  const got = await call(env, "BOSS", "GET");
  assert.deepEqual(got.layout, { v: 1, blocks: [{ t: "Деньги", items: [{ id: "chart.debt", s: 2 }] }], known: [] });
  assert.ok(got.updated_at);
  await call(env, "boss", "PUT", { layout: null });
  assert.equal((await call(env, "boss", "GET")).layout, null);
  await assert.rejects(call(env, "boss", "DELETE"), (e) => e.status === 405);
});
