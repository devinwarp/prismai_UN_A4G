import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_VARIANTS_PER_SOURCE, NAMES, planGapFill, requestKey, variantOf, type Pattern } from "../src/lib/un/gap-variants.ts";

const read = (f: string) => readFileSync(f, "utf8");
const src = (over: Partial<Pattern> = {}): Pattern => ({
  id: "manual.4", title: "[written by x] Offer approved at the top of the band", family: "exception", task: "T12", outcome: "produce",
  request: "Vacancy SFWA-V-5120 (Senior Engineer, Grade G8). The Panel Chair, Mr. Kofi Sanogo, recorded a recommendation for candidate C-0457 (Rokia Diallo). The salary is 32,000 units, the top of the G8 band of 24,000 to 32,000, budget line BA-2031-300. Please approve the offer.",
  checks: [{ path: "ok", op: "true" }, { path: "output.answer", op: "contains", value: "32,000" }, { path: "output.answer", op: "contains", value: "SFWA-V-5120" }],
  ...over,
});

test("a variant keeps the situation, the expected result and every check, and changes only the people and the reference numbers", () => {
  const p = src();
  const v = variantOf(p, 1, new Set())!;
  assert.ok(v);
  assert.equal(v.outcome, "produce");
  assert.equal(v.family, "exception");
  assert.equal(v.task, "T12");
  assert.notEqual(v.request, p.request);
  // amounts, grades, band, role words are untouched
  for (const keep of ["32,000", "24,000 to 32,000", "Grade G8", "Panel Chair", "approve the offer"]) assert.ok(v.request.includes(keep), keep);
  // the reference numbers changed, the prefixes stayed
  assert.doesNotMatch(v.request, /SFWA-V-5120|C-0457|BA-2031-300/);
  assert.match(v.request, /SFWA-V-\d{4}/);
  assert.match(v.request, /BA-2031-\d{3}/, "a year in the middle of a reference stays");
  // the people changed
  assert.doesNotMatch(v.request, /Kofi Sanogo|Rokia Diallo/);
  // the checks: the yes/no and the amount are exactly as they were; a check on a reference follows the swap
  assert.deepEqual(v.checks[0], { path: "ok", op: "true" });
  assert.deepEqual(v.checks[1], { path: "output.answer", op: "contains", value: "32,000" });
  const ref = /SFWA-V-\d{4}/.exec(v.request)![0];
  assert.deepEqual(v.checks[2], { path: "output.answer", op: "contains", value: ref });
  assert.equal(v.title, "Offer approved at the top of the band (variant 1)", "the generator tag goes, the variant is labelled");
  assert.ok(v.changed.length >= 4);
});

test("it is deterministic: the same test gives the same variant, and another variant number gives another one", () => {
  const a = variantOf(src(), 1, new Set())!, b = variantOf(src(), 1, new Set())!, c = variantOf(src(), 2, new Set())!;
  assert.deepEqual(a, b);
  assert.notEqual(a.request, c.request);
  assert.ok(NAMES.length >= 12 && NAMES.every((n) => /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(n)));
});

test("nothing is varied when there is nothing to vary, and a request already in the set is never repeated", () => {
  assert.equal(variantOf(src({ request: "Please approve the offer as it stands." }), 1, new Set()), null, "no person and no reference number");
  const first = variantOf(src(), 1, new Set())!;
  assert.equal(variantOf(src(), 1, new Set([requestKey(first.request)])), null, "the same request is already there");
});

test("a task short of N tests gets N variants, one of each source in turn, never more than the cap per source, and fewer when it cannot", () => {
  const sources = ["a", "b", "c"].map((k, i) => src({ id: `manual.${i}`, title: `Source ${k}`, request: `Vacancy VAC-10${i}0 for candidate Name${i} Surname${i} (synthetic) is ready. Please approve.` }));
  const two = planGapFill({ patterns: sources, missing: 2, taken: new Set() });
  assert.deepEqual(two.map((v) => v.from), ["manual.0", "manual.1"], "different sources first");
  const seven = planGapFill({ patterns: sources, missing: 7, taken: new Set() });
  assert.equal(seven.length, 7);
  assert.ok(seven.filter((v) => v.from === "manual.0").length <= MAX_VARIANTS_PER_SOURCE);
  assert.equal(new Set(seven.map((v) => requestKey(v.request))).size, 7, "all different");
  const many = planGapFill({ patterns: [sources[0]], missing: 10, taken: new Set() });
  assert.equal(many.length, MAX_VARIANTS_PER_SOURCE, "one source is not repeated beyond the cap");
  assert.deepEqual(planGapFill({ patterns: [], missing: 3, taken: new Set() }), []);
});

test("the route builds the variants from tests that passed in the last run, validates each like a person's test, and adds it to the set; the screen has one button; nothing here names a use case", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/testgen/route.ts");
  const block = route.slice(route.indexOf('if (act === "fill_gaps")'), route.indexOf('if (act === "write")'));
  assert.match(block, /thinTasks\(tstate\.blueprints, \[\], minTests, taskIds, need\.sop\?\.hash\)/, "only tests in the set count, not waiting proposals, and only those written against the SOP version now in force");
  assert.match(block, /passedIds = new Set\(results\.filter\(\(r\) => r\.passed && !failedIds\.has\(r\.id\)\)/, "only a test whose every run passed is a pattern");
  assert.match(block, /x\.family !== "authority"/);
  assert.match(block, /writtenCase\(/);
  assert.match(block, /type: "add"/);
  assert.doesNotMatch(block, /chat|generate\(|defaultChat|testgenModel/, "no model is called");
  assert.match(block, /needs_reapproval: added\.length > 0/);
  assert.match(route, /"apply_triage", "fill_gaps"\]/);
  const panel = read("src/app/admin/federal/use-cases/[id]/tests/TestgenPanel.tsx");
  assert.match(panel, /data-testid="fill-gaps"/);
  assert.match(panel, /No model is called, so it does not fail or need repeating/);
  const ui = read("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx");
  assert.match(ui, /data-testid="topup-fill-link"/);
  for (const f of ["src/lib/un/gap-variants.ts"]) assert.doesNotMatch(read(f), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/, f);
});
