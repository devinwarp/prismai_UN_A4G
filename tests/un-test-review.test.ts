import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHANNEL_RULE } from "../src/lib/un/sop-pilot.ts";
import { heldReason, isHeld, parseReview, reviewBatch, reviewPassages, reviewPrompt, settleReview, subjectOf, taskSection, type ReviewItem } from "../src/lib/un/test-review.ts";
import { appendGen, replayGen, writtenCase, type Ctx, type GenCase, type GenEntry } from "../src/lib/un/testgen.ts";

const task = "R07";
const base = "custom-uploaded-sop".padEnd(80, "x");
const taskChunk = { chunk_id: `${base}#R07`, text: "R07. Screen leave. Starts when a request arrives. Steps: check the balance; see section 6 for the limits. Output: a decision.", topics: [] as string[] };
const s6 = { chunk_id: `${base}#S6`, text: "6. Limits. Grade G7: band 18,000 to 25,000, minimum 5 years.", topics: [] as string[] };
const esc = { chunk_id: `${base}#S9`, text: "9. Escalation. A declined offer goes to the approving officer.", topics: ["escalation"] };
const ctx: Ctx = {
  chunkIds: new Set([taskChunk.chunk_id, s6.chunk_id, esc.chunk_id]), profileTasks: [task], fixtures: { licences: [], docs: [], today: "" }, model: "test-writer",
  scenario: { id: "SOP/Leave Officer/R07", title: "Screen leave", sop_id: "SOP", profile: "Leave Officer", task, context_hash: "a".repeat(64), skill_id: "leave", gates: [], risk: { client_facing: false, affects_rights: false, irreversible: false } },
};
const made = (title = "Three days within the balance", family = "exception"): GenCase => {
  const w = writtenCase({ task, family, title, request: "I asked for 3 days and have 5.", outcome: "produce", checks: [{ path: "output.answer", op: "contains", value: "3 days" }], reason: "R07", by: "tester" }, ctx);
  assert.ok(w.ok, w.ok ? "" : w.reason);
  return w.case;
};
const shown = new Set([taskChunk.chunk_id, s6.chunk_id, esc.chunk_id]);
const reply = (o: unknown) => JSON.stringify(o);
const passages = [taskChunk, s6, esc].map((c) => ({ chunk_id: c.chunk_id, text: c.text }));
const extras = { skillTask: "### R07\n- **Output:** a decision", notYetTools: ["update_status"], personReviews: true };
const when = "2031-01-01T00:00:00.000Z";

test("a review reply is read strictly: an issue needs a passage the review was shown, and a conflict needs two", () => {
  const r = parseReview(reply({ verdict: "fix", issues: [
    { kind: "request_contradicts_sop", detail: "G7 is 18,000 to 25,000", cites: [s6.chunk_id, "not-a-chunk"] },
    { kind: "outcome_wrong", detail: "no citation at all", cites: [] },
    { kind: "check_brittle", detail: "a whole phrase", cites: [] },
    { kind: "made_up_kind", detail: "x", cites: [s6.chunk_id] },
  ], corrected: { request: "r", outcome: "produce", checks: [{ path: "ok", op: "true" }], reason: "R07" } }), shown);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.value.issues.map((i) => i.kind), ["request_contradicts_sop", "check_brittle"], "an uncited issue and an unknown kind are dropped; a check issue needs no passage");
  assert.deepEqual(r.value.issues[0].cites, [s6.chunk_id], "a chunk id that was not shown is dropped");
  assert.equal(parseReview(reply({ verdict: "maybe" }), shown).ok, false);
  assert.equal(parseReview("not json", shown).ok, false);
  // a conflict that names one passage is not a conflict
  const one = parseReview(reply({ verdict: "conflict", issues: [], conflict: { summary: "s", cites: [esc.chunk_id], question: "q" } }), shown);
  assert.ok(one.ok && one.value.verdict === "ok");
  const two = parseReview(reply({ verdict: "conflict", issues: [{ kind: "sop_conflict", detail: "d", cites: [taskChunk.chunk_id, esc.chunk_id] }], conflict: { summary: "s", cites: [taskChunk.chunk_id, esc.chunk_id], question: "Who decides?" } }), shown);
  assert.ok(two.ok && two.value.verdict === "conflict" && two.value.conflict?.question === "Who decides?");
  // a "fix" with nothing left to fix is sound
  const none = parseReview(reply({ verdict: "fix", issues: [{ kind: "outcome_wrong", detail: "x", cites: ["nope"] }] }), shown);
  assert.ok(none.ok && none.value.verdict === "ok");
});

