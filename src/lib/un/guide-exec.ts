import { NextResponse } from "next/server";
import { requirePermission, type Authorised } from "@/lib/api-auth";
import { HANDOFF_STAGE, clip, RUN_ROUTE, type Args, type Call, type ExecResult, type RunTool } from "./guide";
import { addItems, loadRaciOverrides } from "./inbox-store";
import { holdersOf, type RouteAssignment } from "./inbox-routing";
import { nextActors, stepOfStage } from "./inbox-next";
import { REASON_EN, type StageId } from "./journey";
import { loadJourneyDetails } from "./journey-store";
import { loadRelease } from "./release-store";
import { loadPeople } from "./roles-store";
import { contextOfUseCase } from "./scope-context";
import { createAdminClient } from "@/lib/supabase/admin";
import { roundScore } from "./sop-pilot-score";
import { dayLimits, daySpentCalls, readSopPilot } from "./sop-pilot-store";
import { loadPilots } from "./pilot-store";
import { loadUseCase } from "./sijil-store";
import { POST as testgenPost } from "@/app/api/admin/un/use-cases/[id]/testgen/route";
import { POST as pilotPost } from "@/app/api/admin/un/use-cases/[id]/pilot/sop/route";
import { POST as goalsPost } from "@/app/api/admin/un/use-cases/[id]/pilot/goals/route";

// The server side of Prism Guide's tools. Every read and every hand-off first asks requirePermission("view", {useCaseId}) as the signed-in person, so a use case
// outside their assignments answers 403 and nothing is read. Run tools call the existing route handler in this process with the same cookie, so the route's own
// requirePermission and who.decide still apply. Links are built here from ids this code looked up, never from model text.

const UC = "/admin/federal/use-cases";
const STALLED_MS = 2 * 60_000;

export async function viewer(useCaseId: string): Promise<Authorised | { status: number; error: string }> {
  const who = await requirePermission("view", { useCaseId });
  if (who instanceof NextResponse) return { status: who.status, error: ((await who.json().catch(() => null)) as { error?: string } | null)?.error ?? "Not allowed" };
  return who;
}

async function actorsFor(orgId: string, uc: { id: string; entity?: string | null }, stage: StageId) {
  // narrow reads: the live assignments (six columns), the people (five), the use case's own place; no whole-table select("*")
  const [people, { data: asg }, overrides, place] = await Promise.all([loadPeople(orgId),
    createAdminClient().from("un_role_assignments").select("user_id, role, use_case_id, scope_country, scope_entity").eq("org_id", orgId).is("revoked_at", null),
    loadRaciOverrides(orgId), contextOfUseCase(orgId, uc.id)]);
  const rows = (asg ?? []) as RouteAssignment[];
  const step = stepOfStage(stage);
  const mine = overrides.filter((o) => o.step === step && (o.use_case_id ? o.use_case_id === uc.id : !o.entity || o.entity === uc.entity));
  return nextActors(stage, holdersOf(people, rows, place), mine).map((r) => ({ ...r, name: people.find((p) => p.id === r.user_id)?.full_name ?? people.find((p) => p.id === r.user_id)?.email ?? "Someone" }));
}

