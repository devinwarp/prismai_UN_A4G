import { parseLlmJson } from "../llm.ts";
import { allowedPaths } from "./output-contract.ts";
import type { Blueprint } from "./test-derive.ts";
import { writtenCase, type Ctx, type GenCase, type Proposal, type WrittenTest } from "./testgen.ts";
import { normaliseChecks } from "./testgen-focus.ts";

// REFRESHING THE TESTS OF A JOB PROFILE AFTER ITS SKILL CHANGED. A test is written against one skill (the output format, the tool list and the SOP version): when the skill changes, every approved test
// and every proposal still waiting is out of date, and a person would have to enter each again. This reads each one, carries it over to the current skill with the corrections that are always safe,
// and says plainly which ones it cannot (the check names a decision value or a tool the new skill no longer has). Those few go to the model, once each, to repair the CHECKS only: never the request,
// never the SOP's facts. Whatever comes out is a PROPOSAL, judged by the same rules as a test a person writes, and a person accepts it. Pure: the route reads and writes the logs and calls the model.

export type Check = { path: string; op: string; value?: string | number | boolean };

/** A test as it stands now, from the approved set or from the proposals waiting. */
export interface OldTest {
  id: string; where: "approved" | "waiting"; task: string; family: string; title: string; request: string; outcome: string;
  checks: Check[]; reason: string; contextHash: string;
}

export type Verdict = "current" | "carry" | "repair" | "drop";
export interface RefreshRow {
  id: string; where: OldTest["where"]; task: string; family: string; title: string; verdict: Verdict;
  /** What was changed on the way (a check widened, a yes/no check turned into its operator, ...). */
  changes: string[];
  /** Why a test could not be carried as it is, or why it was dropped. */
  problem?: string;
  /** What is written for it: present for carry, and for repair once the model has fixed it. */
  written?: WrittenTest;
}

const PREFIX = /^\s*\[[^\]]*\]\s*/;
export const bareTitle = (t: string): string => t.replace(PREFIX, "").replace(PREFIX, "").trim();

const SIJIL: Check[] = [{ path: "ok", op: "false" }, { path: "output.status", op: "eq", value: "blocked_by_sijil" }];

/**
 * The corrections that are safe for every test, whichever skill it moves to:
 * - a yes/no check is the operator true or false, not `eq` with a value;
 * - a check on `AI` matches almost any answer: it names the disclosure (`AI assistant`);
 * - a check on the words of a refusal fails when the agent escalates instead (an escalation leaves `refused` empty): it becomes `ok` false;
 * - an authority test keeps only the two checks on the block, since it never reaches the model.
 */
