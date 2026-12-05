// THE TIME OF ONE PILOT STEP. A step runs on a server function that is cut off at its time limit, and a step that is cut off saves nothing: the run holds its lease until it runs out, then the same
// tests run again and are cut off again. That is the "Resume on the server" every few minutes. A step now has a budget that ends BEFORE the limit: the tests that finish inside it are kept, the ones
// that do not are left for the next step, and a batch that makes no progress is run one test at a time with the whole budget. A test that cannot finish alone is reported as an error that a person
// can act on, not retried for ever. Pure.

/** Where a step must stop waiting. The function limit is 90 seconds; what is left covers saving the step. */
export const STEP_BUDGET_MS = 78_000;
/** The tests in a batch, and in a batch after one that made no progress. */
export const BATCH_SIZE = 3;
export const SLOW_BATCH_SIZE = 1;

/** After a slow step the run stays at one test a step for this many good steps before it tries a full batch again, so it does not flip between a batch that is too slow and a single test. */
export const SLOW_MEMORY = 3;

export const batchSizeFor = (slowSteps: number | undefined): number => ((slowSteps ?? 0) >= 1 ? SLOW_BATCH_SIZE : BATCH_SIZE);

type Cell<T> = { ok: true; v: T } | { ok: false; e: unknown };

/**
 * Waits for the work, but not past `until`. Returns the results of the tests that finished, IN ORDER and only up to the first one that did not (a step records results by position, so a gap cannot
 * be kept), and how many were left for the next step. An error from a test that finished before the first gap is raised, as it was before. Work still in flight is not cancelled; its result is dropped.
 */
export async function withinBudget<T>(work: Promise<T>[], until: number, now: () => number = Date.now): Promise<{ done: T[]; deferred: number }> {
  const settled: (Cell<T> | undefined)[] = new Array(work.length);
  const wrapped = work.map((p, i) => p.then((v) => { settled[i] = { ok: true, v }; }, (e) => { settled[i] = { ok: false, e }; }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, until - now())); });
  try { await Promise.race([Promise.all(wrapped), wait]); } finally { if (timer) clearTimeout(timer); }
  const done: T[] = [];
  for (const cell of settled) {
    if (!cell) break;
    if (!cell.ok) throw cell.e;
    done.push(cell.v);
  }
  return { done, deferred: work.length - done.length };
}

/** What the step did with its batch, and what the run does next: progress, a slower next step, or an error that names the test. */
export function stepOutcome(o: { batch: number; done: number; size: number; slowSteps: number | undefined }): { kind: "progress"; slowSteps: number } | { kind: "slower"; slowSteps: number } | { kind: "stuck" } {
  if (o.done > 0) return { kind: "progress", slowSteps: o.done < o.batch ? SLOW_MEMORY : Math.max(0, (o.slowSteps ?? 0) - 1) };
  if (o.batch > 0 && o.size <= SLOW_BATCH_SIZE) return { kind: "stuck" };
  return { kind: "slower", slowSteps: SLOW_MEMORY };
}
