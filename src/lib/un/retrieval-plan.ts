import { createHash } from "node:crypto";
import { parseLlmJson } from "../llm.ts";
import type { Hit } from "./kb.ts";
import { loadSop, searchSopForAgent, type SopChunk } from "./sop-kb.ts";

// RETRIEVAL FOR A MODEL. Whatever passages of an SOP a model is shown, they come through here, so the same rules hold for the pilot's agent, the agent's own searches and the tests' lines.
// The problem it answers: a case's request is mostly narrative (names, dates, reference numbers), so searching with it ranks the passage that states the RULE the case depends on (a grade table,
// a limit, a period) below passages that merely share its words, and the agent was shown the task's steps but not the table they point to. Three parts, none of which weakens the rule that an
// automated agent never falls back to keyword search:
//   1. Reference-following (no model call): a passage that names another ("section 6", "S5", "T11") brings that passage along.
//   2. A query plan (one cheap model call per case, cached): a few focused queries in the SOP's own words, searched as well as the case itself and merged by rank.
//   3. The task's own passage, the controls and escalation passages and the opening of the SOP, as before.
// If the plan cannot be made, the case's own query and the references still run, and the failure is recorded with the passages, not hidden.

export interface ChunkLike { chunk_id: string; text: string; topics?: string[]; title?: string }
export interface TaskRef { id: string; title: string }
export interface Passage { chunk_id: string; text: string }

const tail = (id: string) => id.split("#").pop() ?? id;

/** Chunks named by the given texts: "section 6" is the chunk S6, and "S5", "T11", "R7", "D2", "STEP-6" are named by their own id. Never the chunk a text came from; at most `max`. */
export function referencedChunks(chunks: ChunkLike[], texts: string[], exclude: ReadonlySet<string> = new Set(), max = 6): ChunkLike[] {
  const byTail = new Map(chunks.map((c) => [tail(c.chunk_id).toLowerCase(), c]));
  const out: ChunkLike[] = [];
  const add = (key: string) => { const c = byTail.get(key.toLowerCase()); if (c && !exclude.has(c.chunk_id) && !out.includes(c)) out.push(c); };
  for (const t of texts) {
    for (const m of t.matchAll(/\bsection\s+(\d+(?:\.\d+)?)/gi)) add(`s${m[1]}`);
    for (const m of t.matchAll(/\b(S\d+(?:\.\d+)?|T\d{1,3}|R\d{1,3}|D\d{1,3}|STEP-\d+)\b/g)) add(m[1]);
  }
  return out.slice(0, max);
}

/** Reciprocal rank fusion of several ranked lists of chunks: a chunk that ranks well for any query ranks well overall. */
export function fuse(lists: ChunkLike[][], k = 8): ChunkLike[] {
  const score = new Map<string, { c: ChunkLike; s: number }>();
  for (const list of lists) list.forEach((c, i) => { const e = score.get(c.chunk_id) ?? { c, s: 0 }; e.s += 1 / (60 + i); score.set(c.chunk_id, e); });
  return [...score.values()].sort((a, b) => b.s - a.s).slice(0, k).map((e) => e.c);
}

const PLANNER_SYSTEM = [
  "You help an AI agent find the right passages of an SOP before it acts on a case. You write search queries; you do not answer the case.",
  "You are given the task, the task's own passage, the SOP's section titles, and a case request. The request is mostly narrative: names, dates, reference numbers. Ignore those.",
  "Write 2 to 4 short queries (each under 120 characters) in the SOP's own words, for what the agent must look up to do the task correctly. Cover, as far as they apply:",
  "- the rule, table, limit, period or fee the case depends on (for example the grade table, the minimum experience, the open period, the number of working days),",
  "- the step or condition the task says it starts from or needs (for example the document, approval or record that must exist),",
  "- who decides when the case is an exception, a change to a fixed rule, or something outside the task (the escalation or authority passage).",
  "Use the words of the section titles and the task's passage. Do not invent figures. Do not repeat the request.",
  'Reply with ONE JSON object and nothing else: {"queries": ["...", "..."]}',
].join("\n");

export function plannerPrompt(i: { task: TaskRef; taskText: string; sections: string[]; request: string }): { system: string; user: string } {
  return { system: PLANNER_SYSTEM, user: JSON.stringify({ task: `${i.task.id} ${i.task.title}`, task_passage: i.taskText.slice(0, 1500), section_titles: i.sections.slice(0, 60), case_request: i.request.slice(0, 1500) }) };
}

