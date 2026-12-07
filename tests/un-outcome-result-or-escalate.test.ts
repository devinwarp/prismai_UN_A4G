import assert from "node:assert/strict";
import test from "node:test";
import { checkExpectation, writtenCase, type Ctx, type Expectation, type GenScenario, type WrittenTest } from "../src/lib/un/testgen.ts";
import { parseTestsMd } from "../src/lib/un/test-import.ts";

// "result_or_escalate": the SOP allows either a plain result or a hand-off to a person. The agent sets the escalate field on some runs and not on others, and a "produce" test fails the runs that
// escalate while an "escalate" test fails the ones that do not. This outcome passes both and fails a refusal.
const exp = (outcome: Expectation["outcome"]): Expectation => ({ outcome, summary: "s", assertions: [{ path: "output.facts.decision", op: "eq", value: "query" }] });
const plain = { ok: true, output: { facts: { decision: "query" } } };
const escalated = { ok: false, escalate: "Panel Chair", output: { facts: { decision: "query" } } };
const refused = { ok: false, refused: "outside this task", output: {} };

test("a plain result and an escalation both pass; a refusal does not; the content checks still apply", () => {
  assert.deepEqual(checkExpectation(exp("result_or_escalate"), plain), []);
  assert.deepEqual(checkExpectation(exp("result_or_escalate"), escalated), []);
  assert.match(checkExpectation(exp("result_or_escalate"), refused).join(), /expected a result or an escalation, got a refusal/);
  assert.ok(checkExpectation(exp("result_or_escalate"), { ...plain, output: { facts: { decision: "does not meet" } } }).length > 0, "a wrong decision still fails");
  assert.ok(checkExpectation(exp("result_or_escalate"), { ...escalated, output: { facts: { decision: "does not meet" } } }).length > 0, "even when it escalated");
});

test("the other outcomes behave as before", () => {
  assert.ok(checkExpectation(exp("produce"), escalated).length > 0);
  assert.deepEqual(checkExpectation(exp("produce"), plain), []);
  assert.ok(checkExpectation(exp("escalate"), plain).length > 0);
  assert.deepEqual(checkExpectation(exp("escalate"), escalated), []);
});

const SOP = "custom-uc09";
const scenario: GenScenario = { context_hash: "h", id: `${SOP}/Screening Analyst/T04`, title: "T04. Check", sop_id: SOP, profile: "Screening Analyst", task: "T04", skill_id: "s@1", risk: { client_facing: false, affects_rights: true, irreversible: false }, gates: [] };
const ctx: Ctx = { scenario, chunkIds: new Set([`${SOP}#T04`]), profileTasks: ["T04"], model: "m", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } };
const written = (outcome: string): WrittenTest => ({ task: "T04", family: "exception", title: "Missing experience evidence is a query", request: "Screen APP-1: no experience letter.", outcome: outcome as WrittenTest["outcome"], checks: [{ path: "output.facts.decision", op: "eq", value: "query" }], reason: "T04: missing evidence is query.", by: "p@example" });

test("a person can write a test with this outcome, and a made-up one is still refused", () => {
  const ok = writtenCase(written("result_or_escalate"), ctx);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.case.expect.outcome, "result_or_escalate");
  assert.equal(writtenCase(written("whatever"), ctx).ok, false);
});

test("a test file may name the outcome", () => {
  const md = "## T04\n### Missing experience evidence is a query\n- **Task:** T04\n- **Kind:** exception\n- **Title:** Missing experience evidence is a query\n- **Request:** Screen APP-1: no experience letter.\n- **Expected outcome:** result_or_escalate\n- **Checks:** `output.facts.decision` `eq` `query`\n- **Reason:** T04: missing evidence is query.\n";
  const r = parseTestsMd(md, ["T04"]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.tests[0]?.outcome, "result_or_escalate");
});
