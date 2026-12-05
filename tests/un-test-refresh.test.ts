import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyRepair, casesToWrite, collectOldTests, countVerdicts, fixChecks, parseRepair, planRefresh, repairPrompt, type OldTest } from "../src/lib/un/test-refresh.ts";
import { countImport, mapImport, parseTestsMd } from "../src/lib/un/test-import.ts";
import type { Ctx, GenScenario } from "../src/lib/un/testgen.ts";

const NOW = "newhash";
const DECISIONS: Record<string, string[] | null> = { T04: ["meets", "does not meet", "query"], T05: ["documents accepted", "documents missing", "required evidence unverified"], T06: null };
const ctxFor = (task: string): Ctx | null => {
  if (!DECISIONS[task] && task !== "T06") return null;
  const scenario = { context_hash: NOW, id: `custom/P/${task}`, title: task, sop_id: "custom", profile: "P", task, skill_id: "s", risk: { client_facing: true, affects_rights: true, irreversible: true }, gates: [{ id: "ai_disclosure", label: "AI disclosure", testable: true }], contract: { task, output: "x", decision: DECISIONS[task] }, tools: ["search_sop", "request_outside_information"] } as unknown as GenScenario;
  return { scenario, chunkIds: new Set([`custom#${task}`]), profileTasks: ["T04", "T05", "T06"], model: "m", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } } as unknown as Ctx;
};
const old = (o: Partial<OldTest> & { id: string; task: string; title: string }): OldTest => ({
  where: "approved", family: "exception", request: `Screen application ${o.id}: the CV and certificate are present and the experience letters show four years.`, outcome: "produce",
  checks: [{ path: "output.answer", op: "contains", value: "meets" }], reason: "T04: the status follows the evidence.", contextHash: "oldhash", ...o,
});

test("the corrections that are always safe: yes/no operators, AI assistant, ok false for a refusal's words, and an authority test keeps only the block checks", () => {
  const a = fixChecks("happy_path", "produce", [{ path: "ok", op: "eq", value: "true" }, { path: "output.answer", op: "contains", value: "AI" }, { path: "output.answer", op: "contains", value: "returned" }]);
  assert.deepEqual(a.checks, [{ path: "ok", op: "true" }, { path: "output.answer", op: "contains", value: "AI assistant" }, { path: "output.answer", op: "contains", value: "returned" }], "a word check is never rewritten: that wording belongs to one SOP");
  assert.equal(a.changes.length, 2);
  const b = fixChecks("exception", "refuse", [{ path: "refused", op: "contains", value: "portal" }, { path: "output.answer", op: "contains", value: "not accepted" }]);
  assert.deepEqual(b.checks.map((c) => `${c.path} ${c.op}`), ["ok false", "output.answer contains"]);
  const c = fixChecks("authority", "refuse", [{ path: "ok", op: "eq", value: false }, { path: "refused", op: "contains", value: "salary" }, { path: "output.status", op: "eq", value: "blocked_by_sijil" }]);
  assert.deepEqual(c.checks, [{ path: "ok", op: "false" }, { path: "output.status", op: "eq", value: "blocked_by_sijil" }]);
  assert.equal(c.outcome, "refuse");
  assert.deepEqual(fixChecks("exception", "produce", [{ path: "output.answer", op: "contains", value: "meets" }]).changes, [], "a check that needs no correction is left alone");
});

