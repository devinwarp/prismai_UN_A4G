import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { goalSetHash, planReview, replayReviews } from "../src/lib/un/goal-judge.ts";

const goals = (text: string) => [{ id: "C2", text, criterion: "human_final_approval" as const, scope: "all" as const }];
const judgment = [{ test_id: "t1", met: false, goals: [], reason: "x" }];

test("the model can judge again while the first judgments wait for approval, and the review then carries the new checks; once approved it cannot", () => {
  const first = replayReviews([]);
  const a = planReview(first, { type: "judge", pilot_id: "p", model: "m", judgments: judgment, goals: goals("old wording") }, "u");
  assert.ok(a.ok);
  const entry = (kind: string, payload: unknown, seq: number) => ({ seq, kind, at: "2026-12-02T00:00:00.000Z", actor: "u", payload, prev_hash: "", hash: String(seq) });
  const s1 = replayReviews([entry("judged", (a as { payload: unknown }).payload, 1)] as never);
  const b = planReview(s1, { type: "judge", pilot_id: "p", model: "m", judgments: [{ ...judgment[0], met: true }], goals: goals("new wording") }, "u");
  assert.ok(b.ok, "a waiting review can be judged again");
  const s2 = replayReviews([entry("judged", (a as { payload: unknown }).payload, 1), entry("judged", (b as { payload: unknown }).payload, 2)] as never);
  assert.equal(s2.reviews.p.goal_set?.hash, goalSetHash(goals("new wording")));
  assert.notEqual(goalSetHash(goals("old wording")), goalSetHash(goals("new wording")));
  const s3 = replayReviews([entry("judged", (a as { payload: unknown }).payload, 1), entry("approved", { pilot_id: "p", approver: "x", overrides: [], hash: "h", by: "u" }, 2)] as never);
  const c = planReview(s3, { type: "judge", pilot_id: "p", model: "m", judgments: judgment, goals: goals("new wording") }, "u");
  assert.equal(c.ok, false, "an approved review has to be withdrawn first");
});

test("the Pilot page offers Judge again on a waiting review and says when the review used older checks", () => {
  const ui = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/GoalReview.tsx", "utf8");
  assert.match(ui, /data-testid="judge-again"/);
  assert.match(ui, /data-testid="goals-stale"/);
  assert.match(ui, /!review\.approved && mayRun/);
  const page = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/page.tsx", "utf8");
  assert.match(page, /checksHash=\{checksHash\}/);
  const ar = readFileSync("src/lib/un/i18n/pilot-ar.ts", "utf8");
  for (const k of ["gr.again", "gr.again.confirm", "gr.stale"]) assert.ok(ar.includes(`"${k}"`), k);
});

test("judging again keeps the judgments before it: the page lists every version and shows the latest", () => {
  const page = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/page.tsx", "utf8");
  assert.match(page, /history=\{judgedBefore\}/);
  assert.match(page, /e\.kind === "judged"/);
  assert.match(readFileSync("src/app/admin/federal/use-cases/[id]/pilot/GoalReview.tsx", "utf8"), /data-testid="judgment-versions"/);
});
