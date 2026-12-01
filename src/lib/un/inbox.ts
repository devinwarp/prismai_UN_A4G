import { isHumanDecision, modeOf, type Letter, type Mode } from "./raci.ts";

// The inbox: what an item is, who handles it (an agent or a person), how it moves, and when an unanswered one escalates. Pure: no I/O.

export type Handler = "agent" | "human";
export type Status = "open" | "agent_working" | "done" | "blocked_human" | "dismissed";

export interface InboxItem {
  id: string;
  org_id: string;
  created_at: string;
  /** what happened: "people.position_missing", "targets.approve", "info.deployed", ... */
  kind: string;
  mode: Mode;
  letter: Letter;
  handler: Handler;
  status: Status;
  user_id: string;
  subject: string;
  body: string;
  entity: string | null;
  country: string | null;
  use_case_id: string | null;
  link: string | null;
  payload: Record<string, unknown>;
  /** one open item per (user, dedupe key): the same event does not pile up */
  dedupe_key: string;
  attempts: number;
  /** why an agent was stopped: the permission or rule that refused it, for the person who must act */
  blocked_reason: string | null;
  escalate_at: string | null;
  /** set when the item was handed one level up because nobody dealt with it in time */
  escalated_at: string | null;
  /** the item a person's was escalated from, or the position whose work this is when nobody held it */
  escalated_from: string | null;
  read_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  created_by: string;
}

export type NewItem = Pick<InboxItem, "kind" | "user_id" | "subject" | "body" | "letter" | "dedupe_key"> & Partial<Pick<InboxItem, "entity" | "country" | "use_case_id" | "link" | "payload" | "escalated_from" | "created_by">>;

/** Who handles a new item first. Information is for a person. An explicit decision is for a person, always. A consult is drafted by the agent and sent by
 * a person (so it starts with the agent and ends with a person). Responsible work starts with the agent. */
export function handlerFor(kind: string, letter: Letter): Handler {
  const mode = modeOf(letter);
  if (mode === "inform" || mode === "approval" || isHumanDecision(kind)) return "human";
  return "agent";
}

export const MAX_ATTEMPTS = 3;

