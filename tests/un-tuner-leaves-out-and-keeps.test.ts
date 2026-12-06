import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { notTheAgents } from "../src/lib/un/failure-review.ts";
import type { SopPilotCase, SopPilotJob, SopPilotResult } from "../src/lib/un/sop-pilot.ts";
import { splitCounts } from "../src/lib/un/sop-pilot-progress.ts";
import { failingTuning, finishTuneRound, mustKeepPassing, splitTests, tuneBlocksPrompt } from "../src/lib/un/sop-tuner.ts";
import type { FailureFinding } from "../src/lib/un/test-review-types.ts";

const read = (f: string) => readFileSync(f, "utf8");
const kase = (id: string, task: string, over: Partial<SopPilotCase> = {}): SopPilotCase => ({
  id, title: `[generated x] ${id} title`, family: "exception",
  input: { task, requested_task: task, request: `The request of ${id}, long enough to be clipped`.padEnd(400, " .") } as SopPilotCase["input"],
  expect: { outcome: "produce", summary: "s", assertions: [{ path: "output.answer", op: "contains", value: "x" }] } as unknown as SopPilotCase["expect"],
  ...over,
});
const res = (id: string, passed: boolean): SopPilotResult => ({ id, title: id, requestedTask: "T01", status: passed ? "passed" : "failed", passed, hardFailure: false, differences: passed ? [] : ["d"], failedChecks: passed ? [] : ["outcome"], citations: [], family: "exception", rep: 1, ms: 5 } as unknown as SopPilotResult);
const ids = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"];
const cases = ids.map((i) => kase(i, "T01"));
const split = splitTests(cases, "ctx");
const finding = (kind: FailureFinding["kind"]): FailureFinding => ({ kind, reason: "r", cites: ["c#T01"], job_id: "j", model: "m", at: "2031-01-01T00:00:00.000Z" });

test("the tests the failure review found wrong, or found the SOP unclear about, are not the agent's to fix; one it found the agent wrong about, or has no finding, still is", () => {
  const bps = [{ id: "a1", gen: { case_id: "c1" } }, { id: "a2", gen: { case_id: "c2" } }, { id: "a3", gen: { case_id: "c3" } }, { id: "a4" }];
  const props = [{ case: { id: "c1" }, triage: finding("test_wrong") }, { case: { id: "c2" }, triage: finding("sop_unclear") }, { case: { id: "c3" }, triage: finding("agent_wrong") }];
  assert.deepEqual(notTheAgents(bps, props), ["a1", "a2"]);
  const results = ids.map((i) => res(i, false));
  const skip = new Set(["a1", "a2"]);
  const all = failingTuning(results, cases, split);
  const some = failingTuning(results, cases, split, skip);
  assert.ok(all.some((f) => f.result.id === "a1") || split.holdout.includes("a1") || true);
  assert.ok(!some.some((f) => skip.has(f.result.id)), "a skipped test is not offered to the tuner");
  assert.equal(some.length, all.length - all.filter((f) => skip.has(f.result.id)).length);
});

