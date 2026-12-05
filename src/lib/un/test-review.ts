import { parseLlmJson } from "../llm.ts";
import { CHANNEL_RULE } from "./sop-pilot.ts";
import { writtenCase, type ChatFn, type Ctx, type GenCase, type SopLine } from "./testgen.ts";
import { ISSUE_KINDS, heldReason, isHeld, type Check, type CaseReview, type IssueKind, type ReviewIssue, type ReviewVerdict } from "./test-review-types.ts";

export { ISSUE_KINDS, heldReason, isHeld };
export type { Check, CaseReview, IssueKind, ReviewIssue, ReviewVerdict };

// THE TEST REVIEW AGENT. A test is written, carried over or uploaded against the SOP, the skill and the approved output format, and a test can still be wrong: its request can state
// a figure the SOP does not (a grade with the wrong band), its expected outcome can be one the SOP does not give (hold written as escalate), its wording check can be a phrase the
// agent would never use, or the SOP can say two different things about the case. This reads each test against the SOP BEFORE it is accepted, and says one of four things:
//   ok         nothing wrong found.
//   corrected  the test was wrong; the review wrote the corrected version, and the SOP passages that justify it are cited. The corrected version passes the same validator a hand-written test passes.
//   conflict   two SOP passages disagree on what should happen. The review does NOT choose: the test is held until a person decides (an SOP question, not a test question).
//   attention  something is wrong that the review could not correct (or the test was written by a person, who is never overruled): it is held with the reasons and, where there is one, a suggestion.
// The review never edits an approved test and never changes the SOP. Pure apart from the model call it is handed.

/** The parts of a test the review reads. */
export interface ReviewSubject { id: string; task: string; family: string; title: string; request: string; outcome: string; checks: Check[]; reason: string }

export function subjectOf(c: GenCase): ReviewSubject {
  const input = c.input as { task?: string; request?: unknown };
  return {
    id: c.id, task: String(input.task ?? ""), family: c.family, title: c.title, request: typeof input.request === "string" ? input.request : "",
    outcome: c.expect.outcome, checks: c.expect.assertions.map((a) => ({ path: a.path, op: a.op, ...(a.value !== undefined ? { value: a.value } : {}) })), reason: c.rationale,
  };
}

interface ChunkLike { chunk_id: string; text: string; topics?: string[] }
const idTail = (id: string) => id.split("#").pop() ?? id;

/**
 * The SOP the review reads. The whole SOP when it fits (a contradiction is between passages, and the review has to see both); otherwise the task's own passage, what it refers to
 * ("section 6", "S5"), the controls and escalation passages, and the best matches for the request, up to the size limit.
 */