export async function execRead(call: Call, who: Authorised): Promise<ExecResult> {
  const { use_case_id: id } = call.args;
  const org = who.org_id!;
  const uc = await loadUseCase(org, id);
  if (!uc) return { ok: false, text: "That use case was not found." };
  const base = `${UC}/${id}`;
  switch (call.tool) {
    case "where_am_i": {
      const j = (await loadJourneyDetails(org, [uc])).journeys.get(id);
      const stage = j?.stages.find((s) => s.id === j.next);
      const rel = await loadRelease(org, id);
      const who2 = stage && stage.state !== "stopped" ? await actorsFor(org, uc as { id: string; entity?: string }, stage.id) : [];
      return { ok: true, href: base, text: [
        `${uc.ext_id}: ${j ? `${j.done} of ${j.stages.length} stages done` : "journey not available"}.`,
        stage ? `Next stage: ${stage.id} (${stage.state === "stopped" ? "stopped" : "needs someone"}). ${stage.reason ? REASON_EN[stage.reason] : ""}` : "No stage is waiting.",
        who2.length ? `Acts next: ${who2.map((a) => `${a.name} (${a.letter})`).join(", ")}.` : "",
        rel.ok ? "Release gate: no blockers." : `Release blockers (${rel.blockers.length}): ${rel.blockers.slice(0, 3).map((b) => b.message).join(" | ")}`,
      ].filter(Boolean).join("\n") };
    }
    case "cost_today": {
      const [used, lim] = await Promise.all([daySpentCalls(org, id), dayLimits(org, id)]);
      return { ok: true, href: `${base}/pilot`, text: `${used} of ${lim.day} model calls used today on this use case (one run may use up to ${lim.run}).` };
    }
    case "pilot_status": {
      // a named profile first; with none (or none found) every profile of the use case, newest runs first (a narrow read: profile and time only, then one run per profile)
      let profiles = call.args.profile ? [call.args.profile] : [];
      if (!profiles.length || !(await readSopPilot({ orgId: org, useCaseId: id, profile: profiles[0] }))) {
        const { data } = await createAdminClient().from("un_sop_pilot_jobs").select("profile, started_at").eq("org_id", org).eq("use_case_id", id).order("started_at", { ascending: false }).limit(30);
        profiles = [...new Set(((data ?? []) as { profile: string }[]).map((r) => r.profile))].slice(0, 4);
      }
      if (!profiles.length) return { ok: true, href: `${base}/pilot`, text: "No pilot run yet for this use case." };
      const lines: string[] = [];
      for (const profile of profiles) {
        const row = await readSopPilot({ orgId: org, useCaseId: id, profile });
        if (!row) { lines.push(`${profile}: no run yet.`); continue; }
        const job = row.job, last = job.rounds.at(-1);
        const score = last ? roundScore(last, job.caseCount) : null;
        const idle = job.updatedAt ? Date.now() - Date.parse(job.updatedAt) : 0;
        lines.push([
          `${profile}: latest run ${job.mode}, ${job.status}${job.driver ? `, driver ${job.driver}` : ""}, last update ${job.updatedAt ?? "unknown"}.`,
          score ? `${score.passed} of ${job.caseCount} tests passed (${Math.round(score.score * 1000) / 10}%), target ${Math.round(job.target * 100)}%.` : "No round finished yet.",
          job.status === "running" && idle > STALLED_MS ? "It looks stalled: press Resume on the Pilot page." : "",
        ].filter(Boolean).join(" "));
      }
      return { ok: true, href: `${base}/pilot`, text: lines.join("\n") };
    }
    case "pilot_report": {
      const { data: rr } = await createAdminClient().from("un_pilot_reports").select("pass, runs, content, created_at").eq("org_id", org).eq("use_case_id", id).order("created_at", { ascending: false }).limit(1);
      const r = (rr as { pass: boolean | number; runs: number; content: string | null; created_at: string }[] | null)?.[0];
      return r ? { ok: true, href: `/api/admin/un/use-cases/${id}/report`, text: `Filed ${r.created_at}: the pilot ${r.pass === true || (typeof r.pass === "number" && r.pass > 0) ? "passed" : "did not pass"} over ${r.runs} run${r.runs === 1 ? "" : "s"}.\n${clip(r.content ?? "", 1200)}` } : { ok: true, text: "No pilot report has been filed yet." };
    }
    default: return { ok: false, text: "Not a read tool." };
  }
}

/** One inbox item, for the person nextActors names for the stage of this decision. Never decides: the person opens the page and decides. */
export async function execHandOff(args: Args, who: Authorised): Promise<ExecResult> {
  const org = who.org_id!, id = args.use_case_id, decision = args.decision!;
  const uc = await loadUseCase(org, id);
  if (!uc) return { ok: false, text: "That use case was not found." };
  const actors = await actorsFor(org, uc as { id: string; entity?: string }, HANDOFF_STAGE[decision]);
  const to = actors.find((a) => a.letter === "A" || a.letter === "AR") ?? actors[0];
  const href = `${UC}/${id}`;
  if (!to) return { ok: false, href, text: "Nobody holds that step for this use case, so there is no one to ask. Ask an administrator to assign a person." };
  if (to.user_id === who.id) return { ok: true, href, text: `You are the person who decides ${decision}. Open the use case and decide there.` };
  const { added, error } = await addItems(org, [{ kind: decision, user_id: to.user_id, letter: "A", dedupe_key: `guide:${id}:${decision}`, entity: (uc as { entity?: string }).entity ?? null, use_case_id: id, link: href, created_by: who.id,
    subject: `${uc.ext_id}: ${decision} needs your decision`, body: `${who.email ?? "A colleague"} asked through Prism Guide. Open the use case and decide yourself: the Guide does not take decisions.` }]);
  if (error) return { ok: false, href, text: `The inbox item could not be created: ${error}` };
  return { ok: true, href, text: added.length ? `Asked ${to.name} (${decision}). The item is in their inbox.` : `${to.name} already has an open request for ${decision}.` };
}

