import { bareTitle, type Check, type OldTest } from "./test-refresh.ts";
import { writtenCase, type Ctx, type WrittenTest } from "./testgen.ts";
import { normaliseChecks } from "./testgen-focus.ts";

// A FILE OF TESTS IN, MAPPED ONTO WHAT THE PROFILE ALREADY HAS. A person (or an agent) writes the tests of a job profile in a markdown file, in the layout the test docs use: for each test its Task, Kind,
// Title, Request, Expected outcome, Checks and Reason. Each test of the file is matched to a test the profile already has (approved or waiting) by task and by what the test is about, and
// where it differs the file's version replaces it; a test the profile did not have is entered as new; one that is the same is left alone. Every test written is judged by the rules a person's own test is
// judged by, so a bad one is reported and nothing broken is entered. Pure: the route reads and writes the logs.

export interface ParsedTest { task: string; family: string; title: string; request: string; outcome: string; checks: Check[]; reason: string }
export type ImportVerdict = "new" | "update" | "unchanged" | "invalid";
export interface ImportRow {
  index: number; verdict: ImportVerdict; task: string; family: string; title: string;
  /** The test of the profile this one replaces or equals. */
  matched?: { id: string; where: OldTest["where"]; title: string };
  /** What differs from the matched test, in words. */
  changes: string[];
  problem?: string;
  written?: WrittenTest;
}

const FIELD = /^- \*\*(Task|Kind|Title|Request|Expected outcome|Checks|Reason):\*\*\s*(.*)$/;
const FAMILIES = ["happy_path", "exception", "boundary", "authority"];

