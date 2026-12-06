import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MODE_WORDS, planJudge, planRuns, startBody, type JudgeTarget, type Probe } from "../src/lib/un/run-all.ts";

const read = (f: string) => readFileSync(f, "utf8");
const ok = (profile: string, need: number, over: Partial<Extract<Probe, { ok: true }>> = {}): Probe => ({ profile, ok: true, tests: Math.round(need / 2), need, limit_run: 200, limit_day: 600, day_calls: 0, ...over });
const no = (profile: string, reason: string): Probe => ({ profile, ok: false, reason });

test("the plan says which profiles are ready, why the others are not, and what the lot would cost", () => {
  const plan = planRuns([ok("A", 98), ok("B", 50), no("C", "Approve the test set on the Tests page first.")]);
  assert.equal(plan.ready, 2);
  assert.equal(plan.total, 148);
  assert.deepEqual(plan.rows.map((r) => [r.profile, r.ready]), [["A", true], ["B", true], ["C", false]]);
  assert.equal(plan.rows[2].reason, "Approve the test set on the Tests page first.");
  assert.equal(plan.raiseDayTo, null, "148 calls fit under 600 a day");
  assert.deepEqual(plan.raiseRun, []);
});

test("a limit that is too low is said before anything starts: the daily one for the lot, the per-run one for the profile that passes it", () => {
  const plan = planRuns([ok("A", 494), ok("B", 98), ok("C", 120, { day_calls: 100 })]);
  assert.equal(plan.total, 712);
  assert.equal(plan.raiseDayTo, 100 + 712 + 10, "what is already spent today counts");
  assert.deepEqual(plan.raiseRun, ["A"], "only the 494-call run passes the 200 a run");
  assert.equal(planRuns([]).ready, 0);
  assert.equal(planRuns([no("A", "x")]).raiseDayTo, null);
});

test("a start asks for higher limits only when the plan needs them and a person who may raise them is the one starting", () => {
  const plan = planRuns([ok("A", 494), ok("B", 98)]);
  const a = startBody({ mode: "tune", profile: "A", need: 494, plan, raise: true });
  assert.deepEqual(a, { action: "start", mode: "tune", profile: "A", rounds: 5, limit_run: 494, ...(plan.raiseDayTo !== null ? { limit_day: plan.raiseDayTo } : {}) });
  const noRaise = startBody({ mode: "tune", profile: "A", need: 494, plan, raise: false });
  assert.equal("limit_run" in noRaise, false, "someone who may not raise the limit asks for nothing");
  const fits = planRuns([ok("A", 98), ok("B", 98)]);
  const plain = startBody({ mode: "pilot", profile: "A", need: 98, plan: fits, raise: true });
  assert.deepEqual(plain, { action: "start", mode: "pilot", profile: "A" }, "nothing to raise, nothing asked");
  assert.equal("rounds" in plain, false, "only a tuning run has rounds");
});

test("judging covers the profiles with a report that was not judged, and leaves alone the ones with no report, a judgment waiting for a person, or one already approved", () => {
  const t: JudgeTarget[] = [
    { profile: "A", pilotId: "p1", state: "not_judged" },
    { profile: "B", pilotId: null, state: "no_report" },
    { profile: "C", pilotId: "p3", state: "waiting_for_approval" },
    { profile: "D", pilotId: "p4", state: "approved" },
  ];
  const plan = planJudge(t);
  assert.equal(plan.ready, 1);
  assert.deepEqual(plan.rows.filter((r) => r.ready).map((r) => r.profile), ["A"]);
  assert.match(plan.rows[1].reason ?? "", /run certify first/);
  assert.match(plan.rows[2].reason ?? "", /waiting for a person to approve/);
  assert.match(plan.rows[3].reason ?? "", /approved/);
  assert.equal(plan.total, 0, "a judgment is not a pilot run");
  assert.deepEqual(Object.keys(MODE_WORDS).sort(), ["certify", "judge", "pilot", "resume", "tune"]);
});

test("the dry run of a start comes before the limit check and starts nothing; the page shows the master control for an SOP use case with more than one profile; the panel plans, then confirms, then starts each profile the ordinary way", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  const dry = route.indexOf("body.dry_run === true");
  assert.ok(dry > route.indexOf("const need = plannedRunCalls(mode") && dry < route.lastIndexOf("if (need > limits.run)"), "after the checks and the size, before the limit refusal");
  assert.match(route, /day_calls: await daySpentCalls\(scope\.orgId, scope\.useCaseId\)/);
  const page = read("src/app/admin/federal/use-cases/[id]/pilot/page.tsx");
  assert.match(page, /!reference && profiles\.length > 1 && <RunAllPanel/);
  assert.match(page, /state: !r \? "not_judged" : r\.approved \? "approved" : "waiting_for_approval"/);
  const panel = read("src/app/admin/federal/use-cases/[id]/pilot/RunAllPanel.tsx");
  for (const id of ["all-baseline", "all-tune", "all-certify", "all-judge"]) assert.match(panel, new RegExp(`testid: "${id}"`), id);
  for (const id of ["run-all-plan", "run-all-go", "run-all-outcomes"]) assert.match(panel, new RegExp(`data-testid="${id}"`), id);
  assert.match(panel, /dry_run: true/);
  assert.match(panel, /nothing starts until you confirm/);
  assert.match(panel, /startBody\(\{ mode, profile: rows\[i\]\.profile, need, plan: p, raise: mayRaise \}\)/);
  assert.match(panel, /pilot\/goals/);
  // generic: nothing here names a use case or a profile
  for (const f of ["src/lib/un/run-all.ts", "src/app/admin/federal/use-cases/[id]/pilot/RunAllPanel.tsx"]) assert.doesNotMatch(read(f), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/, f);
});

test("a profile certified for the tests approved now is left out of the master baseline, tuning and certify; it comes back when its tests change", async () => {
  const { isSettled, SETTLED_WHY } = await import("../src/lib/un/run-all.ts");
  assert.equal(isSettled({ certified: { testHash: "h1" }, approvedHash: "h1", draft: false }), true, "certified for the set approved now");
  assert.equal(isSettled({ certified: { testHash: "h1" }, approvedHash: "h2", draft: false }), false, "a new test or a top-up made the approved set a different one");
  assert.equal(isSettled({ certified: { testHash: "h1" }, approvedHash: "h1", draft: true }), false, "a set that is being changed is not settled");
  assert.equal(isSettled({ certified: null, approvedHash: "h1", draft: false }), false, "never certified");
  assert.equal(isSettled({ certified: { testHash: "h1" }, approvedHash: null, draft: false }), false);
  assert.match(SETTLED_WHY, /already certified for its current tests/);
  assert.match(SETTLED_WHY, /Its own buttons still work/);
  const panel = read("src/app/admin/federal/use-cases/[id]/pilot/RunAllPanel.tsx");
  assert.match(panel, /const settled = new Set\(judge\.filter\(\(t\) => t\.settled\)\.map\(\(t\) => t\.profile\)\)/);
  assert.match(panel, /if \(settled\.has\(profile\)\) return \{ profile, ok: false, reason: SETTLED_WHY \}/, "it is not asked, so it is never planned");
  const page = read("src/app/admin/federal/use-cases/[id]/pilot/page.tsx");
  assert.match(page, /j\.mode === "certify" && j\.status === "certified" && !!j\.reportId/);
  assert.match(page, /isSettled\(\{ certified: cert \? \{ testHash: cert\.testHash \} : null, approvedHash: set\.approved\?\.hash \?\? null, draft: set\.draft \}\)/);
  assert.doesNotMatch(read("src/lib/un/run-all.ts"), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/);
});
