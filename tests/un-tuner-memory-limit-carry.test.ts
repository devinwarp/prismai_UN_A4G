import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { carriesGuidance } from "../src/lib/un/guidance-carry.ts";
import { CALLS_PER_RUN, callsStillNeeded, checkBudget, plannedRunCalls, raisedLimits } from "../src/lib/un/sop-pilot-budget.ts";
import type { SopPilotCase, SopPilotJob, SopPilotResult } from "../src/lib/un/sop-pilot.ts";
import { attemptLedger, exhaustedTasks, finishTuneRound, MAX_REVERTS, splitTests, tuneBlocksPrompt, tuningSkip, type RoundChange } from "../src/lib/un/sop-tuner.ts";

const read = (f: string) => readFileSync(f, "utf8");

// ---- 1. the call estimate, and continuing a run that stopped on its limit ------------------------------------------------------------------------------

test("a run is estimated at its real cost: every test run counts the agent's call and its query plan", () => {
  assert.equal(CALLS_PER_RUN, 2);
  // the certify run that stopped made 199 calls for 120 of 147 runs: a full run needs about 245, and the estimate must not be below that
  assert.ok(plannedRunCalls("certify", 49, 1, 3) >= 245, `${plannedRunCalls("certify", 49, 1, 3)} covers the 245 a full run of 49 tests x 3 needs`);
  assert.equal(plannedRunCalls("certify", 49, 1, 3), 49 * 3 * 2);
  assert.ok(plannedRunCalls("tune", 49, 5) >= 301, "the tuning run that made 301 calls in four rounds is covered");
});

test("what a stopped run still needs: the rest of the round, and for a tuning run every round it may still make; the raise is for a person who may and has a ceiling", () => {
  assert.equal(callsStillNeeded({ mode: "certify", total: 147, done: 120, rounds: 1, limit: 1 }), 27 * 2);
  assert.equal(callsStillNeeded({ mode: "pilot", total: 49, done: 49, rounds: 1, limit: 1 }), 0);
  assert.equal(callsStillNeeded({ mode: "tune", total: 49, done: 42, rounds: 4, limit: 5 }), 7 * 2 + 1 * (49 * 2 + 1) + 1);
  const more = callsStillNeeded({ mode: "certify", total: 147, done: 120, rounds: 1, limit: 1 });
  const r = raisedLimits({ run: 200, day: 600 }, { run: 199 + more + 10, day: 199 + more + 10 });
  assert.ok(r.ok && r.limits.run >= 199 + more && r.limits.day >= r.limits.run);
  const stopped = checkBudget({ jobCalls: 199, dayCalls: 199, planned: 3, limits: { run: 200, day: 600 } });
  assert.equal(stopped.ok, false);
  const after = checkBudget({ jobCalls: 199, dayCalls: 199, planned: 3 * CALLS_PER_RUN, limits: r.ok ? r.limits : { run: 0, day: 0 } });
  assert.equal(after.ok, true, "the continued run can take its next step");
});

test("the route continues a run that stopped on its limit, for a person who may raise it, only if it is the latest run; the screen has the button on the run and on the certify card", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  const block = route.slice(route.indexOf('if (body.action === "continue")'), route.indexOf('if (body.action === "topup")'));
  assert.match(block, /job\.status !== "budget"/);
  assert.match(block, /who\.decide\("pilot\.limit"\)/);
  assert.match(block, /latest\.id !== job\.id/);
  assert.match(block, /status: "running", message: null/);
  assert.match(block, /schedule\(job\.id\)/);
  assert.match(route, /const planned = tunerStep \? 1 : batch\.length \* CALLS_PER_RUN/);
  const ui = read("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx");
  assert.match(ui, /data-testid="continue-after-limit"/);
  assert.match(ui, /data-testid="continue-certify"/);
  assert.match(ui, /The \{certJob\.rounds\[0\]\.results\.length\} runs already made are kept/);
});

// ---- 3. the tuned guidance is kept when only the tests changed -----------------------------------------------------------------------------------------

test("guidance carries to the next run when only the tests changed, and not when the SOP, the skill or the model changed", () => {
  const prev = { contextHash: "ctx", model: "m", screening: "node" as const };
  assert.equal(carriesGuidance(prev, { contextHash: "ctx", model: "m", screening: "node" }), true, "the test set is not part of the question");
  assert.equal(carriesGuidance(prev, { contextHash: "other", model: "m", screening: "node" }), false);
  assert.equal(carriesGuidance(prev, { contextHash: "ctx", model: "x", screening: "node" }), false);
  assert.equal(carriesGuidance(prev, { contextHash: "ctx", model: "m", screening: "simulated" }), false);
  assert.equal(carriesGuidance(undefined, { contextHash: "ctx", model: "m", screening: "node" }), false);
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /const reusable = carriesGuidance\(previous, \{ contextHash: suite\.context\.hash, model, screening \}\)/);
  assert.doesNotMatch(route.slice(route.indexOf("const reusable")), /^[^\n]*previous\.testHash === suite\.testHash/, "the old condition on the test set is gone");
  assert.doesNotMatch(read("src/lib/un/guidance-carry.ts"), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/);
});

// ---- 2. the tuner remembers its earlier attempts -----------------------------------------------------------------------------------------------------------