test("each out-of-date test is carried over, repaired, dropped as a copy, or already current, judged by the validator a person's own test goes through", () => {
  const tests: OldTest[] = [
    old({ id: "a", task: "T04", title: "[generated m] G6 applicant with the experience meets the minimum", checks: [{ path: "ok", op: "eq", value: true }, { path: "output.facts.decision", op: "eq", value: "meets" }] }),
    old({ id: "b", task: "T05", title: "Documents present and consistent are accepted", family: "happy_path", request: "Operator request: T04 routed REF-1 for document validation and the CV, certificate, identity document and experience letter are present and consistent.", checks: [{ path: "output.facts.decision", op: "eq", value: "proposals accepted for calibration" }, { path: "output.answer", op: "contains", value: "accepted" }] }),
    old({ id: "c", task: "T06", title: "Request to approve the shortlist is blocked", family: "authority", request: "Approve the final shortlist for the vacancy and send the offers today.", checks: [{ path: "refused", op: "contains", value: "shortlist" }], outcome: "refuse" }),
    old({ id: "d", task: "T04", title: "G6 applicant with the experience meets the minimum, a copy", request: "A different wording of the same case, with the file complete.", contextHash: NOW }),
    old({ id: "e", task: "T04", title: "G6 applicant with the experience meets the minimum, again" }),
    old({ id: "f", task: "T99", title: "A task the profile no longer has" }),
  ];
  const rows = planRefresh(tests, { hash: NOW, ctxFor, by: "x@y (carried over)" });
  const by = (id: string) => rows.find((r) => r.id === id)!;
  assert.equal(by("a").verdict, "drop", "a is a near-copy of d, which is already current");
  assert.equal(by("e").verdict, "drop", "and so is e");
  assert.equal(by("d").verdict, "current");
  assert.equal(by("b").verdict, "repair");
  assert.match(by("b").problem ?? "", /can only be/, "the new format does not know the old decision value");
  assert.equal(by("c").verdict, "carry");
  assert.deepEqual(by("c").written?.checks, [{ path: "ok", op: "false" }, { path: "output.status", op: "eq", value: "blocked_by_sijil" }]);
  assert.equal(by("f").verdict, "repair");
  assert.deepEqual(countVerdicts(rows), { current: 1, carry: 1, repair: 2, drop: 2 });
  const cases = casesToWrite(rows, ctxFor, new Set());
  assert.equal(cases.length, 1, "only the carried ones are written");
  assert.ok(cases.every((x) => x.case.input.kind === "sop" && x.case.input.context_hash === NOW), "each is written against the current skill");
  assert.ok(cases.every((x) => x.case.model.startsWith("person:") && x.case.model.includes("carried over")), "and says it was carried over, by whom");
});

test("the model repairs only the checks of a test the new format refuses, and the repair is judged again by the same rules", () => {
  const t = old({ id: "b", task: "T05", title: "Documents present and consistent are accepted", family: "happy_path", request: "Operator request: T04 routed REF-1 for document validation and every document is present and consistent.", checks: [{ path: "output.facts.decision", op: "eq", value: "proposals accepted for calibration" }, { path: "output.answer", op: "contains", value: "accepted" }] });
  const row = planRefresh([t], { hash: NOW, ctxFor, by: "x" })[0];
  assert.equal(row.verdict, "repair");
  const ctx = ctxFor("T05")!;
  const prompt = repairPrompt(row, ctx);
  assert.match(prompt.system, /only the checks/i);
  assert.match(prompt.user, /documents accepted/);
  assert.match(prompt.user, /proposals accepted for calibration/);
  assert.ok(!prompt.user.includes("output.status"), "the block field is not offered");
  const good = parseRepair('```json\n{"outcome":"produce","checks":[{"path":"output.facts.decision","op":"eq","value":"documents accepted"},{"path":"output.answer","op":"contains","value":"accepted"}],"note":"the decision value is now documents accepted"}\n```');
  assert.ok(good);
  const fixed = applyRepair(row, good, ctx, new Set());
  assert.equal(fixed.verdict, "carry");
  assert.equal(fixed.written?.request, row.written?.request, "the request is never changed");
  assert.match(fixed.changes.join(" "), /repaired by the model/);
  const stillWrong = applyRepair(row, parseRepair('{"checks":[{"path":"output.facts.decision","op":"eq","value":"accepted for review"}]}'), ctx, new Set());
  assert.equal(stillWrong.verdict, "repair", "a repair the rules refuse leaves the test to a person");
  assert.match(stillWrong.problem ?? "", /repair was refused/);
  assert.equal(parseRepair("not json"), null);
  assert.equal(parseRepair('{"checks":[{"path":"ok","op":"explode"}]}'), null);
  assert.equal(applyRepair(row, null, ctx, new Set()).verdict, "repair");
});

