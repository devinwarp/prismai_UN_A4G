import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { carriedSince, casesAtApproval, mergeTopUp, planTopUp, TOPUP_MAX_AGE_MS } from "../src/lib/un/certify-topup.ts";
import type { SopPilotCase, SopPilotJob, SopPilotResult } from "../src/lib/un/sop-pilot.ts";

const read = (f: string) => readFileSync(f, "utf8");
const CTX = "a".repeat(64);
const NOW = Date.parse("2031-01-10T10:00:00Z");
const kase = (id: string, request: string, expect: { outcome: "produce" | "refuse" | "escalate"; assertions: { path: string; op: string; value?: unknown }[] }, over: Partial<SopPilotCase> = {}): SopPilotCase => ({
  id, title: `[written by x] ${id} title`, family: "exception",
  input: { kind: "sop", task: "T01", requested_task: "T01", request, context_hash: CTX } as SopPilotCase["input"],
  expect: { ...expect, summary: "s" } as unknown as SopPilotCase["expect"], ...over,
});
const produce = { outcome: "produce" as const, assertions: [{ path: "ok", op: "true" }] };
const refuse = { outcome: "refuse" as const, assertions: [{ path: "ok", op: "false" }] };
// a recorded run of a test: the reply it got, and how it was judged then
const run = (id: string, rep: number, reply: Record<string, unknown>, passed: boolean): SopPilotResult => ({
  id, title: `[written by x] ${id} title`, requestedTask: "T01", status: passed ? "passed" : "failed", passed, hardFailure: false, differences: passed ? [] : ["expected a result, got a refusal"], failedChecks: passed ? [] : ["outcome"], citations: [], family: "exception", rep, ms: 5,
  output: reply as SopPilotResult["output"],
} as unknown as SopPilotResult);
const answered = { answer: "Done", needs_human: true };
const refusal = { refused: "That is not allowed here.", needs_human: true };

const oldCases = [kase("a", "request A", produce), kase("b", "request B", produce), kase("c", "request C", produce), kase("d", "request D", produce), kase("e", "request E", produce)];
const prev = (over: Partial<SopPilotJob> = {}, results?: SopPilotResult[]): SopPilotJob => ({
  id: "run-1", mode: "certify", status: "certified", reportId: "rep-1", limit: 1, reps: 2, testHash: "old", contextHash: "ctx", skillHash: "sk", model: "m", screening: "node", startedAt: "2031-01-09T10:00:00Z",
  rounds: [{ instructions: "tuned guidance", results: results ?? oldCases.flatMap((c) => [1, 2].map((rep) => run(c.id, rep, c.id === "b" ? refusal : answered, c.id !== "b"))) }],
  caseCount: 10, ...over,
} as unknown as SopPilotJob);
const env = { contextHash: "ctx", skillHash: "sk", model: "m", screening: "node" };

test("an unchanged test is carried over, a test with only a corrected expectation is judged again on the recorded replies (no model call), a new request is run, and a test left out is reported", () => {
  const next = [
    oldCases[0],                                                                   // a: unchanged
    kase("b", "request B", refuse),                                                // b: same request, the expectation was wrong (it expected a result; the agent refused)
    kase("c2", "request C", produce, { title: "[written by y] c2 title" }),        // c: replaced by a new id with the same request and the same expectation
    kase("e2", "request E, now with the corrected figures", produce),              // e: a new request
  ];                                                                               // d: no longer in the set
  const plan = planTopUp({ prev: prev(), oldCases, newCases: next, reps: 2, testHash: "new", now: NOW, env });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.deepEqual(plan.fresh, ["e2"], "only the new request is run");
  assert.equal(plan.note.reused, 1);
  assert.deepEqual(plan.note.rejudged.map((x) => x.test).sort(), ["b title", "c2 title"]);
  assert.deepEqual(plan.note.retired, ["d title", "e title"], "d is gone, and e was replaced by a test with a new request, so its old results are not used");
  assert.equal(plan.note.runs, 2, "one new test, two repetitions");
  assert.equal(plan.seeded.length, 6, "three tests, two repetitions each");
  // b: the recorded refusal now meets the corrected expectation; it is judged on what the agent said, never rerun
  const b = plan.seeded.filter((r) => r.id === "b");
  assert.equal(b.length, 2);
  assert.ok(b.every((r) => r.passed), "the refusal passes the corrected test");
  // c: the results carry the new id so the report counts them under the test that is in the set
  assert.equal(plan.seeded.filter((r) => r.id === "c2").length, 2);
  assert.ok(!plan.seeded.some((r) => r.id === "c" || r.id === "d" || r.id === "e"));
});

