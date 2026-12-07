import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { SopPilotCase, SopPilotJob, SopPilotResult } from "../src/lib/un/sop-pilot.ts";
import {
  MAX_BLOCK_CHARS, MAX_GUIDANCE, fitBlock, applyVerdicts, assembleBlocks, failureDetail, failingTuning, finishTuneRound, instructionsFor, mergeProposal, parseBlocks, retainedGuidance, splitTests, tuneBlocksPrompt, verifyChanges,
} from "../src/lib/un/sop-tuner.ts";

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

const kase = (id: string, task: string, over: Partial<SopPilotCase> = {}): SopPilotCase => ({
  id, title: `[generated x] ${id}`, family: "happy_path",
  input: { task, requested_task: task, request: `request ${id}` } as SopPilotCase["input"],
  expect: { outcome: "ok", summary: "s", assertions: [{ path: "output.answer", op: "exists" }] } as unknown as SopPilotCase["expect"],
  ...over,
});
const res = (id: string, passed: boolean, hard = false): SopPilotResult => ({ id, title: id, requestedTask: "T", status: passed ? "passed" : "failed", passed, hardFailure: hard, differences: passed ? [] : ["d"], failedChecks: passed ? [] : ["ok"], citations: [] });

const cases = [...["a1", "a2", "a3", "a4", "a5", "a6"].map((i) => kase(i, "T01")), ...["b1", "b2", "b3"].map((i) => kase(i, "T02")), kase("auth1", "T01", { family: "authority" as SopPilotCase["family"] })];

test("guidance is blocks per task; a case is given only the general text and its own task's block", () => {
  const b = parseBlocks("## General\nbe brief\n\n## T01\nrule one\n\n## T02\nrule two");
  assert.deepEqual(b, { general: "be brief", tasks: { T01: "rule one", T02: "rule two" } });
  assert.equal(parseBlocks(assembleBlocks(b)).tasks.T02, "rule two");
  const t1 = instructionsFor(assembleBlocks(b), "T01");
  assert.match(t1, /be brief/); assert.match(t1, /rule one/); assert.doesNotMatch(t1, /rule two/);
  assert.deepEqual(parseBlocks("old free text"), { general: "old free text", tasks: {} }, "guidance from before blocks is general");
  assert.deepEqual(parseBlocks(""), { general: "", tasks: {} });
});

test("the split is stable, holds out a share of tasks with four or more tests, and keeps authority tests in tuning", () => {
  const a = splitTests(cases, "ctx"), b = splitTests(cases, "ctx");
  assert.deepEqual(a, b);
  assert.equal(a.holdout.length, 1, "T01 has six tests: floor(6*0.3)=1; T02 has three: none held out");
  assert.ok(a.holdout[0].startsWith("a"));
  assert.ok(a.tune.includes("auth1"));
  assert.equal(a.tune.length + a.holdout.length, cases.length);
  assert.ok(new Set([...a.tune, ...a.holdout]).size === cases.length);
});