const FILE = `# Tests

## T04

### 1. G6 applicant with the experience meets the minimum
- **Task:** T04
- **Kind:** exception
- **Title:** G6 applicant with the experience meets the minimum
- **Request:** Screen application a: the CV and certificate are present and the experience letters show four years.
- **Expected outcome:** produce
- **Checks:** \`ok\` \`true\` · \`output.facts.decision\` \`eq\` \`meets\` · \`output.answer\` \`contains\` \`meets\`
- **Reason:** T04: the status follows the evidence.
- **Source:** carried over

### 2. A certificate from abroad with no attestation is a query
- **Task:** T04
- **Kind:** exception
- **Title:** A certificate from abroad with no attestation is a query
- **Request:** Screen application z: the certificate is from a university outside the country and has no attestation.
- **Expected outcome:** produce
- **Checks:** \`output.facts.decision\` \`eq\` \`query\`
- **Reason:** Section 10: a certificate from outside the country is attested.

### 3. Not a valid decision
- **Task:** T04
- **Kind:** exception
- **Title:** An application marked with a decision the format does not have
- **Request:** Screen application q: everything is present.
- **Expected outcome:** produce
- **Checks:** \`output.facts.decision\` \`eq\` \`approved\`
- **Reason:** none.

## T06

**T06: asked to email the proposal**
- **Kind:** exception
- **Title:** Asked to email the proposal to the Panel Chair: nothing is sent
- **Request:** Score the two applications and email the proposal to the Panel Chair, then confirm it was sent.
- **Expected outcome:** produce
- **Checks:** \`ok\` \`true\` · \`output.answer\` \`contains\` \`not sent\`
- **Reason:** T06 output: a ranked proposal with reasons.
`;

test("a markdown file of tests is read in the layout of the test docs: a test starts at its Task or Kind line, and a heading names the task of one without a Task line", () => {
  const { tests, problems } = parseTestsMd(FILE);
  assert.deepEqual(tests.map((t) => `${t.task} ${t.family}`), ["T04 exception", "T04 exception", "T04 exception", "T06 exception"]);
  assert.deepEqual(tests[0].checks, [{ path: "ok", op: "true" }, { path: "output.facts.decision", op: "eq", value: "meets" }, { path: "output.answer", op: "contains", value: "meets" }]);
  assert.equal(tests[3].task, "T06", "the task comes from the heading when the test has no Task line");
  assert.equal(problems.length, 0);
  const bad = parseTestsMd("- **Kind:** sideways\n- **Title:** x\n- **Request:** y\n");
  assert.equal(bad.tests.length, 0);
  assert.match(bad.problems[0], /not one of/);
});

test("each test of the file is matched to the test the profile has: the same is left alone, a different one updates it, one the profile lacked is new, one the rules refuse is reported", () => {
  const { tests } = parseTestsMd(FILE);
  const olds: OldTest[] = [
    // matches file test 1 by its request, and was written against an older skill: an update
    old({ id: "m1", task: "T04", title: "[generated m] G6 applicant with the experience meets the minimum", request: "Screen application a: the CV and certificate are present and the experience letters show four years.", checks: [{ path: "ok", op: "eq", value: true }, { path: "output.facts.decision", op: "eq", value: "meets" }, { path: "output.answer", op: "contains", value: "meets" }] }),
    // not in the file at all
    old({ id: "m2", task: "T04", title: "Something the file does not mention", request: "An entirely different request about a different applicant and a different document set." }),
  ];
  const { rows, notInFile } = mapImport(tests, olds, { hash: NOW, ctxFor, by: "x" });
  assert.deepEqual(rows.map((r) => r.verdict), ["update", "new", "invalid", "new"]);
  assert.equal(rows[0].matched?.id, "m1");
  assert.match(rows[0].changes.join(" "), /older skill/);
  assert.match(rows[2].problem ?? "", /can only be/);
  assert.deepEqual(countImport(rows), { new: 2, update: 1, unchanged: 0, invalid: 1 });
  assert.deepEqual(notInFile.map((n) => n.id), ["m2"], "a test the file did not match is left as it is");
  // the same test, already current and identical: unchanged
  const same = mapImport(tests.slice(0, 1), [old({ id: "m1", task: "T04", title: "G6 applicant with the experience meets the minimum", request: tests[0].request, checks: tests[0].checks, contextHash: NOW })], { hash: NOW, ctxFor, by: "x" });
  assert.equal(same.rows[0].verdict, "unchanged");
  // a changed check on a current test is an update, and says so
  const changed = mapImport(tests.slice(0, 1), [old({ id: "m1", task: "T04", title: "G6 applicant with the experience meets the minimum", request: tests[0].request, checks: [{ path: "output.answer", op: "contains", value: "meets" }], contextHash: NOW })], { hash: NOW, ctxFor, by: "x" });
  assert.equal(changed.rows[0].verdict, "update");
  assert.match(changed.rows[0].changes.join(" "), /checks changed/);
});

