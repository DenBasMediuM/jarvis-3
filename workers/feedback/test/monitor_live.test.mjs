import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleMonitor, kyivDay } from "../src/monitor.js";
import { binotelEvent, liveDue, refreshLive, LIVE_EVERY_MS } from "../src/monitor_live.js";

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
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
    },
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((x) => x.run())), raw: db };
}
const USERS = { users: [{ login: "admin", access: ["processes.monitor"] }] };
function day(env, ctx, date) {
  const path = date ? `/monitor/day?date=${date}` : "/monitor/day";
  return handleMonitor({
    request: { url: `https://w.test${path}` },
    env,
    ctx,
    path: "/monitor/day",
    method: "GET",
    requireUser: async () => ({ login: "admin" }),
    requireAdmin: () => {},
    loadUsers: async () => USERS,
    readJson: async () => ({}),
    HttpError,
  });
}
const waiter = () => {
  const list = [];
  return { waitUntil: (p) => list.push(p), done: () => Promise.all(list), get count() { return list.length; } };
};
const dayOf = kyivDay;

test("звонок Binotel → событие: те же ключи и виды, что у Jarvis", () => {
  const base = { startTime: 1766649600, generalCallID: "77", billsec: "35", waitsec: "4", externalNumber: "0501112233", pbxNumberData: { number: "0442223344" } };
  const inA = binotelEvent({ ...base, internalNumber: "902", disposition: "ANSWER", callType: "0" }, dayOf);
  assert.deepEqual([inA.key, inA.kind, inA.actor, inA.branch_id, inA.duration_sec, inA.wait_sec], ["bt77i", "call_in", "902", "karetny", 35, 4]);
  const group = binotelEvent({ ...base, internalNumber: "822", disposition: "ANSWER", callType: "0" }, dayOf);
  assert.deepEqual([group.kind, group.branch_id], ["call_missed", null], "на группе никто не взял — не отвечено");
  const out = binotelEvent({ ...base, internalNumber: "907", disposition: "NOANSWER", callType: "1" }, dayOf);
  assert.deepEqual([out.key, out.kind, out.branch_id], ["bt77o", "call_out", "segedska"]);
  assert.equal(binotelEvent({ ...base, startTime: 0 }, dayOf), null);
  assert.equal(binotelEvent({ startTime: 1766649600 }, dayOf), null, "без id звонка — пропуск");
});

test("не чаще раза в 5 минут; новый день — сразу", () => {
  const t = Date.parse("2026-12-25T10:00:00Z");
  assert.equal(liveDue({}, "2026-12-25", t), true);
  assert.equal(liveDue({ day: "2026-12-25", tried_at: new Date(t - 60_000).toISOString() }, "2026-12-25", t), false);
  assert.equal(liveDue({ day: "2026-12-25", tried_at: new Date(t - LIVE_EVERY_MS).toISOString() }, "2026-12-25", t), true);
  assert.equal(liveDue({ day: "2026-12-24", tried_at: new Date(t - 60_000).toISOString() }, "2026-12-25", t), true);
});

function binotelFetch(calls, { tooFrequentOnce = false } = {}) {
  const seen = [];
  let busy = tooFrequentOnce;
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, body });
    if (busy && url.includes("outgoing")) {
      busy = false;
      return { status: 200, json: async () => ({ status: "error", message: "Requests are too frequent. You can do this request after 9 sec." }) };
    }
    const list = calls.filter((c) => (String(c.callType) === "1") === url.includes("outgoing"));
    return { status: 200, json: async () => ({ status: "success", callDetails: Object.fromEntries(list.map((c, i) => [String(i), c])) }) };
  };
  return { fn, seen };
}

