import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { judgeTests, type ChatFn } from "../src/lib/un/goal-judge.ts";
import type { EntityGoal } from "../src/lib/un/goals.ts";
import { checkJudgeBudget, DEFAULT_DAY_CALLS, DEFAULT_RUN_CALLS, JUDGE_CALLS_PER_TEST, judgeCallsSince, limitsToday, plannedJudgeCalls } from "../src/lib/un/sop-pilot-budget.ts";

const base = { run: DEFAULT_RUN_CALLS, day: DEFAULT_DAY_CALLS };
const GOALS: EntityGoal[] = [{ id: "G1", text: "Answer correctly the first time", criterion: "accuracy" }];
const day = Date.UTC(2026, 11, 6);
const judged = (at: string, calls: (number | undefined)[]) => ({ kind: "judged", at, payload: { judgments: calls.map((c, i) => ({ test_id: `t${i}`, usage: c === undefined ? undefined : { total: { calls: c } } })) } });

test("judge budget: the plan is the most the judge can call, and a real pass never goes past it", async () => {
  // the worst case: every reply is unreadable, so each judged test is asked twice
  let calls = 0;
  const chat: ChatFn = async () => { calls++; return "not json"; };
  const tests = Array.from({ length: 12 }, (_, i) => ({ test_id: `t${i}`, title: `T${i}`, expect: [], summary: "s" }));
  await judgeTests(chat, GOALS, tests);
  assert.equal(calls, plannedJudgeCalls(tests.length));
  assert.equal(JUDGE_CALLS_PER_TEST, 2);
  assert.equal(plannedJudgeCalls(0), 0);
  assert.equal(plannedJudgeCalls(-3), 0);
});

test("judge budget: the day's figure counts the calls of today's judging, not other days or other entries", () => {
  const entries = [
    judged("2026-12-06T08:00:00Z", [1, 2, 1]),
    judged("2026-12-05T23:59:00Z", [5, 5]), // yesterday
    { kind: "approved", at: "2026-12-06T09:00:00Z", payload: { judgments: [{ usage: { total: { calls: 9 } } }] } }, // not a judging pass
    judged("2026-12-06T10:00:00Z", [2, undefined]), // a judgment without usage counts nothing
    { kind: "judged", at: "2026-12-06T11:00:00Z", payload: null },
  ];
  assert.equal(judgeCallsSince(entries, day), 6);
  assert.equal(judgeCallsSince([], day), 0);
});

test("judge budget: a raise made on a run today applies to judging that day, and never lowers the host's limits", () => {
  assert.deepEqual(limitsToday(base, []), base);
  assert.deepEqual(limitsToday(base, [{}, { limits: { run: 2000, day: 6000 } }, { limits: { run: 300, day: 700 } }]), { run: 2000, day: 6000 });
  assert.deepEqual(limitsToday({ run: 5000, day: 15000 }, [{ limits: { run: 2000, day: 6000 } }]), { run: 5000, day: 15000 });
});

test("judge budget: a pass over the run limit or the day's limit is refused with the reason, one inside both goes ahead", () => {
  assert.deepEqual(checkJudgeBudget({ dayCalls: 0, planned: 98, limits: base }), { ok: true });
  const run = checkJudgeBudget({ dayCalls: 0, planned: base.run + 2, limits: base });
  assert.ok(!run.ok && run.scope === "run" && /more than the limit of 200/.test(run.message));
  // the pilot's calls and the judge's together decide the day
  const dayOver = checkJudgeBudget({ dayCalls: 560, planned: 98, limits: base });
  assert.ok(!dayOver.ok && dayOver.scope === "day" && /560 of its 600/.test(dayOver.message));
  assert.deepEqual(checkJudgeBudget({ dayCalls: 560, planned: 40, limits: base }), { ok: true });
});

test("judge budget: the judge route checks the budget before the first model call, the store counts judging in the day, and judging follows the day's raised limits", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/pilot/goals/route.ts", "utf8");
  const check = route.indexOf("checkJudgeBudget(");
  assert.ok(check > 0 && check < route.indexOf("await judgeTests("), "the check comes before judging");
  assert.match(route, /plannedJudgeCalls\(/);
  assert.match(route, /status: 429/);
  const store = readFileSync("src/lib/un/sop-pilot-store.ts", "utf8");
  assert.match(store, /from\("un_goal_review_log"\)[^;]*eq\("kind", "judged"\)/);
  assert.match(store, /judgeCallsSince\(/);
  assert.match(store, /export async function dayLimits/);
});
