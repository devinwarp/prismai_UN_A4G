import { createHash } from "node:crypto";
import type { ChatFn } from "./testgen.ts";
import type { SopPilotCase, SopPilotJob, SopPilotResult } from "./sop-pilot.ts";

// THE TUNER, as a process rather than a rewrite. The first tuner wrote a whole new guidance every round and kept the best-scoring round. Measured on UC09 it kept only 0-21% of the guidance it
// was given, fixed 46% of the failing tests per change but broke 9% of the passing ones, and after the first round its scores wandered. The older tuning engine (tuning-fix.ts, auto-tune.ts)
// worked differently, and this takes its process: change one thing at a time, keep it only if it fixes the miss and breaks nothing that was right, and measure on cases the tuner never reads.
//
//  1. GUIDANCE IS BLOCKS, one per task. A case is given only the block of its own task, so tasks cannot disturb each other and one block can be kept or reverted alone.
//  2. A SPLIT of the approved tests into TUNING tests, which the tuner reads in full, and HELD-OUT tests, which it never reads (stable: decided by a hash of the test, not by chance or by a person).
//  3. The tuner may rewrite only the blocks of tasks that FAIL on a tuning test. The code, not the prompt, keeps every other block exactly as it was.
//  4. A rewritten block is KEPT only if it fixes at least one failing tuning test of its task, breaks no tuning test that passed (a new hard failure counts as breaking), and breaks no held-out
//     test of its task. Otherwise that task's block goes back to what it was.
//  5. It stops when no tuning test fails, or after two rounds in a row that kept nothing, or at the round limit. Certify runs the retained guidance.
// Nothing here approves anything: the certification and the business owner's approval come after, as before. Pure: no I/O.

export const MAX_BLOCK_CHARS = 1000;
export const MAX_GUIDANCE = 5000;
export const STALL_ROUNDS = 2;
export const HOLDOUT_SHARE = 0.3;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// ---- guidance as blocks -----------------------------------------------------------------------------------------------------

export interface Blocks { /** Text that applies to every task. Only guidance written before blocks existed has any; the tuner never edits it. */ general: string; tasks: Record<string, string> }
export const emptyBlocks = (): Blocks => ({ general: "", tasks: {} });

