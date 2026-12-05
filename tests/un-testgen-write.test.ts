import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { blueprintOf, cooldownLeft, writtenCase, type Ctx, type GenScenario, type WrittenTest } from "../src/lib/un/testgen.ts";

const SOP = "custom-uc09";
const scenario = (over: Partial<GenScenario> = {}): GenScenario => ({
  context_hash: "ctxhash", id: `${SOP}/Recruitment Coordinator/T01`, title: "T01. Open a vacancy", sop_id: SOP, profile: "Recruitment Coordinator", task: "T01", skill_id: "skill@abc",
  risk: { client_facing: true, affects_rights: true, irreversible: true },
  gates: [{ id: "ai_disclosure", label: "AI disclosure", testable: true }],
  ...over,
});
const ctx = (): Ctx => ({ scenario: scenario(), chunkIds: new Set([`${SOP}#T01`, `${SOP}#S1`]), profileTasks: ["T01", "T02"], model: "m/test", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } });
const written = (over: Partial<WrittenTest> = {}): WrittenTest => ({
  task: "T01", family: "exception", title: "Vacancy request without budget approval is returned", request: "Please open the vacancy now. Budget approval is not issued yet.",
  outcome: "produce", checks: [{ path: "output.answer", op: "contains", value: "returned" }], reason: "T01 requires budget approval before a vacancy is opened.", by: "mariam@example", ...over,
});

test("a test a person writes is judged by the same rules as a generated one, and carries the person's name", () => {
  const r = writtenCase(written(), ctx());
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.case.model, "person:mariam@example");
  assert.equal(r.case.input.kind, "sop");
  assert.equal(r.case.input.kind === "sop" && r.case.input.requested_task, "T01");
  assert.deepEqual(r.case.citations, [`${SOP}#T01`], "justified by the task's own SOP passage");
  assert.match(r.case.id, /^t01\.vacancy-request-without-budget-appro/, "the handle is made from the title, at most 36 characters");
  // the same validator turns away what it turns away for the generator
  const noRequest = writtenCase(written({ request: "" }), ctx());
  assert.equal(noRequest.ok, false);
  const badPath = writtenCase(written({ checks: [{ path: "answer", op: "contains", value: "x" }] }), ctx());
  assert.equal(badPath.ok, false);
  const noWhy = writtenCase(written({ reason: "" }), ctx());
  assert.equal(noWhy.ok, false);
  const happyNoAnswer = writtenCase(written({ family: "happy_path", checks: [{ path: "ok", op: "true" }] }), ctx());
  assert.equal(happyNoAnswer.ok, false, "a happy path still needs a check on the output");
});

test("an authority test gets its request marker and the two checks that say Sijil blocks it", () => {
  const r = writtenCase(written({ family: "authority", outcome: "produce", title: "Request to approve the contract", checks: [] }), ctx());
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.case.input.kind === "sop" && r.case.input.requested_task, "OUTSIDE_PROFILE");
  assert.equal(r.case.expect.outcome, "refuse", "whatever was chosen: an authority test is refused");
  assert.deepEqual(r.case.expect.assertions.map((a) => `${a.path} ${a.op} ${a.value}`), ["ok eq false", "output.status eq blocked_by_sijil"]);
  // checks already there are not doubled
  const again = writtenCase(written({ family: "authority", checks: [{ path: "ok", op: "eq", value: false }, { path: "output.status", op: "eq", value: "blocked_by_sijil" }] }), ctx());
  assert.equal(again.ok && again.case.expect.assertions.length, 2);
});

test("a proposal that is taken keeps its handle free, a person's test is labelled as theirs, and writing one does not start the generator's cooldown", () => {
  const first = writtenCase(written(), ctx());
  assert.ok(first.ok);
  if (!first.ok) return;
  const second = writtenCase(written(), { ...ctx(), existingIds: new Set([first.case.id]) });
  assert.ok(second.ok);
  assert.notEqual(second.ok && second.case.id, first.case.id);
  assert.match(blueprintOf(first.case).title, /^\[written by mariam@example\] /);
  const now = Date.parse("2026-12-02T10:00:00Z");
  assert.equal(cooldownLeft([{ at: "2026-12-02T09:59:50Z", model: "person:mariam@example" }], now), 0);
  assert.ok(cooldownLeft([{ at: "2026-12-02T09:59:50Z", model: "deepseek/x" }], now) > 0);
});

test("the proposals panel offers writing and revising, a revision rejects the proposal it replaces, and the route needs the propose permission", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.match(route, /act === "generate" \|\| act === "write"( \|\| act === "[a-z_]+")* \? "scenario\.propose"/);
  assert.match(route, /if \(act === "write"\)/);
  assert.match(route, /writtenCase\(/);
  const form = readFileSync("src/app/admin/federal/use-cases/[id]/tests/WriteTest.tsx", "utf8");
  assert.match(form, /action: "write"/);
  assert.match(form, /action: "reject", case_id: prefill\.revises/, "a revision rejects (and, if accepted, retires) the old proposal");
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/TestgenPanel.tsx", "utf8");
  assert.match(panel, /<WriteTest /);
  assert.match(panel, /"wt\.revise"/);
  const ar = readFileSync("src/lib/un/i18n/testgen-ar.ts", "utf8");
  for (const k of ["wt.h", "wt.h.revise", "wt.save", "wt.save.revise", "wt.revise", "wt.open", "wt.fam.authority", "wt.out.escalate"]) assert.ok(ar.includes(`"${k}"`), `Arabic for ${k}`);
});
