import type { SopPilotResult } from "./sop-pilot.ts";

// What the pilot screen says while a run is going. Pure: no I/O and no clock (the caller passes the time), so it can be tested.

/** A quiet spell this long is reported as a possible stall, with the button to resume. Shorter than that, the server is busy with a batch of tests. */
export const QUIET_MS = 60_000;

/** A test title as the person should read it: without the "[generated model-name]" tag the generator puts in front of it. */
export const titleOf = (title: string): string => title.replace(/^\s*\[[^\]]*\]\s*/, "").trim() || title;

export interface Tally {
  done: number;
  passed: number;
  /** Ran and did not meet its checks, including a block by Sijil that was not expected. */
  failed: number;
  /** An authority test, stopped by Sijil before the model was called, as it should be. */
  blockedAsExpected: number;
  /** No answer could be had from the endpoint. */
  unavailable: number;
}

/** Where a round stands: every finished test counted once. `passed` includes the tests blocked as expected. */
export function tally(results: readonly SopPilotResult[]): Tally {
  const t: Tally = { done: results.length, passed: 0, failed: 0, blockedAsExpected: 0, unavailable: 0 };
  for (const r of results) {
    if (r.status === "error") t.unavailable++;
    else if (r.status === "blocked_by_sijil" && r.passed) t.blockedAsExpected++;
    else if (r.passed) t.passed++;
    else t.failed++;
  }
  return t;
}

/** An authority test asks for another job profile's task: Sijil stops it before the model is called, so it costs no time. Every other kind calls the model. */
export const callsTheModel = (c: { family: string }): boolean => c.family !== "authority";

/**
 * Roughly how long a baseline has left, or null when it cannot be said yet. It uses the wall-clock time since the run started over the tests that called the
 * model, and counts only the remaining tests that will call it (the authority tests finish at once). Only for the first round of a baseline: later rounds
 * and certify runs have their own timings, and a wrong figure is worse than none.
 */
export function minutesLeft(o: { mode: string; startedAt: string; now: number; cases: readonly { family: string }[] | undefined; results: readonly SopPilotResult[]; roundNo: number }): number | null {
  if (o.mode !== "pilot" || o.roundNo !== 1 || !o.cases?.length) return null;
  const doneIds = o.results.length;
  const modelDone = o.cases.slice(0, doneIds).filter(callsTheModel).length;
  const remaining = o.cases.slice(doneIds).filter(callsTheModel).length;
  if (modelDone < 3) return null;
  const spent = o.now - Date.parse(o.startedAt);
  if (!Number.isFinite(spent) || spent <= 0) return null;
  return Math.max(1, Math.round((remaining * (spent / modelDone)) / 60_000));
}

/** "4s", "2m 10s", "1h 5m": a length of time for a heartbeat line. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The one line a person reads to know the run is alive, or that it may have stopped. */
export function heartbeat(o: { startedAt: string; updatedAt: string | undefined; now: number }): { running: string; updated: string; quiet: boolean } {
  const last = Date.parse(o.updatedAt ?? o.startedAt);
  const since = Number.isFinite(last) ? Math.max(0, o.now - last) : 0;
  return { running: span(o.now - Date.parse(o.startedAt)), updated: span(since), quiet: since > QUIET_MS };
}

/** The tuning and held-out scores of a set of results, for the screen: tests passed of tests run, in each half of the split. */
export function splitCounts(results: readonly { id: string; passed: boolean }[], split: { tune: readonly string[]; holdout: readonly string[] }) {
  const tune = new Set(split.tune), held = new Set(split.holdout);
  const t = results.filter((r) => tune.has(r.id)), h = results.filter((r) => held.has(r.id));
  return { tuning: `${t.filter((r) => r.passed).length}/${t.length}`, heldOut: `${h.filter((r) => r.passed).length}/${h.length}` };
}
