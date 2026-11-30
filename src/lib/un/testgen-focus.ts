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