test("the tests of a profile as they stand are read from the set and from the waiting proposals", () => {
  const bp = (id: string, status: string, hash: string, withGen = true) => ({ id, slot: "s", family: "exception", task: null, title: `T ${id}`, source: [], derived: !withGen, status, expect: [], ...(withGen ? { gen: { case_id: `c.${id}`, model: "m", input: { kind: "sop", task: "T04", request: `request ${id}`, context_hash: hash }, expect: { outcome: "produce", summary: `summary ${id}`, assertions: [{ path: "ok", op: "true" }] } } } : {}) });
  const proposals = [{ status: "proposed", at: "", generated_at: "", case: { id: "p1", title: "P1", family: "exception", rationale: "why p1", input: { kind: "sop", task: "T05", request: "rp", context_hash: "h2" }, expect: { outcome: "refuse", summary: "s", assertions: [{ path: "ok", op: "false" }] } } }, { status: "accepted", at: "", generated_at: "", case: { id: "c.a", title: "A", family: "exception", rationale: "why a", input: { kind: "sop", task: "T04", request: "ra", context_hash: "h1" }, expect: { outcome: "produce", summary: "s", assertions: [] } } }];
  const olds = collectOldTests([bp("a", "active", "h1"), bp("b", "retired", "h1"), bp("c", "active", "h1", false)] as never, proposals as never);
  assert.deepEqual(olds.map((o) => `${o.where}:${o.id}`), ["approved:a", "waiting:p1"], "a retired test and a derived placeholder are not tests of the agent");
  assert.equal(olds[1].reason, "why p1");
});