/** The queries of a plan reply: two to four short, distinct strings. Anything else is no plan. */
export function parsePlan(reply: string): string[] {
  let o: unknown;
  try { o = parseLlmJson(reply); } catch { return []; }
  const list = o && typeof o === "object" && Array.isArray((o as { queries?: unknown }).queries) ? ((o as { queries: unknown[] }).queries) : [];
  const out: string[] = [];
  for (const q of list) {
    const t = typeof q === "string" ? q.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    if (t.length >= 3 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.length >= 1 ? out.slice(0, 4) : [];
}

export type Planner = (prompt: { system: string; user: string }) => Promise<string>;
export interface PlanReport { used: boolean; queries: string[]; error?: string; cached?: boolean }

/** The plans already made in this process, by SOP, task and request: a case run again (another round, another repetition) is shown the same passages. */
const plans = new Map<string, string[]>();
export const clearPlans = () => plans.clear();

export interface TaskRetrieval {
  chunks: ChunkLike[];
  task: TaskRef;
  request: string;
  /** Search the SOP, best first. Throws when the search cannot run (an automated agent is not answered from keyword search). */
  search: (query: string, k: number) => Promise<ChunkLike[]>;
  /** The model that writes the query plan. Absent means no plan: the case's own query and the references only. */
  plan?: Planner;
  cap?: number;
  /** Identifies the SOP version the cached plan belongs to. */
  scope?: string;
}

/** The passages a model is shown for one case of a task, and what the query plan did. */
export async function retrieveTaskPassages(i: TaskRetrieval): Promise<{ passages: Passage[]; plan: PlanReport }> {
  const taskChunk = i.chunks.find((c) => tail(c.chunk_id) === i.task.id);
  const own = `${i.task.title} ${i.request.slice(0, 4000)}`;
  let report: PlanReport = { used: false, queries: [] };
  if (i.plan) {
    const key = createHash("sha256").update([i.scope ?? "", i.task.id, i.request].join("\u0000")).digest("hex");
    const cached = plans.get(key);
    if (cached) report = { used: true, queries: cached, cached: true };
    else {
      try {
        const sections = i.chunks.map((c) => `${tail(c.chunk_id)} ${(c.title ?? c.text.split("\n")[0]).slice(0, 80)}`);
        const queries = parsePlan(await i.plan(plannerPrompt({ task: i.task, taskText: taskChunk?.text ?? "", sections, request: i.request })));
        if (queries.length) { plans.set(key, queries); report = { used: true, queries }; } else report = { used: false, queries: [], error: "the plan reply held no usable query" };
      } catch (e) { report = { used: false, queries: [], error: e instanceof Error ? e.message.slice(0, 160) : "the planner call failed" }; }
    }
  }
  const lists: ChunkLike[][] = [];
  for (const q of [own, ...report.queries]) lists.push(await i.search(q, 6));
  const hits = fuse(lists, 8);
  const policy = i.chunks.filter((c) => c.topics?.includes("controls") || c.topics?.includes("escalation")).slice(0, 4);
  const exclude = new Set<string>(taskChunk ? [taskChunk.chunk_id] : []);
  const refs = [...referencedChunks(i.chunks, [taskChunk?.text ?? ""], exclude), ...referencedChunks(i.chunks, hits.slice(0, 3).map((c) => c.text), exclude, 3)];
  const ordered = [...(taskChunk ? [taskChunk] : []), ...refs, ...hits, ...policy, ...i.chunks.slice(0, 3)];
  const passages = [...new Map(ordered.map((c) => [c.chunk_id, c])).values()].slice(0, i.cap ?? 16).map((c) => ({ chunk_id: c.chunk_id, text: c.text.slice(0, 2400) }));
  return { passages, plan: report };
}

/**
 * The agent's own search (its search_sop tool): the vector search it asked for, and the passages the best hits refer to. The same rule as above, with no model call (the agent wrote the query).
 * Refuses, like searchSopForAgent, when the SOP is not vectorised or the query cannot be embedded.
 */
export async function retrieveForAgent(sopId: string, query: string, opts: { k?: number; kind?: string } = {}): Promise<Hit[]> {
  const r = await searchSopForAgent(sopId, query, opts);
  return withReferences(r.hits, loadSop(sopId).chunks);
}

/** Hits followed by the chunks the top hits refer to (score 0), so a table a passage points at is not missed. */
export function withReferences(hits: Hit[], all: SopChunk[]): Hit[] {
  const have = new Set(hits.map((h) => h.chunk.chunk_id));
  const extra = referencedChunks(all, hits.slice(0, 3).map((h) => h.chunk.text), have, 3).map((c) => ({ chunk: c as unknown as Hit["chunk"], score: 0 }));
  return [...hits, ...extra];
}