/** Working days (Monday to Friday) after `from`. */
export function addWorkingDays(from: Date, days: number): Date {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

/** An item that needs a person escalates after two working days if it is still open. Information never escalates. */
export const ESCALATE_AFTER_WORKING_DAYS = 2;
export const escalateAtFor = (mode: Mode, from: Date): string | null => (mode === "inform" ? null : addWorkingDays(from, ESCALATE_AFTER_WORKING_DAYS).toISOString());

export function newItem(n: NewItem, o: { org_id: string; id: string; now: Date }): InboxItem {
  const mode = modeOf(n.letter);
  const handler = handlerFor(n.kind, n.letter);
  return {
    id: o.id, org_id: o.org_id, created_at: o.now.toISOString(), kind: n.kind, mode, letter: n.letter, handler, status: "open", user_id: n.user_id,
    subject: n.subject, body: n.body, entity: n.entity ?? null, country: n.country ?? null, use_case_id: n.use_case_id ?? null, link: n.link ?? null,
    payload: n.payload ?? {}, dedupe_key: n.dedupe_key, attempts: 0, blocked_reason: null,
    // an item an agent will work on first does not start its escalation clock until a person must act
    escalate_at: handler === "human" ? escalateAtFor(mode, o.now) : null,
    escalated_at: null, escalated_from: n.escalated_from ?? null, read_at: null, resolved_at: null, resolved_by: null, created_by: n.created_by ?? "system",
  };
}

/** The agent could not do it: the item goes to the person, with the reason, and their escalation clock starts. */
export function blockToHuman(item: InboxItem, reason: string, now: Date): InboxItem {
  return { ...item, handler: "human", status: "blocked_human", blocked_reason: reason, attempts: item.attempts + 1, escalate_at: escalateAtFor(item.mode, now) };
}

/** An agent attempt that did not finish, with attempts left; at the limit it is handed to the person. */
export function failAttempt(item: InboxItem, reason: string, now: Date): InboxItem {
  return item.attempts + 1 >= MAX_ATTEMPTS ? blockToHuman(item, `${reason} (after ${item.attempts + 1} attempts)`, now) : { ...item, attempts: item.attempts + 1, status: "open", blocked_reason: reason };
}

export const isOpen = (i: InboxItem) => i.status === "open" || i.status === "agent_working" || i.status === "blocked_human";

/** Items whose escalation time has passed and that a person still has not dealt with, each to be handed one level up. */
export const dueForEscalation = (items: InboxItem[], now: Date): InboxItem[] =>
  items.filter((i) => isOpen(i) && i.handler === "human" && !!i.escalate_at && i.escalate_at <= now.toISOString() && !i.escalated_at);

/** What needs the person now: open items they must act on (an action, an approval or a consult), information they have not read, and what their agent is on. */
/** Information nobody put away is archived after this many days: the inbox does not pile up. */
export const INFO_KEEP_DAYS = 14;

/** Open information older than the keep period (it is archived, not deleted). */
export function staleInfo(items: InboxItem[], now: Date): InboxItem[] {
  const cutoff = now.getTime() - INFO_KEEP_DAYS * 86_400_000;
  return items.filter((i) => isOpen(i) && i.mode === "inform" && new Date(i.created_at).getTime() < cutoff);
}

/** The state of the task an information item is about, read from what happened: the label on the item's corner, and what "put away finished" clears. */
export type TaskState = "completed" | "withdrawn" | "open";
export function taskStateOf(kind: string): TaskState {
  const event = kind.split(".").pop() ?? "";
  if (/^(approved|signed|reinstated|done|filed|deployed|applied|created)$/.test(event)) return "completed";
  if (/^(withdrawn|withheld|rejected|rejectd|overridden|cancelled)$/.test(event)) return "withdrawn";
  return "open";
}
/** Information about a task that has ended, one way or the other: it can be put away without losing anything that still needs attention. */
export const isFinished = (i: InboxItem): boolean => i.mode === "inform" && isOpen(i) && taskStateOf(i.kind) !== "open";

/**
 * Everything that closes with `item` when somebody deals with it. A request that went to several people (the responsible and the accountable, say) is one request:
 * when one of them has done it the others' copies are closed, not left open. An escalated copy and the item it came from close together, and so do the copies of
 * everyone the original went to. A consult is each person's own answer, and information is read, not done, so neither is closed this way.
 */
export function closesWith(item: InboxItem, open: InboxItem[]): InboxItem[] {
  if (item.mode === "consult") return [];
  const group = new Map<string, InboxItem>([[item.id, item]]);
  const sameKey = (k: string) => open.filter((o) => o.mode !== "inform" && o.mode !== "consult" && o.dedupe_key === k);
  let grew = true;
  while (grew) {
    grew = false;
    const add = (o: InboxItem | undefined) => { if (o && o.mode !== "inform" && o.mode !== "consult" && !group.has(o.id)) { group.set(o.id, o); grew = true; } };
    for (const g of [...group.values()]) {
      sameKey(g.dedupe_key).forEach(add);
      const from = typeof g.payload.escalated_item === "string" ? g.payload.escalated_item : null;
      if (from) add(open.find((o) => o.id === from));
      open.filter((o) => o.payload.escalated_item === g.id).forEach(add);
    }
  }
  group.delete(item.id);
  return [...group.values()].filter((o) => isOpen(o));
}

export interface PendingOn { name: string; job_title: string | null; letter: Letter; mode: Mode; handler: Handler; subject: string; you: boolean }

/** Who the thing is waiting on. An information item tells its reader nothing is needed from them; this names the people asked (for an action, a decision or an
 * input) who have not dealt with it: for the same event, or else anywhere on the same use case, because a notice that something finished has its own key.
 * `open` is every open item of the organisation; `person` names a user. */
export function pendingOn(item: InboxItem, open: InboxItem[], person: (id: string) => { name: string; job_title: string | null } | undefined): PendingOn[] {
  if (item.mode !== "inform") return [];
  const asks = open.filter((o) => o.mode !== "inform");
  let related = asks.filter((o) => o.dedupe_key === item.dedupe_key);
  // an unfilled position is its own notice, not the use case's pending work
  if (!related.length && item.use_case_id) related = asks.filter((o) => o.use_case_id === item.use_case_id && o.kind !== "people.position_missing");
  return related.flatMap((o) => { const p = person(o.user_id); return p ? [{ name: p.name, job_title: p.job_title, letter: o.letter, mode: o.mode, handler: o.handler, subject: o.subject, you: o.user_id === item.user_id }] : []; });
}

export function countsOf(items: InboxItem[]) {
  const open = items.filter(isOpen);
  return {
    todo: open.filter((i) => i.handler === "human" && i.mode !== "inform").length,
    info: open.filter((i) => i.mode === "inform" && !i.read_at).length,
    agent: open.filter((i) => i.handler === "agent").length,
  };
}