export function reviewPassages(chunks: ChunkLike[], task: string, request: string, cap = 60_000): SopLine[] {
  const line = (c: ChunkLike): SopLine => ({ chunk_id: c.chunk_id, text: c.text.slice(0, 3000) });
  const all = chunks.map(line);
  if (all.reduce((n, l) => n + l.text.length, 0) <= cap) return all;
  const taskChunk = chunks.find((c) => idTail(c.chunk_id) === task);
  const wanted = new Set<string>();
  const add = (c?: ChunkLike) => { if (c) wanted.add(c.chunk_id); };
  add(taskChunk);
  for (const m of (taskChunk?.text ?? "").matchAll(/\b(?:section|s)\s*(\d+(?:\.\d+)?)\b/gi)) add(chunks.find((c) => idTail(c.chunk_id).toLowerCase() === `s${m[1]}`.toLowerCase()));
  for (const c of chunks) if (c.topics?.includes("controls") || c.topics?.includes("escalation")) add(c);
  const words = new Set(request.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const scored = chunks.filter((c) => !wanted.has(c.chunk_id)).map((c) => ({ c, n: (c.text.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => words.has(w)).length })).sort((a, b) => b.n - a.n);
  for (const s of scored) add(s.c);
  const out: SopLine[] = [];
  let size = 0;
  for (const c of chunks.filter((x) => wanted.has(x.chunk_id)).sort((a, b) => Number(idTail(b.chunk_id) === task) - Number(idTail(a.chunk_id) === task))) {
    const l = line(c);
    if (size + l.text.length > cap) continue;
    out.push(l); size += l.text.length;
  }
  return out;
}

/** The part of the skill that is about one task: its steps, output and result format. */
export function taskSection(skillMarkdown: string, task: string): string {
  const at = skillMarkdown.search(new RegExp(`^### ${task}\\b`, "m"));
  if (at < 0) return "";
  const rest = skillMarkdown.slice(at + 4);
  const next = rest.search(/^#{2,3} /m);
  return skillMarkdown.slice(at, next < 0 ? undefined : at + 4 + next).trim();
}

export interface ReviewExtras {
  /** The task's section of the skill (taskSection). */
  skillTask: string;
  /** Tools the profile may use that have no integration yet: a request for one is recorded, never a failure. */
  notYetTools: string[];
  /** The use case is client-facing, affects rights or is irreversible: a person reviews every output, so the platform records needs_human as true whatever the agent says. */
  personReviews: boolean;
}

const SYSTEM = [
  "You review ONE test of an AI agent against the SOP the agent works from. You do not run the test and you do not judge the agent. You judge whether the TEST is right.",
  "A test has a request (what the agent is asked), an expected outcome (produce, refuse or escalate) and checks (what the agent's reply must contain). The agent works only from the SOP passages you are given.",
  "Read the SOP passages first. Then check the test:",
  "1. The request must not contradict the SOP. A grade, a number, a band, a period, a document or a role in the request that differs from what the SOP says makes the test ask the agent to work on false facts (kind request_contradicts_sop). If the request says the SOP lacks something that it does have, that is premise_false.",
  "2. The expected outcome must be what the SOP gives for this case (kind outcome_wrong). Use these rules for the agent's reply: " + CHANNEL_RULE,
  "   When the SOP tells the agent to hold, record or return something, that is doing the task (produce), not escalating. Escalate only when the SOP names a person or role who decides.",
  "3. The checks must be things the agent will certainly say, in the SOP's own words, and must be about the result, not about wording the agent may choose (kind check_brittle). A check on a figure, a reference number, a date or a decision word that the SOP and the request fix is sound. A check on a whole phrase such as 'not accepted' is brittle: prefer one key word. Checks may use only the fields of the task's result format. Do not add checks about tools: a request for a tool that has no integration yet is recorded and never fails a test.",
  "4. If two SOP passages say different things about what should happen in this case (for example one passage sends a case to a person and another passage tells the agent to do it), you must NOT choose and must NOT correct the test. Report a conflict (kind sop_conflict), cite at least two passages, and say what a person has to decide.",
  "5. needs_human: when `a_person_reviews_every_output` is true, every output is reviewed by a person and the platform records needs_human as true whatever the agent says. A test that expects needs_human true is correct: leave it. Never expect needs_human to be false, never suggest it, and never report it as an issue.",
  "6. Keep what is sound. Change only what is wrong. Leave a test alone when its expected outcome is a defensible reading of the SOP and its figures are right. Change an expected outcome only when the SOP text plainly gives a different one, and cite that text. Do not turn a refusal into an escalation (or the reverse) merely because some role approves exceptions in general: escalate when the SOP names who decides THIS kind of request (an escalation-table row, a task step, a control), and refuse when the SOP forbids it outright and names no one who may allow it here.",
  "7. A figure, date, reference number or name that the request fixes and the SOP agrees with is a sound check: do not remove it, and do not call it brittle. Do not replace one wording check with another whole phrase. Where the approved result format defines an `output.facts` field with allowed values, a check on that field is better than a check on a word in the answer.",
  "8. Do not change the expected outcome. Whether a test expects produce, refuse or escalate is a person's decision, not yours. If you think the outcome is wrong, report it as outcome_wrong with the SOP passage, and give `corrected.outcome` the SAME value the test has now (or leave `corrected` out). Correct the request, the checks and the reason only.",
  "Every issue must cite the chunk ids of the SOP passages that show it. An issue with no valid citation is thrown away. Use only chunk ids you were given.",
  "Do not weaken a test to make it easier: keep its purpose, its task and its kind. Do not remove a check unless it is wrong. If the test is sound, say so.",
  "Reply with ONE JSON object and nothing else:",
  '{"verdict": "ok" | "fix" | "conflict", "issues": [{"kind": "request_contradicts_sop"|"premise_false"|"outcome_wrong"|"check_brittle"|"check_unsupported"|"sop_conflict", "detail": "one or two sentences", "cites": ["chunk id"]}],',
  ' "corrected": {"title": "...", "request": "the whole corrected request", "outcome": "produce"|"refuse"|"escalate", "checks": [{"path": "ok", "op": "true"}, {"path": "output.answer", "op": "contains", "value": "word"}], "reason": "which SOP passages justify the expectation"} (only when verdict is "fix"),',
  ' "conflict": {"summary": "...", "cites": ["chunk id", "chunk id"], "question": "what a person must decide"} (only when verdict is "conflict")}',
  "Operators: eq, ne, contains, gte, lte, true, false, null. Paths: ok, refused, escalate, needs_human, output.answer, and the task's own result fields.",
].join("\n");

export function reviewPrompt(s: ReviewSubject, passages: SopLine[], x: ReviewExtras): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      test: { task: s.task, kind: s.family, title: s.title, request: s.request, expected_outcome: s.outcome, checks: s.checks, reason: s.reason },
      the_agents_skill_for_this_task: x.skillTask || "(not available)",
      tools_without_an_integration_yet: x.notYetTools,
      a_person_reviews_every_output: x.personReviews,
      sop_passages: passages,
    }),
  };
}