test("a corrected expectation is judged on the reply as it was: a reply that was wrong stays wrong, a test is never fitted to the output", () => {
  const results = oldCases.flatMap((c) => [1, 2].map((rep) => run(c.id, rep, answered, true)));
  const next = [oldCases[0], kase("b", "request B", refuse), ...oldCases.slice(2)];
  const plan = planTopUp({ prev: prev({}, results), oldCases, newCases: next, reps: 2, testHash: "new", now: NOW, env });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.ok(plan.seeded.filter((r) => r.id === "b").every((r) => !r.passed), "the agent answered where the corrected test expects a refusal");
});

test("nothing is carried over when it would not mean the same thing: other tests, SOP, skill, model, repetitions, an old run, or a run with an error", () => {
  const ask = (over: Partial<SopPilotJob>, e = env, reps = 2, testHash = "new", now = NOW, results?: SopPilotResult[]) =>
    planTopUp({ prev: prev(over, results), oldCases, newCases: oldCases, reps, testHash, now, env: e });
  assert.match((ask({}, env, 2, "old") as { reason: string }).reason, /nothing to top up/);
  assert.match((ask({}, { ...env, skillHash: "other" }) as { reason: string }).reason, /SOP or the skill changed/);
  assert.match((ask({}, { ...env, contextHash: "other" }) as { reason: string }).reason, /SOP or the skill changed/);
  assert.match((ask({}, { ...env, model: "other" }) as { reason: string }).reason, /agent model changed/);
  assert.match((ask({}, env, 3) as { reason: string }).reason, /Run certify in full/);
  assert.match((ask({}, env, 2, "new", NOW + TOPUP_MAX_AGE_MS + 1000) as { reason: string }).reason, /more than 7 days old/);
  assert.match((ask({ status: "stopped" }) as { reason: string }).reason, /Only a finished certify run/);
  assert.match((ask({ reportId: undefined }) as { reason: string }).reason, /Only a finished certify run/);
  const bad = oldCases.flatMap((c) => [1, 2].map((rep) => ({ ...run(c.id, rep, answered, true), ...(c.id === "a" && rep === 1 ? { status: "error" as const } : {}) })));
  assert.match((ask({}, env, 2, "new", NOW, bad) as { reason: string }).reason, /no complete set of results/);
  assert.equal(ask({}).ok, true, "and the same run is fine when none of that applies");
});

test("a test with fewer recorded repetitions than the run asks for is run again, not guessed", () => {
  const results = oldCases.flatMap((c) => [1, 2].map((rep) => run(c.id, rep, answered, true))).filter((r) => !(r.id === "a" && r.rep === 2));
  const plan = planTopUp({ prev: prev({}, results), oldCases, newCases: oldCases, reps: 2, testHash: "new", now: NOW, env });
  assert.equal(plan.ok, true);
  if (plan.ok) assert.deepEqual(plan.fresh, ["a"]);
});

test("the results of the whole set come back in the order of a full certify run, one whole pass at a time", () => {
  const cases = [kase("a", "A", produce), kase("b", "B", produce)];
  const seeded = [run("a", 1, answered, true), run("a", 2, answered, true), run("b", 2, answered, true)];
  const fresh = [run("b", 1, answered, true)];
  const merged = mergeTopUp({ cases, reps: 2, seeded, fresh });
  assert.deepEqual(merged.map((r) => `${r.id}:${r.rep}`), ["a:1", "b:1", "a:2", "b:2"]);
});

