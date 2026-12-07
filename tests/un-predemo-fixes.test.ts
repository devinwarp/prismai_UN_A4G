import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { safeNext } from "../src/lib/safe-next.ts";
import { reportFileName } from "../src/lib/un/report-filename.ts";
import { emailInEntityDomain } from "../src/lib/un/country-roster.ts";
import { canCompareCountries, scopePeople } from "../src/lib/un/people-directory.ts";
import { entityMayReplace, type AssignmentRow } from "../src/lib/un/role-admin.ts";
import { callsCharged } from "../src/lib/un/sop-pilot-budget.ts";
import { reevaluate, settleEmptyBatch, type SopPilotCase, type SopPilotJob, type SopPilotResult } from "../src/lib/un/sop-pilot.ts";
import { summaryOf } from "../src/lib/un/sop-pilot-report.ts";
import { citedPassages } from "../src/lib/un/goal-judge.ts";
import { outageFallback, ScreenDemoOutage } from "../src/lib/un/sijil-screen-demo.ts";
import { thinTasks } from "../src/lib/un/testgen-focus.ts";

const src = (p: string) => readFileSync(p, "utf8");

// ---- P1: security ----------------------------------------------------------------------------------------------------------------------------------------
const row = (user_id: string, role: string, o: Partial<AssignmentRow> = {}): AssignmentRow => ({ id: `${user_id}-${role}`, user_id, role, use_case_id: null, scope_entity: null, granted_by: null, granted_at: "2026-12-01", revoked_at: null, revoked_by: null, ...o });
const ucs = [{ id: "uc-a", entity: "Alpha" }, { id: "uc-b", entity: "Beta" }];

test("an entity admin replaces only the people of their own entity", () => {
  const rows = [row("p1", "operator", { use_case_id: "uc-a" }), row("p2", "operator", { use_case_id: "uc-b" }), row("p3", "test_author", { scope_entity: "Alpha" })];
  assert.equal(entityMayReplace({ id: "p1", legacy_role: null }, "Alpha", { rows, useCases: ucs }), null);
  assert.equal(entityMayReplace({ id: "p3", legacy_role: null }, "Alpha", { rows, useCases: ucs }), null);
  assert.match(String(entityMayReplace({ id: "p2", legacy_role: null }, "Alpha", { rows, useCases: ucs })), /outside your entity/, "a person of another entity is refused");
});

test("an administrator, a platform account or someone with an approving role is never replaced by an entity admin", () => {
  const rows = [row("a1", "operator", { use_case_id: "uc-a" }), row("g1", "governance_admin", { scope_entity: "Alpha" }), row("m1", "operator", { use_case_id: "uc-a" }), row("m1", "operator", { use_case_id: "uc-b" })];
  assert.ok(entityMayReplace({ id: "a1", legacy_role: "admin" }, "Alpha", { rows, useCases: ucs }));
  assert.ok(entityMayReplace({ id: "a1", legacy_role: "platform" }, "Alpha", { rows, useCases: ucs }));
  assert.ok(entityMayReplace({ id: "g1", legacy_role: null }, "Alpha", { rows, useCases: ucs }), "a role that administers is outside what an entity admin gives");
  assert.ok(entityMayReplace({ id: "m1", legacy_role: null }, "Alpha", { rows, useCases: ucs }), "a person who also holds a role in another entity is refused");
});

test("a revoked role does not place a person in the entity; with no role row only the entity's own temporary domain does", () => {
  const rows = [row("r1", "operator", { use_case_id: "uc-a", revoked_at: "2026-12-02" })];
  assert.ok(entityMayReplace({ id: "r1", legacy_role: null }, "Alpha", { rows, useCases: ucs }));
  assert.ok(entityMayReplace({ id: "none", legacy_role: null }, "Alpha", { rows, useCases: ucs }));
  assert.equal(entityMayReplace({ id: "none", legacy_role: null, inEntityDomain: true }, "Alpha", { rows, useCases: ucs }), null);
  assert.equal(emailInEntityDomain("a.b@alpha.sg.example", "Alpha"), true);
  assert.equal(emailInEntityDomain("a.b@beta.sg.example", "Alpha"), false);
  assert.equal(emailInEntityDomain("a.b@alpha.sg.example.evil.com", "Alpha"), false);
  assert.equal(emailInEntityDomain(null, "Alpha"), false);
});