const HANDLERS = { review_failures: testgenPost, start_pilot: pilotPost, judge_goals: goalsPost } as const;
const POST_URL = (origin: string, id: string, path: string) => new URL(`/api/admin/un/use-cases/${id}/${path}`, origin);

/** The confirmed run: the route's own POST, in this process, with the person's cookie. `action` comes from RUN_ROUTE, never from the model. */
export async function execRun(tool: RunTool, args: Args, req: Request, who: Authorised): Promise<ExecResult> {
  const id = args.use_case_id, profile = args.profile!;
  let pilotId: string | undefined;
  if (tool === "judge_goals") {
    const latest = (await loadPilots(who.org_id!, id, profile))[0];
    pilotId = latest ? (latest.basis?.pilot_id ?? latest.id) : undefined;
    if (!pilotId) return { ok: false, text: "There is no pilot report to judge yet." };
  }
  const { path, body } = RUN_ROUTE[tool](args, pilotId);
  const origin = new URL(req.url).origin;
  const res = await HANDLERS[tool](new Request(POST_URL(origin, id, path), { method: "POST", headers: { "content-type": "application/json", cookie: req.headers.get("cookie") ?? "" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  const j = (await res.json().catch(() => ({}))) as { error?: string; job?: { caseCount?: number; id?: string }; judged?: number; not_met?: number; unjudged?: number; reviewed?: number; failed?: number; counts?: { test_wrong?: number; agent_wrong?: number; sop_unclear?: number } };
  if (!res.ok) return { ok: false, text: `${res.status}: ${clip(String(j.error ?? "The route refused."), 400)}` };
  const pilotHref = `${UC}/${id}/pilot?profile=${encodeURIComponent(profile)}`;
  if (tool === "start_pilot") return { ok: true, href: pilotHref, text: `Pilot started (${j.job?.caseCount ?? "?"} tests, run ${String(j.job?.id ?? "").slice(0, 8)}). Open the Pilot page to follow it; if it stops moving, press Resume there.` };
  if (tool === "judge_goals") return { ok: true, href: pilotHref, text: `Judged ${j.judged ?? 0} tests: ${j.not_met ?? 0} not met, ${j.unjudged ?? 0} not judged. A person must still approve the judgments.` };
  const c = j.counts ?? {};
  return { ok: true, href: `${UC}/${id}/tests?profile=${encodeURIComponent(profile)}`, text: `Reviewed ${j.reviewed ?? 0} of ${j.failed ?? 0} failed tests: ${c.test_wrong ?? 0} test wrong, ${c.agent_wrong ?? 0} agent wrong, ${c.sop_unclear ?? 0} SOP unclear. Nothing was changed in the test set.` };
}

/** For the confirm card: the calls this run is expected to make (a dry run of the pilot route for a pilot; the other two are not estimated) and the calls left today. Read-only. */
export async function estimateRun(tool: RunTool, args: Args, req: Request, who: Authorised): Promise<{ estimate: number | null; left: number | null }> {
  const id = args.use_case_id;
  const [used, lim] = await Promise.all([daySpentCalls(who.org_id!, id).catch(() => null), dayLimits(who.org_id!, id).catch(() => null)]);
  const left = used === null || !lim ? null : Math.max(0, lim.day - used);
  if (tool !== "start_pilot") return { estimate: null, left };
  const { path, body } = RUN_ROUTE.start_pilot(args);
  const res = await pilotPost(new Request(POST_URL(new URL(req.url).origin, id, path), { method: "POST", headers: { "content-type": "application/json", cookie: req.headers.get("cookie") ?? "" }, body: JSON.stringify({ ...body, dry_run: true }) }), { params: Promise.resolve({ id }) });
  const j = (await res.json().catch(() => ({}))) as { need?: number };
  return { estimate: res.ok && typeof j.need === "number" ? j.need : null, left };
}
