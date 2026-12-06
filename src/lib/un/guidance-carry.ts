// Which earlier run's guidance a new run starts from. The tuned guidance is written per task against the SOP and the skill, so it stays valid when only the TESTS changed (a wrong test was corrected,
// a gap was filled): throwing it away then lost what tuning had gained, and the next baseline ran on the skill alone. It does not carry when what it was written against changed: the SOP or the
// skill (the context), or the agent model or the way the agent is called. A run that follows still checks it: a tune run's baseline round and every certify run score it on the tests in force.
import type { SopPilotJob } from "./sop-pilot.ts";

export function carriesGuidance(previous: Pick<SopPilotJob, "contextHash" | "model" | "screening"> | null | undefined, now: { contextHash: string; model: string; screening: string }): boolean {
  return !!previous && previous.contextHash === now.contextHash && previous.model === now.model && previous.screening === now.screening;
}