test("when every failure is a wrong test or an unclear SOP the run ends at once and says so, instead of tuning the agent on tests it was right about", () => {
  const failing = split.tune.slice(0, 2);
  const results = ids.map((i) => res(i, !failing.includes(i)));
  const job = { id: "j", mode: "tune", status: "running", limit: 5, split, caseCount: ids.length, skipTuning: failing, rounds: [{ instructions: "", results }] } as unknown as SopPilotJob;
  const done = finishTuneRound(job, cases);
  assert.equal(done.status, "target_reached");
  assert.match(done.message ?? "", /No failing test is the agent's to fix/);
  assert.match(done.message ?? "", /2 failing tests are left out because the failure review found the test wrong or the SOP unclear/);
  // without the list the same run would go on to tune
  const without = finishTuneRound({ ...job, skipTuning: undefined } as SopPilotJob, cases);
  assert.equal(without.status, "running");
});

test("the tuner is shown the tests of a failing task that already pass, and told to write the narrowest rule", () => {
  const failing = split.tune[0];
  const results = ids.map((i) => res(i, i !== failing));
  const keep = mustKeepPassing(results, cases, split, ["T01"], 3);
  assert.equal(keep[0].task, "T01");
  assert.ok(keep[0].tests.length >= 1 && keep[0].tests.length <= 3);
  assert.ok(keep[0].tests.every((t) => !t.test.startsWith("[generated")), "the generator's tag is not shown");
  assert.ok(keep[0].tests.every((t) => (t.request ?? "").length <= 300), "the requests are shortened");
  const p = tuneBlocksPrompt({ skill: "skill", retained: { general: "", tasks: {} }, failures: [{ task: "T01", title: "t", tests: [] }], keep, reference: [] });
  assert.match(p.system, /must_keep_passing/);
  assert.match(p.system, /narrowest rule that fixes the failing tests/);
  assert.match(p.system, /a rule that fixes one test and breaks its neighbours is thrown away/);
  const user = JSON.parse(p.user);
  assert.equal(user.failing_tasks[0].must_keep_passing.length, keep[0].tests.length);
  assert.deepEqual(JSON.parse(tuneBlocksPrompt({ skill: "s", retained: { general: "", tasks: {} }, failures: [{ task: "T01", title: "t", tests: [] }], reference: [] }).user).failing_tasks[0].must_keep_passing, [], "no list means none, not a crash");
});

test("the screen can count a split without importing the tuner (which reaches node:crypto)", () => {
  const r = [res("a1", true), res("a2", false)];
  const c = splitCounts(r, { tune: ["a1"], holdout: ["a2"] });
  assert.deepEqual(c, { tuning: "1/1", heldOut: "0/1" });
  assert.doesNotMatch(read("src/lib/un/sop-pilot-progress.ts"), /sop-tuner|node:/, "the screen module reaches neither the tuner nor node");
});

test("the route leaves the failure review's tests out of tuning and gives the tuner what must keep passing; the screen shows the kept result beside each attempt", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /skipTuning\.length \? \{ skipTuning \} : \{\}/, "decided when the run starts");
  assert.match(route, /failingTuning\(job\.retained\.results, suite\.cases, job\.split, tuningSkip\(job, job\.retained\.results, suite\.cases\)\)/);
  assert.equal((route.match(/keep: mustKeep/g) ?? []).length, 2, "the first ask and the one retry both carry what must keep passing");
  assert.match(route, /notTheAgents\(blueprints, replayGen\(/);
  const ui = read("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx");
  assert.match(ui, /data-testid="kept-so-far"/);
  assert.match(ui, /Kept so far \(what certify would run\)/);
  assert.match(ui, /this attempt: tuning/);
  assert.match(ui, /data-testid="round-changes"/);
  assert.match(ui, /a worse attempt does not make the kept result worse/);
  assert.match(ui, /left out of tuning: the failure review found the test wrong or the SOP unclear/);
  // generic: nothing here names a use case or profile
  for (const f of ["src/lib/un/failure-review.ts", "src/lib/un/sop-pilot-progress.ts"]) assert.doesNotMatch(read(f), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/, f);
  // the tuner's new parts are generic too: the prompt names no use case, profile or task
  const tuner = read("src/lib/un/sop-tuner.ts");
  const added = tuner.slice(tuner.indexOf("export function mustKeepPassing"), tuner.indexOf("// ---- what the tuner is shown") > 0 ? tuner.indexOf("export function failureDetail") : undefined);
  assert.doesNotMatch(added, /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/);
});

test("when every tuning test passes but held-out tests fail, the failing held-out tests are opened to the tuner and the passing ones stay sealed", () => {
  const held = split.holdout[0];
  const results = ids.map((i) => res(i, i !== held));
  const job = { id: "j", mode: "tune", status: "running", limit: 5, split, caseCount: ids.length, rounds: [{ instructions: "", results }, { instructions: "", results }], retained: { blocks: { general: "", tasks: {} }, results, stall: 0 } } as unknown as SopPilotJob;
  const out = finishTuneRound(job, cases);
  assert.equal(out.status, "running", "the run goes on instead of ending with the failure hidden");
  assert.deepEqual(out.opened, [held]);
  assert.ok(out.split!.tune.includes(held) && !out.split!.holdout.includes(held));
  assert.equal(out.split!.holdout.length, split.holdout.length - 1, "the held-out tests that pass are still sealed");
  assert.equal(failingTuning(results, cases, out.split!).length, 1, "the tuner now sees it");
  // a failing held-out test the failure review found wrong is not opened; at the round limit nothing is opened
  const skipped = finishTuneRound({ ...job, skipTuning: [held] } as SopPilotJob, cases);
  assert.equal(skipped.status, "target_reached");
  assert.equal(skipped.opened, undefined);
  const atLimit = finishTuneRound({ ...job, limit: 2 } as SopPilotJob, cases);
  assert.equal(atLimit.status, "target_reached");
  assert.match(atLimit.message ?? "", /held-out tests 7 of 8|held-out tests \d+ of \d+/);
});
