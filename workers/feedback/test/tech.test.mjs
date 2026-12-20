import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TIERS, TechInputError, normalizeEntry, normalizeTiers, payFor, techRights, tiersFor, validateEntry } from "../src/tech_lib.js";

test("rights: lead implies work", () => {
  assert.deepEqual(techRights(["processes.tech"]), { work: true, lead: false, view: true });
  assert.deepEqual(techRights(["processes.tech_lead"]), { work: true, lead: true, view: true });
  assert.deepEqual(techRights(["processes.diag"]), { work: false, lead: false, view: false });
});

test("entry validation", () => {
  assert.throws(() => validateEntry(normalizeEntry({ kind: "hung" })), /квитанции/);
  assert.ok(validateEntry(normalizeEntry({ kind: "hung", ticket: "№125430" })));
  assert.throws(() => validateEntry(normalizeEntry({ kind: "parts", ticket: "125430" })), /сумму/);
  assert.equal(validateEntry(normalizeEntry({ kind: "parts", amount: "1 200,50", topic: "analog" })).amount, 1200.5);
  assert.throws(() => validateEntry(normalizeEntry({ kind: "candidate", candidate_id: 3 })), /оценку/);
  assert.throws(() => normalizeEntry({ kind: "candidate", rating: 7 }), TechInputError);
  assert.equal(validateEntry(normalizeEntry({ kind: "idea", title: "Чек-лист приёмки" })).idea_status, "new");
  assert.ok(validateEntry(normalizeEntry({ kind: "consult", topic: "price" })));
  assert.throws(() => validateEntry(normalizeEntry({ kind: "x" })), /тип/);
  assert.deepEqual(Object.keys(normalizeEntry({ comment: "ok" }, { partial: true })), ["comment"]);
});

test("tiers: versions by month and pay", () => {
  assert.throws(() => normalizeTiers([{ from: 100, pct: 1 }]), /порогом 0/);
  const v = [
    { id: 1, effective_from: "2000-01", tiers: DEFAULT_TIERS },
    { id: 2, effective_from: "2027-02", tiers: normalizeTiers([{ from: 0, pct: 0.7 }, { from: 500000, pct: 1.2 }]) },
  ];
  assert.equal(tiersFor("2026-12", v)[0].pct, 0.5);
  assert.equal(tiersFor("2027-03", v)[0].pct, 0.7);
  const p = payFor(560000, DEFAULT_TIERS);
  assert.equal(p.pct, 1);
  assert.equal(p.pay, 5600);
  assert.equal(p.to_next, 40000);
  assert.equal(payFor(700000, DEFAULT_TIERS).pay, 10500);
  assert.equal(payFor(700000, DEFAULT_TIERS).next_from, null);
  assert.equal(payFor(100000, DEFAULT_TIERS).pay, 500);
});
