import type { Blocker } from "./release-gate.ts";

/** What the Pilot page's blockers tag says: for the job profile being looked at, and for the whole use case (the release gate is use-case wide:
 * every automated job profile plus the process targets). A blocker that names a profile belongs to that profile; one that names none (the
 * process targets, the missing profile) belongs to the use case only. Pure: the page loads the gate's answer and hands its blockers over. */
export interface ReleaseTagSummary {
  /** Blockers that name the profile being looked at. Empty when no profile is chosen. */
  mine: Blocker[];
  /** Blockers of the other job profiles. */
  others: Blocker[];
  /** Blockers that name no profile (process targets, no job profile ticked). */
  general: Blocker[];
  /** Every blocker the gate raised: what approval and go-live would refuse on. */
  total: number;
  /** All of them in the order to read them: the profile's own first, then the use case's, then the other profiles'. */
  ordered: Blocker[];
  /** The job profiles, other than the one looked at, that still block, in the order they first appear. */
  blockedProfiles: string[];
}

export function releaseTagSummary(blockers: readonly Blocker[], profile: string | null): ReleaseTagSummary {
  const mine = profile ? blockers.filter((b) => b.profile === profile) : [];
  const others = blockers.filter((b) => b.profile && b.profile !== profile);
  const general = blockers.filter((b) => !b.profile);
  const blockedProfiles = [...new Set(others.map((b) => b.profile as string))];
  return { mine, others, general, total: blockers.length, ordered: [...mine, ...general, ...others], blockedProfiles };
}
