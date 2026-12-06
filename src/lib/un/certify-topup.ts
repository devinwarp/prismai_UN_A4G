// A certify top-up: after a certify run, a few tests are corrected (the approved set changes) and the report is rebuilt without running everything again.
// A result is carried over only when it still means the same thing: the same SOP, skill, guidance, model and repetitions, and a test whose request is the same.
//   - the test is unchanged                      -> its recorded results are used as they are
//   - only the expectation or the checks changed -> the recorded replies are judged again under the corrected test (no model call)
//   - the request is new                         -> the test is run again (every repetition)
// Results of different runs are never mixed: everything carried over comes from the ONE earlier run, and the report says what was carried and what was run.
import { approvedSopCases, reevaluate, type SopPilotCase, type SopPilotJob, type SopPilotResult, type TopUpNote } from "./sop-pilot.ts";
import { replayTestSet, type TestEntry } from "./test-sets.ts";

/** An earlier run older than this is not carried over: the model behind it may have changed. */
export const TOPUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const tag = (title: string) => title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 100);
const expectOf = (t: SopPilotCase) => ({ outcome: t.expect.outcome, assertions: t.expect.assertions });

/** The tests that were approved when a run started: the set as it stood at the approval whose hash the run recorded. Null when no such approval is in the log. */
export function casesAtApproval(entries: readonly TestEntry[], testHash: string, contextHash: string): SopPilotCase[] | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === "approved" && e.payload.hash === testHash) return approvedSopCases(replayTestSet(entries.slice(0, i + 1) as TestEntry[]).blueprints, contextHash);
  }
  return null;
}

export type TopUpPlan =
  | { ok: false; reason: string }
  | { ok: true; seeded: SopPilotResult[]; fresh: string[]; note: Omit<TopUpNote, "from" | "at" | "by"> };

/** The oldest start among the results a run carries: its own start, or the start recorded by the top-up it was built on. */
export const carriedSince = (job: Pick<SopPilotJob, "startedAt" | "topup">): string => job.topup?.since ?? job.startedAt;

export function planTopUp(o: {
  prev: SopPilotJob; oldCases: SopPilotCase[]; newCases: SopPilotCase[]; reps: number; testHash: string; now: number;
  env: { contextHash: string; skillHash: string; model: string; screening: string };
}): TopUpPlan {
  const { prev, oldCases, newCases, reps, env } = o;
  if (prev.mode !== "certify" || prev.status !== "certified" || !prev.reportId) return { ok: false, reason: "Only a finished certify run with its report can be topped up." };
  if (prev.testHash === o.testHash) return { ok: false, reason: "The approved tests are the ones this run used: there is nothing to top up." };
  if (prev.contextHash !== env.contextHash || prev.skillHash !== env.skillHash) return { ok: false, reason: "The SOP or the skill changed since this run, so its results cannot be carried over. Run certify in full." };
  if (prev.model !== env.model || prev.screening !== env.screening) return { ok: false, reason: "The agent model changed since this run, so its results cannot be carried over. Run certify in full." };
  if ((prev.reps ?? 1) !== reps) return { ok: false, reason: `This run repeated each test ${prev.reps ?? 1} time(s) and the thresholds now ask for ${reps}. Run certify in full.` };
  const since = carriedSince(prev);
  if (o.now - Date.parse(since) > TOPUP_MAX_AGE_MS) return { ok: false, reason: "Some of this run's results are more than 7 days old, and the model behind them may have changed. Run certify in full." };
  const results = prev.rounds[0]?.results ?? [];
  if (!results.length || results.some((r) => r.status === "error")) return { ok: false, reason: "This run has no complete set of results to carry over." };

  const oldById = new Map(oldCases.map((c) => [c.id, c]));
  const newIds = new Set(newCases.map((c) => c.id));
  const orphans = oldCases.filter((c) => !newIds.has(c.id));
  const taken = new Set<string>();
  const seeded: SopPilotResult[] = [];
  const fresh: string[] = [];
  const freshTitles: string[] = [];
  const rejudged: { test: string; was: string }[] = [];
  let reused = 0;
  for (const n of newCases) {
    const at = oldById.get(n.id);
    let src: SopPilotCase | undefined = at && same(at.input, n.input) && at.family === n.family ? at : undefined;
    if (!src) src = orphans.find((x) => !taken.has(x.id) && same(x.input, n.input) && x.family === n.family);
    const mine = src ? results.filter((r) => r.id === src!.id) : [];
    if (!src || mine.length !== reps) { fresh.push(n.id); freshTitles.push(tag(n.title)); continue; }
    if (src !== at) taken.add(src.id);
    if (src === at && same(expectOf(src), expectOf(n))) { seeded.push(...mine); reused++; continue; }
    seeded.push(...mine.map((r) => ({ ...reevaluate(n, { ...r, id: n.id, title: n.title }), id: n.id, title: n.title })));
    rejudged.push({ test: tag(n.title), was: tag(src.title) });
  }
  const retired = orphans.filter((x) => !taken.has(x.id)).map((x) => tag(x.title));
  return { ok: true, seeded, fresh, note: { since, reused, rejudged, fresh: freshTitles, retired, runs: fresh.length * reps } };
}

/** The results of the whole set, in the order a full certify run has them (a whole pass at a time): the carried-over ones and the new runs. */
export function mergeTopUp(o: { cases: readonly SopPilotCase[]; reps: number; seeded: readonly SopPilotResult[]; fresh: readonly SopPilotResult[] }): SopPilotResult[] {
  const have = new Map<string, SopPilotResult>();
  for (const r of [...o.seeded, ...o.fresh]) have.set(`${r.id}:${r.rep ?? 1}`, r);
  const out: SopPilotResult[] = [];
  for (let k = 1; k <= o.reps; k++) for (const c of o.cases) { const r = have.get(`${c.id}:${k}`); if (r) out.push(r); }
  return out;
}
