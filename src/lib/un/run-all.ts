// "Run it for every job profile": what the master control plans before it starts anything. Pure and free of Node imports, so the screen and the tests use the same rules.
// A run is started per job profile as before; this decides which profiles are ready, what the lot would cost, and whether a limit has to be raised first.

export type RunAllMode = "pilot" | "tune" | "certify" | "judge";

export const MODE_WORDS: Record<RunAllMode, { all: string; one: string }> = {
  pilot: { all: "Run the baseline for every job profile", one: "baseline" },
  tune: { all: "Run tuning for every job profile", one: "tuning run" },
  certify: { all: "Certify every job profile", one: "certify run" },
  judge: { all: "Have the model judge every report", one: "goal judgment" },
};

/** What a dry run of one start said: ready with its size and limits, or why it is not. */
export type Probe = { profile: string; ok: true; tests: number; need: number; limit_run: number; limit_day: number; day_calls: number } | { profile: string; ok: false; reason: string };

/** What the page knows about a profile's report, for judging: no report yet, not judged, judged and waiting for a person, or approved. */
export type JudgeState = "no_report" | "not_judged" | "waiting_for_approval" | "approved";
export interface JudgeTarget { profile: string; pilotId: string | null; state: JudgeState }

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
export function startBody(o: { mode: Exclude<RunAllMode, "judge">; profile: string; need: number; plan: Plan; raise: boolean }): Record<string, unknown> {
  const raise = o.raise && (o.plan.raiseDayTo !== null || o.plan.raiseRun.includes(o.profile));
  return { action: "start", mode: o.mode, profile: o.profile, ...(o.mode === "tune" ? { rounds: 5 } : {}), ...(raise ? { limit_run: o.need, ...(o.plan.raiseDayTo !== null ? { limit_day: o.plan.raiseDayTo } : {}) } : {}) };
}
