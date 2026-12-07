import type { Journey, ReasonCode, StageId } from "./journey.ts";

/** What the dashboard's "Blocked by" cell says for one use case: the first stage of its journey that waits on a person or has stopped the road.
 * Pure, and worked out from the journey the dashboard already loads for every row, so it adds no read. The release gate's own blocker list
 * (release-tag.ts) needs five more logs per use case, so the dashboard does not load it; the Pilot page does, and shows the full list. */
export type BlockedBy =
  | { state: "clear" }
  | { state: "none" }
  | { state: "blocked" | "stopped"; stage: StageId; reason: ReasonCode | null };

export function blockedBy(journey: Journey | undefined): BlockedBy {
  if (!journey) return { state: "none" };
  const s = journey.stages.find((x) => x.state === "needs_you" || x.state === "stopped");
  if (s) return { state: s.state === "stopped" ? "stopped" : "blocked", stage: s.id, reason: s.reason };
  return journey.stages.every((x) => x.state === "done") ? { state: "clear" } : { state: "none" };
}