test("a rewritten block is kept only if it fixes a failing tuning test and breaks nothing, tuning or held-out", () => {
  const split = { tune: ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3", "auth1"], holdout: ["a6"] };
  const retained = [res("a1", false), res("a2", true), res("a6", true), res("b1", true)];
  const run = (round: SopPilotResult[]) => verifyChanges({ retained, round, changed: ["T01"], cases, split })[0];
  assert.equal(run([res("a1", true), res("a2", true), res("a6", true), res("b1", true)]).verdict, "kept");
  assert.equal(run([res("a1", false), res("a2", true), res("a6", true), res("b1", true)]).verdict, "reverted", "fixes nothing");
  const broke = run([res("a1", true), res("a2", false), res("a6", true), res("b1", true)]);
  assert.equal(broke.verdict, "reverted"); assert.deepEqual(broke.broke, ["a2"]);
  const held = run([res("a1", true), res("a2", true), res("a6", false), res("b1", true)]);
  assert.equal(held.verdict, "reverted"); assert.deepEqual(held.heldOutBroke, ["a6"]);
  assert.equal(run([res("a1", true), res("a2", true, true), res("a6", true), res("b1", true)]).verdict, "reverted", "a new hard failure counts as breaking even if the flag says passed");
  assert.equal(run([res("a1", true), res("a2", true), res("a6", true), res("b1", false)]).verdict, "kept", "another task's result is not this change's to answer for");
});

test("only failing tasks may change, blocks are bounded, and the whole stays within its limit", () => {
  const retained = { general: "", tasks: { T01: "old1", T02: "old2" } };
  const m = mergeProposal(retained, { tasks: { T01: "new1", T02: "new2", T09: "x" } }, ["T01"]);
  assert.ok(m.ok);
  if (m.ok) { assert.deepEqual(m.changed, ["T01"]); assert.equal(m.candidate.tasks.T02, "old2"); assert.ok(m.ignored.some((i) => i.task === "T02")); assert.ok(m.ignored.some((i) => i.task === "T09")); }
  assert.equal(mergeProposal(retained, { tasks: { T01: "old1" } }, ["T01"]).ok, false, "no change is nothing usable");
  assert.equal(mergeProposal(retained, { tasks: { T01: "x".repeat(MAX_BLOCK_CHARS + 1) } }, ["T01"]).ok, false);
  assert.equal(mergeProposal(retained, null, ["T01"]).ok, false);
  const ids = ["T01", "T02", "T03", "T04", "T05", "T06"];
  const big = { general: "", tasks: Object.fromEntries(ids.map((t) => [t, "a".repeat(MAX_BLOCK_CHARS)])) };
  const over = mergeProposal(big, { tasks: Object.fromEntries(ids.map((t) => [t, "d".repeat(MAX_BLOCK_CHARS - 1)])) }, ids);
  assert.equal(over.ok, false, "a full guidance cannot take rewrites that would pass the limit");
  assert.equal(MAX_GUIDANCE, 5000);
});

test("kept blocks replace, reverted blocks go back, and the stall counter counts rounds that kept nothing", () => {
  const retained = { blocks: { general: "", tasks: { T01: "old" } }, results: [res("a1", false), res("b1", true)], stall: 0 };
  const candidate = { general: "", tasks: { T01: "new" } };
  const kept = applyVerdicts({ retained, candidate, round: [res("a1", true), res("b1", false)], changes: [{ task: "T01", verdict: "kept", fixed: ["a1"], broke: [], heldOutBroke: [] }], cases });
  assert.equal(kept.blocks.tasks.T01, "new"); assert.equal(kept.stall, 0);
  assert.equal(kept.results.find((r) => r.id === "a1")!.passed, true);
  assert.equal(kept.results.find((r) => r.id === "b1")!.passed, true, "another task's result is not replaced");
  const back = applyVerdicts({ retained, candidate, round: [res("a1", false)], changes: [{ task: "T01", verdict: "reverted", fixed: [], broke: [], heldOutBroke: [] }], cases });
  assert.equal(back.blocks.tasks.T01, "old"); assert.equal(back.stall, 1);
});

test("the tuner is shown failing tuning tests only, never a held-out test", () => {
  const split = { tune: ["a1", "b1"], holdout: ["a6"] };
  const f = failingTuning([res("a1", false), res("a6", false), res("b1", true)], cases, split);
  assert.deepEqual(f.map((x) => x.test.id), ["a1"]);
  const detail = failureDetail(f[0], "reply was not JSON");
  const prompt = tuneBlocksPrompt({ skill: "SKILL", retained: { general: "", tasks: { T01: "cur" } }, failures: [{ task: "T01", title: "Task one", tests: [detail] }], reference: {} });
  assert.match(prompt.user, /request a1/); assert.doesNotMatch(prompt.user, /request a6/);
  assert.match(prompt.user, /reply was not JSON/);
  assert.match(prompt.system, new RegExp(`${MAX_BLOCK_CHARS} characters`));
});

const job = (over: Partial<SopPilotJob>): SopPilotJob => ({ id: "j", status: "running", mode: "tune", limit: 6, rounds: [], caseCount: 3, split: { tune: ["a1", "a2", "b1"], holdout: [] }, ...over } as SopPilotJob);
const c3 = [kase("a1", "T01"), kase("a2", "T01"), kase("b1", "T02")];

test("the baseline round becomes the retained guidance; a clean baseline ends the run", () => {
  const clean = finishTuneRound(job({ rounds: [{ instructions: "## T01\nr", results: [res("a1", true), res("a2", true), res("b1", true)] }] }), c3);
  assert.equal(clean.status, "target_reached"); assert.deepEqual(clean.retained?.blocks.tasks, { T01: "r" });
  const dirty = finishTuneRound(job({ rounds: [{ instructions: "", results: [res("a1", false), res("a2", true), res("b1", true)] }] }), c3);
  assert.equal(dirty.status, "running"); assert.equal(dirty.retained?.stall, 0);
});

test("two rounds in a row that keep nothing stop the run, and a round that errors fails it", () => {
  let j = finishTuneRound(job({ rounds: [{ instructions: "", results: [res("a1", false), res("a2", true), res("b1", true)] }] }), c3);
  for (let i = 0; i < 2; i++) {
    j = { ...j, rounds: [...j.rounds, { instructions: "## T01\nnew" + i, results: [res("a1", false), res("a2", true), res("b1", true)], proposal: { T01: "new" + i } }] };
    j = finishTuneRound(j, c3);
  }
  assert.equal(j.status, "round_limit"); assert.match(j.message ?? "", /No change could be verified/);
  assert.equal(j.rounds.at(-1)!.changes?.[0].verdict, "reverted");
  const bad = finishTuneRound(job({ rounds: [{ instructions: "", results: [{ ...res("a1", false), status: "error" }, res("a2", true), res("b1", true)] }] }), c3);
  assert.equal(bad.status, "error");
});

test("retained guidance is what the last tune run kept, else what the first tuner's best round used", () => {
  assert.equal(retainedGuidance(undefined, "x"), "");
  assert.equal(retainedGuidance(job({ retained: { blocks: { general: "", tasks: { T01: "r" } }, results: [], stall: 0 } }), "x"), "## T01\nr");
  assert.equal(retainedGuidance(job({}), "best"), "best");
});

test("the route runs the tuner as a process: blocks per task at a case, a verified round end, a split at start, guidance carried past a certify", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /guidance: round\.instructions/);
  assert.match(read("src/lib/un/sop-serve.ts"), /instructions: instructionsFor\(a\.guidance, task\.id\)/);
  assert.match(route, /job\.mode === "tune" && job\.split \? finishTuneRound\(grown, suite\.cases\) : finishBatch\(grown\)/);
  assert.match(route, /splitTests\(suite\.cases, suite\.context\.hash\)/);
  assert.match(route, /failingTuning\(job\.retained\.results, suite\.cases, job\.split, tuningSkip\(job, job\.retained\.results, suite\.cases\)\)/, "the tests the failure review found wrong, and a task given up on, are left out");
  assert.match(route, /previous\.mode === "certify" \? \(previous\.rounds\[0\]\?\.instructions/);
});

test("a block over its limit is refused with its length, and on the retry cut back to its last whole sentence", () => {
  const sentence = "Return a query when the evidence is missing. ";
  const long = sentence.repeat(Math.ceil((MAX_BLOCK_CHARS + 200) / sentence.length));
  const retained = { general: "", tasks: {} as Record<string, string> };
  const first = mergeProposal(retained, { tasks: { T04: long } }, ["T04"]);
  assert.equal(first.ok, false);
  assert.match((first as { why: string }).why, new RegExp(`it was ${long.trim().length}`));
  const second = mergeProposal(retained, { tasks: { T04: long } }, ["T04"], { cutOverlong: true });
  assert.equal(second.ok, true);
  const block = (second as { candidate: { tasks: Record<string, string> } }).candidate.tasks.T04;
  assert.ok(block.length <= MAX_BLOCK_CHARS && block.endsWith("."), "cut at a sentence end within the limit");
  assert.equal(fitBlock("x".repeat(MAX_BLOCK_CHARS + 50)), null, "no sentence end in the first half: nothing is made up");
  assert.equal(fitBlock("short."), "short.");
});
