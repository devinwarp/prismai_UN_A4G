// What the test review agent found in a test (test-review.ts), in the part a screen can import: types and two small helpers, no import of anything that reaches node:*.

export type Check = { path: string; op: string; value?: unknown };

export const ISSUE_KINDS = ["request_contradicts_sop", "premise_false", "outcome_wrong", "check_brittle", "check_unsupported", "sop_conflict"] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];
export interface ReviewIssue { kind: IssueKind; detail: string; cites: string[] }
export type ReviewVerdict = "ok" | "corrected" | "conflict" | "attention" | "unreviewed";
export interface CaseReview {
  verdict: ReviewVerdict;
  issues: ReviewIssue[];
  /** Two or more SOP passages that disagree on what should happen, and the question a person has to answer. */
  conflict?: { summary: string; cites: string[]; question: string };
  /** What the test said before the review corrected it. */
  original?: { title: string; request: string; outcome: string; checks: Check[] };
  /** What the review would write instead, when it could not (or must not) replace the test. */
  suggested?: { title: string; request: string; outcome: string; checks: Check[]; reason: string };
  note?: string;
  model: string;
  at: string;
  /** The approved test this corrected one replaces. */
  replaces?: string;
}

/** A conflict or an unresolved problem holds a test back from the set until a person decides. */
export const isHeld = (r: CaseReview | undefined | null): boolean => !!r && (r.verdict === "conflict" || r.verdict === "attention");

export function heldReason(r: CaseReview): string {
  if (r.verdict === "conflict") return `the SOP conflicts with itself on this case: ${r.conflict?.summary ?? "see the review"}`;
  return r.issues[0]?.detail ?? r.note ?? "the review found a problem";
}

// ---- the review of a FAILED test (failure-review.ts): who is wrong, the test, the agent or the SOP --------------------------------------------------------------

export const FAILURE_KINDS = ["test_wrong", "agent_wrong", "sop_unclear"] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];
export interface FailureFinding {
  kind: FailureKind;
  reason: string;
  /** The SOP passages the finding rests on. */
  cites: string[];
  /** For test_wrong: the corrected test the review would write. It is applied only when a person presses the button. */
  suggested?: { title: string; request: string; outcome: string; checks: Check[]; reason: string };
  /** For sop_unclear: what the SOP says in two places (or does not say) and the question a person must answer. */
  question?: { summary: string; cites: string[]; question: string };
  note?: string;
  /** The pilot run whose failure this explains. */
  job_id: string;
  model: string;
  at: string;
}
/** A finding with the id of the case it is about: what the Pilot page needs to offer the corrected test. */
export type TriagedFinding = FailureFinding & { case_id: string };
