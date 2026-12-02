import { TASK_FAMILIES } from "./pilot.ts";

/** A task of the job profile that has fewer tests than the minimum the approved verdict parameters ask for. */
export interface ShortTask { task: string; have: number; needed: number }

/**
 * The tasks short of the minimum number of tests per task (verdict parameter min_tests_per_task). It counts what the pilot report counts: the tests of the task that call the model
 * (happy path, exception, boundary, client facing), not the authority tests Sijil blocks before the model runs. A task with no such test is short too. Pure.
 */
export function shortTasks(cases: { family: string; input: { task: string } }[], min: number, tasks: string[]): ShortTask[] {
  const have = new Map<string, number>();
  for (const c of cases) if ((TASK_FAMILIES as string[]).includes(c.family)) have.set(c.input.task, (have.get(c.input.task) ?? 0) + 1);
  return tasks.map((task) => ({ task, have: have.get(task) ?? 0, needed: min })).filter((t) => t.have < t.needed);
}

export const shortList = (s: ShortTask[]): string => s.map((t) => `${t.task} has ${t.have} of ${t.needed}`).join(", ");
