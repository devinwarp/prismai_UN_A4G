// Spend limits for the SOP pilot. Every step is checked BEFORE it calls a model: a run that would pass its limit stops with a clear message and makes no more calls.
// A call is one request to the agent model or to the tuning agent. Pure: the route supplies the counts.

export const DEFAULT_RUN_CALLS = 200;
export const DEFAULT_DAY_CALLS = 600;

export interface PilotLimits { run: number; day: number }

const positive = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** The limits in force: 200 calls a run and 600 a day per use case, unless the host sets SOP_PILOT_RUN_CALLS and SOP_PILOT_DAILY_CALLS. */
export const limitsFromEnv = (env: Record<string, string | undefined> = process.env): PilotLimits => ({
  run: positive(env.SOP_PILOT_RUN_CALLS, DEFAULT_RUN_CALLS),
  day: positive(env.SOP_PILOT_DAILY_CALLS, DEFAULT_DAY_CALLS),
});

/** The most a person may raise a limit to. Past these the run has to be split, or the host sets the environment variables: a spending control with no ceiling is not one. */
export const MAX_RUN_CALLS = 2000;
export const MAX_DAY_CALLS = 6000;

/**
 * The limits a run starts under when a person asks for more. Only a raise counts (a request below the limits in force keeps them), each has its ceiling, and the day's limit is never below
 * the run's. `raised` says whether anything changed, so the run can say who raised it.
 */
export function raisedLimits(base: PilotLimits, ask: { run?: unknown; day?: unknown }): { ok: true; limits: PilotLimits; raised: boolean } | { ok: false; error: string } {
  const take = (v: unknown, name: string, ceiling: number): number | null | string => {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) return `The ${name} limit must be a whole number of calls.`;
    if (n > ceiling) return `The ${name} limit cannot be raised above ${ceiling.toLocaleString("en-GB")} calls.`;
    return n;
  };
  const run = take(ask.run, "per-run", MAX_RUN_CALLS), day = take(ask.day, "daily", MAX_DAY_CALLS);
  if (typeof run === "string") return { ok: false, error: run };
  if (typeof day === "string") return { ok: false, error: day };
  const limits = { run: Math.max(base.run, run ?? 0), day: Math.max(base.day, day ?? 0) };
  if (limits.day < limits.run) limits.day = limits.run;
  return { ok: true, limits, raised: limits.run !== base.run || limits.day !== base.day };
}

export type BudgetCheck = { ok: true } | { ok: false; scope: "run" | "day"; message: string };

/** May `planned` more calls be made? `jobCalls` is what this run has made; `dayCalls` is what every run of the use case has made today (this run included). */
export function checkBudget(i: { jobCalls: number; dayCalls: number; planned: number; limits: PilotLimits }): BudgetCheck {
  if (i.jobCalls + i.planned > i.limits.run) {
    return { ok: false, scope: "run", message: `Stopped before the next step: this run has made ${i.jobCalls} of its ${i.limits.run} model calls and the next step needs ${i.planned} more. Raise the limit with the button on the Pilot page and continue the run (the process owner, entity admin or governance admin can), or approve fewer tests.` };
  }
  if (i.dayCalls + i.planned > i.limits.day) {
    return { ok: false, scope: "day", message: `Stopped before the next step: this use case has made ${i.dayCalls} of its ${i.limits.day} Pilot model calls today and the next step needs ${i.planned} more. It can continue tomorrow, or raise the limit with the button on the Pilot page and continue the run.` };
  }
  return { ok: true };
}

/** The calls one test run makes: the agent's own call and the query plan of the test (retrieval-plan.ts). The plan is kept per server instance, and a run is driven in steps that can land on
 * different instances, so it is counted for every run, not once per test: a certify run of 49 tests made 199 calls for 120 runs (1.65 each) against an estimate of 1.2 each, and stopped at its limit. */
export const CALLS_PER_RUN = 2;

/** The calls a whole run is expected to need, so a run that cannot finish within its limit is refused at the start rather than stopped halfway.
 * pilot: every test. tune: the baseline plus, for each further round, the tuning call and every test. certify: every test, every repetition. Each test run counts CALLS_PER_RUN. */
