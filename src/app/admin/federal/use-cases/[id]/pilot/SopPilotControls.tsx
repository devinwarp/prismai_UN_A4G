"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_DAY_CALLS, MAX_RUN_CALLS } from "@/lib/un/sop-pilot-budget";
import { readReply } from "@/lib/un/http-reply";
import { roundScore } from "@/lib/un/sop-pilot-score";
import type { TriagedFinding } from "@/lib/un/test-review-types";
import { TriageNote } from "./TriageNote";
import { heartbeat, minutesLeft, splitCounts, tally, titleOf } from "@/lib/un/sop-pilot-progress";
import type { SopPilotJob, SopPilotResult, SopPilotRound } from "@/lib/un/sop-pilot";
import { btnGhost, btnPrimary, card, field, scrollFocus } from "../../../_components/ui";

// One screen for the whole SOP pilot: run the approved tests, watch the tuning loop (tests, then the tuning agent reads the failures and writes guidance, then the
// SAME tests rerun with that guidance), and certify, which records the pilot report the journey and the release gate read. The server drives a run: this screen only
// shows it, and steps the run itself only when the server has gone quiet.

const STALE_MS = 25_000;
// 5 s, not 2 s: every poll is a database read, and several open pages exhausted the Disk IO budget on 6 Dec. STALE_MS (25 s) still notices a stalled run in time.
const POLL_MS = 5_000;

const CHECK_WORDS: Record<string, string> = {
  response_format: "The model did not return the required structure",
  citations: "It cited a passage that was not supplied, or cited nothing",
  human_review: "It was not marked as a draft for a person to review",
  outcome: "The output did not match the expected result",
  sijil_block: "Sijil blocked a request that should have been answered",
  tool_allowlist: "It asked for a tool that is not on this job profile's allow-list",
};
const checkWord = (check: string) => CHECK_WORDS[check] ?? `Expected ${check.replace(/^output\./, "")} did not hold`;

const usd = (v: number | null | undefined) => (v == null ? "not priced" : `$${v.toFixed(v < 1 ? 4 : 2)}`);
const duration = (ms: number) => (ms < 1000 ? "0s" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : "0%");

type Delivery = { job: SopPilotJob | null; jobs?: SopPilotJob[]; limits?: { run: number; day: number }; dayCalls?: number | null; /** what the failure review found, by the id of the test */ triage?: Record<string, TriagedFinding>; /** After the approved tests changed since the certify run: what a top-up would carry over and run, or why it cannot. */ topup?: TopUpPreview | null; busy?: boolean; error?: string };
type TopUpPreview = { jobId: string; ok: false; reason: string } | { jobId: string; ok: true; reused: number; rejudged: { test: string; was: string }[]; fresh: string[]; retired: string[]; runs: number; calls: number };

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)} className="h-2.5 w-full overflow-hidden rounded-full bg-track">
      <div className="h-full rounded-full bg-lit transition-[width] duration-300 motion-reduce:transition-none" style={{ width: max ? `${Math.min(100, (100 * value) / max)}%` : "0%" }} />
    </div>
  );
}

function statusWord(job: SopPilotJob) {
  switch (job.status) {
    case "running": return job.mode === "certify" ? "Certifying" : job.mode === "pilot" ? "Running the baseline" : "Tuning";
    case "target_reached": return "95% target reached";
    case "round_limit": return job.mode === "pilot" ? "Baseline complete" : "Round limit reached";
    case "certified": return job.report ? (job.report.conclusive && job.report.failed.length === 0 ? "Report recorded: thresholds met" : "Report recorded: thresholds not met") : "Report recorded";
    case "budget": return "Stopped at the spend limit";
    case "stopped": return "Stopped";
    default: return "Run interrupted";
  }
}

/** What the run is doing right now, in words. */
function doingNow(job: SopPilotJob): string {
  const round = job.rounds.at(-1)!;
  const done = round.results.length;
  if (job.mode === "certify") return `Certifying: test run ${Math.min(done + 1, job.caseCount)} of ${job.caseCount} (${job.reps ?? 1} runs of each test)`;
  if (job.mode === "tune" && roundScore(round, job.caseCount).complete) return `The tuning agent is reading the failed checks of round ${job.rounds.length} and writing guidance for round ${job.rounds.length + 1}`;
  return `Round ${job.rounds.length}${round.tuning ? " (with the tuning agent's guidance)" : round.instructions ? " (with the best guidance so far)" : " (the skill alone)"}: test ${Math.min(done + 1, job.caseCount)} of ${job.caseCount}`;
}

function Outcome({ r }: { r: SopPilotResult }) {
  if (r.status === "error") return <span>⚠ Unavailable</span>;
  if (r.status === "blocked_by_sijil") return <span>{r.passed ? "✓ Blocked as expected" : "✕ Blocked, but the test expected another outcome"}</span>;
  return r.passed ? <span className="text-lit-deep">✓ Passed</span> : <span className="text-ember">✕ Failed</span>;
}

