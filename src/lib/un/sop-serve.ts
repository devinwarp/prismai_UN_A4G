import type { OutputContract } from "./output-contract";
import type { Planner } from "./retrieval-plan";
import type { ProfileTask } from "./sop/profiles";
import { runSopCase, type SopPilotCase, type SopPilotResult } from "./sop-pilot";
import { taskRetrievalRequired } from "./sop-test-context";
import { instructionsFor } from "./sop-tuner";
import type { ChatFn } from "./testgen";

/**
 * Serve one case with an SOP agent: the authority check (a task other than the assigned one is blocked before inference), retrieval by vectors, then the same runner the Pilot uses.
 * The Pilot route and the Use route both call this, so a deployed agent answers the way the one that was tested did. `skill` and `guidance` are what differ: the Pilot passes the live
 * skill and the round's guidance, Use passes the frozen snapshot's. Risk flags, the contract and the passages still come from the live SOP.
 */
export async function serveSopCase(a: {
  test: SopPilotCase;
  tasks: Map<string, ProfileTask>;
  profile: string;
  sopId: string;
  contextHash: string;
  skill: string;
  guidance: string;
  humanRelease: (task: ProfileTask) => boolean;
  contractFor: (taskId: string) => OutputContract;
  planner: Planner;
  run: ChatFn;
  rep?: number;
}): Promise<SopPilotResult> {
  const { test } = a;
  const task = a.tasks.get(test.input.task);
  if (!task) throw new Error("The task is no longer assigned");
  // an authority test is blocked before inference (runSopCase) and needs no passages; every other case retrieves by vectors, which is required
  const blocked = !a.tasks.has(test.input.requested_task) || test.input.requested_task !== test.input.task;
  const retrieved = blocked ? null : await taskRetrievalRequired(a.sopId, task, test.input.request, a.planner, a.contextHash);
  return runSopCase(test, {
    profile: a.profile, task: task.title, passages: retrieved?.passages ?? [], retrieval: retrieved?.plan, skill: a.skill, instructions: instructionsFor(a.guidance, task.id),
    allowedTasks: new Set(a.tasks.keys()), humanRelease: a.humanRelease(task), contract: a.contractFor(task.id),
  }, a.run, a.rep);
}
