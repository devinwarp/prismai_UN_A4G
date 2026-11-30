import assert from "node:assert/strict";
import test from "node:test";
import { adoptTargets, adoptTests, buildTargetsEntry, buildTestsEntry, isLive, sharingOf, targetsFit, tasksOf, testsFit, type LibraryEntry, type LibrarySource } from "../src/lib/un/library.ts";
import type { EntityGoal } from "../src/lib/un/goals.ts";
import type { GenCase } from "../src/lib/un/testgen.ts";
import { planTargets, replayTargets, type Target } from "../src/lib/un/targets.ts";

const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const source: LibrarySource = { country: "UAE", entity: "Health Authority", use_case_id: "u1", use_case_ext: "UC09", use_case_title: "Recruitment", profile: "Screening Analyst", context_hash: H1 };
const goalsSrc: EntityGoal[] = [{ id: "G1", text: "Fast hiring", criterion: null }, { id: "G2", text: "Fair hiring", criterion: null }];
const t = (id: string, goal_id?: string, over: Partial<Target> = {}): Target => ({ id, ...(goal_id ? { goal_id } : { kind: "control" as const }), statement: `Statement ${id}`, comparator: "min", value: 90, unit: "percent", measured_by: "pilot", evidence: "pilot sample", ...over });
const targets = [t("T1", "G1"), t("T2", "G2"), t("T3")];
const tEntry = (): LibraryEntry => {
  const b = buildTargetsEntry({ source, goals: goalsSrc, approved: { targets } });
  assert.ok(b.ok);
  return { id: "11111111-aaaa", kind: "targets", title: b.title, source, payload: b.payload, published_by: "x", published_at: "2026-11-30T00:00:00Z", withdrawn_at: null, withdrawn_by: null, withdraw_reason: null };
};
const gc = (id: string, task: string, hash = H1): GenCase => ({ id, scenario_id: "s", skill_id: "k", family: "happy_path", title: id, gates: [], risk: { client_facing: false, affects_rights: false, irreversible: false }, input: { kind: "sop", task, requested_task: task, request: "r", context_hash: hash }, expect: { outcome: "produce", summary: "s", assertions: [] }, citations: [], confidence: "high", rationale: "why", model: "m" });
const testsEntry = (): LibraryEntry => {
  const b = buildTestsEntry({ source, cases: [gc("c1", "T01"), gc("c2", "T02"), gc("c3", "T09")] });
  assert.ok(b.ok);
  return { id: "22222222-bbbb", kind: "tests", title: b.title, source, payload: b.payload, published_by: "x", published_at: "2026-11-30T00:00:00Z", withdrawn_at: null, withdrawn_by: null, withdraw_reason: null };
};

test("the latest sharing row of a country wins and an unlisted country has not allowed sharing", () => {
  const s = sharingOf([{ country: "UAE", allowed: true, set_by: "a", at: "2026-11-01T00:00:00Z" }, { country: "UAE", allowed: false, set_by: "a", at: "2026-11-02T00:00:00Z" }, { country: "SG", allowed: true, set_by: "a", at: "2026-11-01T00:00:00Z" }]);
  assert.equal(s.UAE, false);
  assert.equal(s.SG, true);
  assert.equal(s.EU, undefined);
});

test("only approved targets can be published, and only the goals they use travel with them", () => {
  assert.equal(buildTargetsEntry({ source, goals: goalsSrc, approved: null }).ok, false);
  const e = tEntry();
  const p = e.payload as { goals: EntityGoal[]; hash: string };
  assert.equal(p.goals.length, 2);
  const only = buildTargetsEntry({ source, goals: goalsSrc, approved: { targets: [t("T1", "G1")] } });
  assert.ok(only.ok && only.payload.goals.map((g) => g.id).join() === "G1");
});

test("a tests entry needs cases and a job profile", () => {
  assert.equal(buildTestsEntry({ source, cases: [] }).ok, false);
  assert.equal(buildTestsEntry({ source: { ...source, profile: undefined }, cases: [gc("c1", "T01")] }).ok, false);
});