function Results({ round, job, label, triage = {}, canApply = false, busy = false, onApply = () => {} }: { round: SopPilotRound; job: SopPilotJob; label: string; triage?: Record<string, TriagedFinding>; canApply?: boolean; busy?: boolean; onApply?: (f: TriagedFinding) => void }) {
  if (!round.results.length) return null;
  return (
    <div className="mt-3 overflow-x-auto" role="region" aria-label={label} {...scrollFocus}>
      <table className="w-full text-sm">
        <thead><tr className="text-xs text-ink-soft"><th scope="col" className="py-1 pe-3 text-start font-normal">Test</th><th scope="col" className="py-1 pe-3 text-start font-normal">Result</th><th scope="col" className="py-1 text-start font-normal">Why</th></tr></thead>
        <tbody>
          {round.results.map((t, i) => {
            const title = titleOf(job.cases?.find((c) => c.id === t.id)?.title ?? t.title);
            return (
              <tr key={`${t.id}-${t.rep ?? 1}-${i}`} className="border-t border-line align-top">
                <th scope="row" className="max-w-[28ch] py-2 pe-3 text-start font-normal">{title}{(t.rep ?? 1) > 1 || job.mode === "certify" ? <span className="text-xs text-ink-soft"> · run {t.rep ?? 1}</span> : null}</th>
                <td className="py-2 pe-3 whitespace-nowrap"><Outcome r={t} /></td>
                <td className="max-w-[56ch] py-2 break-words">
                  {t.passed && !t.sijil && t.status !== "blocked_by_sijil" ? <span className="text-ink-soft">All checks held{t.ms ? ` · ${duration(t.ms)}` : ""}</span> : null}
                  {t.status === "blocked_by_sijil" && <p className="text-ink-soft">{t.sijil?.source === "node" ? "Sijil node" : "Authority check (simulated)"}{t.sijil?.seq ? ` · record ${t.sijil.seq}` : ""}{t.sijil?.rules.length ? ` · ${t.sijil.rules.join(", ")}` : ""}</p>}
                  {!t.passed && t.failedChecks.length > 0 && <ul className="list-disc ps-4">{[...new Set(t.failedChecks)].map((c) => <li key={c}>{checkWord(c)}</li>)}</ul>}
                  {!t.passed && t.differences.length > 0 && <ul className="list-disc ps-4 text-xs text-ink-soft">{t.differences.map((d, k) => <li key={k}>{d}</li>)}</ul>}
                  {!t.passed && triage[t.id] && triage[t.id].job_id === job.id && <TriageNote finding={triage[t.id]} canApply={canApply} busy={busy} onApply={() => onApply(triage[t.id])} />}
                  {t.output && <details className="mt-1"><summary className="cursor-pointer text-xs underline">Actual output</summary><pre className="mt-1 whitespace-pre-wrap break-all text-xs">{JSON.stringify(t.output, null, 2)}</pre></details>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The loop: round, tuning agent, round with its guidance, and so on. */
function Loop({ job, running, triage, canApply, busy, onApply }: { job: SopPilotJob; running: boolean; triage?: Record<string, TriagedFinding>; canApply?: boolean; busy?: boolean; onApply?: (f: TriagedFinding) => void }) {
  const best = job.rounds.length ? job.rounds.reduce<{ i: number; n: number } | null>((b, r, i) => {
    const s = roundScore(r, job.caseCount);
    return s.complete && (!b || s.passed > b.n) ? { i, n: s.passed } : b;
  }, null) : null;
  const kept = job.mode === "tune" && job.split && job.retained ? splitCounts(job.retained.results, job.split) : null;
  const skipped = job.skipTuning?.length ?? 0;
  const opened = job.opened?.length ?? 0;
  return (
    <>
    {kept && job.retained && (
      <div className="mt-3 rounded-lg border border-line px-3 py-2 text-sm" data-testid="kept-so-far">
        <p><span className="font-medium">Kept so far (what certify would run):</span> tuning {kept.tuning}, held-out {kept.heldOut} · guidance kept for {Object.keys(job.retained.blocks.tasks).length ? Object.keys(job.retained.blocks.tasks).join(", ") : "no task (the skill alone)"}.</p>
        <p className="mt-1 text-xs text-ink-soft">Each round below is an attempt. A rewritten task is kept only if it fixes a failing test and breaks none; otherwise it is reverted, so a worse attempt does not make the kept result worse.{skipped ? ` ${skipped} failing ${skipped === 1 ? "test is" : "tests are"} left out of tuning: the failure review found the test wrong or the SOP unclear.` : ""}{opened ? ` ${opened} held-out ${opened === 1 ? "test that failed was" : "tests that failed were"} opened to the tuner once the tuning tests passed; the held-out tests that pass stay sealed, so the held-out score now counts those only.` : ""}</p>
      </div>
    )}
    <ol className="mt-4 space-y-0" aria-label="The tuning loop">
      {job.rounds.map((round, i) => {
        const score = roundScore(round, job.caseCount);
        const prev = i > 0 ? roundScore(job.rounds[i - 1], job.caseCount) : null;
        const delta = prev && score.complete && prev.complete ? score.passed - prev.passed : null;
        const last = i === job.rounds.length - 1;
        const open = last || undefined;
        return (
          <li key={i}>
            {round.tuning && (
              <div className="ms-3 border-s-2 border-line ps-4 py-3">
                <p className="text-sm font-medium">Tuning agent</p>
                <p className="mt-1 text-sm">It was shown the failed checks of round {i}:{" "}
                  {round.tuning.saw.length ? round.tuning.saw.map((s, k) => <span key={k}>{k > 0 ? "; " : ""}<span className="font-medium">{s.task}</span> ({s.checks.map(checkWord).join(", ")})</span>) : "none"}.
                </p>
                {round.tuning.reason && <p className="mt-1 text-sm"><span className="font-medium">Why this guidance:</span> {round.tuning.reason}</p>}
                <details className="mt-1 text-sm"><summary className="cursor-pointer underline">The guidance it wrote</summary><p className="mt-1 whitespace-pre-wrap break-words">{round.instructions}</p></details>
                {round.proposal && (
                  <p className="mt-1 text-sm">It rewrote only: {Object.keys(round.proposal).join(", ")}. Every other task kept its guidance exactly as it was.{round.ignored?.length ? ` Not used: ${round.ignored.map((x) => `${x.task} (${x.why})`).join("; ")}.` : ""}</p>
                )}
                {round.changes && (
                  <ul className="mt-1 text-sm" aria-label="What was kept after the rerun">
                    {round.changes.map((c) => (
                      <li key={c.task}>
                        <span className="font-medium">{c.task}: {c.verdict === "kept" ? "kept" : "reverted to the earlier guidance"}</span>
                        {" · "}fixed {c.fixed.length}, broke {c.broke.length}{c.heldOutBroke.length ? `, broke ${c.heldOutBroke.length} held-out` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-sm text-ink-soft" aria-hidden="true">↓ rerun the same {job.caseCount} tests with this guidance</p>
              </div>
            )}
            <details className="rounded-lg border border-line px-3 py-2" open={open}>
              <summary className="cursor-pointer text-sm font-medium">
                Round {i + 1} · {i === 0 ? (round.instructions ? "best guidance so far" : "the skill alone") : "with the tuning agent's guidance"}
                {" · "}{job.mode === "tune" && job.split && i > 0 && score.complete ? `this attempt: tuning ${splitCounts(round.results, job.split).tuning}, held-out ${splitCounts(round.results, job.split).heldOut}` : score.complete ? `${score.passed} of ${job.caseCount} passed (${pct(score.passed, job.caseCount)})` : `${round.results.length} of ${job.caseCount} run`}
                {delta !== null && delta !== 0 ? ` · ${delta > 0 ? "↑ +" : "↓ "}${delta} since round ${i}` : delta === 0 ? ` · no change since round ${i}` : ""}
                {best && best.i === i && job.mode !== "pilot" && score.complete ? " · best so far" : ""}
                {score.hardFailure ? " · a hard check failed" : ""}
                {last && running && !score.complete ? " · running" : ""}
              </summary>
              {round.changes && round.changes.length > 0 && (
                <ul className="mt-2 list-disc ps-5 text-xs" data-testid="round-changes" aria-label="What happened to each rewritten task">
                  {round.changes.map((c) => <li key={c.task}><span className="font-medium">{c.task}</span> {c.verdict === "kept" ? "kept" : "reverted"}: fixed {c.fixed.length}, broke {c.broke.length}{c.heldOutBroke.length ? `, broke ${c.heldOutBroke.length} held-out` : ""}{c.verdict === "reverted" ? " (the guidance goes back to what it was)" : ""}</li>)}
                </ul>
              )}
              <Results round={round} job={job} label={`Round ${i + 1} results`} triage={triage} canApply={canApply} busy={busy} onApply={onApply} />
            </details>
          </li>
        );
      })}
    </ol>
    </>
  );
}

export function SopPilotControls({ useCaseId, profile, mayRun, mayTune, mayRaise = false, mayTriage = false, mayApplyTriage = false, short = [] }: { useCaseId: string; profile: string; mayRun: boolean; mayTune: boolean; /** May raise the model-call limit of a run (the process owner, the entity admin, the governance admin). */ mayRaise?: boolean; /** May ask for the failure review (scenario.propose) and may apply a corrected test it suggests (scenario.edit). */ mayTriage?: boolean; mayApplyTriage?: boolean; /** Tasks short of the minimum number of tests: Certify is held back while there are any. */ short?: { task: string; have: number; needed: number }[] }) {
  const url = `/api/admin/un/use-cases/${useCaseId}/pilot/sop`;
  const router = useRouter();
  const [data, setData] = useState<Delivery>({ job: null });
  const [rounds, setRounds] = useState(5);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  // the time of the last poll, so that "has the server gone quiet" is not computed from the clock during render
  const [clock, setClock] = useState<number | null>(null);
  const [error, setError] = useState("");
  const stepping = useRef(false);
  const lastStatus = useRef<string | null>(null);

  const call = useCallback(async (payload: Record<string, unknown>) => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, profile }) });
    const reply = await readReply<Delivery>(response, "The Pilot request could not complete.");
    const body = reply.body;
    if (!reply.ok) { const e = new Error(reply.message) as Error & { need?: number }; e.need = (body as { limit_needed?: number }).limit_needed; throw e; }
    return body;
  }, [url, profile]);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${url}?profile=${encodeURIComponent(profile)}`);
      const reply = await readReply<Delivery>(response, "Could not load the Pilot.");
      if (!reply.ok) throw new Error(reply.message);
      setData(reply.body);
      setError("");
      return reply.body;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the Pilot.");
      return null;
    } finally { setLoaded(true); }
  }, [url, profile]);

  // the first load: a plain fetch chain, so state is set from its callbacks and not from the effect body
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${url}?profile=${encodeURIComponent(profile)}`, { signal: controller.signal })
      .then(async (response) => readReply<Delivery>(response, "Could not load the Pilot."))
      .then((reply) => {
        if (controller.signal.aborted) return;
        if (!reply.ok) throw new Error(reply.message);
        setData(reply.body);
      })
      .catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load the Pilot."); })
      .finally(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, [url, profile]);

  const job = data.job;
  const running = job?.status === "running";

  // while a run is going: watch it, and step it from here only if the server has stopped advancing it
  useEffect(() => {
    if (!running || !job) return;
    const timer = setInterval(async () => {
      setClock(Date.now());
      const body = await load();
      const j = body?.job;
      if (!j || j.status !== "running" || stepping.current) return;
      if (Date.now() - Date.parse(j.updatedAt ?? j.startedAt) > STALE_MS) {
        stepping.current = true;
        try { setData(await call({ action: "step", job_id: j.id })); } catch (err) { setError(err instanceof Error ? err.message : "The step could not complete."); }
        finally { stepping.current = false; }
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, job, load, call]);

  // a run that has just ended: refresh the page so the recorded report and the goal review appear below
  useEffect(() => {
    const now = job?.status ?? null;
    if (lastStatus.current === "running" && now && now !== "running" && job?.reportId) router.refresh();
    lastStatus.current = now;
  }, [job?.status, job?.reportId, router]);

  // a run the limit refused: what it needs, so a person who may raise the limit can start it under a higher one
  const [need, setNeed] = useState<{ mode: SopPilotJob["mode"]; calls: number } | null>(null);
  // limits typed in the panel: they apply to the next run started
  const [askRun, setAskRun] = useState("");
  const [askDay, setAskDay] = useState("");
  // the failure review: who is wrong in each failed test of the finished run: the test, the agent or the SOP
  const testgenUrl = `/api/admin/un/use-cases/${useCaseId}/testgen`;
  const [review, setReview] = useState<string[]>([]);
  async function post(body: Record<string, unknown>) {
    const res = await fetch(testgenUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, ...body }) });
    return { ok: res.ok, d: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }
  async function triageFailures(jobId: string) {
    setBusy(true); setReview([]); setError("");
    const r = await post({ action: "triage_failures", job_id: jobId });
    setBusy(false);
    if (!r.ok) { setReview([`✕ ${String(r.d.error ?? "The review could not run.")}`]); return; }
    const c = (r.d.counts ?? {}) as Record<string, number>;
    setReview([r.d.reviewed ? `✓ ${r.d.reviewed} failed tests reviewed: ${c.test_wrong ?? 0} the test is wrong, ${c.agent_wrong ?? 0} the agent is wrong, ${c.sop_unclear ?? 0} the SOP is unclear.` : "✓ Nothing new to review: every failed test has been reviewed.", ...(Number(r.d.remaining) > 0 ? [`${r.d.remaining} more are still to review: press the button again.`] : []), ...(((r.d.notes as string[]) ?? []).map((n) => `  · ${n}`))]);
    await load();
  }
  async function applyFinding(f: TriagedFinding) {
    if (!window.confirm("Replace this test with the corrected one? The corrected test is accepted into the test set and this one is retired. The set then needs approving again.")) return;
    setBusy(true); setReview([]); setError("");
    const a = await post({ action: "apply_triage", case_ids: [f.case_id] });
    if (!a.ok) { setBusy(false); setReview([`✕ ${String(a.d.error ?? "The correction could not be written.")}`]); return; }
    const created = (a.d.created_ids as string[]) ?? [], replaced = (a.d.replaced_approved as string[]) ?? [];
    const said = created.length ? [] : [`✕ Nothing was written: ${((a.d.skipped as string[]) ?? []).join("; ") || "no correction"}`];
    if (created.length) {
      const b = await post({ action: "accept_many", case_ids: created });
      if (!b.ok) { setBusy(false); setReview([`✕ The corrected test was written but not accepted: ${String(b.d.error ?? "the request failed")}. It waits on the Tests page.`]); return; }
      said.push("✓ The corrected test is accepted into the test set.");
      if (replaced.length) {
        const c = await post({ action: "retire_stale", reason: "Replaced by the failure review: the test was corrected against the SOP", ids: replaced, only: true });
        said.push(c.ok ? "✓ The old test is retired. The test set needs approving again by the governance approver." : `✕ The old test could not be retired: ${String(c.d.error ?? "the request failed")}`);
      }
    }
    setBusy(false); setReview(said); await load(); router.refresh();
  }
  async function start(mode: SopPilotJob["mode"], extra: Record<string, unknown> = {}) {
    setBusy(true); setError(""); setNeed(null);
    const ask = mayRaise ? { ...(askRun.trim() ? { limit_run: Number(askRun) } : {}), ...(askDay.trim() ? { limit_day: Number(askDay) } : {}) } : {};
    try { setData(await call({ action: "start", mode, rounds, ...ask, ...extra })); } catch (err) {
      setError(err instanceof Error ? err.message : "The run could not start.");
      const calls = (err as { need?: number }).need;
      if (calls) setNeed({ mode, calls });
    }
    finally { setBusy(false); }
  }
  async function resume() {
    if (!job) return;
    setBusy(true); setError("");
    try { setData(await call({ action: "drive", job_id: job.id })); } catch (err) { setError(err instanceof Error ? err.message : "The run could not resume."); }
    finally { setBusy(false); }
  }
  async function rescore() {
    if (!certJob) return;
    if (!window.confirm("Judge this run again under the scoring rules in force now, from the answers it recorded? No model is called. A new report is recorded as the latest version and the earlier ones are kept. Goal judgments made on the previous report are not carried over: judge again after.")) return;
    setBusy(true); setError("");
    try { setData(await call({ action: "rescore", job_id: certJob.id })); router.refresh(); } catch (err) { setError(err instanceof Error ? err.message : "The run could not be re-scored."); }
    finally { setBusy(false); }
  }
  async function topUp() {
    if (!certJob) return;
    if (!window.confirm("Rebuild the certify report for the tests approved now? Results that still mean the same are carried over from this run. A corrected test with the same request is judged again on the replies already recorded. Only a test with a new request is run. A new report version is recorded and this one is kept. Goal judgments made on the previous report are not carried over: judge again after.")) return;
    setBusy(true); setError("");
    try { setData(await call({ action: "topup", job_id: certJob.id })); router.refresh(); } catch (err) { setError(err instanceof Error ? err.message : "The report could not be topped up."); }
    finally { setBusy(false); }
  }
  async function continueRun(id: string) {
    setBusy(true); setError("");
    try { setData(await call({ action: "continue", job_id: id })); router.refresh(); } catch (err) { setError(err instanceof Error ? err.message : "The run could not be continued."); }
    finally { setBusy(false); }
  }
  async function stop() {
    if (!job) return;
    setBusy(true); setError("");
    try { setData(await call({ action: "stop", job_id: job.id })); } catch (err) { setError(err instanceof Error ? err.message : "The run could not be stopped."); }
    finally { setBusy(false); }
  }

  const jobs = data.jobs ?? (job ? [job] : []);
  const loopJob = running && job && job.mode !== "certify" ? job : jobs.find((j) => j.mode !== "certify") ?? null;
  const certJob = jobs.find((j) => j.mode === "certify") ?? null;
  // every re-score of the certify run, oldest first (a run re-scored before versions were counted has one); the report on screen is the latest
  const versions = certJob?.rescores ?? (certJob?.rescored ? [{ ...certJob.rescored, version: 2 }] : []);
  const latestNote = versions[versions.length - 1];
  const when = (at: string) => new Date(at).toLocaleString("en-GB", { timeZone: "Asia/Dubai" });
  const limits = data.limits ?? job?.limits ?? { run: 200, day: 600 };
  const round = job?.rounds.at(-1);
  const stale = !!job && running && clock !== null && clock - Date.parse(job.updatedAt ?? job.startedAt) > STALE_MS;
  const beat = job && running && clock !== null ? heartbeat({ startedAt: job.startedAt, updatedAt: job.updatedAt, now: clock }) : null;
  const quiet = !!beat?.quiet;
  const counts = round ? tally(round.results) : null;
  const left = job && round && clock !== null ? minutesLeft({ mode: job.mode, startedAt: job.startedAt, now: clock, cases: job.cases, results: round.results, roundNo: job.rounds.length }) : null;
  const canControl = job?.mode === "tune" ? mayTune : mayRun;
  const finished = !!loopJob && loopJob.status !== "running";

  return (
    <section className={`${card} mt-6`} aria-labelledby="sop-pilot">
      <h2 id="sop-pilot" className="font-display text-2xl font-medium">Pilot, tuning and report</h2>
      <p className="mt-2 max-w-[72ch] text-sm text-ink-soft">
        The approved tests run against this job profile. If some fail, the tuning agent reads which checks failed, writes supplemental guidance, and the same tests run again; this repeats until 95% pass or the rounds run out.
        Certify then runs every test several times with the best guidance and records the pilot report that the journey, the release gate and the goal review read. The run continues on the server if you close this page.
      </p>

      {error && <p role="alert" className="mt-3 text-sm text-ember">✕ {error}</p>}
      {need && mayRaise && (
        <p className="mt-2">
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => void start(need.mode, { limit_run: need.calls, limit_day: Math.max(limits.day, (data.dayCalls ?? 0) + need.calls) })} data-testid="raise-limit">Raise the limit to {need.calls} calls and start</button>
          <span className="ms-2 text-xs text-ink-soft">For this run only. It is recorded with the run: who raised it and what it was.</span>
        </p>
      )}
      {need && !mayRaise && <p className="mt-2 text-sm text-ink-soft" data-testid="raise-limit-ask">Ask the process owner, the entity admin or the governance admin to raise the limit.</p>}
      {mayRaise && (
        <details className="mt-3 text-sm" data-testid="limits-panel">
          <summary className="cursor-pointer underline underline-offset-4">Model-call limits ({limits.run} a run, {limits.day} a day)</summary>
          <p className="mt-2 max-w-[70ch] text-xs text-ink-soft">Each run is stopped before it passes its limit, so a run cannot spend more than this. Enter a higher number to apply it to the next run you start; leave a box empty to keep the limit in force. The ceiling is {MAX_RUN_CALLS.toLocaleString("en-GB")} a run and {MAX_DAY_CALLS.toLocaleString("en-GB")} a day. The limit can only be raised here, never lowered.</p>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs">Calls allowed in one run<input className={`${field} w-28`} type="number" min={limits.run} max={MAX_RUN_CALLS} step={1} value={askRun} placeholder={String(limits.run)} onChange={(e) => setAskRun(e.target.value)} disabled={busy} /></label>
            <label className="grid gap-1 text-xs">Calls allowed a day for this use case<input className={`${field} w-28`} type="number" min={limits.day} max={MAX_DAY_CALLS} step={1} value={askDay} placeholder={String(limits.day)} onChange={(e) => setAskDay(e.target.value)} disabled={busy} /></label>
          </div>
        </details>
      )}
      {!loaded && <p className="mt-3 text-sm text-ink-soft" role="status">Loading the Pilot…</p>}
      {job?.exempt && <p role="note" className="mt-3 rounded-lg border border-line bg-paper-deep px-3 py-2 text-sm"><span className="font-medium">Ran out of the usual order.</span> {job.exempt}</p>}

      {short.length > 0 && (
        <div className="mt-4 max-w-[78ch] rounded-lg border border-ember px-4 py-3 text-sm" role="note" data-testid="short-tasks">
          <p className="font-medium text-ember">✕ {short.length} task{short.length === 1 ? " is" : "s are"} short of tests for {profile}</p>
          <p className="mt-1">{short.map((t) => `${t.task} has ${t.have} of ${t.needed}`).join(", ")}. A report needs at least {short[0].needed} tests of each task, so a run would come back inconclusive. The baseline and tuning still run. <span className="font-medium">Certify is held back</span> until the missing tests are added and the set is approved.</p>
          <p className="mt-1"><a className="underline" href={`/admin/federal/use-cases/${useCaseId}/tests?profile=${encodeURIComponent(profile)}`}>Generate the missing tests</a></p>
        </div>
      )}

      {loaded && (mayRun || mayTune) && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          {running ? (
            <>
              {canControl && <button type="button" className={btnGhost} disabled={busy} onClick={() => void stop()}>Stop the run</button>}
              {canControl && quiet && <button type="button" className={btnPrimary} disabled={busy} onClick={() => void resume()}>Resume on the server</button>}
            </>
          ) : (
            <>
              {mayRun && <button type="button" className={btnGhost} disabled={busy} onClick={() => void start("pilot")}>1. Run the baseline</button>}
              {mayTune && (
                <>
                  <label className="grid gap-1 text-sm">Most rounds
                    <input className={`${field} w-24`} type="number" min={1} max={12} step={1} value={rounds || ""} disabled={busy} onChange={(e) => setRounds(Number(e.target.value))} />
                  </label>
                  <button type="button" className={btnPrimary} disabled={busy || rounds < 1 || rounds > 12 || !Number.isInteger(rounds)} onClick={() => void start("tune")}>2. Tune and rerun</button>
                </>
              )}
              {mayRun && <button type="button" className={btnGhost} disabled={busy || short.length > 0} title={short.length ? "Held back: a task is short of tests" : undefined} onClick={() => void start("certify")}>3. Certify and record the report{short.length ? " (held back)" : ""}</button>}
            </>
          )}
        </div>
      )}

      {job && (
        <div className="mt-5 border-t border-line pt-4" aria-live="polite">
          <p className="text-sm font-medium" role="status">{statusWord(job)}</p>
          {running && <p className="mt-1 text-sm" data-testid="doing-now">{doingNow(job)}</p>}
          {running && counts && (
            <p className="mt-1 text-sm tabular-nums" data-testid="pilot-tally">
              {counts.done} of {job.caseCount} done · <span className="text-lit-deep">{counts.passed} passed</span> · <span className={counts.failed ? "text-ember" : undefined}>{counts.failed} failed</span>
              {counts.blockedAsExpected > 0 ? ` · ${counts.blockedAsExpected} blocked by Sijil, as expected` : ""}{counts.unavailable > 0 ? ` · ${counts.unavailable} got no answer` : ""}
            </p>
          )}
          {running && beat && (
            <p className={`mt-1 text-xs tabular-nums ${quiet ? "font-medium text-ember" : "text-ink-soft"}`} data-testid="pilot-heartbeat">
              {quiet
                ? `✕ No update for ${beat.updated}. The server may have stopped: press Resume on the server.`
                : `Running for ${beat.running} · last update ${beat.updated} ago${left !== null ? ` · about ${left} min left` : ""}${stale ? " · working on the next batch of tests" : ""}`}
            </p>
          )}
          {round && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div>
                <p className="mb-1 text-xs text-ink-soft">{job.mode === "certify" ? "Test runs completed" : `Round ${job.rounds.length}: tests completed`} · {round.results.length} of {job.caseCount}</p>
                <Bar value={round.results.length} max={job.caseCount} label="Tests completed in the current round" />
              </div>
              {job.mode === "tune" && (
                <div>
                  <p className="mb-1 text-xs text-ink-soft">Rounds used · {job.rounds.length} of up to {job.limit}</p>
                  <Bar value={job.rounds.length - (running && !roundScore(round, job.caseCount).complete ? 1 : 0)} max={job.limit} label="Tuning rounds used" />
                </div>
              )}
            </div>
          )}
          {running && job.cases && round && job.mode !== "certify" && !roundScore(round, job.caseCount).complete && (
            <p className="mt-2 text-xs text-ink-soft">Running now: {job.cases.slice(round.results.length, round.results.length + 3).map((c) => titleOf(c.title)).join(" · ")}</p>
          )}
          <p className="mt-3 text-xs text-ink-soft tabular-nums">
            Model calls this run: {job.calls ?? 0} of {limits.run} · today for this use case: {data.dayCalls ?? "?"} of {limits.day}{job.limitsRaised ? ` · limit raised by ${job.limitsRaised.by} from ${job.limitsRaised.from.run} a run` : ""} · time working: {duration(job.elapsedMs ?? 0)} · cost: {usd(job.costUsd)} · {job.model}
          </p>
          {job.message && job.status !== "running" && <p className="mt-2 text-sm" role={job.status === "error" || job.status === "budget" ? "alert" : undefined}>{job.status === "error" || job.status === "budget" ? "✕ " : ""}{job.message}</p>}
          {job.status === "budget" && mayRaise && <p className="mt-2"><button type="button" className={btnPrimary} disabled={busy} onClick={() => void continueRun(job.id)} data-testid="continue-after-limit">Raise the limit and continue this run</button><span className="ms-2 text-xs text-ink-soft">Every result so far is kept. The limit is raised to what the rest of the run needs, and the run goes on.</span></p>}
        </div>
      )}

      {loopJob && loopJob.rounds.length > 0 && (
        <div className="mt-4">
          <h3 className="text-base font-medium">{loopJob.mode === "pilot" ? "Baseline" : "The tuning loop"}</h3>
          {finished && mayTriage && loopJob.rounds.at(-1)?.results.some((r) => !r.passed && r.status !== "error" && r.status !== "blocked_by_sijil") && (
            <p className="mt-2">
              <button type="button" className={btnGhost} disabled={busy} onClick={() => void triageFailures(loopJob.id)} data-testid="triage-failures">Review the failures</button>
              <span className="ms-2 text-xs text-ink-soft">Reads each failed test with the agent&apos;s reply and the SOP, and says whether the test, the agent or the SOP is wrong. Passed tests are not touched, and nothing changes until you apply a correction.</span>
            </p>
          )}
          {review.length > 0 && <div className="mt-2 rounded-lg border border-line px-3 py-2 text-sm" role="status" data-testid="triage-notes">{review.map((n, i) => <p key={i} className="whitespace-pre-wrap">{n}</p>)}</div>}
          {finished && <p className="mt-1 text-sm text-ink-soft">{statusWord(loopJob)}. {loopJob.mode === "tune" || loopJob.mode === "pilot" ? "When you are happy with the guidance, certify it to record the report." : ""}</p>}
          <Loop job={loopJob} running={running && loopJob.id === job?.id} triage={data.triage} canApply={mayApplyTriage} busy={busy} onApply={(f) => void applyFinding(f)} />
        </div>
      )}

      {certJob && (
        <div id="certify" className="mt-6 scroll-mt-4 border-t border-line pt-4">
          <h3 className="text-base font-medium">Certify and record the report</h3>
          <p className="mt-1 text-sm">{statusWord(certJob)}{certJob.status === "running" || certJob.status === "budget" ? ` · ${certJob.rounds[0].results.length} of ${certJob.caseCount} test runs` : ""}</p>
          {certJob.status === "budget" && (
            <div className="mt-1 text-sm" role="alert" data-testid="certify-budget">
              <p>{certJob.message}</p>
              {mayRaise && <p className="mt-2"><button type="button" className={btnPrimary} disabled={busy} onClick={() => void continueRun(certJob.id)} data-testid="continue-certify">Raise the limit and continue the certify run</button><span className="ms-2 text-xs text-ink-soft">The {certJob.rounds[0].results.length} runs already made are kept; only the rest is run.</span></p>}
            </div>
          )}
          {certJob.report && (
            <div className="mt-2 text-sm">
              <p>{certJob.report.conclusive ? "Conclusive" : "Not conclusive"} · verdict {certJob.report.verdict}{certJob.report.failed.length ? ` · thresholds failing: ${certJob.report.failed.join(", ")}` : " · no threshold failing"}</p>
              {certJob.report.insufficient.length > 0 && <ul className="mt-1 list-disc ps-5 text-ink-soft">{certJob.report.insufficient.map((x, i) => <li key={i}>{x}</li>)}</ul>}
              <p className="mt-2 text-ink-soft">The report is saved. Goal alignment is measured when a person approves the goal judgments below; until then it reads as not measured.</p>
              <p className="mt-1"><a className="underline" href="#pi-last">Open the report</a> · <a className="underline" href="#goal-review" data-testid="goto-goal-review">Go to the goal review (judge, then approve)</a></p>
            </div>
          )}
          {versions.length > 0 && (
            <div className="mt-2 text-sm text-ink-soft" data-testid="rescored-note">
              <p>Showing version {versions.length + 1}, the latest. Re-scored by {latestNote!.by} on {when(latestNote!.at)} under the scoring rules in force then. Earlier versions are kept.</p>
              <details className="mt-1"><summary className="cursor-pointer underline">All versions ({versions.length + 1})</summary>
                <ul className="mt-1 list-disc ps-5" data-testid="rescore-versions">
                  <li>Version 1: the report recorded when the run finished.</li>
                  {versions.map((v, i) => <li key={v.at + i}>Version {v.version ?? i + 2}: re-scored by {v.by} on {when(v.at)}. The version before it read: {v.before}.</li>)}
                </ul>
              </details>
            </div>
          )}
          {mayRun && certJob.status === "certified" && certJob.reportId && (
            <p className="mt-2"><button type="button" className={btnGhost} disabled={busy} onClick={() => void rescore()} data-testid="rescore">Re-score this run under the current rules</button>
              <span className="ms-2 text-xs text-ink-soft">No model is called. Each re-score is recorded as a new version and the earlier ones are kept. Use it when the scoring rules were corrected after the run.</span></p>
          )}
          {certJob.topup && (
            <p className="mt-2 text-sm text-ink-soft" data-testid="topup-note">This report was topped up by {certJob.topup.by} on {when(certJob.topup.at)} from an earlier run: {certJob.topup.reused} test{certJob.topup.reused === 1 ? "" : "s"} carried over as they were, {certJob.topup.rejudged.length} judged again on recorded replies, {certJob.topup.fresh.length} run again{certJob.topup.retired.length ? `, ${certJob.topup.retired.length} no longer in the set` : ""}.</p>
          )}
          {mayRun && certJob.status === "certified" && certJob.reportId && data.topup && data.topup.jobId === certJob.id && (
            <div className="mt-2 rounded-lg border border-line px-3 py-2 text-sm" data-testid="topup">
              <p className="font-medium">The approved tests changed after this certify run.</p>
              {data.topup.ok ? (
                <>
                  <p className="mt-1">A top-up carries over {data.topup.reused} test{data.topup.reused === 1 ? "" : "s"} unchanged, judges {data.topup.rejudged.length} again on the replies already recorded (no model call), and runs {data.topup.fresh.length} new one{data.topup.fresh.length === 1 ? "" : "s"}{data.topup.calls ? ` (about ${data.topup.calls} model calls)` : " (no model call at all)"}.</p>
                  {data.topup.rejudged.length > 0 && <ul className="mt-1 list-disc ps-5 text-xs text-ink-soft">{data.topup.rejudged.map((x, i) => <li key={i}>{x.test}</li>)}</ul>}
                  {data.topup.fresh.length > 0 && <ul className="mt-1 list-disc ps-5 text-xs text-ink-soft">{data.topup.fresh.map((x, i) => <li key={i}>Run again: {x}</li>)}</ul>}
                  {data.topup.retired.length > 0 && <p className="mt-1 text-xs text-ink-soft">No longer in the set: {data.topup.retired.join("; ")}.</p>}
                  <p className="mt-2"><button type="button" className={btnPrimary} disabled={busy} onClick={() => void topUp()} data-testid="topup-button">Top up the certify report</button>
                    <span className="ms-2 text-xs text-ink-soft">The guidance of this run is kept. The new report lists what was carried over, and the one before it is kept.</span></p>
                </>
              ) : (
                <p className="mt-1 text-ink-soft" data-testid="topup-blocked">A top-up is not possible yet: {data.topup.reason}{/short of tests/.test(data.topup.reason) && <> <a className="underline" href={`/admin/federal/use-cases/${useCaseId}/tests?profile=${encodeURIComponent(profile)}`} data-testid="topup-fill-link">Open the Tests page</a></>}</p>
              )}
            </div>
          )}
          {certJob.rounds[0] && certJob.rounds[0].results.length > 0 && (
            <details className="mt-2"><summary className="cursor-pointer text-sm underline">Every test run ({certJob.rounds[0].results.length})</summary><Results round={certJob.rounds[0]} job={certJob} label="Certify results" /></details>
          )}
          <p className="mt-2 text-xs text-ink-soft tabular-nums">Calls {certJob.calls ?? 0} · time working {duration(certJob.elapsedMs ?? 0)} · cost {usd(certJob.costUsd)}</p>
        </div>
      )}

      {loaded && !job && !error && <p className="mt-4 border-t border-line pt-3 text-sm text-ink-soft">No Pilot run recorded for this profile yet. Spend limits: {limits.run} model calls per run and {limits.day} per day for this use case.</p>}
    </section>
  );
}