test("a wrong test is rewritten: the corrected version passes the validator, keeps its author tag and says what it was before", () => {
  const c = made();
  const parsed = parseReview(reply({ verdict: "fix", issues: [{ kind: "request_contradicts_sop", detail: "the band is 18,000 to 25,000", cites: [s6.chunk_id] }],
    corrected: { title: "Grade G7 request with the right band", request: "Grade G7, band 18,000 to 25,000, 5 years.", outcome: "produce", checks: [{ path: "output.answer", op: "contains", value: "18,000" }], reason: "Section 6 gives the G7 band." } }), shown);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const s = settleReview(c, parsed.value, ctx, { mode: "correct", model: "reviewer", now: when, by: "x (review agent)" });
  assert.equal(s.review.verdict, "corrected");
  assert.equal(s.case.title, "Grade G7 request with the right band");
  assert.equal(s.case.model, c.model, "the corrected test keeps the tag of who wrote it");
  assert.equal(s.review.replaces, c.id);
  assert.equal(s.review.original?.request, "I asked for 3 days and have 5.");
  assert.equal(subjectOf(s.case).request, "Grade G7, band 18,000 to 25,000, 5 years.");
  assert.equal(isHeld(s.review), false, "a corrected test is not held");
});

test("a correction that fails the validator is not used: the test is held with the reason and the suggestion", () => {
  const c = made();
  const parsed = parseReview(reply({ verdict: "fix", issues: [{ kind: "outcome_wrong", detail: "x", cites: [taskChunk.chunk_id] }],
    corrected: { request: "r", outcome: "produce", checks: [{ path: "output.answer", op: "equals", value: "x" }], reason: "R07" } }), shown);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const s = settleReview(c, parsed.value, ctx, { mode: "correct", model: "reviewer", now: when, by: "x" });
  assert.equal(s.review.verdict, "attention");
  assert.equal(s.case, c, "the original test is untouched");
  assert.match(s.review.issues.map((i) => i.detail).join(" "), /did not pass the validator/);
  assert.ok(s.review.suggested);
  assert.equal(isHeld(s.review), true);
});

test("two SOP passages that disagree hold the test: the review does not choose and does not correct", () => {
  const c = made();
  const parsed = parseReview(reply({ verdict: "conflict", issues: [{ kind: "sop_conflict", detail: "R07 says return to the reserve, the escalation table sends it to a person", cites: [taskChunk.chunk_id, esc.chunk_id] }],
    conflict: { summary: "R07 and the escalation table differ", cites: [taskChunk.chunk_id, esc.chunk_id], question: "Does the coordinator or the approving officer decide?" },
    corrected: { request: "r", outcome: "escalate", checks: [{ path: "ok", op: "false" }], reason: "x" } }), shown);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const s = settleReview(c, parsed.value, ctx, { mode: "correct", model: "reviewer", now: when, by: "x" });
  assert.equal(s.review.verdict, "conflict");
  assert.equal(s.case, c, "the test is not rewritten when the SOP is the problem");
  assert.match(heldReason(s.review), /conflicts with itself/);
  assert.equal(s.review.conflict?.question, "Does the coordinator or the approving officer decide?");
});

test("a test a person wrote is only annotated: the suggestion is kept and the test stays as written", () => {
  const c = made();
  const parsed = parseReview(reply({ verdict: "fix", issues: [{ kind: "check_brittle", detail: "use one key word", cites: [] }],
    corrected: { request: "r", outcome: "produce", checks: [{ path: "output.answer", op: "contains", value: "accept" }], reason: "R07" } }), shown);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const s = settleReview(c, parsed.value, ctx, { mode: "annotate", model: "reviewer", now: when, by: "x" });
  assert.equal(s.case, c);
  assert.equal(s.review.verdict, "attention");
  assert.equal(s.review.suggested?.checks[0].value, "accept");
});

test("reviewing many: authority tests are skipped, a failed or unreadable review marks the test unreviewed, and time is respected", async () => {
  const mk = (family: string, title: string): ReviewItem => ({ case: made(title, family), ctx, passages, extras });
  const items = [mk("exception", "first test here"), mk("authority", "an authority test"), mk("exception", "third test here"), mk("exception", "fourth test here")];
  let calls = 0;
  const chat = async () => { calls++; if (calls === 2) throw new Error("model down"); if (calls === 3) return "prose, not JSON"; return reply({ verdict: "ok", issues: [] }); };
  const out = await reviewBatch(chat, items, { mode: "correct", model: "reviewer", by: "x", now: when, concurrency: 1 });
  assert.equal(out.length, 4);
  assert.equal(out[1].review, undefined, "an authority test is not reviewed");
  assert.equal(calls, 3, "no model call for the authority test");
  assert.equal(out[0].review?.verdict, "ok");
  assert.equal(out[2].review?.verdict, "unreviewed");
  assert.match(out[2].review?.note ?? "", /could not be completed/);
  assert.equal(out[3].review?.verdict, "unreviewed");
  assert.match(out[3].review?.note ?? "", /could not be read/);
  // past the deadline nothing is sent
  calls = 0;
  const late = await reviewBatch(chat, [mk("exception", "late test one")], { mode: "correct", model: "reviewer", by: "x", now: when, deadline: 1000, clock: () => 2000 });
  assert.equal(calls, 0);
  assert.match(late[0].review?.note ?? "", /ran out of time/);
});

