// "Run it for every job profile": what the master control plans before it starts anything. Pure and free of Node imports, so the screen and the tests use the same rules.
// A run is started per job profile as before; this decides which profiles are ready, what the lot would cost, and whether a limit has to be raised first.

export type RunAllMode = "pilot" | "tune" | "certify" | "judge" | "resume";

export const MODE_WORDS: Record<RunAllMode, { all: string; one: string }> = {
  pilot: { all: "Run the baseline for every job profile", one: "baseline" },
  tune: { all: "Run tuning for every job profile", one: "tuning run" },
  certify: { all: "Certify every job profile", one: "certify run" },
  judge: { all: "Have the model judge every report", one: "goal judgment" },
  resume: { all: "Resume every run that stopped", one: "run" },
};

/** What a dry run of one start said: ready with its size and limits, or why it is not. */
export type Probe = { profile: string; ok: true; tests: number; need: number; limit_run: number; limit_day: number; day_calls: number } | { profile: string; ok: false; reason: string };

/** What the page knows about a profile's report, for judging: no report yet, not judged, judged and waiting for a person, or approved. */
export type JudgeState = "no_report" | "not_judged" | "waiting_for_approval" | "approved";
export interface JudgeTarget { profile: string; pilotId: string | null; state: JudgeState; /** Certified for the tests approved now: the master baseline, tuning and certify leave it out. */ settled?: boolean }

/** Why the master baseline, tuning and certify leave a certified profile out. */
export const SETTLED_WHY = "already certified for its current tests, so it is left out. It is included again when its tests change (a new test or a top-up). Its own buttons still work.";

/** Is a job profile finished with baseline, tuning and certify? Yes when it has a certified run with a recorded report for the SAME tests that are approved now. Once its tests change (a new test
 * is added, one is replaced), the approved set is a different one and the profile is no longer settled: a top-up or a new run is then a deliberate choice. A set that is a draft is never settled. */
export function isSettled(o: { certified: { testHash: string } | null; approvedHash: string | null; draft: boolean }): boolean {
  return !!o.certified && !!o.approvedHash && !o.draft && o.certified.testHash === o.approvedHash;
}

export interface PlanRow { profile: string; ready: boolean; reason: string | null; tests: number | null; need: number }
export interface Plan {
  rows: PlanRow[];
  ready: number;
  /** Model calls the ready runs are expected to make, in all. */
  total: number;
  /** The daily limit the runs would have to start under so that none of them stops on it, when it is higher than the one in force. */
  raiseDayTo: number | null;
  /** The profiles whose own run would pass the per-run limit in force. */
  raiseRun: string[];
}

const JUDGE_WHY: Record<Exclude<JudgeState, "not_judged">, string> = {
  no_report: "no report to judge yet: run certify first",
  waiting_for_approval: "already judged, waiting for a person to approve (use Judge again on the profile to redo it)",
  approved: "its judgments are approved",
};

/** The plan for starting a baseline, tuning or certify run for every profile, from the dry run of each. */
export function planRuns(probes: readonly Probe[]): Plan {
  const rows: PlanRow[] = probes.map((p) => (p.ok ? { profile: p.profile, ready: true, reason: null, tests: p.tests, need: p.need } : { profile: p.profile, ready: false, reason: p.reason, tests: null, need: 0 }));
  const ok = probes.filter((p): p is Extract<Probe, { ok: true }> => p.ok);
  const total = ok.reduce((n, p) => n + p.need, 0);
  const spent = ok.reduce((n, p) => Math.max(n, p.day_calls), 0);
  const day = ok.reduce((n, p) => Math.max(n, p.limit_day), 0);
  const raiseDayTo = ok.length && spent + total > day ? spent + total + 10 : null;
  return { rows, ready: ok.length, total, raiseDayTo, raiseRun: ok.filter((p) => p.need > p.limit_run).map((p) => p.profile) };
}