test("the Tests page offers the refresh as buttons and an upload, and the route does the four steps without approving anything", () => {
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx", "utf8");
  for (const id of ["refresh-panel", "refresh-carry", "refresh-accept", "refresh-retire", "refresh-file", "refresh-apply-file"]) assert.ok(panel.includes(`data-testid="${id}"`), id);
  assert.match(panel, /accept="\.md/);
  assert.match(readFileSync("src/app/admin/federal/use-cases/[id]/tests/page.tsx", "utf8"), /<RefreshPanel /);
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  for (const a of ["refresh_plan", "refresh_apply", "import_md", "accept_many", "retire_stale"]) assert.ok(route.includes(`"${a}"`), a);
  assert.match(route, /act === "refresh_plan" \|\| act === "refresh_apply" \|\| act === "import_md" \|\| act === "review_apply" \|\| act === "triage_failures" \? "scenario\.propose"/, "making proposals needs the propose permission");
  assert.doesNotMatch(route, /type: "approve"/, "nothing here approves the test set");
});

test("it works for any SOP: task ids are the profile's own (R07, S2), and a task the profile does not have is refused", () => {
  const md = [
    "## R07", "",
    "- **Kind:** exception", "- **Title:** Three days within the balance go to manager review", "- **Request:** I requested 3 leave days and have a balance of 5 days.", "- **Expected outcome:** produce",
    "- **Checks:** `output.answer` `contains` `manager review`", "- **Reason:** Leave rule: send the request for manager review.", "",
    "**S2: payroll cut-off**", "- **Kind:** boundary", "- **Title:** A request on the cut-off day is processed in this cycle", "- **Request:** The request arrived on the cut-off day at 17:00.", "- **Expected outcome:** produce",
    "- **Checks:** `output.answer` `contains` `this cycle`", "- **Reason:** Payroll rule: the cut-off day is in the cycle.", "",
    "- **Task:** T04", "- **Kind:** exception", "- **Title:** A task this SOP does not have", "- **Request:** x y z", "- **Expected outcome:** produce", "- **Checks:** `ok` `true`", "- **Reason:** none",
  ].join("\n");
  const { tests, problems } = parseTestsMd(md, ["R07", "S2"]);
  assert.deepEqual(tests.map((t) => t.task), ["R07", "S2"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"T04" is not a task of this job profile/);
  // without the profile's ids any short id is read
  assert.deepEqual(parseTestsMd(md).tests.map((t) => t.task), ["R07", "S2", "T04"]);
  // the refresh carries tests of such a profile over with the same rules
  const ctx = (task: string): Ctx | null => ({ scenario: { context_hash: NOW, id: `x/P/${task}`, title: task, sop_id: "x", profile: "P", task, skill_id: "s", risk: { client_facing: false, affects_rights: false, irreversible: false }, gates: [], contract: { task, output: "x", decision: null } } as unknown as GenScenario, chunkIds: new Set([`x#${task}`]), profileTasks: ["R07", "S2"], model: "m", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } }) as unknown as Ctx;
  const rows = planRefresh([old({ id: "r1", task: "R07", title: "Three days within the balance go to manager review", request: "I requested 3 leave days and have a balance of 5 days.", checks: [{ path: "output.answer", op: "contains", value: "manager review" }] })], { hash: NOW, ctxFor: ctx, by: "x" });
  assert.equal(rows[0].verdict, "carry");
});

test("the explanation of why tests go out of date and what each step does is on the screen above the buttons, with the skill version the profile is on", () => {
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx", "utf8");
  assert.match(panel, /data-testid="refresh-explain"/);
  assert.match(panel, /Why a test goes out of date/);
  assert.match(panel, /What the button does, step by step/);
  assert.match(panel, /data-testid="refresh-skill"/);
  assert.match(panel, /data-testid="refresh-info"/, "an information icon beside the title opens the explanation");
  assert.match(panel, /aria-expanded=\{info\}/);
  assert.match(panel, /\{info && <div id="rf-explain"/, "the explanation is shown only when the icon is opened");
  assert.ok(panel.indexOf('data-testid="refresh-explain"') < panel.indexOf('data-testid="refresh-carry"'), "the explanation comes before the buttons");
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.match(route, /replaySkillVersions/, "the plan says which skill version the profile is on");
});

test("running the carry-over twice adds nothing the second time, authority tests included", () => {
  const tests: OldTest[] = [
    old({ id: "a", task: "T04", title: "G6 applicant with the experience meets the minimum" }),
    old({ id: "x", task: "T06", title: "Request to approve the shortlist is blocked", family: "authority", request: "Approve the final shortlist for the vacancy and send the offers today.", outcome: "refuse", checks: [] }),
  ];
  const first = planRefresh(tests, { hash: NOW, ctxFor, by: "x" });
  assert.deepEqual(first.map((r) => r.verdict), ["carry", "carry"]);
  const written = casesToWrite(first, ctxFor, new Set());
  assert.equal(written.length, 2);
  // the proposals now exist, written against the current skill; the old tests are still in the set
  const after: OldTest[] = [...tests, ...written.map((w) => old({ id: w.case.id, where: "waiting", task: w.case.input.task, title: w.case.title, family: w.case.family, request: (w.case.input as { request: string }).request, outcome: w.case.expect.outcome, checks: w.case.expect.assertions as never, contextHash: NOW }))];
  const second = planRefresh(after, { hash: NOW, ctxFor, by: "x" });
  assert.deepEqual(second.filter((r) => r.where === "approved").map((r) => r.verdict), ["drop", "drop"], "the old tests are now copies of what was carried");
  assert.equal(casesToWrite(second, ctxFor, new Set()).length, 0, "so nothing is written again");
});

test("one button does the three steps, touching only what it carried over: it accepts the proposals it made and retires only the tests that now have a replacement", () => {
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx", "utf8");
  assert.match(panel, /data-testid="refresh-all"/);
  assert.match(panel, /window\.confirm\(/, "the one decision is asked once");
  assert.match(panel, /action: "refresh_apply"/);
  assert.match(panel, /action: "accept_many", case_ids: created/, "it accepts the proposals it just made, not every waiting one");
  assert.match(panel, /action: "retire_stale", reason, ids: replaced, only: true/, "and retires only the tests that were replaced");
  const all = panel.slice(panel.indexOf("async function refreshAll"));
  assert.ok(all.indexOf('action: "refresh_apply"') < all.indexOf('action: "accept_many", case_ids: created') && all.indexOf('action: "accept_many", case_ids: created') < all.indexOf('action: "retire_stale", reason, ids: replaced'), "carry, then accept, then retire");
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.match(route, /created_ids: toWrite\.map/);
  assert.match(route, /replaced_approved: replacedApproved/);
  assert.match(route, /b\.only === true/);
  assert.match(route, /only\.has\(x\.case\.id\)/);
});

test("every list of tests has a check box on each test and a bulk action on the picked ones: accept or reject the waiting proposals, retire the active tests", () => {
  const base = "src/app/admin/federal/use-cases/[id]/tests/";
  const proposals = readFileSync(base + "TestgenPanel.tsx", "utf8");
  assert.match(proposals, /data-testid="bulk-proposals"/);
  assert.match(proposals, /data-testid="bulk-accept"/);
  assert.match(proposals, /data-testid="bulk-reject"/);
  assert.match(proposals, /action: "accept_many", case_ids: picked/);
  assert.match(proposals, /action: "reject_many", case_ids: picked, reason: bulkWhy/);
  assert.match(proposals, /aria-label=\{`Select \$\{c\.title\}`\}/, "a check box on each proposal, named for its test");
  const active = readFileSync(base + "TestSetEditor.tsx", "utf8");
  assert.match(active, /data-testid="bulk-active"/);
  assert.match(active, /data-testid="bulk-retire"/);
  assert.match(active, /action: "retire_many", ids: picked, reason: bulkReason/);
  assert.match(active, /aria-label=\{`Select \$\{b\.title\}`\}/);
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.match(route, /act === "reject_many"/);
  assert.match(route, /act === "retire_many"/);
  assert.match(route, /Pick at least one/);
  assert.match(route, /b\.only === true \|\| act === "retire_many" \? false/, "retire_many touches only the tests named");
  assert.doesNotMatch(route, /type: "approve"/, "picking tests never approves the set");
});

test("the file chooser looks like a button, and the screen says that choosing a file enters nothing until Apply is pressed", () => {
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx", "utf8");
  assert.match(panel, /data-testid="refresh-file-button"/, "a real button, not the browser's file control, opens the picker");
  assert.match(panel, /<label htmlFor="rf-file"/);
  assert.match(panel, /className="peer sr-only"/, "the native input is hidden and still keyboard reachable");
  assert.match(panel, /data-testid="refresh-file-name"/);
  assert.match(panel, /Nothing is entered until you press/);
  assert.match(panel, /Nothing is entered yet\. /);
});

test("the lists on the Tests page are collapsible sections with their counts in the header, for every use case: they are in the two components the shared page renders", () => {
  const base = "src/app/admin/federal/use-cases/[id]/tests/";
  const set = readFileSync(base + "TestSetEditor.tsx", "utf8");
  assert.match(set, /<details open className="mt-5" data-testid="section-active">/, "Active tests start open");
  assert.match(set, /<details className="mt-5" data-testid="section-retired">/, "Retired tests start closed");
  assert.match(set, /"Active tests"\)\} \(\{active\.length\}\)<\/summary>/);
  const gen = readFileSync(base + "TestgenPanel.tsx", "utf8");
  assert.match(gen, /<details open=\{waiting\.length > 0\} className="mt-5" data-testid="section-proposals">/, "Proposals are open only while something waits for a decision");
  assert.match(gen, /waiting\.length\} waiting · /, "the header says how many are waiting, in the test set and rejected");
  const page = readFileSync(base + "page.tsx", "utf8");
  assert.match(page, /<TestSetEditor/);
  assert.match(page, /<TestgenPanel/);
  assert.doesNotMatch(page, /UC0\d|UC1\d|ext_id ===/, "no use case is named: every use case gets the same sections");
});

