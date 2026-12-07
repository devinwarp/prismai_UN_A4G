import { can, type Assignment, type Context } from "./authz.ts";
import { appendEntry, type ChainEntry } from "./tuning.ts";
import type { Target } from "./targets.ts";

// Use of a deployed agent: what an officer asked it and whether the reply helped. Pure: no I/O (use-events-store.ts reads and writes).
// One hash-chained log per use case (supabase/un-use-events.sql, not applied). Case text is never kept: only a short reference and the hash of the reply.
// Everything is figured over the last 7 days, the window the store loads.

export type UseKind = "reply" | "accept" | "reject";
export type UseEntry = ChainEntry<UseKind>;

export const WEEK_MS = 7 * 24 * 3600 * 1000;
/** Below this many real officers or replies in the window a rate says nothing, so none is shown. */
export const MIN_OFFICERS = 5;
export const MIN_REPLIES = 20;
export const MAX_REQUEST_CHARS = 2000;
export const MAX_REASON_CHARS = 300;

export interface UseData {
  user_id: string;
  synthetic?: boolean;
  /** A short reference to the case, never its text. */
  case_ref?: string;
  /** The deployed snapshot the reply came from. */
  snapshot?: string;
  /** For a reply: the hash of what the agent answered. */
  reply_hash?: string;
  /** For feedback: the seq of the reply it is about. */
  reply_seq?: number;
  reason?: string;
}

/** The next entry of the chain. user_id and synthetic are inside the payload so the hash covers them. */
export function appendUse(prev: UseEntry | null, kind: UseKind, actor: string, at: string, data: UseData): UseEntry {
  const payload: Record<string, unknown> = { user_id: data.user_id, synthetic: data.synthetic === true };
  for (const k of ["case_ref", "snapshot", "reply_hash", "reply_seq", "reason"] as const) if (data[k] !== undefined) payload[k] = data[k];
  return appendEntry<UseKind>(prev, kind, actor, payload, at);
}

const user = (e: UseEntry) => String(e.payload.user_id ?? "");
const synthetic = (e: UseEntry) => e.payload.synthetic === true;

/** Is a slice of the chain intact? Links and hashes are checked inside the slice; the first entry's own predecessor is taken as given (the store loads a window, not the whole chain). */
export function verifyUse(entries: UseEntry[]): { ok: true } | { ok: false; broken_seq: number; reason: string } {
  for (const [i, e] of entries.entries()) {
    const prev = entries[i - 1];
    if (prev && (e.seq !== prev.seq + 1 || e.prev_hash !== prev.hash)) return { ok: false, broken_seq: e.seq, reason: prev && e.seq !== prev.seq + 1 ? "sequence gap" : "previous hash does not match" };
    // the hash is recomputed by appending the same entry after a stand-in for its predecessor
    const again = appendEntry<UseKind>({ seq: e.seq - 1, hash: e.prev_hash } as UseEntry, e.kind, e.actor, e.payload, e.at);
    if (again.hash !== e.hash) return { ok: false, broken_seq: e.seq, reason: "entry was changed after it was written" };
  }
  return { ok: true };
}

const within = (e: UseEntry, now: number) => { const t = Date.parse(e.at); return t > now - WEEK_MS && t <= now; };
const counted = (entries: UseEntry[], now: number, withSynthetic: boolean) => entries.filter((e) => within(e, now) && (withSynthetic || !synthetic(e)));

/** The distinct officers with any event in the 7 days up to `now`. Synthetic officers count only when asked for. */
export function activeOfficers(entries: UseEntry[], now: number, withSynthetic = false): string[] {
  return [...new Set(counted(entries, now, withSynthetic).map(user))].filter(Boolean).sort();
}

export interface UseFigures {
  replies: number;
  accepted: number;
  rejected: number;
  /** Replies that have an answer from the officer (accepted + rejected). */
  decided: number;
  /** accepted / decided, or null when nobody has answered yet. */
  acceptRate: number | null;
  officers: number;
  /** Too few officers or replies for a rate to mean anything. */
  insufficient: boolean;
}

/** The figures of the last 7 days. */
export function replayUse(entries: UseEntry[], now: number, withSynthetic = false): UseFigures {
  const w = counted(entries, now, withSynthetic);
  const n = (k: UseKind) => w.filter((e) => e.kind === k).length;
  const [replies, accepted, rejected] = [n("reply"), n("accept"), n("reject")];
  const decided = accepted + rejected;
  const officers = activeOfficers(entries, now, withSynthetic).length;
  return { replies, accepted, rejected, decided, acceptRate: decided ? accepted / decided : null, officers, insufficient: officers < MIN_OFFICERS || replies < MIN_REPLIES };
}

/** The operators the use case has: people holding a live operator role that reaches it. `rows` are already turned into assignments by the caller. */
export function operatorsOf(rows: { user_id: string; assignment: Assignment }[], ctx: Context): string[] {
  const ok = rows.filter((r) => r.assignment.role === "operator" && can({ legacyRole: null, assignments: [r.assignment] }, "agent.use", ctx).ok);
  return [...new Set(ok.map((r) => r.user_id))].sort();
}

/** Why an officer's answer to a reply cannot be taken, or null. Only the officer who got the reply, once per reply, and a reason when rejecting. */
export function feedbackProblem(entries: UseEntry[], f: { reply_seq: number; kind: string; user_id: string; reason?: string }): string | null {
  if (f.kind !== "accept" && f.kind !== "reject") return "Choose Accept or Reject.";
  const reply = entries.find((e) => e.kind === "reply" && e.seq === f.reply_seq);
  if (!reply) return "That reply was not found (replies can be rated for 7 days).";
  if (user(reply) !== f.user_id) return "Only the officer who received a reply can rate it.";
  if (entries.some((e) => e.kind !== "reply" && e.payload.reply_seq === f.reply_seq)) return "This reply has already been rated.";
  const reason = (f.reason ?? "").trim();
  if (f.kind === "reject" && !reason) return "Say why the reply is rejected.";
  if (reason.length > MAX_REASON_CHARS) return `A reason is at most ${MAX_REASON_CHARS} characters.`;
  return null;
}

// ---- observing the go-live targets ------------------------------------------------------------------------------------------------------------

export type ObservedStatus = "met" | "not_met" | "insufficient_data" | "not_measured";
export interface Observed { id: string; statement: string; comparator: "min" | "max"; value: number; unit: string; observed: number | null; status: ObservedStatus }

/**
 * Each approved go-live target against what the use log shows. Pilot targets are ignored (the pilot measures them). Only the first go-live goal of an entity
 * (id ending "G1": officers using the agent at least weekly, as a percentage of its operators) can be read from this log; every other go-live target, G2 included
 * ("multi-step tasks finished with a named person's approval"), is "not_measured" here. A target is met at its value exactly: min means observed >= value, max means <=.
 */
export function observe(targets: Target[], weekly: { active: number; operators: number; insufficient: boolean }): Observed[] {
  return targets.filter((t) => t.measured_by === "go_live").map((t) => {
    const base = { id: t.id, statement: t.statement, comparator: t.comparator, value: t.value, unit: t.unit };
    if (!/(^|[-_])G1$/i.test(t.id) || t.unit !== "percent") return { ...base, observed: null, status: "not_measured" as const };
    if (weekly.insufficient || weekly.operators === 0) return { ...base, observed: null, status: "insufficient_data" as const };
    const observed = (weekly.active / weekly.operators) * 100;
    const met = t.comparator === "min" ? observed >= t.value : observed <= t.value;
    return { ...base, observed, status: met ? "met" as const : "not_met" as const };
  });
}