/** "## General" and "## T04" headings split the text; text with no heading at all is guidance from before blocks and becomes the general part. */
export function parseBlocks(text: string): Blocks {
  const out = emptyBlocks();
  const t = (text ?? "").trim();
  if (!t) return out;
  if (!/^## /m.test(t)) { out.general = t; return out; }
  for (const part of t.split(/^## /m)) {
    if (!part.trim()) continue;
    const nl = part.indexOf("\n");
    const head = (nl < 0 ? part : part.slice(0, nl)).trim();
    const body = (nl < 0 ? "" : part.slice(nl + 1)).trim();
    if (/^general$/i.test(head)) out.general = body;
    else if (body) out.tasks[head] = body;
  }
  return out;
}

export function assembleBlocks(b: Blocks): string {
  const parts = [...(b.general.trim() ? [`## General\n${b.general.trim()}`] : []), ...Object.keys(b.tasks).sort().filter((k) => b.tasks[k].trim()).map((k) => `## ${k}\n${b.tasks[k].trim()}`)];
  return parts.join("\n\n");
}

/** What one case is given: the general text and the block of ITS task, nothing of any other task. */
export function instructionsFor(guidance: string, taskId: string): string {
  const b = parseBlocks(guidance);
  return [b.general, b.tasks[taskId]].filter((x) => x && x.trim()).join("\n\n");
}

// ---- the split --------------------------------------------------------------------------------------------------------------

export interface Split { tune: string[]; holdout: string[] }
const isAuthority = (t: SopPilotCase) => t.family === "authority" || t.input.requested_task !== t.input.task;

/** About 30% of each task's tests (at least one, only where a task has four or more) are held out, chosen by a hash of the test and the context so the split is stable and nobody picks. Authority tests are
 * blocked before inference, can never fail a tuning round, and stay with the tuning tests. */
export function splitTests(cases: SopPilotCase[], salt: string, share = HOLDOUT_SHARE): Split {
  const held = new Set<string>();
  const byTask = new Map<string, SopPilotCase[]>();
  for (const c of cases.filter((x) => !isAuthority(x))) byTask.set(c.input.task, [...(byTask.get(c.input.task) ?? []), c]);
  for (const list of byTask.values()) {
    if (list.length < 4) continue;
    const n = Math.max(1, Math.floor(list.length * share));
    for (const c of [...list].sort((a, b) => sha(`${salt}:${a.id}`).localeCompare(sha(`${salt}:${b.id}`))).slice(0, n)) held.add(c.id);
  }
  return { tune: cases.filter((c) => !held.has(c.id)).map((c) => c.id), holdout: cases.filter((c) => held.has(c.id)).map((c) => c.id) };
}

// ---- the state a tune run keeps ---------------------------------------------------------------------------------------------

export interface Retained { blocks: Blocks; /** The latest result of every test under the blocks kept so far. */ results: SopPilotResult[]; /** Rounds in a row that kept nothing. */ stall: number }
export interface RoundChange { task: string; verdict: "kept" | "reverted"; fixed: string[]; broke: string[]; heldOutBroke: string[] }

// ---- keeping a change only if it is verified -------------------------------------------------------------------------------

/** For each task whose block was rewritten: kept only if it fixes a failing tuning test of the task and breaks nothing that was right, tuning or held out. */
export function verifyChanges(o: { retained: SopPilotResult[]; round: SopPilotResult[]; changed: string[]; cases: SopPilotCase[]; split: Split }): RoundChange[] {
  const before = new Map(o.retained.map((r) => [r.id, r]));
  const after = new Map(o.round.map((r) => [r.id, r]));
  const tune = new Set(o.split.tune), held = new Set(o.split.holdout);
  return o.changed.map((task): RoundChange => {
    const mine = o.cases.filter((c) => c.input.task === task);
    const worse = (id: string) => { const b = before.get(id), a = after.get(id); return !!b && !!a && ((b.passed && !a.passed) || (!b.hardFailure && a.hardFailure)); };
    const fixed = mine.filter((c) => tune.has(c.id) && before.get(c.id)?.passed === false && after.get(c.id)?.passed === true).map((c) => c.id);
    const broke = mine.filter((c) => tune.has(c.id) && worse(c.id)).map((c) => c.id);
    const heldOutBroke = mine.filter((c) => held.has(c.id) && worse(c.id)).map((c) => c.id);
    return { task, verdict: fixed.length > 0 && !broke.length && !heldOutBroke.length ? "kept" : "reverted", fixed, broke, heldOutBroke };
  });
}

/** What the tuner proposed, restricted to what it may change: only tasks that fail on a tuning test, only plain text of a bounded size, and the whole guidance within its limit. Everything else is
 * the retained blocks, untouched. */
/** A block that is over its limit, cut back to its last whole sentence within the limit (null if that would leave less than half of it). Only used on the retry: the cut block is still kept only if the
 * verification after the round shows it fixes a failing test and breaks nothing. */
export function fitBlock(text: string): string | null {
  const t = text.trim();
  if (t.length <= MAX_BLOCK_CHARS) return t;
  const head = t.slice(0, MAX_BLOCK_CHARS);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf(".\n"), head.lastIndexOf("\n"), head.endsWith(".") ? head.length - 1 : -1);
  return end >= MAX_BLOCK_CHARS / 2 ? head.slice(0, end + 1).trim() : null;
}

export function mergeProposal(retained: Blocks, proposal: unknown, failingTasks: string[], opts: { cutOverlong?: boolean } = {}): { ok: true; candidate: Blocks; changed: string[]; ignored: { task: string; why: string }[] } | { ok: false; why: string } {
  const tasks = proposal && typeof proposal === "object" ? (proposal as { tasks?: unknown }).tasks : undefined;
  if (!tasks || typeof tasks !== "object") return { ok: false, why: "The tuning agent did not return guidance for any task." };
  const ignored: { task: string; why: string }[] = [];
  const next: Blocks = { general: retained.general, tasks: { ...retained.tasks } };
  const changed: string[] = [];
  for (const [task, text] of Object.entries(tasks as Record<string, unknown>)) {
    if (!failingTasks.includes(task)) { ignored.push({ task, why: "that task has no failing tuning test: its guidance is kept as it was" }); continue; }
    if (typeof text !== "string" || !text.trim()) { ignored.push({ task, why: "empty" }); continue; }
    let block = text.trim();
    if (block.length > MAX_BLOCK_CHARS) {
      const cut = opts.cutOverlong ? fitBlock(block) : null;
      if (!cut) { ignored.push({ task, why: `longer than ${MAX_BLOCK_CHARS} characters (it was ${block.length}; write it in at most ${MAX_BLOCK_CHARS - 150})` }); continue; }
      block = cut;
    }
    if (block === (retained.tasks[task] ?? "").trim()) { ignored.push({ task, why: "no change" }); continue; }
    next.tasks[task] = block; changed.push(task);
  }
  // within the whole limit: the longest rewrites go first
  while (changed.length && assembleBlocks(next).length > MAX_GUIDANCE) {
    const longest = [...changed].sort((a, b) => next.tasks[b].length - next.tasks[a].length)[0];
    ignored.push({ task: longest, why: "the guidance as a whole would pass its limit" });
    if (retained.tasks[longest] === undefined) delete next.tasks[longest]; else next.tasks[longest] = retained.tasks[longest];
    changed.splice(changed.indexOf(longest), 1);
  }
  return changed.length ? { ok: true, candidate: next, changed, ignored } : { ok: false, why: `The tuning agent proposed nothing usable (${ignored.map((i) => `${i.task}: ${i.why}`).join("; ") || "no tasks"}).` };
}

/** The retained state after a round: a kept block replaces the old one, a reverted block goes back, and the retained results of a kept task are the round's. */
export function applyVerdicts(o: { retained: Retained; candidate: Blocks; round: SopPilotResult[]; changes: RoundChange[]; cases: SopPilotCase[] }): Retained {
  const kept = o.changes.filter((c) => c.verdict === "kept").map((c) => c.task);
  const blocks: Blocks = { general: o.retained.blocks.general, tasks: { ...o.retained.blocks.tasks } };
  for (const t of kept) blocks.tasks[t] = o.candidate.tasks[t];
  const keptIds = new Set(o.cases.filter((c) => kept.includes(c.input.task)).map((c) => c.id));
  const fresh = new Map(o.round.map((r) => [r.id, r]));
  const results = o.retained.results.map((r) => (keptIds.has(r.id) ? fresh.get(r.id) ?? r : r));
  return { blocks, results, stall: kept.length ? 0 : o.retained.stall + 1 };
}

// ---- what the tuner remembers ---------------------------------------------------------------------------------------------------

/** After this many reverted rewrites of one task, guidance is not what that task needs: it is left out of tuning and the run says so. */
export const MAX_REVERTS = 3;
export interface LedgerEntry { task: string; rule: string; outcome: string }

const plain = (title: string) => title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 90);

