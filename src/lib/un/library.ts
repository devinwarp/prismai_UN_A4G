import { createHash } from "node:crypto";
import { canon } from "./tuning.ts";
import type { EntityGoal } from "./goals.ts";
import type { GenCase } from "./testgen.ts";
import { targetsHash, type Target } from "./targets.ts";

// The shared library: snapshots of a use case's APPROVED process targets and of the generated test cases accepted into its approved test
// set, kept with where they came from (country, entity, use case, job profile, skill fingerprint) so a person in another country can see
// whether they apply. The source stays locked and unchanged. Publishing needs the country's sharing switch (set by the super user) and
// adopting copies an entry into a use case as a PROPOSAL only: the adopting country edits it and approves it for itself. Pure: no I/O.

export const LIBRARY_KINDS = ["targets", "tests"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export interface LibrarySource {
  country: string; entity: string; use_case_id: string; use_case_ext: string; use_case_title: string;
  /** tests only: the job profile and the fingerprint of the skill and SOP the cases were written against */
  profile?: string; context_hash?: string;
}
export interface TargetsPayload { goals: EntityGoal[]; targets: Target[]; hash: string }
export interface TestsPayload { cases: GenCase[]; hash: string }
export interface LibraryEntry {
  id: string; kind: LibraryKind; title: string; source: LibrarySource; payload: TargetsPayload | TestsPayload;
  published_by: string; published_at: string; withdrawn_at: string | null; withdrawn_by: string | null; withdraw_reason: string | null;
}

// ---- sharing: the super user's switch per country ---------------------------------------------

export interface SharingRow { country: string; allowed: boolean; set_by: string; at: string }
/** The latest row of each country wins; a country with no row has not allowed sharing. */
export function sharingOf(rows: SharingRow[]): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const r of [...rows].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) out[r.country] = r.allowed;
  return out;
}

// ---- publishing -------------------------------------------------------------------------------

const testsHash = (cases: GenCase[]) => createHash("sha256").update(canon([...cases].map((c) => c.id).sort())).digest("hex");

export function buildTargetsEntry(a: { source: LibrarySource; goals: EntityGoal[]; approved: { targets: Target[] } | null; title?: string }): { ok: true; title: string; payload: TargetsPayload } | { ok: false; error: string } {
  if (!a.approved?.targets.length) return { ok: false, error: "Only approved process targets can be published. Approve this use case's targets first." };
  const used = new Set(a.approved.targets.map((t) => t.goal_id).filter(Boolean));
  return {
    ok: true,
    title: (a.title ?? "").trim().slice(0, 120) || `${a.source.use_case_ext} targets, ${a.source.entity} (${a.source.country})`,
    payload: { goals: a.goals.filter((g) => used.has(g.id)), targets: a.approved.targets, hash: targetsHash(a.approved.targets) },
  };
}

export function buildTestsEntry(a: { source: LibrarySource; cases: GenCase[]; title?: string }): { ok: true; title: string; payload: TestsPayload } | { ok: false; error: string } {
  if (!a.cases.length) return { ok: false, error: "There are no generated test cases in the approved test set to publish." };
  if (!a.source.profile) return { ok: false, error: "A test entry needs its job profile." };
  return {
    ok: true,
    title: (a.title ?? "").trim().slice(0, 120) || `${a.source.use_case_ext} tests, ${a.source.profile}, ${a.source.entity} (${a.source.country})`,
    payload: { cases: a.cases, hash: testsHash(a.cases) },
  };
}

// ---- applicability ----------------------------------------------------------------------------

export interface LocalTargetsContext { ext_id: string; entity: string; goals: EntityGoal[] }
export interface LocalTestsContext { ext_id: string; profile: string; context_hash: string | null; tasks: string[] }
export type Fit = "same" | "partial" | "different";
export interface Applicability { fit: Fit; notes: string[] }

/** How well a targets entry fits a use case: same use case code, and whether the goals its outcome targets point at exist in the local entity. */
export function targetsFit(e: LibraryEntry, local: LocalTargetsContext): Applicability & { unmapped: string[] } {
  const p = e.payload as TargetsPayload;
  const localIds = new Set(local.goals.map((g) => g.id));
  const needed = [...new Set(p.targets.map((t) => t.goal_id).filter((g): g is string => !!g))];
  const unmapped = needed.filter((g) => !localIds.has(g));
  const notes = [e.source.use_case_ext === local.ext_id ? "same use case code" : `different use case (${e.source.use_case_ext})`, e.source.entity === local.entity ? "same entity" : `from ${e.source.entity}`];
  if (!needed.length) notes.push("control targets only: no goals to match");
  else notes.push(unmapped.length ? `${unmapped.length} of ${needed.length} goals have no match here` : "every goal matches an entity goal here");
  const fit: Fit = e.source.use_case_ext === local.ext_id && !unmapped.length ? "same" : unmapped.length === needed.length && needed.length ? "different" : "partial";
  return { fit, notes, unmapped };
}