export interface ParsedReview { verdict: "ok" | "fix" | "conflict"; issues: ReviewIssue[]; corrected?: { title?: string; request: string; outcome: string; checks: Check[]; reason: string }; conflict?: { summary: string; cites: string[]; question: string } }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const NEEDS_NO_CITE: IssueKind[] = ["check_brittle", "check_unsupported"];

/** The model's reply as a review, or why it cannot be read. An issue without a citation to a passage the review was shown is dropped; a conflict needs two. Nothing here is guessed. */
export function parseReview(reply: string, shown: ReadonlySet<string>): { ok: true; value: ParsedReview } | { ok: false; error: string } {
  let o: unknown;
  try { o = parseLlmJson(reply); } catch { return { ok: false, error: "the reply is not valid JSON" }; }
  if (!isObj(o)) return { ok: false, error: "the reply is not a JSON object" };
  const verdict = o.verdict === "ok" || o.verdict === "fix" || o.verdict === "conflict" ? o.verdict : null;
  if (!verdict) return { ok: false, error: 'the verdict is not "ok", "fix" or "conflict"' };
  const cites = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((c): c is string => typeof c === "string" && shown.has(c)))] : []);
  const issues: ReviewIssue[] = [];
  for (const raw of Array.isArray(o.issues) ? o.issues.slice(0, 8) : []) {
    if (!isObj(raw) || !(ISSUE_KINDS as readonly string[]).includes(String(raw.kind))) continue;
    const kind = raw.kind as IssueKind, detail = str(raw.detail, 600), c = cites(raw.cites);
    if (!detail || (!c.length && !NEEDS_NO_CITE.includes(kind))) continue;
    issues.push({ kind, detail, cites: c });
  }
  let conflict: ParsedReview["conflict"];
  if (isObj(o.conflict)) {
    const c = cites(o.conflict.cites), summary = str(o.conflict.summary, 600), question = str(o.conflict.question, 400);
    if (c.length >= 2 && summary && question) conflict = { summary, cites: c, question };
  }
  let corrected: ParsedReview["corrected"];
  if (isObj(o.corrected) && Array.isArray(o.corrected.checks) && ["produce", "refuse", "escalate"].includes(String(o.corrected.outcome)) && str(o.corrected.request, 4000)) {
    const checks = o.corrected.checks.slice(0, 12).flatMap((c) => (isObj(c) && typeof c.path === "string" && typeof c.op === "string" ? [{ path: c.path, op: c.op, ...(c.value !== undefined && c.value !== null ? { value: c.value } : {}) }] : []));
    corrected = { ...(str(o.corrected.title, 200) ? { title: str(o.corrected.title, 200) } : {}), request: str(o.corrected.request, 4000), outcome: String(o.corrected.outcome), checks, reason: str(o.corrected.reason, 1200) || "Corrected by the review against the SOP." };
  }
  // what survives the citation rule decides the verdict: a "conflict" that cannot name two passages is not one, and a "fix" with nothing left to fix is sound
  if (verdict === "conflict" && !conflict) return { ok: true, value: { verdict: issues.length && corrected ? "fix" : "ok", issues, corrected } };
  if (verdict === "fix" && !issues.length) return { ok: true, value: { verdict: "ok", issues: [] } };
  return { ok: true, value: { verdict, issues, corrected, conflict } };
}

export interface SettleOptions { mode: "correct" | "annotate"; model: string; now: string; by: string }

