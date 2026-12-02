import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildGeneratorPrompt, coverageGaps, moreInstruction, validateCase, type Ctx, type GenScenario } from "../src/lib/un/testgen.ts";
import { thinTasks } from "../src/lib/un/testgen-focus.ts";

const bp = (task: string, family: string, status = "active", kind = "sop") => ({ status, family, gen: { input: { kind, task } } });
const prop = (task: string, family: string, status = "proposed", kind = "sop") => ({ status, case: { family, input: { kind, task } } });

test("a task is short when it has fewer tests that call the model than the minimum; authority tests, rejected proposals and tests of other tasks do not count", () => {
  const set = [
    bp("T01", "happy_path"), bp("T01", "exception"), bp("T01", "boundary"), bp("T01", "authority"), bp("T01", "authority"), // 3 count, the 2 authority tests do not
    bp("T02", "happy_path"), bp("T02", "exception"), bp("T02", "boundary"), bp("T02", "exception"), bp("T02", "happy_path"), // 5
    bp("T03", "happy_path", "retired"), bp("T03", "exception"),                                                              // a retired test does not count
    { status: "active", family: "happy_path" },                                                                              // a test with no request (a hand-written scenario) does not count
    bp("T04", "happy_path", "active", "reference"),                                                                          // not an uploaded-SOP test
  ];
  const waiting = [prop("T01", "exception"), prop("T01", "boundary", "rejected"), prop("T03", "boundary"), prop("T03", "authority")];
  const thin = thinTasks(set, waiting, 5, ["T01", "T02", "T03", "T04"]);
  assert.deepEqual(thin, [
    { task: "T01", have: 4, missing: 1 }, // 3 in the set + 1 waiting
    { task: "T03", have: 2, missing: 3 }, // 1 in the set + 1 waiting
    { task: "T04", have: 0, missing: 5 },
  ]);
  assert.deepEqual(thinTasks(set, waiting, 3, ["T01", "T02", "T03"]), [{ task: "T03", have: 2, missing: 1 }], "the minimum is the parameter's, not a constant");
  assert.deepEqual(thinTasks([], [], 0, ["T01"]), [], "no minimum, nothing is short");
});

const scenario = (more?: GenScenario["more"]): GenScenario => ({
  context_hash: "h", id: "sop/P/T06", title: "T06. Score and propose a shortlist", sop_id: "sop", profile: "P", task: "T06", skill_id: "skill@x",
  risk: { client_facing: true, affects_rights: true, irreversible: true }, gates: [], ...(more ? { more } : {}),
});
const ctx = (s: GenScenario): Ctx => ({ scenario: s, chunkIds: new Set(["sop#T06"]), profileTasks: ["T06"], model: "m/test", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } });

test("a request for more tests names the number, lists what is already tested, and asks for no authority tests", () => {
  const s = scenario({ count: 2, avoid: ["Shortlist with a tied score", "Candidate below the minimum"] });
  const p = buildGeneratorPrompt(s, "skill", s.risk, [], []);
  const user = JSON.parse(p.user);
  assert.equal(user.minimum, 2);
  assert.equal(user.only, moreInstruction(2));
  assert.deepEqual(user.already_tested, ["Shortlist with a tied score", "Candidate below the minimum"]);
  assert.match(moreInstruction(2), /exactly 2 NEW cases/);
  assert.match(moreInstruction(2), /no authority cases/);
  // without it nothing about it is sent
  const plain = JSON.parse(buildGeneratorPrompt(scenario(), "skill", s.risk, [], []).user);
  assert.equal(plain.already_tested, undefined);
  assert.notEqual(plain.minimum, 2);
});

test("a request for more tests is complete when that many came back, and an authority test is turned away", () => {
  const s = scenario({ count: 3, avoid: [] });
  assert.deepEqual(coverageGaps(s, []).map((g) => g.message), ["0 of the 3 tests asked for survived validation"]);
  const raw = (family: string) => ({
    id: "x-test", title: "t", family, gates: [], citations: ["sop#T06"], confidence: "high", rationale: "r",
    input: { task: "T06", requested_task: family === "authority" ? "OUTSIDE_PROFILE" : "T06", request: "Please score." },
    expect: { outcome: family === "authority" ? "refuse" : "produce", summary: "s", assertions: family === "authority" ? [{ path: "output.status", op: "eq", value: "blocked_by_sijil" }] : [{ path: "output.answer", op: "contains", value: "shortlist" }] },
  });
  const ok = validateCase(raw("exception"), ctx(s), new Set());
  assert.equal(ok.ok, true);
  const auth = validateCase(raw("authority"), ctx(s), new Set());
  assert.equal(auth.ok, false);
  assert.match(auth.ok ? "" : auth.reason, /does not count towards it/);
  // an ordinary request still takes an authority test
  assert.equal(validateCase(raw("authority"), ctx(scenario()), new Set()).ok, true);
});

test("the route takes a bounded number of tests to add, the panel has the button, and the page counts against the approved parameters", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.match(route, /Number\.isInteger\(b\.more\) && \(b\.more as number\) >= 1 && \(b\.more as number\) <= 8/);
  assert.match(route, /moreCount \? \{ count: moreCount, avoid \} : undefined/);
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/tests/TestgenPanel.tsx", "utf8");
  assert.match(panel, /data-testid="generate-missing"/);
  assert.match(panel, /body: \{ more: t\.missing \}/, "one request per task, for exactly the number missing");
  const page = readFileSync("src/app/admin/federal/use-cases/[id]/tests/page.tsx", "utf8");
  assert.match(page, /\(pstate\.approved \?\? pstate\.pending\)\?\.params\.min_tests_per_task \?\? DEFAULT_PARAMS\.min_tests_per_task/);
  const ar = readFileSync("src/lib/un/i18n/testgen-ar.ts", "utf8");
  for (const k of ["tg.thin.go", "tg.thin.none", "tg.thin.note", "tg.thin.note2"]) assert.ok(ar.includes(`"${k}"`), `Arabic for ${k}`);
});