test("the replace route applies the entity check to a caller without org-wide user management", () => {
  const route = src("src/app/api/admin/un/users/replace/route.ts");
  assert.match(route, /entity && !who\.decide\("users\.manage"\)\.ok/);
  assert.match(route, /entityMayReplace\(/);
});

test("the sign-in redirect only ever stays on this site", () => {
  for (const evil of ["https://evil.com", "//evil.com", "/\\evil.com", "///evil.com", "javascript:alert(1)", "evil.com", "/ok\n//evil.com", ""]) assert.equal(safeNext(evil), "/admin/federal", JSON.stringify(evil));
  assert.equal(safeNext(null), "/admin/federal");
  assert.equal(safeNext("/admin/federal/runs/1?x=2"), "/admin/federal/runs/1?x=2");
  assert.match(src("src/app/auth/callback/route.ts"), /safeNext\(next\)/);
});

test("the report download's file name cannot add a header parameter or break the quoting", () => {
  assert.equal(reportFileName("UC02"), "pilot-report-UC02.md");
  assert.equal(reportFileName('UC02"; filename*=UTF-8\'\'x\r\nSet-Cookie: a=b'), "pilot-report-UC02___filename__UTF-8__x__Set-Cookie__a_b.md");
  assert.match(src("src/app/api/admin/un/use-cases/[id]/report/route.ts"), /reportFileName\(uc\.ext_id\)/);
});

test("every use-case GET that reads a use case is scoped to it, so a role held for one case reads only that case", () => {
  for (const r of ["autotune", "params", "pilot", "pilot/goals", "release", "report", "sop-structure", "targets", "tests"]) {
    const f = src(`src/app/api/admin/un/use-cases/[id]/${r}/route.ts`);
    const from = f.indexOf("export async function GET");
    const rest = f.slice(from + 10);
    const next = rest.search(/\nexport (async )?function /);
    const get = next < 0 ? f.slice(from) : f.slice(from, from + 10 + next);
    assert.match(get, /requirePermission\("view", \{ useCaseId: id \}\)/, r);
    assert.doesNotMatch(get, /requirePermission\("view"\)/, r);
  }
});

// ---- P1: timeouts and client resilience -----------------------------------------------------------------------------------------------------------------------
test("every route that calls a model, the embedder or the Sijil node sets maxDuration", () => {
  for (const f of ["runs/[id]/route.ts", "runs/[id]/adhoc/route.ts", "outside/ask/route.ts", "sop/analyze/route.ts", "use-cases/[id]/targets/route.ts", "entities/route.ts", "import/route.ts", "kb/route.ts", "inbox/route.ts", "tuning/route.ts", "use-cases/[id]/sijil/route.ts"]) {
    assert.match(src(`src/app/api/admin/un/${f}`), /export const maxDuration = \d+;/, f);
  }
});

test("a pilot step can finish inside maxDuration: the drive plus one step is shorter, and the lease covers it", () => {
  const route = src("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  const max = Number(/export const maxDuration = (\d+);/.exec(route)![1]) * 1000;
  const drive = 60_000, step = Number(/STEP_BUDGET_MS = ([\d_]+);/.exec(src("src/lib/un/step-budget.ts"))![1].replace(/_/g, ""));
  assert.ok(drive + step < max, `${drive + step} ms must fit in ${max} ms`);
  assert.ok(Number(/const LEASE_MS = ([\d_]+);/.exec(route)![1].replace(/_/g, "")) <= max);
});

test("a dropped connection cannot leave a button busy in the SOP workbench, the run view or the country manager", () => {
  assert.match(src("src/app/admin/federal/sop/SopWorkbench.tsx"), /const post = async[\s\S]*?try \{[\s\S]*?\} catch \{/);
  const view = src("src/app/admin/federal/runs/[id]/RunView.tsx");
  for (const fn of ["async function sign", "async function addStep", "async function tamperDemo", "async function next"]) {
    const body = view.slice(view.indexOf(fn), view.indexOf(fn) + 1800);
    assert.match(body.slice(0, body.indexOf("\n  }\n")), /try \{[\s\S]*catch[\s\S]*finally \{ setBusy\(false\)/, fn);
  }
  const manage = src("src/app/admin/federal/country/CountryManage.tsx");
  for (const fn of ["const toggleShare", "const makePeople", "const reissue"]) assert.match(manage.slice(manage.indexOf(fn), manage.indexOf(fn) + 1600), /catch/, fn);
});

// ---- P2: pilot and tuning ----------------------------------------------------------------------------------------------------------------------------------
test("a step that made no model call is charged none, and the plan is the figure only when there is no reading", () => {
  assert.equal(callsCharged(0, 12), 0);
  assert.equal(callsCharged(7, 12), 7);
  assert.equal(callsCharged(undefined, 12), 12);
  assert.equal(callsCharged(null, 12), 12);
  assert.equal(callsCharged(Number.NaN, 12), 12);
  assert.match(src("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts"), /callsCharged\(usage\?\.total\?\.calls, planned\)/);
});

const job = (o: Partial<SopPilotJob>) => ({ id: "j", status: "running", mode: "certify", limit: 1, caseCount: 2, target: 0.95, rounds: [{ instructions: "", results: [] }], ...o }) as unknown as SopPilotJob;

test("a step with nothing left to run ends the run instead of asking for an empty batch for ever", () => {
  const stuck = settleEmptyBatch(job({}));
  assert.equal(stuck.status, "error");
  assert.match(String(stuck.message), /No test is left to run/);
  const res = (id: string) => ({ id, title: id, requestedTask: "T01", status: "passed", passed: true, hardFailure: false, differences: [], failedChecks: [], citations: [] }) as unknown as SopPilotResult;
  const done = settleEmptyBatch(job({ caseCount: 2, rounds: [{ instructions: "", results: [res("a"), res("b")] }] }));
  assert.notEqual(done.status, "running", "a complete round is finished, not failed");
  assert.match(src("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts"), /batch\.length === 0\) return stop\(settleEmptyBatch\(job\)\)/);
});

test("the newest certified run stays in the window however many baselines came after it", () => {
  const store = src("src/lib/un/sop-pilot-store.ts");
  const list = store.slice(store.indexOf("export async function listSopPilots"), store.indexOf("export async function startSopPilot"));
  assert.match(list, /job->>mode", "certify"\)\.eq\("job->>status", "certified"\)/);
  assert.match(list, /\.order\("started_at", \{ ascending: false \}\)\.limit\(limit\)/);
});

test("the pilot summary carries the passage ids the reply cited, and the goal judge reads them back", () => {
  const text = summaryOf({ output: { answer: "Opened the case." }, citations: ["SOP-LIC-021#s4", "SOP-LIC-021#s4", "SOP-LIC-021#s9"] } as unknown as SopPilotResult);
  assert.match(text, /^\[cited SOP-LIC-021#s4 SOP-LIC-021#s9\] Opened the case\./);
  const passages = new Map([["SOP-LIC-021#s4", "Open a case."], ["SOP-LIC-021#s9", "Close it."]]);
  assert.deepEqual(citedPassages(text, passages).map((e) => e.chunk_id), ["SOP-LIC-021#s4", "SOP-LIC-021#s9"]);
  assert.equal(summaryOf({ output: { answer: "Hi" }, citations: [] } as unknown as SopPilotResult), "Hi");
});

test("fixing a wrong tool assertion clears the old tool failure when a run is judged again", () => {
  const t = { id: "a", title: "a", family: "happy_path", input: { kind: "sop", task: "T01", requested_task: "T01", request: "x", context_hash: "h" }, expect: { outcome: "produce", summary: "s", assertions: [] } } as unknown as SopPilotCase;
  const first = { id: "a", title: "a", requestedTask: "T01", status: "failed", passed: false, hardFailure: false, differences: ["tools expected search_sop, got none"], failedChecks: ["tools"], citations: [], output: { answer: "ok", needs_human: true, refused: null, escalate: null } } as unknown as SopPilotResult;
  const again = reevaluate(t, first);
  assert.ok(!again.differences.some((d) => d.startsWith("tools ")), "the old tool difference is dropped");
});

const bp = (task: string, hash: string | undefined, status = "active", family = "happy_path") => ({ status, family, gen: { input: { kind: "sop", task, ...(hash ? { context_hash: hash } : {}) } } });

test("a test written against an older SOP version does not count towards the minimum, so Tests and Pilot agree", () => {
  const blueprints = [bp("T01", "new"), bp("T01", "old"), bp("T01", "old"), bp("T02", "new"), bp("T02", "new"), bp("T02", undefined)];
  assert.deepEqual(thinTasks(blueprints, [], 2, ["T01", "T02"]), [], "without a hash everything counts, as before");
  assert.deepEqual(thinTasks(blueprints, [], 2, ["T01", "T02"], "new"), [{ task: "T01", have: 1, missing: 1 }]);
  assert.match(src("src/app/api/admin/un/use-cases/[id]/testgen/route.ts"), /thinTasks\(tstate\.blueprints, \[\], minTests, taskIds, need\.sop\?\.hash\)/);
  assert.match(src("src/app/admin/federal/use-cases/[id]/tests/page.tsx"), /need\.sop\?\.hash\)/);
});

// ---- P2: Sijil screen demo -----------------------------------------------------------------------------------------------------------------------------------
test("a Sijil outage stops the screen demonstration instead of reading as 'nothing blocked'", () => {
  assert.throws(() => outageFallback(), (e: unknown) => e instanceof ScreenDemoOutage && /did not answer/.test((e as Error).message));
  const demo = src("src/lib/un/sijil-screen-demo.ts");
  assert.match(demo, /llmReasoner\(\{ system: SYSTEM \+ v\.suffix, fallback: outageFallback \}\)/);
  assert.match(demo, /llmReflector\(\{ model: DEMO_MODEL \}\)/);
  assert.match(src("src/app/api/admin/un/sijil-demo/route.ts"), /ScreenDemoOutage \? 503 : 500/);
});

// ---- P2: governance, people, compare -------------------------------------------------------------------------------------------------------------------------
test("a replay judges the added gates against the rule set the record names, not always the federal one", () => {
  const trace = src("src/lib/un/trace.ts");
  assert.match(trace, /RULESETS\.find\(\(x\) => x\.id === verdictRow\?\.ruleset\) \?\? UAE_FEDERAL/);
  assert.doesNotMatch(trace, /!UAE_FEDERAL\.gates\.includes/);
});

test("a read-only judge sees the compare page as read-only", () => {
  assert.match(src("src/app/admin/federal/compare/page.tsx"), /viewer=\{profile\.role === "viewer"\}/);
  assert.equal(canCompareCountries("judge", "viewer", "someone-else"), true);
});

test("an entity admin sees the provisioned job-profile holders of their entity, and nobody else's", () => {
  const person = (id: string, email: string | null, legacy_role: string | null = "employee") => ({ id, email, job_title: null, legacy_role });
  const adminRow: AssignmentRow = { id: "ea", user_id: "boss", role: "entity_admin", use_case_id: null, scope_entity: "Alpha", granted_by: null, granted_at: "2026-12-01", revoked_at: null, revoked_by: null };
  const data = {
    people: [person("boss", "boss@alpha.sg.example"), person("holder", "screening@alpha.sg.example"), person("far", "screening@beta.sg.example"), person("real", "me@alpha.com")],
    rows: [adminRow], useCases: [{ id: "uc-a", entity: "Alpha" }], federal: [],
  };
  const view = scopePeople(data, "boss", "employee");
  assert.deepEqual(view.people.map((p) => p.id).sort(), ["boss", "holder"]);
});

test("the role and user routes know every entity of the organisation, not only those with a use case", () => {
  assert.match(src("src/app/api/admin/un/roles/route.ts"), /knownEntities: \(await loadKnownEntities\(me\.org_id\)\)\.known/);
  assert.match(src("src/app/api/admin/un/users/route.ts"), /knownEntities: \(await loadKnownEntities\(orgId\)\)\.known/);
});