/** Every rewrite of this run that was tried and reverted: the rule, and what it did (which passing tests it broke, or that it fixed nothing). The tuner is shown them so it does not write the same rule again. */
export function attemptLedger(rounds: readonly { proposal?: Record<string, string>; changes?: RoundChange[] }[], titleOf: (id: string) => string): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  for (const r of rounds) for (const c of r.changes ?? []) {
    if (c.verdict !== "reverted") continue;
    const rule = String(r.proposal?.[c.task] ?? "").trim();
    if (!rule || out.some((l) => l.task === c.task && l.rule === rule)) continue;
    const broke = [...new Set([...c.broke, ...c.heldOutBroke].map((id) => plain(titleOf(id))))];
    out.push({ task: c.task, rule: rule.slice(0, 900), outcome: broke.length ? `reverted: it fixed ${c.fixed.length} failing test(s) but broke ${broke.length} test(s) that passed (${broke.join("; ")})` : "reverted: it fixed none of the failing tests, so the agent still fails the same way" });
  }
  return out;
}

/** The tasks whose rewrites were reverted MAX_REVERTS times: more guidance will not fix them. */
export function exhaustedTasks(rounds: readonly { changes?: RoundChange[] }[]): Set<string> {
  const n = new Map<string, number>();
  for (const r of rounds) for (const c of r.changes ?? []) if (c.verdict === "reverted") n.set(c.task, (n.get(c.task) ?? 0) + 1);
  return new Set([...n].filter(([, k]) => k >= MAX_REVERTS).map(([task]) => task));
}