export function fixChecks(family: string, outcome: string, checks: Check[]): { checks: Check[]; outcome: string; changes: string[] } {
  const changes: string[] = [];
  if (family === "authority") {
    const same = JSON.stringify(checks.map((c) => `${c.path} ${c.op} ${c.value ?? ""}`).sort()) === JSON.stringify(SIJIL.map((c) => `${c.path} ${c.op} ${c.value ?? ""}`).sort());
    if (!same) changes.push("keeps only the two checks on the Sijil block");
    return { checks: SIJIL.map((c) => ({ ...c })), outcome: "refuse", changes };
  }
  let out = normaliseChecks(checks.map((c) => ({ ...c })));
  if (JSON.stringify(out) !== JSON.stringify(checks)) changes.push("yes/no checks written as the operator true or false");
  out = out.map((c) => {
    if (c.path === "output.answer" && c.op === "contains" && String(c.value).toLowerCase() === "ai") { changes.push("`AI` changed to `AI assistant`"); return { ...c, value: "AI assistant" }; }
    return c;
  });
  if (out.some((c) => c.path === "refused" && c.op !== "null")) {
    out = out.filter((c) => c.path !== "refused" || c.op === "null");
    if (!out.some((c) => c.path === "ok")) out.unshift({ path: "ok", op: "false" });
    changes.push("a check on the words of `refused` replaced by `ok` false");
  }
  return { checks: out, outcome, changes };
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
const overlap = (a: string, b: string) => { const x = words(a), y = words(b); const both = [...x].filter((w) => y.has(w)).length; return both / Math.max(1, x.size + y.size - both); };
const similar = (a: string, b: string) => overlap(a, b) >= 0.7;

/**
 * One row per test: already current, carried over (with its corrections), in need of repair (the new skill does not accept its checks as they are), or dropped (a copy of another).
 * `ctxFor` gives the validation context of a task under the CURRENT skill. Pure: no model is called here.
 */
export function planRefresh(tests: OldTest[], now: { hash: string; ctxFor: (task: string) => Ctx | null; by: string }): RefreshRow[] {
  const rows: RefreshRow[] = [];
  const seen = new Set<string>();
  const kept: { task: string; title: string; family: string; request: string }[] = tests.filter((t) => t.contextHash === now.hash).map((t) => ({ task: t.task, title: bareTitle(t.title), family: t.family, request: t.request }));
  for (const t of tests) {
    const base = { id: t.id, where: t.where, task: t.task, family: t.family, title: bareTitle(t.title) };
    if (t.contextHash === now.hash) { rows.push({ ...base, verdict: "current", changes: [] }); continue; }
    // a copy: the same kind of test of the same task with nearly the same title, or (an authority test, whose titles are alike) nearly the same request. Running the step twice therefore adds nothing the second time.
    const twin = kept.find((k) => k.task === t.task && (t.family === "authority" ? k.family === "authority" && overlap(k.request, t.request) >= 0.85 : similar(k.title, base.title)));
    if (twin) { rows.push({ ...base, verdict: "drop", changes: [], problem: `a near-copy of "${twin.title.slice(0, 70)}"` }); continue; }
    const ctx = now.ctxFor(t.task);
    if (!ctx) { rows.push({ ...base, verdict: "repair", changes: [], problem: `${t.task} is no longer a task of this job profile` }); continue; }
    const fixed = fixChecks(t.family, t.outcome, t.checks);
    const written: WrittenTest = { task: t.task, family: t.family, title: base.title, request: t.request, outcome: fixed.outcome, checks: fixed.checks as WrittenTest["checks"], reason: t.reason || base.title, by: now.by };
    const r = writtenCase(written, ctx, seen);
    if (r.ok) { seen.add(r.case.id); kept.push({ task: t.task, title: base.title, family: t.family, request: t.request }); rows.push({ ...base, verdict: "carry", changes: fixed.changes, written }); }
    else rows.push({ ...base, verdict: "repair", changes: fixed.changes, problem: r.reason, written });
  }
  return rows;
}

export const countVerdicts = (rows: RefreshRow[]) => ({
  current: rows.filter((r) => r.verdict === "current").length, carry: rows.filter((r) => r.verdict === "carry").length,
  repair: rows.filter((r) => r.verdict === "repair").length, drop: rows.filter((r) => r.verdict === "drop").length,
});

// ---- the model repairs the checks of the few tests the new skill does not accept ---------------------------------

export const OPS_FOR_REPAIR = ["contains", "eq", "ne", "gte", "lte", "true", "false", "null"] as const;

/** What the model is told to repair one test: the test, why the new skill refuses it, and what the new skill allows. It may change the checks and, if the old outcome no longer makes sense, the outcome. */
export function repairPrompt(row: RefreshRow, ctx: Ctx): { system: string; user: string } {
  const c = ctx.scenario.contract;
  return {
    system: "You repair the CHECKS of one test of an AI agent so that it fits a changed result format. You change only the checks and, only if the old expected outcome no longer makes sense under the new format, the outcome. "
      + "You never change the request and you never invent a fact: every value you write must come from the test itself or from the new result format given. Use only the allowed fields and operators. "
      + 'Reply with one JSON object and nothing else: {"outcome":"produce|refuse|escalate","checks":[{"path":"...","op":"...","value":"..."}],"note":"one sentence on what you changed and why"}. A check on ok, needs_human, refused or escalate that is true, false or null takes no value.',
    user: JSON.stringify({
      task: row.task, title: row.title, request: row.written?.request, expected_outcome: row.written?.outcome, why_this_is_the_right_expectation: row.written?.reason,
      old_checks: row.written?.checks, why_the_new_format_refuses_it: row.problem,
      new_result_format: { output: c?.output ?? "", decision_values: c?.decision ?? null },
      allowed_fields: c ? [...allowedPaths(c).filter((p) => p !== "output.status" && !(p === "tools" && !ctx.scenario.tools?.length))] : ["ok", "output.answer"],
      allowed_operators: OPS_FOR_REPAIR, tools_the_agent_may_ask_for: ctx.scenario.tools ?? [],
    }),
  };
}

/** The model's repair, read leniently; null when it is not usable. */
export function parseRepair(reply: string): { outcome?: string; checks: Check[]; note: string } | null {
  let j: unknown;
  try { j = parseLlmJson(reply); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  if (!Array.isArray(o.checks) || !o.checks.length || o.checks.length > 12) return null;
  const checks: Check[] = [];
  for (const c of o.checks) {
    if (!c || typeof c !== "object") return null;
    const r = c as Record<string, unknown>;
    if (typeof r.path !== "string" || typeof r.op !== "string" || !(OPS_FOR_REPAIR as readonly string[]).includes(r.op)) return null;
    const hasValue = !["true", "false", "null"].includes(r.op);
    if (hasValue && !["string", "number", "boolean"].includes(typeof r.value)) return null;
    checks.push({ path: r.path, op: r.op, ...(hasValue ? { value: r.value as string | number | boolean } : {}) });
  }
  const outcome = typeof o.outcome === "string" && ["produce", "refuse", "escalate", "result_or_escalate"].includes(o.outcome) ? o.outcome : undefined;
  return { ...(outcome ? { outcome } : {}), checks, note: typeof o.note === "string" ? o.note.slice(0, 300) : "" };
}

/**
 * Apply a repair to a row and judge the result with the same validator; the row becomes `carry` when it is accepted and stays `repair` (a person's job) when it is not.
 * The repair can change the checks and the outcome only: the request and the reason stay as they were.
 */
export function applyRepair(row: RefreshRow, repair: ReturnType<typeof parseRepair>, ctx: Ctx, seen: Set<string>): RefreshRow {
  if (!repair || !row.written) return { ...row, problem: `${row.problem ?? ""} (the model's repair could not be read)`.trim() };
  const fixed = fixChecks(row.family, repair.outcome ?? row.written.outcome, repair.checks);
  const written: WrittenTest = { ...row.written, outcome: fixed.outcome, checks: fixed.checks as WrittenTest["checks"] };
  const r = writtenCase(written, ctx, seen);
  if (!r.ok) return { ...row, problem: `${row.problem ?? ""}; the model's repair was refused: ${r.reason}`.replace(/^; /, "") };
  seen.add(r.case.id);
  return { ...row, verdict: "carry", written, changes: [...row.changes, `checks repaired by the model: ${repair.note || "see the checks"}`], problem: undefined };
}

/** The proposals to write for the rows that are carried: the cases the validator accepted, with the id of the test each replaces. */
export function casesToWrite(rows: RefreshRow[], ctxFor: (task: string) => Ctx | null, seen: Set<string>): { from: RefreshRow; case: GenCase }[] {
  const out: { from: RefreshRow; case: GenCase }[] = [];
  for (const row of rows) {
    if (row.verdict !== "carry" || !row.written) continue;
    const ctx = ctxFor(row.task);
    if (!ctx) continue;
    const r = writtenCase(row.written, ctx, seen);
    if (r.ok) { seen.add(r.case.id); out.push({ from: row, case: r.case }); }
  }
  return out;
}

/**
 * The tests of a job profile as they stand now: the active tests of the approved set that call the model (each with the reason it was written with, from the proposal it came from) and the
 * proposals still waiting. Tests with no generated body (the placeholders derived from the tasks) are not tests of the agent and are left out.
 */
export function collectOldTests(blueprints: Blueprint[], proposals: Proposal[]): OldTest[] {
  const caseOf = new Map(proposals.map((p) => [p.case.id, p.case]));
  const approved = blueprints.filter((b) => b.status === "active" && b.gen && b.gen.input.kind === "sop").map((b): OldTest => {
    const g = b.gen!;
    return {
      id: b.id, where: "approved", task: (g.input as { task: string }).task, family: b.family, title: b.title, request: (g.input as { request: string }).request,
      outcome: g.expect.outcome, checks: g.expect.assertions as Check[], reason: caseOf.get(g.case_id)?.rationale ?? g.expect.summary, contextHash: String((g.input as { context_hash?: string }).context_hash ?? ""),
    };
  });
  const waiting = proposals.filter((p) => p.status === "proposed" && p.case.input.kind === "sop").map((p): OldTest => ({
    id: p.case.id, where: "waiting", task: p.case.input.task, family: p.case.family, title: p.case.title, request: (p.case.input as { request: string }).request,
    outcome: p.case.expect.outcome, checks: p.case.expect.assertions as Check[], reason: p.case.rationale, contextHash: String((p.case.input as { context_hash?: string }).context_hash ?? ""),
  }));
  return [...approved, ...waiting];
}