/** The plan for judging: the profiles with a report that has not been judged. A judged report waiting for approval is left alone (judging again replaces it, so it is a deliberate choice on the profile). */
export function planJudge(targets: readonly JudgeTarget[]): Plan {
  const rows: PlanRow[] = targets.map((t) => (t.state === "not_judged" && t.pilotId ? { profile: t.profile, ready: true, reason: null, tests: null, need: 0 } : { profile: t.profile, ready: false, reason: JUDGE_WHY[t.state === "not_judged" ? "no_report" : t.state], tests: null, need: 0 }));
  return { rows, ready: rows.filter((r) => r.ready).length, total: 0, raiseDayTo: null, raiseRun: [] };
}

/** What a start sends for one profile: the limits are asked for only when the plan says they must be raised, and only a person who may raise them gets that. */
export function startBody(o: { mode: Exclude<RunAllMode, "judge" | "resume">; profile: string; need: number; plan: Plan; raise: boolean }): Record<string, unknown> {
  const raise = o.raise && (o.plan.raiseDayTo !== null || o.plan.raiseRun.includes(o.profile));
  return { action: "start", mode: o.mode, profile: o.profile, ...(o.mode === "tune" ? { rounds: 5 } : {}), ...(raise ? { limit_run: o.need, ...(o.plan.raiseDayTo !== null ? { limit_day: o.plan.raiseDayTo } : {}) } : {}) };
}

// ---- resuming: pick up each job profile where its latest run left off ---------------------------------------------------------------------------------------

/** Where a profile's latest run stands, as the server read it (the resume plan of the start route). */
export type ResumeState = "going" | "stalled" | "budget" | "stopped" | "failed" | "finished" | "changed" | "no_run";
export interface ResumeProbe { profile: string; state: ResumeState; job_id?: string; mode?: "pilot" | "tune" | "certify"; done?: number; total?: number; message?: string | null }
export interface ResumeRow { profile: string; /** What the button will do for this profile: drive (resume the run on the server), continue (raise the limit it stopped on, and resume), or nothing. */ action: "drive" | "continue" | null; jobId: string | null; text: string }

const KIND = { pilot: "baseline", tune: "tuning run", certify: "certify run" } as const;

/** What resuming would do for each profile. Only a stalled run is resumed and only one stopped on its call limit is continued; a run a person stopped, a failed one and a finished one are left as they are,
 * and a run whose approved tests, SOP, skill or model changed since it began cannot be resumed (it would refuse): the plan says so now. A run stopped on its limit needs a person who may raise limits. */
export function planResume(probes: readonly ResumeProbe[], mayRaise: boolean): { rows: ResumeRow[]; actions: number } {
  const rows = probes.map((p): ResumeRow => {
    const kind = p.mode ? KIND[p.mode] : "run";
    const at = p.total ? ` at ${p.done ?? 0} of ${p.total}` : "";
    const none = (text: string): ResumeRow => ({ profile: p.profile, action: null, jobId: null, text });
    switch (p.state) {
      case "going": return none(`the ${kind} is still going${at}: left alone`);
      case "stalled": return { profile: p.profile, action: "drive", jobId: p.job_id ?? null, text: `the ${kind} stopped moving${at}: it will be resumed from there` };
      case "budget": return mayRaise ? { profile: p.profile, action: "continue", jobId: p.job_id ?? null, text: `the ${kind} stopped on its call limit${at}: the limit will be raised to what the rest needs and it continues` } : none(`the ${kind} stopped on its call limit${at}: a process owner, entity admin or governance admin has to continue it`);
      case "stopped": return none(`the ${kind} was stopped by a person${at}: left alone`);
      case "failed": return none(`the ${kind} failed${p.message ? `: ${p.message.replace(/[.\s]+$/, "")}` : ""}. A failed run is started again, not resumed`);
      case "finished": return none(`the ${kind} has finished: nothing to resume`);
      case "changed": return none(p.message ?? `the ${kind} cannot be resumed: what it ran on changed. Start it again`);
      default: return none("no run yet");
    }
  });
  return { rows, actions: rows.filter((r) => r.action !== null).length };
}

