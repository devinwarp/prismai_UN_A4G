"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { readReply } from "@/lib/un/http-reply";
import { MODE_WORDS, planJudge, planResume, planRuns, SETTLED_WHY, startBody, type JudgeTarget, type Plan, type Probe, type ResumeProbe, type RunAllMode } from "@/lib/un/run-all";
import { btnGhost, btnPrimary, card } from "../../../_components/ui";

// One control for every job profile of the use case: plan first (which profiles are ready, what it costs, whether a limit has to be raised), then one confirmation. Each run is the
// ordinary run of its profile, started the ordinary way and driven by the server, so closing the page loses nothing. "Resume" picks each profile up where its latest run left off.

type Outcome = { profile: string; state: "waiting" | "running" | "done" | "failed"; note?: string };
type Resume = ReturnType<typeof planResume>;

export function RunAllPanel({ useCaseId, profiles, judge, mayRun, mayTune, mayRaise }: { useCaseId: string; profiles: string[]; judge: JudgeTarget[]; mayRun: boolean; mayTune: boolean; mayRaise: boolean }) {
  const router = useRouter();
  const url = `/api/admin/un/use-cases/${useCaseId}/pilot/sop`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [planned, setPlanned] = useState<{ mode: Exclude<RunAllMode, "resume">; plan: Plan; probes: Probe[] } | null>(null);
  const [resume, setResume] = useState<Resume | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const post = (path: string, body: object) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const may = (m: RunAllMode) => (m === "tune" ? mayTune : m === "resume" ? mayRun || mayTune : mayRun);

  async function plan(mode: RunAllMode) {
    setBusy(true); setError(""); setOutcomes(null); setPlanned(null); setResume(null);
    try {
      if (mode === "judge") { setPlanned({ mode, plan: planJudge(judge), probes: [] }); return; }
      if (mode === "resume") {
        const probes = await Promise.all(profiles.map(async (profile): Promise<ResumeProbe & { jobId?: string }> => {
          try {
            const r = await readReply<{ state?: ResumeProbe["state"]; job_id?: string; mode?: ResumeProbe["mode"]; done?: number; total?: number; message?: string | null }>(await post(url, { action: "resume_plan", profile }), "It could not be read.");
            return r.ok && r.body.state ? { profile, state: r.body.state, job_id: r.body.job_id, mode: r.body.mode, done: r.body.done, total: r.body.total, message: r.body.message } : { profile, state: "failed", message: r.message || "It could not be read." };
          } catch { return { profile, state: "failed", message: "The request failed." }; }
        }));
        setResume(planResume(probes, mayRaise));
        return;
      }
      // a profile certified for its current tests is left out of the baseline, tuning and certify: running them again would only spend calls and could change guidance the approved report rests on
      const settled = new Set(judge.filter((t) => t.settled).map((t) => t.profile));
      const probes: Probe[] = await Promise.all(profiles.map(async (profile): Promise<Probe> => {
        if (settled.has(profile)) return { profile, ok: false, reason: SETTLED_WHY };
        try {
          const r = await readReply<{ tests?: number; need?: number; limit_run?: number; limit_day?: number; day_calls?: number }>(await post(url, { action: "start", mode, profile, dry_run: true }), "It could not be started.");
          return r.ok ? { profile, ok: true, tests: r.body.tests ?? 0, need: r.body.need ?? 0, limit_run: r.body.limit_run ?? 0, limit_day: r.body.limit_day ?? 0, day_calls: r.body.day_calls ?? 0 } : { profile, ok: false, reason: r.message };
        } catch { return { profile, ok: false, reason: "The request failed." }; }
      }));
      setPlanned({ mode, plan: planRuns(probes), probes });
    } finally { setBusy(false); }
  }

  async function goResume() {
    if (!resume) return;
    const rows = resume.rows.filter((r) => r.action);
    const list: Outcome[] = rows.map((r) => ({ profile: r.profile, state: "waiting" }));
    setOutcomes([...list]); setBusy(true); setError("");
    const mark = (i: number, patch: Partial<Outcome>) => { list[i] = { ...list[i], ...patch }; setOutcomes([...list]); };
    try {
      for (let i = 0; i < rows.length; i++) {
        mark(i, { state: "running" });
        try {
          const r = await readReply<{ error?: string }>(await post(url, { action: rows[i].action, profile: rows[i].profile, job_id: rows[i].jobId }), "It could not be resumed.");
          mark(i, r.ok ? { state: "done", note: rows[i].action === "continue" ? "limit raised, continuing" : "resumed: the server drives it from where it stopped" } : { state: "failed", note: r.message });
        } catch { mark(i, { state: "failed", note: "The request failed." }); }
      }
    } finally { setBusy(false); router.refresh(); }
  }

  async function go() {
    if (!planned) return;
    const { mode, plan: p, probes } = planned;
    const rows = p.rows.filter((r) => r.ready);
    const list: Outcome[] = rows.map((r) => ({ profile: r.profile, state: "waiting" }));
    setOutcomes([...list]); setBusy(true); setError("");
    const mark = (i: number, patch: Partial<Outcome>) => { list[i] = { ...list[i], ...patch }; setOutcomes([...list]); };
    try {
      for (let i = 0; i < rows.length; i++) {
        mark(i, { state: "running" });
        try {
          if (mode === "judge") {
            const t = judge.find((x) => x.profile === rows[i].profile)!;
            const r = await readReply<{ error?: string }>(await post(`/api/admin/un/use-cases/${useCaseId}/pilot/goals`, { action: "judge", profile: t.profile, pilot_id: t.pilotId }), "It failed.");
            mark(i, r.ok ? { state: "done", note: "judged: open the profile to review and approve" } : { state: "failed", note: r.message });
          } else {
            const probe = probes.find((x) => x.ok && x.profile === rows[i].profile);
            const need = probe && probe.ok ? probe.need : 0;
            const r = await readReply<{ error?: string }>(await post(url, startBody({ mode, profile: rows[i].profile, need, plan: p, raise: mayRaise })), "It could not be started.");
            mark(i, r.ok ? { state: "done", note: "started: the server drives it" } : { state: "failed", note: r.message });
          }
        } catch { mark(i, { state: "failed", note: "The request failed." }); }
      }
    } finally { setBusy(false); router.refresh(); }
  }

  const buttons: { mode: RunAllMode; testid: string }[] = [{ mode: "pilot", testid: "all-baseline" }, { mode: "tune", testid: "all-tune" }, { mode: "certify", testid: "all-certify" }, { mode: "judge", testid: "all-judge" }, { mode: "resume", testid: "all-resume" }];
  const p = planned?.plan;
  const mayThis = planned ? may(planned.mode) : false;
  return (
    <section className={`${card} mt-6`} aria-labelledby="ra-h" data-testid="run-all">
      <h2 id="ra-h" className="font-display text-xl font-medium">All job profiles at once</h2>
      <p className="mt-1 max-w-[72ch] text-sm text-ink-soft">Each job profile has its own run. These start the same run for every profile that is ready, in one step, or pick every stopped run up where it left off. You see what is ready and what it costs first, and nothing starts until you confirm. The runs are driven by the server: you can close this page or move between the profiles, and each profile shows its own progress.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {buttons.map((b) => <button key={b.mode} type="button" className={btnGhost} disabled={busy || !may(b.mode)} onClick={() => void plan(b.mode)} data-testid={b.testid}>{MODE_WORDS[b.mode].all}</button>)}
      </div>
      {!mayRun && <p className="mt-2 text-xs text-ink-soft">Running a pilot needs the pilot run permission.</p>}
      {error && <p role="alert" className="mt-2 text-sm">{error}</p>}
      {resume && (
        <div className="mt-4 rounded-lg border border-line px-3 py-2 text-sm" data-testid="run-all-resume-plan">
          <p className="font-medium">{MODE_WORDS.resume.all}: {resume.actions} of {resume.rows.length} profile{resume.rows.length === 1 ? "" : "s"} can be picked up.</p>
          <ul className="mt-2 space-y-1">{resume.rows.map((r) => <li key={r.profile}><span className="font-medium">{r.profile}</span>: {r.action ? r.text : <span className="text-ink-soft">{r.text}</span>}</li>)}</ul>
          {!outcomes && resume.actions > 0 && <p className="mt-3"><button type="button" className={btnPrimary} disabled={busy} onClick={() => void goResume()} data-testid="run-all-resume-go">Resume {resume.actions} run{resume.actions === 1 ? "" : "s"}</button><button type="button" className={`${btnGhost} ms-2`} disabled={busy} onClick={() => setResume(null)}>Cancel</button></p>}
          {!outcomes && resume.actions === 0 && <p className="mt-2 text-ink-soft">Nothing needs resuming.</p>}
        </div>
      )}
      {planned && p && (
        <div className="mt-4 rounded-lg border border-line px-3 py-2 text-sm" data-testid="run-all-plan">
          <p className="font-medium">{MODE_WORDS[planned.mode].all}: {p.ready} of {p.rows.length} profile{p.rows.length === 1 ? "" : "s"} ready{planned.mode !== "judge" && p.total ? `, about ${p.total} model calls in all` : ""}.</p>
          <ul className="mt-2 space-y-1">
            {p.rows.map((r) => (
              <li key={r.profile}><span className="font-medium">{r.profile}</span>: {r.ready ? <>ready{r.tests ? ` · ${r.tests} tests · about ${r.need} calls` : ""}</> : <span className="text-ink-soft">not started: {r.reason}</span>}</li>
            ))}
          </ul>
          {(p.raiseDayTo !== null || p.raiseRun.length > 0) && (
            <p className="mt-2" role="status" data-testid="run-all-raise">{mayRaise ? `The limits in force are too low for this: ${p.raiseRun.length ? `${p.raiseRun.join(", ")} would pass the per-run limit` : ""}${p.raiseRun.length && p.raiseDayTo !== null ? "; " : ""}${p.raiseDayTo !== null ? `the daily limit would have to be ${p.raiseDayTo}` : ""}. Confirming raises them for these runs.` : "The limits in force are too low for all of this. A process owner, entity admin or governance admin can raise them; the runs that do not fit will not start."}</p>
          )}
          {!outcomes && p.ready > 0 && (
            <p className="mt-3"><button type="button" className={btnPrimary} disabled={busy || !mayThis} onClick={() => void go()} data-testid="run-all-go">Start {p.ready} {MODE_WORDS[planned.mode].one}{p.ready === 1 ? "" : "s"}</button>
              <button type="button" className={`${btnGhost} ms-2`} disabled={busy} onClick={() => { setPlanned(null); }}>Cancel</button></p>
          )}
          {!outcomes && p.ready === 0 && <p className="mt-2 text-ink-soft">Nothing is ready. Fix what each profile says above, then try again.</p>}
        </div>
      )}
      {outcomes && (
        <ul className="mt-3 space-y-1 text-sm" role="status" aria-live="polite" data-testid="run-all-outcomes">
          {outcomes.map((o) => (
            <li key={o.profile}><Link className="underline" href={`/admin/federal/use-cases/${useCaseId}/pilot?profile=${encodeURIComponent(o.profile)}`}>{o.profile}</Link> {o.state === "waiting" ? "waiting" : o.state === "running" ? "working…" : o.state === "done" ? "✓" : "✕"}{o.note ? `: ${o.note}` : ""}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