test("adopting targets: same goal ids need no mapping, control targets always come, unmapped goals are an error", () => {
  const e = tEntry();
  const same = adoptTargets(e, goalsSrc);
  assert.ok(same.ok && same.targets.length === 3);
  const other: EntityGoal[] = [{ id: "L1", text: "Local goal", criterion: null }];
  const bad = adoptTargets(e, other);
  assert.ok(!bad.ok && /G1, G2/.test(bad.error));
  const mapped = adoptTargets(e, other, { G1: "L1", G2: "" });
  assert.ok(mapped.ok);
  assert.deepEqual(mapped.targets.map((x) => [x.id, x.goal_id ?? null]), [["T1", "L1"], ["T3", null]]);
  assert.deepEqual(mapped.skipped, ["T2"]);
  const wrong = adoptTargets(e, other, { G1: "nope", G2: "" });
  assert.ok(!wrong.ok && /not a goal of this entity/.test(wrong.error));
});

test("adopted targets pass the normal proposal check and arrive as a proposal, not an approval", () => {
  const other: EntityGoal[] = [{ id: "L1", text: "Local goal", criterion: null }];
  const a = adoptTargets(tEntry(), other, { G1: "L1", G2: "L1" });
  assert.ok(a.ok);
  const p = planTargets(replayTargets([]), { type: "propose", targets: a.targets, note: "Adopted" }, "u", other);
  assert.ok(p.ok && p.kind === "proposed");
});

test("targets fit: same use case with every goal present fits; no matching goal is different", () => {
  const e = tEntry();
  assert.equal(targetsFit(e, { ext_id: "UC09", entity: "Health Authority", goals: goalsSrc }).fit, "same");
  assert.equal(targetsFit(e, { ext_id: "UC09", entity: "Other", goals: [{ id: "L1", text: "x", criterion: null }] }).fit, "different");
  const part = targetsFit(e, { ext_id: "UC11", entity: "Other", goals: [goalsSrc[0]] });
  assert.equal(part.fit, "partial");
  assert.deepEqual(part.unmapped, ["G2"]);
});

test("tests fit: counts cases for tasks the profile has and compares the procedure fingerprint", () => {
  const e = testsEntry();
  const same = testsFit(e, { ext_id: "UC09", profile: "Screening Analyst", context_hash: H1, tasks: ["T01", "T02", "T09"] });
  assert.equal(same.fit, "same");
  const other = testsFit(e, { ext_id: "UC09", profile: "Screening Analyst", context_hash: H2, tasks: ["T01"] });
  assert.equal(other.fit, "partial");
  assert.equal(other.usable, 1);
  assert.ok(other.notes.some((n) => /different procedure/.test(n)));
  assert.equal(testsFit(e, { ext_id: "UC09", profile: "Screening Analyst", context_hash: H1, tasks: ["T77"] }).fit, "different");
});

test("adopting tests: new id, bound to the local procedure, only this profile's tasks, never twice", () => {
  const e = testsEntry();
  const first = adoptTests(e, { context_hash: H2, tasks: ["T01", "T02"], existing: new Set() });
  assert.equal(first.cases.length, 2);
  assert.ok(first.cases.every((c) => c.input.kind === "sop" && c.input.context_hash === H2));
  assert.ok(first.cases.every((c) => c.id.startsWith("lib-22222222-") && c.adopted_from?.entry === e.id && /Adopted from the library/.test(c.rationale)));
  assert.deepEqual(first.skipped.map((s) => s.id), ["c3"]);
  const again = adoptTests(e, { context_hash: H2, tasks: ["T01", "T02"], existing: new Set(first.cases.map((c) => c.id)) });
  assert.equal(again.cases.length, 0);
  assert.ok(again.skipped.some((s) => s.reason === "already adopted"));
  // the entry itself is untouched
  const src = (e.payload as { cases: GenCase[] }).cases[0].input;
  assert.ok(src.kind === "sop" && src.context_hash === H1);
});

test("tasks come from the required slots; a withdrawn entry is not live", () => {
  assert.deepEqual(tasksOf([{ slot: "sop:T01:happy_path" }, { slot: "sop:T01:authority" }, { slot: "sop:T02:happy_path" }, { slot: "gen:x" }, {}]), ["T01", "T02"]);
  assert.equal(isLive({ ...tEntry(), withdrawn_at: "2026-11-30T00:00:00Z" }), false);
  assert.equal(isLive(tEntry()), true);
});