/** How well a tests entry fits a job profile: same use case and profile, the same procedure fingerprint, and how many cases are for a task this profile has. */
export function testsFit(e: LibraryEntry, local: LocalTestsContext): Applicability & { usable: number; total: number } {
  const p = e.payload as TestsPayload;
  const usable = p.cases.filter((c) => c.input.kind === "sop" && local.tasks.includes(c.input.task)).length;
  const sameProcedure = !!local.context_hash && e.source.context_hash === local.context_hash;
  const notes = [e.source.use_case_ext === local.ext_id ? "same use case code" : `different use case (${e.source.use_case_ext})`, e.source.profile === local.profile ? "same job profile" : `job profile ${e.source.profile ?? "?"}`,
    sameProcedure ? "same procedure fingerprint" : "different procedure: each case needs a check against your SOP", `${usable} of ${p.cases.length} cases are for a task this profile has`];
  const fit: Fit = !usable ? "different" : sameProcedure && e.source.profile === local.profile ? "same" : "partial";
  return { fit, notes, usable, total: p.cases.length };
}

/** The tasks of a job profile, from its required test slots (`sop:T17:happy_path`). */
export const tasksOf = (required: { slot?: string }[]): string[] => [...new Set(required.flatMap((b) => { const m = /^sop:([^:]+):/.exec(b.slot ?? ""); return m ? [m[1]] : []; }))];

// ---- adopting ---------------------------------------------------------------------------------

/** The targets of an entry for another use case. `goalMap` says which local goal each source goal becomes (an empty string skips the targets
 * linked to it). A goal with the same id here needs no mapping. Anything unmapped is an error, never silently dropped. */
export function adoptTargets(e: LibraryEntry, localGoals: EntityGoal[], goalMap: Record<string, string> = {}): { ok: true; targets: Target[]; skipped: string[] } | { ok: false; error: string } {
  const p = e.payload as TargetsPayload;
  const localIds = new Set(localGoals.map((g) => g.id));
  const out: Target[] = [];
  const skipped: string[] = [];
  const missing = new Set<string>();
  for (const t of p.targets) {
    if (t.kind === "control" || !t.goal_id) { out.push({ ...t }); continue; }
    const to = Object.hasOwn(goalMap, t.goal_id) ? goalMap[t.goal_id] : localIds.has(t.goal_id) ? t.goal_id : null;
    if (to === null) { missing.add(t.goal_id); continue; }
    if (to === "") { skipped.push(t.id); continue; }
    if (!localIds.has(to)) return { ok: false, error: `${to} is not a goal of this entity` };
    out.push({ ...t, goal_id: to });
  }
  if (missing.size) return { ok: false, error: `Choose what to do with ${[...missing].join(", ")}: this entity has no such goal. Map each to one of its goals, or skip the targets linked to it.` };
  if (!out.length) return { ok: false, error: "Nothing is left to adopt after skipping" };
  return { ok: true, targets: out, skipped };
}

/** Test cases of an entry as proposals for a job profile of this use case: a new id (so it never clashes with the source's), bound to this
 * profile's own procedure fingerprint, and only for tasks this profile has. Each keeps a note of where it came from. Cases whose id is
 * already proposed here are left out. */
export function adoptTests(e: LibraryEntry, local: { context_hash: string; tasks: string[]; existing: Set<string> }): { cases: GenCase[]; skipped: { id: string; reason: string }[] } {
  const p = e.payload as TestsPayload;
  const cases: GenCase[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const c of p.cases) {
    if (c.input.kind !== "sop") { skipped.push({ id: c.id, reason: "not written for an SOP job profile" }); continue; }
    if (!local.tasks.includes(c.input.task)) { skipped.push({ id: c.id, reason: `this profile has no task ${c.input.task}` }); continue; }
    const id = `lib-${e.id.slice(0, 8)}-${c.id}`.slice(0, 120);
    if (local.existing.has(id)) { skipped.push({ id: c.id, reason: "already adopted" }); continue; }
    cases.push({ ...c, id, input: { ...c.input, context_hash: local.context_hash }, rationale: `Adopted from the library (${e.source.country}, ${e.source.entity}, ${e.source.use_case_ext}): ${c.rationale}`.slice(0, 1200), adopted_from: { entry: e.id, case: c.id, country: e.source.country, entity: e.source.entity } });
  }
  return { cases, skipped };
}

/** Is someone allowed to take a withdrawn or live entry: only live entries can be adopted. */
export const isLive = (e: LibraryEntry): boolean => !e.withdrawn_at;