test("подтягивание: звонки в monitor_events без дублей, отзывы — снимком, ошибки видны", async () => {
  const env = { DB: fakeD1(), BINOTEL_API_KEY: "k", BINOTEL_API_SECRET: "s" };
  const today = kyivDay(new Date().toISOString());
  const { from, to } = { from: `${today}T00:00:00.000Z`, to: `${today}T23:59:59.000Z` };
  const t0 = Math.floor(Date.parse(`${today}T09:00:00Z`) / 1000);
  const calls = [
    { startTime: t0, generalCallID: "1", internalNumber: "902", disposition: "ANSWER", callType: "0", billsec: 60 },
    { startTime: t0 + 600, generalCallID: "2", internalNumber: "907", disposition: "ANSWER", callType: "1", billsec: 20 },
  ];
  const saved = [];
  const saveEvents = async (ev) => {
    saved.push(...ev);
    return ev.length;
  };
  const sleeps = [];
  const { fn, seen } = binotelFetch(calls, { tooFrequentOnce: true });
  let live = await refreshLive(env, { day: today, from, to, dayOf, saveEvents, fetchFn: fn, sleep: async (ms) => sleeps.push(ms) });
  assert.deepEqual(saved.map((e) => e.key).sort(), ["bt1i", "bt2o"]);
  assert.equal(live.calls_count, 2);
  assert.equal(live.calls_error, null);
  assert.deepEqual(sleeps, [10_000], "Binotel «слишком часто» — подождать и повторить");
  assert.equal(seen[0].body.key, "k");
  assert.equal(seen[0].body.stopTime - seen[0].body.startTime, Math.floor(Date.parse(to) / 1000) - 1 - Math.floor(Date.parse(from) / 1000));

  const bad = async () => ({ status: 200, json: async () => ({ status: "error", message: "Access denied for IP" }) });
  live = await refreshLive(env, { day: today, from, to, dayOf, saveEvents, fetchFn: bad, sleep: async () => {} });
  assert.match(live.calls_error, /Access denied/);
  assert.ok(live.calls_at, "время прошлого удачного раза сохраняется");
});

test("день за сегодня: фоновая загрузка раз в 5 минут, звонки и отзывы на шкале", async () => {
  const env = { DB: fakeD1(), BINOTEL_API_KEY: "k", BINOTEL_API_SECRET: "s", REVIEWS_INBOX_READ_KEY: "rk" };
  const db = env.DB.raw;
  const today = kyivDay(new Date().toISOString());
  db.exec(`INSERT INTO sched_managers (id, name, color, status, sort, login, created_at, updated_at) VALUES (101,'Вика','#1f6fb2','active',1,'vika','x','x')`);
  // «N секунд назад», но не раньше киевской полуночи — иначе с 00:00 до 01:00 события уходят во вчера
  const kyivSec = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .format(new Date()).split(":").reduce((acc, v) => acc * 60 + Number(v), 0);
  const ago = (sec) => Date.now() - Math.min(sec, Math.max(kyivSec - 1, 0)) * 1000;
  const at = new Date(ago(3600)).toISOString();
  const inboxReq = [];
  env.REVIEWS_INBOX = {
    fetch: async (url, init) => {
      inboxReq.push(init.headers.Authorization);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          items: [
            { id: "1_call_205231", type: "call", ticket: "205231", outcome: "will_review", manager: "Vika", at },
            { id: "2_call_205240", type: "call", ticket: "205240", outcome: "no_answer", manager: "vika", at },
            { id: "3_google", type: "google_stats", manager: "vika", at },
            { id: "4_call_1", type: "call", ticket: "1", outcome: "x", manager: "vika", at: "2020-01-01T10:00:00Z" },
          ],
        }),
      };
    },
  };
  const t = Math.floor(ago(1800) / 1000);
  const realFetch = globalThis.fetch;
  globalThis.fetch = binotelFetch([{ startTime: t, generalCallID: "9", internalNumber: "822", disposition: "NOANSWER", callType: "0" }]).fn;
  try {
    let ctx = waiter();
    let d = await day(env, ctx);
    assert.equal(d.refreshing, true);
    assert.equal(ctx.count, 1);
    await ctx.done();
    assert.deepEqual(inboxReq, ["Bearer rk"]);

    ctx = waiter();
    d = await day(env, ctx);
    assert.equal(ctx.count, 0, "через минуту повторно не тянем");
    assert.equal(d.refreshing, undefined);
    assert.equal(d.calls.missed.length, 1, "звонок Binotel уже в дне");
    assert.ok(d.calls_at);
    const vika = d.managers.find((m) => m.id === 101);
    assert.deepEqual(vika.events.filter((e) => e.kind === "review_call").map((e) => e.order_id).sort(), ["205231", "205240"]);

    // Jarvis забрал звонок и прислал его в монитор — второй раз не показываем
    db.exec(`INSERT INTO monitor_events (key, source, day, at, actor, kind, order_id, detail, synced_at) VALUES ('rv5','jarvis','${today}','${at}','vika','review_call','205231','will_review','x')`);
    d = await day(env, waiter());
    assert.equal(d.managers.find((m) => m.id === 101).events.filter((e) => e.kind === "review_call").length, 2);

    // прошлый день — не тянем
    ctx = waiter();
    d = await day(env, ctx, "2026-01-05");
    assert.equal(ctx.count, 0);
    assert.equal(d.live, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("без ключей — ничего не тянем", async () => {
  const env = { DB: fakeD1() };
  const ctx = waiter();
  const d = await day(env, ctx);
  assert.equal(ctx.count, 0);
  assert.equal(d.refreshing, undefined);
});
