import { createAdminClient } from "@/lib/supabase/admin";
import { rulesetForEntity } from "./entity-ruleset.ts";
import { countryState } from "./scope-context";
import type { RuleSet } from "./rulesets.ts";
import { effectiveGates, EMPTY_GOV, evidenceFor, replayGov, type Effective, type GovEntry, type GovState } from "./gates";
import type { GateState } from "./policy.ts";
import { loadRun } from "./runs";
import type { UnUseCase } from "./model";

/** The org's gate log, oldest first. Empty if the table is absent (supabase/un-gates.sql not applied). */
export async function loadGovLog(orgId: string): Promise<GovEntry[]> {
  const { data } = await createAdminClient().from("un_gate_log").select("*").eq("org_id", orgId);
  return ((data ?? []) as Record<string, unknown>[])
    .map((r) => ({ seq: Number(r.seq), kind: r.kind, at: new Date(String(r.at)).toISOString(), actor: String(r.actor), payload: r.payload, prev_hash: String(r.prev_hash), hash: String(r.hash) }) as GovEntry)
    .sort((a, b) => a.seq - b.seq);
}

export async function loadGov(orgId: string): Promise<GovState> {
  try {
    return replayGov(await loadGovLog(orgId));
  } catch {
    return EMPTY_GOV;
  }
}

export async function appendGovLog(orgId: string, entries: GovEntry[]): Promise<string | null> {
  if (!entries.length) return null;
  const { error } = await createAdminClient()
    .from("un_gate_log")
    .insert(entries.map((e) => ({ org_id: orgId, seq: e.seq, kind: e.kind, at: e.at, actor: e.actor, payload: e.payload, prev_hash: e.prev_hash, hash: e.hash })));
  return error?.message ?? null;
}

export const factsOf = (u: Pick<UnUseCase, "client_facing" | "affects_rights" | "irreversible">) => ({ client_facing: u.client_facing, affects_rights: u.affects_rights, irreversible: u.irreversible });

/** The rule set of the entity's country, read from the country log (one log read plus the entity rows). If that cannot be read the UAE set applies, as before. */
export async function rulesetOfEntity(orgId: string, entity: string): Promise<RuleSet | undefined> {
  const state = await countryState(orgId); // the one cached country-state read of this request (scope-context), shared with the header and the journeys
  return state ? rulesetForEntity(state, entity) : undefined;
}

/** Effective gates of one use case right now (computed again each time a verdict runs). */
export async function effectiveFor(orgId: string, uc: UnUseCase): Promise<Effective> {
  return effectiveGates({ ext: uc.ext_id, facts: factsOf(uc), ruleset: await rulesetOfEntity(orgId, uc.entity), gov: await loadGov(orgId) });
}

/** The evidence the people who own each gate have recorded for a use case (its signed verdict run), widened by the gates a metric measures: what a pilot report counts as reviewer evidence.
 * It is the same evidence the approval step checks, so the report's verdict and the approval cannot disagree about whether a gate has evidence. */
export async function reviewerGatesOf(orgId: string, uc: UnUseCase & { verdict_run_id?: string | null }): Promise<GateState> {
  const eff = await effectiveFor(orgId, uc);
  const run = uc.verdict_run_id ? await loadRun(orgId, uc.verdict_run_id) : null;
  return evidenceFor(eff, uc.ext_id, run?.state.state?.gates ?? {});
}