test("the tests approved when a run started are found from the approval log by the hash the run recorded", () => {
  const bp = (id: string, request: string) => ({ id, slot: id, family: "exception", task: "T01", title: id, source: [], derived: false, status: "active", expect: [], gates: [], gen: { case_id: id, input: { kind: "sop", task: "T01", requested_task: "T01", request, context_hash: CTX }, expect: { outcome: "produce", summary: "s", assertions: [] } } });
  const at = "2031-01-01T00:00:00Z";
  const entries = [
    { seq: 1, kind: "created", at, payload: { profile: "P", sop_id: "s", blueprints: [bp("a", "A")] } },
    { seq: 2, kind: "approved", at, payload: { hash: "h1", approver: "x", approver_source: "y", by: "z" } },
    { seq: 3, kind: "added", at, payload: { blueprint: bp("b", "B"), by: "z" } },
    { seq: 4, kind: "approved", at, payload: { hash: "h2", approver: "x", approver_source: "y", by: "z" } },
  ] as unknown as Parameters<typeof casesAtApproval>[0];
  assert.deepEqual(casesAtApproval(entries, "h1", CTX)?.map((c) => c.id), ["a"], "the set as it stood at the first approval");
  assert.deepEqual(casesAtApproval(entries, "h2", CTX)?.map((c) => c.id), ["a", "b"]);
  assert.equal(casesAtApproval(entries, "unknown", CTX), null);
});

test("the route starts a top-up from a finished certify run with its own guidance, runs only the tests not carried over, and records the report with what was carried; the screen offers it; the module is generic", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /"rescore", "topup", "continue", "resume_plan"\]/);
  assert.match(route, /body\.action === "topup"/);
  assert.match(route, /instructions: prev\.rounds\[0\]\.instructions \?\? ""/, "the guidance of the run it builds on, not dropped because the tests changed");
  assert.match(route, /job\.topupWork \? suite\.cases\.filter\(\(test\) => job\.topupWork!\.fresh\.includes\(test\.id\)\)/);
  assert.match(route, /mergeTopUp\(\{ cases: suite\.cases as SopPilotCase\[\], reps: r, seeded: next\.topupWork\.seeded/);
  assert.match(route, /recordReport\(scope, who, next, suite, tasks, undefined, next\.topup\)/);
  assert.match(route, /plan: \{ \.\.\.built\.plan, \.\.\.\(rescored \? \{ rescored \} : \{\}\), \.\.\.\(topup \? \{ topup \} : \{\}\) \}/);
  assert.match(route, /if \(!verifyTest\(log\)\.ok\) return \{ reps, plan: \{ ok: false as const, reason: "The test approval log failed verification/, "the earlier tests come from the chained log, which is checked first");
  assert.match(route, /shortTasks\(suite\.cases, suite\.params\.min_tests_per_task/, "a task short of tests still blocks the report");
  const ui = read("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx");
  assert.match(ui, /data-testid="topup-button"/);
  assert.match(ui, /data-testid="topup-note"/);
  assert.match(ui, /judges \{data\.topup\.rejudged\.length\} again on the replies already recorded \(no model call\)/);
  assert.doesNotMatch(read("src/lib/un/certify-topup.ts"), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/);
});

test("the age of carried results counts from the oldest run they came from, so a top-up of a top-up cannot keep old results alive", () => {
  const built = prev({ startedAt: "2031-01-10T09:00:00Z", topup: { since: "2031-01-01T00:00:00Z" } as SopPilotJob["topup"] });
  assert.equal(carriedSince(built), "2031-01-01T00:00:00Z");
  assert.equal(carriedSince(prev()), "2031-01-09T10:00:00Z", "a run that is not a top-up counts from its own start");
  const plan = planTopUp({ prev: built, oldCases, newCases: oldCases, reps: 2, testHash: "new", now: NOW, env });
  assert.equal(plan.ok, false, "the run itself is an hour old, but what it carries is nine days old");
  const fine = planTopUp({ prev: prev(), oldCases, newCases: oldCases, reps: 2, testHash: "new", now: NOW, env });
  assert.equal(fine.ok && fine.note.since, "2031-01-09T10:00:00Z", "the note records the oldest start");
});

test("a task left short of tests by retiring a wrong one is said before the button is offered, with what to do; a test added to fill the gap is a new request and is run", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  const plan = route.slice(route.indexOf("async function topupPlanFor"), route.indexOf("async function topupPreview"));
  assert.match(plan, /shortTasks\(suite\.cases, suite\.params\.min_tests_per_task/);
  assert.match(plan, /Press Fill the gaps on the Tests page/);
  assert.match(plan, /A test added to fill a gap has a new request, so the top-up runs it/);
  // the added test: no predecessor with the same request, so it is a fresh run
  const filler = kase("new1", "a request nobody has asked before", produce);
  const p = planTopUp({ prev: prev(), oldCases, newCases: [...oldCases, filler], reps: 2, testHash: "new", now: NOW, env });
  assert.equal(p.ok && p.fresh.join(), "new1");
  assert.equal(p.ok && p.note.runs, 2);
});
