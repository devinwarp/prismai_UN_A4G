import { createAdminClient } from "@/lib/supabase/admin";
import type { SopPilotJob } from "./sop-pilot";
import { judgeCallsSince, limitsFromEnv, limitsToday, type PilotLimits } from "./sop-pilot-budget";

export interface PilotScope { orgId: string; useCaseId: string; profile: string }
interface JobRow { id: string; job: SopPilotJob; revision: number; lease_until: string | null }

const table = ({ orgId, useCaseId, profile }: PilotScope) => createAdminClient().from("un_sop_pilot_jobs").select("id,job,revision,lease_until")
  .eq("org_id", orgId).eq("use_case_id", useCaseId).eq("profile", profile);

function storeError(error: { message: string }) {
  return new Error(/un_sop_pilot_jobs|schema cache/i.test(error.message)
    ? "The Pilot database migration is missing. Apply supabase/un-sop-pilot.sql."
    : "The Pilot run could not be read or saved.");
}

export async function readSopPilot(scope: PilotScope, id?: string): Promise<JobRow | null> {
  const query = table(scope);
  const { data, error } = await (id ? query.eq("id", id) : query.order("started_at", { ascending: false }).limit(1)).maybeSingle();
  if (error) throw storeError(error);
  return data as JobRow | null;
}

/** The most recent runs of one job profile, newest first, so the Pilot screen can show the tuning loop and a later certify run side by side. */
export async function listSopPilots(scope: PilotScope, limit = 3): Promise<SopPilotJob[]> {
  const { data, error } = await createAdminClient().from("un_sop_pilot_jobs").select("job,started_at").eq("org_id", scope.orgId).eq("use_case_id", scope.useCaseId).eq("profile", scope.profile);
  if (error) throw storeError(error);
  return ((data ?? []) as { job: SopPilotJob; started_at: string }[]).sort((a, b) => (a.started_at < b.started_at ? 1 : -1)).slice(0, limit).map((r) => r.job);
}

export async function startSopPilot(scope: PilotScope, job: SopPilotJob) {
  const { data, error } = await createAdminClient().from("un_sop_pilot_jobs").upsert({
    id: job.id, org_id: scope.orgId, use_case_id: scope.useCaseId, profile: scope.profile,
    active_slot: scope.profile, revision: 0, lease_until: null, started_at: job.startedAt, job,
  }, { onConflict: "org_id,use_case_id,active_slot", ignoreDuplicates: true }).select("id").maybeSingle();
  if (error) throw storeError(error);
  return !!data;
}

export async function changeSopPilot(scope: PilotScope, row: JobRow, job: SopPilotJob, lease: string | null = null) {
  const { data, error } = await createAdminClient().from("un_sop_pilot_jobs")
    .update({ job, active_slot: job.status === "running" ? scope.profile : null, revision: row.revision + 1, lease_until: lease })
    .eq("org_id", scope.orgId).eq("use_case_id", scope.useCaseId).eq("profile", scope.profile)
    .eq("id", row.id).eq("revision", row.revision).select("id").maybeSingle();
  if (error) throw storeError(error);
  return !!data;
}

const dayStart = (now: Date) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

/** Today's (UTC) Pilot runs of a use case, as the runs saved them. A run counts on the day it started. */
async function jobsToday(orgId: string, useCaseId: string, now: Date): Promise<SopPilotJob[]> {
  const { data, error } = await createAdminClient().from("un_sop_pilot_jobs").select("started_at,job").eq("org_id", orgId).eq("use_case_id", useCaseId);
  if (error) throw storeError(error);
  return ((data ?? []) as { started_at: string; job: SopPilotJob }[]).filter((r) => Date.parse(r.started_at) >= dayStart(now)).map((r) => r.job);
}

/** Model calls made today (UTC) for a use case, for the daily limit: every Pilot run, and every goal judging pass (the judge's calls were left out before). */
export async function daySpentCalls(orgId: string, useCaseId: string, now = new Date()): Promise<number> {
  const pilot = (await jobsToday(orgId, useCaseId, now)).reduce((n, j) => n + (Number(j?.calls) || 0), 0);
  const { data, error } = await createAdminClient().from("un_goal_review_log").select("kind,at,payload").eq("org_id", orgId).eq("use_case_id", useCaseId).eq("kind", "judged").gte("at", new Date(dayStart(now)).toISOString());
  if (error) throw new Error("The goal judging calls of today could not be read.");
  return pilot + judgeCallsSince((data ?? []) as { kind: string; at: string; payload: unknown }[], dayStart(now));
}

/** The limits in force for this use case today: the host's, or the higher ones a person set on a run that started today. */
export async function dayLimits(orgId: string, useCaseId: string, now = new Date()): Promise<PilotLimits> {
  return limitsToday(limitsFromEnv(), await jobsToday(orgId, useCaseId, now));
}