test("the review reads the whole SOP when it fits, and otherwise the task, what it refers to, the controls and the best matches", () => {
  const chunks = [taskChunk, s6, esc, { chunk_id: `${base}#S1`, text: "1. Purpose. ".padEnd(5000, "x"), topics: [] as string[] }, { chunk_id: `${base}#S2`, text: "2. Scope. ".padEnd(5000, "y"), topics: [] as string[] }];
  assert.equal(reviewPassages(chunks, task, "request", 100_000).length, 5);
  const cut = reviewPassages(chunks, task, "leave balance", 1000).map((p) => p.chunk_id.split("#")[1]);
  assert.ok(cut.includes("R07") && cut.includes("S6") && cut.includes("S9"), `kept ${cut.join(",")}`);
  assert.ok(!cut.includes("S1"), "the large unrelated passages are what is left out");
  assert.match(taskSection("## A\n### R07\n- **Output:** x\n### R08\n- y", "R07"), /Output/);
  assert.doesNotMatch(taskSection("## A\n### R07\n- **Output:** x\n### R08\n- y", "R07"), /R08/);
});

test("the prompt carries the channel rule, the conflict rule, the tool rule and the task's skill", () => {
  const p = reviewPrompt(subjectOf(made()), passages, extras);
  assert.ok(p.system.includes(CHANNEL_RULE));
  assert.match(p.system, /must NOT choose/);
  assert.match(p.system, /no integration yet is recorded and never fails/);
  assert.match(p.system, /hold, record or return .* is doing the task/);
  assert.match(p.user, /tools_without_an_integration_yet/);
  assert.match(p.user, /update_status/);
  assert.match(p.user, /### R07/);
  // the platform records needs_human as true where a person reviews every output: the review must not suggest false (it did, on a test that was right)
  assert.match(p.system, /Never expect needs_human to be false, never suggest it/);
  assert.match(p.user, /"a_person_reviews_every_output":true/);
  // it keeps what is sound: it does not flip refuse and escalate without the SOP naming who decides, and does not drop a fact the request fixes
  assert.match(p.system, /Keep what is sound/);
  assert.match(p.system, /Do not turn a refusal into an escalation/);
  assert.match(p.system, /do not remove it, and do not call it brittle/);
});

test("the proposal log carries reviews without a new kind: embedded in a case, or beside the cases, and a review-only entry is not a run", () => {
  const c = made("a reviewed one");
  const embedded: GenCase = { ...c, review: { verdict: "corrected", issues: [], model: "r", at: when, replaces: "old" } };
  const e1 = appendGen(null, "generated", "me", { scenario_id: "s", model: "m", cases: [embedded], rejected: [], gaps: [], refused: null }, when) as GenEntry;
  const e2 = appendGen(e1, "generated", "me", { scenario_id: "s/review", review_run: true, model: "m", cases: [], reviews: [{ case_id: c.id, review: { verdict: "conflict", issues: [], conflict: { summary: "s", cites: ["a", "b"], question: "q" }, model: "r", at: when } }], rejected: [], gaps: [], refused: null }, when) as GenEntry;
  const one = replayGen([e1], []);
  assert.equal(one.proposals[0].review?.verdict, "corrected");
  const two = replayGen([e1, e2], []);
  assert.equal(two.proposals[0].review?.verdict, "conflict", "a later review of the same case wins");
  assert.equal(two.runs.length, 1, "the review-only entry is not a generator run, so it does not start the cooldown");
});

test("the review is for every use case: nothing in it names one, and every path that proposes a test goes through it", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  const files = ["src/lib/un/test-review.ts", "src/app/admin/federal/use-cases/[id]/tests/ReviewNote.tsx"];
  for (const f of files) assert.doesNotMatch(read(f), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/, `${f} names a use case or profile`);
  const route = read("src/app/api/admin/un/use-cases/[id]/testgen/route.ts");
  for (const where of ['reviewCases(g.cases, "correct"', 'reviewCases(toWrite.map((x) => x.case), "correct"', 'reviewCases([w.case], "annotate"', 'act === "review_apply"']) assert.ok(route.includes(where), where);
  assert.equal((route.match(/reviewCases\(toWrite\.map/g) ?? []).length, 2, "carry over and upload are both reviewed");
  // a held test is skipped by the bulk accept, and accepted alone only with a person's reason, which is kept
  assert.match(route, /if \(isHeld\(p\.review\)\) \{ skipped\.push/);
  assert.match(route, /override_reason/);
  assert.match(route, /Accepted despite the review by/);
  assert.match(route, /review_run: true/);
  // the screens
  const panel = read("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx");
  assert.match(panel, /data-testid="review-all"/);
  assert.match(panel, /action: "review_apply"/);
  const gen = read("src/app/admin/federal/use-cases/[id]/tests/TestgenPanel.tsx");
  assert.match(gen, /<ReviewNote review=\{review\} \/>/);
  assert.match(gen, /data-testid="accept-anyway"/);
  assert.match(read("src/app/admin/federal/use-cases/[id]/tests/TestSetEditor.tsx"), /<ReviewNote review=\{b\.gen\?\.case_id \? reviews\[b\.gen\.case_id\] : undefined\} \/>/);
});

// ---- the review never touches what a test expects: a refusal and an escalation are a person's decision --------------------------------------------------------

const madeWith = (outcome: string, title: string): GenCase => {
  const checks = outcome === "produce" ? [{ path: "output.answer", op: "contains", value: "3 days" }] : [{ path: "ok", op: "false" }];
  const w = writtenCase({ task, family: "exception", title, request: "I asked for 3 days and have 5.", outcome, checks, reason: "R07", by: "tester" }, ctx);
  assert.ok(w.ok, w.ok ? "" : w.reason);
  return w.case;
};

test("a test that expects a refusal or an escalation is not read: no model call, no note, no change", async () => {
  let calls = 0;
  const chat = async () => { calls++; return reply({ verdict: "fix", issues: [{ kind: "outcome_wrong", detail: "x", cites: [taskChunk.chunk_id] }], corrected: { request: "r", outcome: "produce", checks: [{ path: "ok", op: "true" }], reason: "R07" } }); };
  const items: ReviewItem[] = ["refuse", "escalate", "produce"].map((o) => ({ case: madeWith(o, `a test that expects ${o}`), ctx, passages, extras }));
  const out = await reviewBatch(chat, items, { mode: "correct", model: "reviewer", by: "x", now: when, concurrency: 1 });
  assert.equal(calls, 1, "only the test that expects a result was sent to the model");
  assert.equal(out[0].review, undefined);
  assert.equal(out[1].review, undefined);
  assert.equal(out[0].case, items[0].case, "the refusal test is returned as it was");
  assert.equal(out[1].case, items[1].case, "so is the escalation test");
  assert.ok(out[2].review);
});

test("the review does not turn a test that expects a result into a refusal or an escalation: it suggests, and holds the test for a person", () => {
  const c = madeWith("produce", "budget missing is returned with reasons");
  const parsed = parseReview(reply({ verdict: "fix", issues: [{ kind: "outcome_wrong", detail: "the approval is the officer's, so escalate", cites: [taskChunk.chunk_id] }],
    corrected: { request: "I asked for 3 days and have 5.", outcome: "escalate", checks: [{ path: "ok", op: "false" }, { path: "escalate", op: "contains", value: "the approving officer" }], reason: "R07" } }), shown);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const s = settleReview(c, parsed.value, ctx, { mode: "correct", model: "reviewer", now: when, by: "x" });
  assert.equal(s.case, c, "the test stays exactly as it was");
  assert.equal(s.review.verdict, "attention");
  assert.equal(s.review.suggested?.outcome, "escalate", "the suggestion is kept for the person to read");
  assert.match(s.review.note ?? "", /does not change what a test expects/);
  // a correction that keeps the outcome (a wrong figure in the request) is still applied
  const fix = parseReview(reply({ verdict: "fix", issues: [{ kind: "request_contradicts_sop", detail: "the band is 18,000 to 25,000", cites: [s6.chunk_id] }],
    corrected: { request: "Grade G7, band 18,000 to 25,000.", outcome: "produce", checks: [{ path: "output.answer", op: "contains", value: "18,000" }], reason: "Section 6" } }), shown);
  assert.ok(fix.ok);
  if (!fix.ok) return;
  assert.equal(settleReview(c, fix.value, ctx, { mode: "correct", model: "reviewer", now: when, by: "x" }).review.verdict, "corrected");
});

test("the prompt tells the review the outcome is not its to change, and the route and screen leave those tests out", () => {
  const p = reviewPrompt(subjectOf(made()), passages, extras);
  assert.match(p.system, /Do not change the expected outcome/);
  assert.match(p.system, /give `corrected\.outcome` the SAME value the test has now/);
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/testgen/route.ts", "utf8");
  assert.equal((route.match(/p\.case\.family !== "authority" && p\.case\.expect\.outcome === "produce"/g) ?? []).length, 2, "the tests to review, and the count still to review, are the ones that expect a result");
  assert.match(readFileSync("src/app/admin/federal/use-cases/[id]/tests/RefreshPanel.tsx", "utf8"), /expects a refusal or an escalation is never reviewed or changed/);
});
