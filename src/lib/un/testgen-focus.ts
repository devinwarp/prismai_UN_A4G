// The two kinds of test every SOP task must have in the approved set, and how a coverage gap maps to one of them.
// Pure and free of Node imports, so the Tests page (a client component) can use it as well as the generator.

export type FocusFamily = "happy_path" | "authority";
export const FOCUS_FAMILIES: readonly FocusFamily[] = ["happy_path", "authority"];

const SLOT = /^sop:[^:]+:(happy_path|authority)$/;

/** The family a single gap line stands for ("sop:T17:authority" gives "authority"), or null when it is not one of the two required kinds. */
export function gapFamily(gap: { slot: string }): FocusFamily | null {
  const m = SLOT.exec(gap.slot);
  return m ? (m[1] as FocusFamily) : null;
}

/** What can be generated for, from the coverage gaps of a set: a task missing only one of the two required kinds gets a request for just that kind;
 * a task missing both, or with a gap that is neither (client-facing scenarios), gets the ordinary batch (family null). */
export function gapTargets(gaps: { slot: string; task: string | null }[]): { task: string; family: FocusFamily | null }[] {
  const byTask = new Map<string, Set<FocusFamily | "other">>();
  for (const g of gaps) {
    if (!g.task) continue;
    const set = byTask.get(g.task) ?? new Set<FocusFamily | "other">();
    set.add(gapFamily(g) ?? "other");
    byTask.set(g.task, set);
  }
  return [...byTask].map(([task, f]) => ({ task, family: f.size === 1 && !f.has("other") ? ([...f][0] as FocusFamily) : null }));
}

/** A task that has fewer tests than the minimum the approved verdict parameters ask for. */
export interface ThinTask { task: string; have: number; missing: number }

/**
 * The tasks short of the minimum number of tests per task (verdict parameter min_tests_per_task, which the pilot report enforces and which no coverage gap shows). It counts what the report counts:
 * the tests of the task that call the model, so not the authority tests (Sijil blocks those before the model runs). A test already in the set and a proposal still waiting both count, so pressing
 * the button twice does not pile up duplicates. Pure.
 */
export function thinTasks(
  blueprints: { status: string; family: string; gen?: { input: { kind?: string; task?: string } } }[],
  proposals: { status: string; case: { family: string; input: { kind?: string; task?: string } } }[],
  min: number,
  tasks: string[],
): ThinTask[] {
  const have = new Map<string, number>();
  const add = (task: string | undefined, family: string, kind: string | undefined) => { if (task && kind === "sop" && family !== "authority") have.set(task, (have.get(task) ?? 0) + 1); };
  for (const b of blueprints) if (b.status === "active") add(b.gen?.input.task, b.family, b.gen?.input.kind);
  for (const p of proposals) if (p.status === "proposed") add(p.case.input.task, p.case.family, p.case.input.kind);
  return tasks.map((task) => ({ task, have: have.get(task) ?? 0, missing: Math.max(0, min - (have.get(task) ?? 0)) })).filter((t) => t.missing > 0);
}