/** The failing tests the tuner is not given: the ones the failure review found are not the agent's, and the ones of a task whose rewrites keep being reverted. */
export function tuningSkip(job: Pick<SopPilotJob, "skipTuning" | "rounds">, results: readonly SopPilotResult[], cases: readonly SopPilotCase[]): Set<string> {
  const skip = new Set(job.skipTuning ?? []);
  const gone = exhaustedTasks(job.rounds);
  if (!gone.size) return skip;
  const task = new Map(cases.map((c) => [c.id, c.input.task]));
  for (const r of results) if (!r.passed && gone.has(task.get(r.id) ?? "")) skip.add(r.id);
  return skip;
}

// ---- what the tuner is shown -------------------------------------------------------------------------------------------------

/** The tuning tests that fail now, with the tasks they belong to. Held-out tests are never in it. */
/** The failing tuning tests. `skip` are tests the failure review found wrong, or found the SOP unclear about: the agent is not at fault, so they are not the tuner's to fix (and tuning them would teach it the wrong thing). */
export function failingTuning(retained: SopPilotResult[], cases: SopPilotCase[], split: Split, skip: ReadonlySet<string> = new Set()): { result: SopPilotResult; test: SopPilotCase }[] {
  const tune = new Set(split.tune);
  const byId = new Map(cases.map((c) => [c.id, c]));
  return retained.filter((r) => !r.passed && tune.has(r.id) && byId.has(r.id) && !skip.has(r.id)).map((r) => ({ result: r, test: byId.get(r.id)! }));
}

/** The held-out tests that fail now and are the agent's to fix (not ones the failure review found wrong or the SOP unclear). */
export function openFailingHeldOut(retained: SopPilotResult[], split: Split, skip: ReadonlySet<string> = new Set()): string[] {
  const held = new Set(split.holdout);
  return retained.filter((r) => !r.passed && held.has(r.id) && !skip.has(r.id) && r.status !== "error").map((r) => r.id);
}

/** The tests of the given tasks that the agent answers correctly now (tuning tests only): what a rewrite of the task's block must not break. A few of each, shortened. */
export function mustKeepPassing(retained: SopPilotResult[], cases: SopPilotCase[], split: Split, tasks: string[], perTask = 6): { task: string; tests: { test: string; request: string | null; expected_outcome: string }[] }[] {
  const tune = new Set(split.tune);
  const byId = new Map(cases.map((c) => [c.id, c]));
  return tasks.map((task) => ({
    task,
    tests: retained.filter((r) => r.passed && tune.has(r.id) && byId.get(r.id)?.input.task === task && byId.get(r.id)?.family !== "authority").slice(0, perTask).map((r) => {
      const c = byId.get(r.id)!;
      return { test: c.title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 120), request: clip(c.input.request, 300) as string | null, expected_outcome: c.expect.outcome };
    }),
  }));
}

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : s == null ? null : String(s).slice(0, n));

/** One failing tuning test as the tuner sees it: what was asked, what was expected, what the agent did and why it failed. This is allowed because the held-out tests are sealed. */
export function failureDetail(f: { result: SopPilotResult; test: SopPilotCase }, formatRule?: string) {
  const o = (f.result.output ?? {}) as Record<string, unknown>;
  return {
    test: f.test.title.replace(/^\[generated [^\]]+\] /, ""),
    request: clip(f.test.input.request, 1200),
    expected: { outcome: f.test.expect.outcome, summary: clip(f.test.expect.summary, 400), checks: f.test.expect.assertions.map((a) => `${a.path} ${a.op}${a.value === undefined ? "" : ` ${JSON.stringify(a.value)}`}`) },
    got: { failed_checks: f.result.failedChecks, why: f.result.differences.map((d) => clip(d, 240)), answer: clip(o.answer, 700), refused: clip(o.refused, 240), escalate: clip(o.escalate, 240), needs_human: o.needs_human ?? null },
    ...(formatRule ? { format_problem: formatRule } : {}),
  };
}