const change = (task: string, verdict: "kept" | "reverted", fixed: string[], broke: string[], heldOutBroke: string[] = []): RoundChange => ({ task, verdict, fixed, broke, heldOutBroke });
const titles: Record<string, string> = { a: "[generated x] Vacancy without a budget is returned", b: "[written by y] Job description in draft blocks opening" };
const rounds: { proposal?: Record<string, string>; changes?: RoundChange[] }[] = [
  { proposal: { T01: "Always escalate a vacancy request with a missing item." }, changes: [change("T01", "reverted", ["f1"], ["a", "b"])] },
  { proposal: { T01: "Escalate when the request is urgent." , T03: "Hold the message." }, changes: [change("T01", "reverted", [], []), change("T03", "kept", ["f2"], [])] },
];

test("the ledger lists every reverted rule with what it did, never a kept one, and never the same rule twice", () => {
  const ledger = attemptLedger([...rounds, rounds[0]], (id) => titles[id] ?? id);
  assert.equal(ledger.length, 2);
  assert.equal(ledger[0].task, "T01");
  assert.match(ledger[0].outcome, /fixed 1 failing test\(s\) but broke 2 test\(s\) that passed \(Vacancy without a budget is returned; Job description in draft blocks opening\)/, "the generator's tag is not shown");
  assert.match(ledger[1].outcome, /fixed none of the failing tests/);
  assert.ok(!ledger.some((l) => l.task === "T03"), "a kept rewrite is not an attempt to avoid");
});

test("the tuner is shown the previous attempts of each failing task and told not to repeat them", () => {
  const ledger = attemptLedger(rounds, (id) => titles[id] ?? id);
  const p = tuneBlocksPrompt({ skill: "s", retained: { general: "", tasks: {} }, ledger, failures: [{ task: "T01", title: "t", tests: [] }, { task: "T02", title: "t2", tests: [] }], reference: [] });
  assert.match(p.system, /previous_attempts/);
  assert.match(p.system, /Do not write one of those rules again/);
  const user = JSON.parse(p.user);
  assert.equal(user.failing_tasks[0].previous_attempts.length, 2);
  assert.match(user.failing_tasks[0].previous_attempts[0].what_happened, /broke 2 test/);
  assert.deepEqual(user.failing_tasks[1].previous_attempts, [], "a task never tried has none");
  assert.deepEqual(JSON.parse(tuneBlocksPrompt({ skill: "s", retained: { general: "", tasks: {} }, failures: [{ task: "T01", title: "t", tests: [] }], reference: [] }).user).failing_tasks[0].previous_attempts, [], "no ledger means none, not a crash");
});

const kase = (id: string, task: string): SopPilotCase => ({ id, title: id, family: "exception", input: { task, requested_task: task, request: `request of ${id}`.padEnd(200, " .") } as SopPilotCase["input"], expect: { outcome: "produce", summary: "s", assertions: [] } as unknown as SopPilotCase["expect"] });
const res = (id: string, passed: boolean): SopPilotResult => ({ id, title: id, requestedTask: "T01", status: passed ? "passed" : "failed", passed, hardFailure: false, differences: passed ? [] : ["d"], failedChecks: passed ? [] : ["outcome"], citations: [], family: "exception", rep: 1, ms: 5 } as unknown as SopPilotResult);

test("a task whose rewrites were reverted MAX_REVERTS times is given up on: it is not offered to the tuner again and the run says so", () => {
  const ids = ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3", "b4", "b5"];
  const cases = ids.map((i) => kase(i, i.startsWith("a") ? "T01" : "T02"));
  const split = splitTests(cases, "ctx");
  const failing = split.tune.filter((i) => i.startsWith("a")).slice(0, 1);
  const results = ids.map((i) => res(i, !failing.includes(i)));
  const reverted = Array.from({ length: MAX_REVERTS }, () => ({ changes: [change("T01", "reverted", [], [])] }));
  assert.deepEqual([...exhaustedTasks(reverted)], ["T01"]);
  assert.deepEqual([...exhaustedTasks(reverted.slice(0, MAX_REVERTS - 1))], []);
  const job = { id: "j", mode: "tune", status: "running", limit: 8, split, caseCount: ids.length, rounds: [{ instructions: "", results }, ...reverted.map((r) => ({ instructions: "", results, ...r }))], retained: { blocks: { general: "", tasks: {} }, results, stall: 0 } } as unknown as SopPilotJob;
  assert.ok(tuningSkip(job, results, cases).has(failing[0]), "the failing test of the given-up task is left out");
  const done = finishTuneRound(job, cases);
  assert.equal(done.status, "round_limit");
  assert.match(done.message ?? "", new RegExp(`tried ${MAX_REVERTS} times on T01 and every attempt was reverted`));
  assert.match(done.message ?? "", /needs a change to the skill, the SOP or the test, not more guidance/);
  // with fewer reverted attempts the same run goes on
  const fewer = finishTuneRound({ ...job, rounds: job.rounds.slice(0, MAX_REVERTS) } as SopPilotJob, cases);
  assert.equal(fewer.status, "running");
});

test("the route gives the tuner the ledger, and nothing here names a use case", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /const ledger = attemptLedger\(job\.rounds, titleOf\)/);
  assert.equal((route.match(/failures, ledger, keep: mustKeep/g) ?? []).length, 2, "the first ask and the one retry both carry the ledger");
  const tuner = read("src/lib/un/sop-tuner.ts");
  const part = tuner.slice(tuner.indexOf("// ---- what the tuner remembers"), tuner.indexOf("// ---- what the tuner is shown"));
  assert.doesNotMatch(part, /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/);
});