export function plannedRunCalls(mode: "pilot" | "tune" | "certify", tests: number, rounds: number, reps = 1): number {
  if (mode === "pilot") return tests * CALLS_PER_RUN;
  if (mode === "certify") return tests * reps * CALLS_PER_RUN;
  return tests * CALLS_PER_RUN + Math.max(0, rounds - 1) * (tests * CALLS_PER_RUN + 1);
}

/** The calls a run that stopped on its limit still needs to finish: the rest of the round (or of the certify pass), and for a tuning run every round it may still make. */
export function callsStillNeeded(o: { mode: "pilot" | "tune" | "certify"; total: number; done: number; rounds: number; limit: number }): number {
  const rest = Math.max(0, o.total - o.done) * CALLS_PER_RUN;
  if (o.mode !== "tune") return rest;
  return rest + Math.max(0, o.limit - o.rounds) * (o.total * CALLS_PER_RUN + 1) + 1;
}

// ---- the goal judge -------------------------------------------------------------------------------
// The judge makes one model call per judged test, and one more when its reply cannot be read (goal-judge.ts). Those calls were not counted: the daily
// figure only added up Pilot runs, and a judging pass was never checked against a limit. They count now, in the same figure and under the same limits.

/** The most calls judging one test makes: the call, and the second one when the reply could not be read. */
export const JUDGE_CALLS_PER_TEST = 2;

/** The calls a judging pass of `tests` judged tests may make, counted at the most so a pass that could pass its limit is refused before it starts. */
export const plannedJudgeCalls = (tests: number): number => Math.max(0, tests) * JUDGE_CALLS_PER_TEST;

/** The model calls the judge actually made, read from the judgments a "judged" review entry kept (each carries the calls it used). Entries before `since` and other kinds are left out. */
export function judgeCallsSince(entries: { kind: string; at: string; payload: unknown }[], since: number): number {
  let n = 0;
  for (const e of entries) {
    if (e.kind !== "judged" || !(Date.parse(e.at) >= since)) continue;
    const judgments = (e.payload as { judgments?: { usage?: { total?: { calls?: unknown } } }[] } | null)?.judgments;
    for (const j of Array.isArray(judgments) ? judgments : []) n += Number(j?.usage?.total?.calls) || 0;
  }
  return n;
}

/** The limits in force for a use case today: the ones the host sets, or higher where a person raised them for a run that started today (a raise belongs to its run, and judging follows the day). */
export function limitsToday(base: PilotLimits, jobs: { limits?: PilotLimits }[]): PilotLimits {
  return jobs.reduce<PilotLimits>((l, j) => ({ run: Math.max(l.run, Number(j.limits?.run) || 0), day: Math.max(l.day, Number(j.limits?.day) || 0) }), base);
}

/** May a judging pass of `planned` calls start? Refused when it alone is over the per-run limit, or when it would take the day's calls (Pilot runs and judging) over the day's limit. */
export function checkJudgeBudget(i: { dayCalls: number; planned: number; limits: PilotLimits }): BudgetCheck {
  if (i.planned > i.limits.run) {
    return { ok: false, scope: "run", message: `Judging needs up to ${i.planned} model calls, more than the limit of ${i.limits.run} for one run. Raise the limit with the button on the Pilot page, then judge again.` };
  }
  if (i.dayCalls + i.planned > i.limits.day) {
    return { ok: false, scope: "day", message: `This use case has made ${i.dayCalls} of its ${i.limits.day} model calls today and judging needs up to ${i.planned} more. It can continue tomorrow, or raise the limit with the button on the Pilot page.` };
  }
  return { ok: true };
}

/** The calls to charge a step: what the meter counted, even when that is none (an authority-only batch or one that timed out made no call). The plan is the figure only when there is no meter reading. */
export function callsCharged(metered: number | null | undefined, planned: number): number {
  return typeof metered === "number" && Number.isFinite(metered) && metered >= 0 ? metered : planned;
}