export function tuneBlocksPrompt(o: { skill: string; retained: Blocks; /** Rewrites already tried and reverted, with what each did. */ ledger?: LedgerEntry[]; failures: { task: string; title: string; tests: ReturnType<typeof failureDetail>[] }[]; /** Per failing task, the tests it already passes: the block must not change how they are answered. */ keep?: ReturnType<typeof mustKeepPassing>; reference: unknown; /** Why the last answer could not be used (a block over its limit, nothing changed), so the one retry can fix it. */ problem?: string }): Parameters<ChatFn>[0] {
  return {
    system: `You improve the supplemental guidance of one job profile's agent, one task at a time. The job-profile skill is the baseline and stays as written; the SOP resolves any conflict. For each task listed under failing_tasks you are given its current guidance block and the tuning tests it fails: what was asked, what was expected and what the agent did. Improve that task's block so the agent follows the skill and the SOP on tests like these. Keep what already works in the block; change only what the failures call for. Write general rules for the task, never rules about one test: do not quote test names, applicant numbers or vacancy numbers. Do not change authority, human review, citations, controls, escalation, scoring, the model, tools or policy. Follow the skill's Result format for the task; never add keys or formats of your own. Each failing task also lists must_keep_passing: tests of the same task that the agent answers correctly now. Your block must not change how they are answered. Write the narrowest rule that fixes the failing tests, say when it applies and when it does not (for example only when the request itself asks for the exception), and never state a rule broader than the failures call for: a rule that fixes one test and breaks its neighbours is thrown away. Each block is at most ${MAX_BLOCK_CHARS} characters. Return only JSON in the form {"tasks":{"<task id>":"<the new block for that task>"},"reason":"one or two sentences: which failures this addresses and what it changes"}. Include only tasks listed under failing_tasks. A task may also list previous_attempts: rules already tried for it and reverted, with what happened (they broke tests that passed, or fixed nothing). Do not write one of those rules again: write a different rule, narrower where an attempt broke neighbouring tests, and aimed at the exact behaviour the failing tests show.`,
    user: JSON.stringify({ job_profile_skill: o.skill, failing_tasks: o.failures.map((f) => ({ task: f.task, title: f.title, current_block: o.retained.tasks[f.task] ?? "", failing_tuning_tests: f.tests, must_keep_passing: o.keep?.find((k) => k.task === f.task)?.tests ?? [], previous_attempts: (o.ledger ?? []).filter((l) => l.task === f.task).map((l) => ({ rule_that_was_tried: l.rule, what_happened: l.outcome })) })), sop_reference: o.reference, ...(o.problem ? { your_last_answer_was_not_used_because: o.problem } : {}) }),
  };
}

// ---- the end of a round ------------------------------------------------------------------------------------------------------

/** The held-out and tuning scores of a set of results, for the screen and the message. */
export function splitScore(results: SopPilotResult[], split: Split) {
  const tune = new Set(split.tune), held = new Set(split.holdout);
  const t = results.filter((r) => tune.has(r.id)), h = results.filter((r) => held.has(r.id));
  return { tuning: { passed: t.filter((r) => r.passed).length, total: t.length }, heldOut: { passed: h.filter((r) => r.passed).length, total: h.length } };
}

/** A tune round has finished running. The first one is the baseline: what it ran with is what is retained. Any later one is a candidate: each rewritten task is kept or reverted (verifyChanges), and the
 * run ends when no tuning test fails, when two rounds in a row kept nothing, or at the round limit. A run made by the first tuner (no split) is not handled here. */