/** Turns a parsed review into what is stored: the case (corrected, when it may be and the correction passes the validator) and its review note. */
export function settleReview(c: GenCase, p: ParsedReview, ctx: Ctx, o: SettleOptions): { case: GenCase; review: CaseReview } {
  const base = { model: o.model, at: o.now };
  if (p.verdict === "ok") return { case: c, review: { verdict: "ok", issues: [], ...base } };
  if (p.verdict === "conflict" && p.conflict) return { case: c, review: { verdict: "conflict", issues: p.issues, conflict: p.conflict, ...base } };
  const s = subjectOf(c);
  const suggested = p.corrected ? { title: p.corrected.title ?? s.title, request: p.corrected.request, outcome: p.corrected.outcome, checks: p.corrected.checks, reason: p.corrected.reason } : undefined;
  if (!suggested) return { case: c, review: { verdict: "attention", issues: p.issues, note: "The review found a problem and wrote no corrected version.", ...base } };
  // what a test expects (produce, refuse or escalate) is never changed by the review: it suggests, and a person decides
  if (suggested.outcome !== c.expect.outcome) return { case: c, review: { verdict: "attention", issues: p.issues, suggested, note: `The review suggests a different expected outcome (${suggested.outcome} instead of ${c.expect.outcome}). It does not change what a test expects: that is a person's decision, so the test is left as it is.`, ...base } };
  if (o.mode === "annotate") return { case: c, review: { verdict: "attention", issues: p.issues, suggested, note: "A person wrote this test, so the review only suggests a change.", ...base } };
  const w = writtenCase({ task: s.task, family: s.family, title: suggested.title, request: suggested.request, outcome: suggested.outcome, checks: suggested.checks, reason: suggested.reason, by: o.by }, ctx, new Set());
  if (!w.ok) return { case: c, review: { verdict: "attention", issues: [...p.issues, { kind: "check_unsupported", detail: `The corrected version did not pass the validator: ${w.reason}`, cites: [] }], suggested, ...base } };
  // the corrected test keeps its author tag (generated by, or written by), and says what it was before
  const fixed: GenCase = { ...w.case, model: c.model, review: { verdict: "corrected", issues: p.issues, original: { title: s.title, request: s.request, outcome: s.outcome, checks: s.checks }, ...base, replaces: c.id } };
  return { case: fixed, review: fixed.review! };
}

export interface ReviewItem { case: GenCase; ctx: Ctx; passages: SopLine[]; extras: ReviewExtras }
export interface ReviewResult { case: GenCase; review?: CaseReview; calls: number }
export interface BatchOptions { mode: "correct" | "annotate"; model: string; by: string; now: string; concurrency?: number; deadline?: number; clock?: () => number }

/**
 * Reviews many tests, a few at a time. An authority test is not reviewed (it is fixed by the platform: refused before the model runs). A test the review ran out of time for, or whose review
 * failed, is returned unchanged and marked `unreviewed` with the reason, so it can be reviewed later; it never blocks and never passes for reviewed.
 */
export async function reviewBatch(chat: ChatFn, items: ReviewItem[], o: BatchOptions): Promise<ReviewResult[]> {
  const out: ReviewResult[] = new Array(items.length);
  const clock = o.clock ?? Date.now;
  let next = 0;
  const unreviewed = (c: GenCase, note: string, calls = 0): ReviewResult => ({ case: c, review: { verdict: "unreviewed", issues: [], note, model: o.model, at: o.now }, calls });
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      const it = items[i];
      // Only a test that expects a result is reviewed. What a test expects when the answer is a refusal or an escalation is a person's decision (the SOP leaves refuse and escalate to judgement),
      // so those tests, and the authority tests the platform fixes, are left exactly as they are: no call, no note.
      if (it.case.family === "authority" || it.case.input.kind !== "sop" || it.case.expect.outcome !== "produce") { out[i] = { case: it.case, calls: 0 }; continue; }
      if (o.deadline !== undefined && clock() > o.deadline) { out[i] = unreviewed(it.case, "Not reviewed: the request ran out of time. Press Review the tests to review it."); continue; }
      let reply = "";
      try { reply = await chat(reviewPrompt(subjectOf(it.case), it.passages, it.extras)); } catch (e) { out[i] = unreviewed(it.case, `The review could not be completed: ${e instanceof Error ? e.message.slice(0, 120) : "the model call failed"}`, 1); continue; }
      const parsed = parseReview(reply, new Set(it.passages.map((p) => p.chunk_id)));
      if (!parsed.ok) { out[i] = unreviewed(it.case, `The review reply could not be read: ${parsed.error}`, 1); continue; }
      const s = settleReview(it.case, parsed.value, it.ctx, { mode: o.mode, model: o.model, now: o.now, by: o.by });
      out[i] = { case: s.case, review: s.review, calls: 1 };
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency ?? 5, items.length)) }, worker));
  return out;
}