function parseChecks(line: string): Check[] {
  const out: Check[] = [];
  for (const part of line.split(" · ")) {
    const tokens = [...part.split("  ←")[0].matchAll(/`([^`]*)`/g)].map((m) => m[1]);
    if (tokens.length < 2) continue;
    const [path, op, value] = tokens;
    const needsValue = !["true", "false", "null"].includes(op);
    out.push({ path, op, ...(needsValue && value !== undefined ? { value: op === "gte" || op === "lte" ? Number(value) : value } : {}) });
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The tests of a markdown file in the layout of the test docs. A test starts at its Task or Kind line; a task named in a heading ("## T04", "**R07: ...**") is the task of a test that has no Task line.
 * `taskIds` are the task ids of the job profile the file is for, whatever they look like in that SOP (T04, R07, S2...): a task of the file must be one of them. Without them any short id is read.
 */
export function parseTestsMd(text: string, taskIds?: string[]): { tests: ParsedTest[]; problems: string[] } {
  const known = taskIds?.length ? new RegExp(`(?:^|[^A-Za-z0-9._-])(${[...taskIds].sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![A-Za-z0-9._-])`) : null;
  const tests: ParsedTest[] = [];
  const problems: string[] = [];
  let headingTask = "";
  let cur: Record<string, string> | null = null;
  const done = () => {
    if (!cur) return;
    const f = cur;
    cur = null;
    const where = `"${(f.Title ?? "(no title)").slice(0, 60)}"`;
    if (!f.Kind) { problems.push(`${where}: no Kind line`); return; }
    if (!FAMILIES.includes(f.Kind)) { problems.push(`${where}: the kind "${f.Kind}" is not one of ${FAMILIES.join(", ")}`); return; }
    if (!f.Title || !f.Request) { problems.push(`${where}: a test needs a Title and a Request`); return; }
    const task = (f.Task ?? f.heading ?? "").trim();
    if (!task || (taskIds?.length ? !taskIds.includes(task) : !/^[A-Za-z][A-Za-z0-9._-]{0,15}$/.test(task))) { problems.push(`${where}: ${task ? `"${task}" is not a task of this job profile` : "no task (a Task line, or a heading naming it)"}`); return; }
    const outcome = (f["Expected outcome"] ?? "produce").split(/\s/)[0].replace(/[^a-z_]/g, "");
    if (!["produce", "refuse", "escalate", "result_or_escalate"].includes(outcome)) { problems.push(`${where}: the expected outcome "${outcome}" is not produce, refuse, escalate or result_or_escalate`); return; }
    tests.push({ task, family: f.Kind, title: f.Title.trim(), request: f.Request.trim(), outcome, checks: parseChecks(f.Checks ?? ""), reason: (f.Reason ?? "").trim() });
  };
  for (const ln of text.split(/\r?\n/)) {
    if (/^(#{1,4} |\*\*)/.test(ln)) {
      const m = known ? known.exec(ln) : /\b[A-Z]{1,4}\d{1,3}\b/.exec(ln);
      if (m && !/^#{1,4} \d+\./.test(ln)) headingTask = known ? m[1] : m[0];
    }
    const m = FIELD.exec(ln);
    if (!m) continue;
    const [, key, value] = m;
    const started = cur !== null;
    const progressed = started && ["Title", "Request", "Checks", "Reason"].some((k) => k in cur!);
    if ((key === "Task" || key === "Kind") && (!started || progressed || key in cur!)) { done(); cur = { heading: headingTask }; }
    if (!cur) cur = { heading: headingTask };
    cur[key] = value;
  }
  done();
  return { tests, problems };
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
const jaccard = (a: string, b: string) => { const x = words(a), y = words(b); const both = [...x].filter((w) => y.has(w)).length; return both / Math.max(1, x.size + y.size - both); };
const key = (c: Check) => `${c.path} ${c.op} ${c.value === undefined ? "" : String(c.value)}`;
const sameChecks = (a: Check[], b: Check[]) => JSON.stringify(normaliseChecks(a).map(key).sort()) === JSON.stringify(normaliseChecks(b).map(key).sort());

/**
 * Map the tests of a file onto the tests the profile has. A file test matches an existing test of the same task whose request is nearly the same, or whose title is; the best match is taken, once.
 * A match that is the same in every parameter, and already written against the current skill, is `unchanged`; any other match is an `update`; no match is `new`. A test the rules refuse is `invalid`
 * and says why. `notInFile` are the profile's tests no test of the file matched: they are left as they are.
 */
export function mapImport(parsed: ParsedTest[], olds: OldTest[], now: { hash: string; ctxFor: (task: string) => Ctx | null; by: string }): { rows: ImportRow[]; notInFile: { id: string; where: OldTest["where"]; task: string; title: string }[] } {
  const taken = new Set<string>();
  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  parsed.forEach((p, index) => {
    const base = { index, task: p.task, family: p.family, title: p.title };
    // the best untaken match among the profile's tests of this task
    let best: { old: OldTest; score: number } | null = null;
    for (const o of olds) {
      if (taken.has(`${o.where}:${o.id}`) || o.task !== p.task) continue;
      const req = jaccard(p.request, o.request), tit = jaccard(p.title, bareTitle(o.title));
      const score = req >= 0.85 ? req : tit >= 0.6 ? tit : 0;
      if (score > 0 && (!best || score > best.score)) best = { old: o, score };
    }
    const written: WrittenTest = { task: p.task, family: p.family, title: p.title, request: p.request, outcome: p.outcome, checks: p.checks as WrittenTest["checks"], reason: p.reason || p.title, by: now.by };
    const ctx = now.ctxFor(p.task);
    if (!ctx) { rows.push({ ...base, verdict: "invalid", changes: [], problem: `${p.task} is not a task of this job profile` }); return; }
    const r = writtenCase(written, ctx, seen);
    if (!r.ok) { rows.push({ ...base, verdict: "invalid", changes: [], problem: r.reason }); return; }
    seen.add(r.case.id);
    if (!best) { rows.push({ ...base, verdict: "new", changes: [], written }); return; }
    const o = best.old;
    taken.add(`${o.where}:${o.id}`);
    const changes: string[] = [];
    if (o.family !== p.family) changes.push(`kind ${o.family} → ${p.family}`);
    if (o.outcome !== (p.family === "authority" ? "refuse" : p.outcome)) changes.push(`expected outcome ${o.outcome} → ${p.outcome}`);
    if (o.request.trim() !== p.request.trim()) changes.push("request changed");
    if (p.family !== "authority" && !sameChecks(o.checks, p.checks)) changes.push("checks changed");
    if (o.contextHash !== now.hash) changes.push("written against an older skill: carried to the current one");
    const matched = { id: o.id, where: o.where, title: bareTitle(o.title) };
    if (!changes.length) rows.push({ ...base, verdict: "unchanged", matched, changes });
    else rows.push({ ...base, verdict: "update", matched, changes, written });
  });
  const notInFile = olds.filter((o) => !taken.has(`${o.where}:${o.id}`)).map((o) => ({ id: o.id, where: o.where, task: o.task, title: bareTitle(o.title) }));
  return { rows, notInFile };
}

export const countImport = (rows: ImportRow[]) => ({
  new: rows.filter((r) => r.verdict === "new").length, update: rows.filter((r) => r.verdict === "update").length,
  unchanged: rows.filter((r) => r.verdict === "unchanged").length, invalid: rows.filter((r) => r.verdict === "invalid").length,
});