export function finishTuneRound(job: SopPilotJob, cases: SopPilotCase[]): SopPilotJob {
  const round = job.rounds.at(-1)!;
  if (round.results.some((r) => r.status === "error")) return { ...job, status: "error", message: "Inference could not complete. Check the configured model and Sijil endpoint before running again." };
  if (!job.split || round.results.length !== job.caseCount) return job;
  let retained: Retained;
  let changes: RoundChange[] | undefined;
  if (!job.retained) {
    retained = { blocks: parseBlocks(round.instructions), results: round.results, stall: 0 };
  } else {
    changes = verifyChanges({ retained: job.retained.results, round: round.results, changed: Object.keys(round.proposal ?? {}), cases, split: job.split });
    retained = applyVerdicts({ retained: job.retained, candidate: parseBlocks(round.instructions), round: round.results, changes, cases });
  }
  const next: SopPilotJob = { ...job, rounds: [...job.rounds.slice(0, -1), { ...round, ...(changes ? { changes } : {}) }], retained };
  const sc = splitScore(retained.results, job.split);
  // tests the failure review found wrong, or found the SOP unclear about, are not the agent's to fix: they are left out, and the message says so
  const skip = tuningSkip(job, retained.results, cases);
  const gone = exhaustedTasks(job.rounds);
  const left = retained.results.filter((r) => !r.passed && skip.has(r.id) && !gone.has(cases.find((c) => c.id === r.id)?.input.task ?? "")).length;
  const giveUp = [...gone].filter((task) => retained.results.some((r) => !r.passed && cases.find((c) => c.id === r.id)?.input.task === task));
  const held = (sc.heldOut.total ? `; held-out tests ${sc.heldOut.passed} of ${sc.heldOut.total}` : "") + (left ? `; ${left} failing ${left === 1 ? "test is" : "tests are"} left out because the failure review found the test wrong or the SOP unclear` : "");
  // the tuning tests are fine but held-out tests still fail: the tuner never saw them, so the guidance is not yet right for them. Those failing ones (not the ones passing, which stay sealed to catch a
  // rewrite that breaks them) move to the tuning side while rounds and progress allow, so the run goes on instead of reporting a result that hides them
  if (!failingTuning(retained.results, cases, job.split, skip).length && retained.stall < STALL_ROUNDS && job.rounds.length < job.limit) {
    const open = openFailingHeldOut(retained.results, job.split, skip);
    if (open.length) {
      const split = { tune: [...job.split.tune, ...open], holdout: job.split.holdout.filter((id) => !open.includes(id)) };
      return { ...next, split, opened: [...(job.opened ?? []), ...open], message: `${open.length} held-out ${open.length === 1 ? "test fails" : "tests fail"} while every tuning test passes, so ${open.length === 1 ? "it was" : "they were"} opened to the tuner; the held-out tests that pass stay sealed.` };
    }
  }
  if (!failingTuning(retained.results, cases, job.split, skip).length) {
    if (giveUp.length) return { ...next, status: "round_limit", message: `Guidance has been tried ${MAX_REVERTS} times on ${giveUp.join(", ")} and every attempt was reverted, so tuning stops there: ${giveUp.length === 1 ? "that task needs" : "those tasks need"} a change to the skill, the SOP or the test, not more guidance${held}.` };
    return { ...next, status: "target_reached", message: left ? `No failing test is the agent's to fix${held}.` : `Every tuning test passes${held}.` };
  }
  if (retained.stall >= STALL_ROUNDS) return { ...next, status: "round_limit", message: `No change could be verified in ${STALL_ROUNDS} rounds in a row, so tuning stopped with the guidance kept so far (tuning tests ${sc.tuning.passed} of ${sc.tuning.total}${held}). Certify it, or review the failing tests.` };
  if (job.rounds.length >= job.limit) return { ...next, status: "round_limit", message: `Round limit reached with the guidance kept so far (tuning tests ${sc.tuning.passed} of ${sc.tuning.total}${held}).` };
  return next;
}

/** The guidance a certify run, or the next tune run, starts from: what the last tune run retained (kept blocks, assembled), else what the first tuner's best round used. */
export function retainedGuidance(job: SopPilotJob | undefined, bestInstructions?: string): string {
  if (!job) return "";
  return job.retained ? assembleBlocks(job.retained.blocks) : (bestInstructions ?? "");
}
