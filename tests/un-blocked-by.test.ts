import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { blockedBy } from "../src/lib/un/blocked-by.ts";
import { STAGE_IDS, type Journey, type ReasonCode, type StageState } from "../src/lib/un/journey.ts";
import { AR } from "../src/lib/un/i18n/dict.ts";

// fixtures: a journey whose stages are given by state (and the reason of the stage that waits)
const journey = (states: Partial<Record<(typeof STAGE_IDS)[number], [StageState, ReasonCode | null]>>): Journey => {
  const stages = STAGE_IDS.map((id, k) => ({ id, n: k + 1, group: "define" as const, state: states[id]?.[0] ?? "done", reason: states[id]?.[1] ?? null }));
  const waiting = stages.filter((s) => s.state === "needs_you" || s.state === "stopped");
  return { stages, done: stages.filter((s) => s.state === "done").length, waiting: waiting.length, next: waiting[0]?.id ?? null };
};

test("every stage done: nothing blocks", () => assert.deepEqual(blockedBy(journey({})), { state: "clear" }));
test("no journey (a row without one): no answer", () => assert.deepEqual(blockedBy(undefined), { state: "none" }));
test("a stage that waits on a person blocks, with the first such stage and its reason", () =>
  assert.deepEqual(blockedBy(journey({ tests: ["needs_you", "approve_tests"], pilot: ["not_yet", "tests_first"], approval: ["needs_you", "sign"] })), { state: "blocked", stage: "tests", reason: "approve_tests" }));
test("a stopped stage is reported as stopped", () =>
  assert.deepEqual(blockedBy(journey({ verdict: ["stopped", "no_go"] })), { state: "stopped", stage: "verdict", reason: "no_go" }));
test("only 'not yet' stages and no one to act: no answer, not 'clear'", () =>
  assert.deepEqual(blockedBy(journey({ production: ["not_yet", "needs_approval"] })), { state: "none" }));

test("the cell's strings have Arabic", () => {
  for (const k of ["bb.col", "bb.blocked", "bb.stopped", "bb.clear", "bb.none", "uc.sj.country"]) assert.ok(AR[k], k);
});

test("the dashboard adds no query of its own for the cell, and the header's country comes from the cached country-log read", () => {
  const panel = readFileSync("src/app/admin/federal/FederalPanel.tsx", "utf8");
  assert.ok(!/createAdminClient|\.from\(|loadRelease|fetch\(/.test(panel.slice(panel.indexOf("BlockedByCell({"))), "cell reads nothing");
  const lib = readFileSync("src/lib/un/blocked-by.ts", "utf8");
  assert.ok(!/import .*(store|supabase|release-cached)/.test(lib), "blocked-by is pure");
  const page = readFileSync("src/app/admin/federal/page.tsx", "utf8");
  assert.ok(!/loadRelease/.test(page), "the dashboard does not load a release per row");
  const layout = readFileSync("src/app/admin/federal/use-cases/[id]/layout.tsx", "utf8");
  assert.equal((layout.match(/loadEntityCountry\(/g) ?? []).length, 1);
});
