import { NextResponse } from "next/server";
import { bad, forbidden, notFound, requirePermission } from "@/lib/api-auth";
import { entityCountryOf } from "@/lib/un/country";
import { loadState } from "@/lib/un/country-actions";
import { appCountryDeps } from "@/lib/un/country-app";
import { adoptTargets, adoptTests, isLive, tasksOf } from "@/lib/un/library";
import { loadEntries, loadSharing } from "@/lib/un/library-store";
import { isUuid } from "@/lib/un/model";
import { loadUseCase } from "@/lib/un/sijil-store";
import { appendTargetLog, loadGoalsResolved, loadTargetLog } from "@/lib/un/target-store";
import { appendTargets, planTargets, replayTargets, verifyTargets } from "@/lib/un/targets";
import { appendGen, replayGen, verifyGen } from "@/lib/un/testgen";
import { appendGenLog, loadGenLog } from "@/lib/un/testgen-store";
import { loadTestLog, requiredFor } from "@/lib/un/test-set-store";
import { replayTestSet } from "@/lib/un/test-sets";

type Ctx = { params: Promise<{ id: string }> };
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** POST { entry_id, profile?, goal_map? } → adopt one library entry into this use case as a PROPOSAL.
 *   targets entry: the targets become a proposal on this use case (goal_map: source goal id → local goal id, "" to skip the targets linked to it).
 *   tests entry:   the cases become proposals on the job profile, bound to its own procedure fingerprint; a person accepts or rejects each one.
 * Nothing is approved here: the adopting country edits and approves as for any proposal. Needs the permission to propose, and sharing allowed for the country. */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const who = await requirePermission(["scenario.edit", "scenario.propose"], { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const uc = await loadUseCase(who.org_id!, id);
  if (!uc) return notFound();
  try {
    const entry = (await loadEntries(who.org_id!)).find((e) => e.id === text(b.entry_id, 64));
    if (!entry || !isLive(entry)) return NextResponse.json({ error: "That library entry is not available" }, { status: 404 });
    const may = who.decide(entry.kind === "targets" ? "scenario.edit" : "scenario.propose");
    if (!may.ok) return forbidden(may.reason);
    const { state } = await loadState(appCountryDeps(who.org_id!));
    const country = entityCountryOf(state, uc.entity);
    const sharing = await loadSharing(who.org_id!);
    if (sharing[country] !== true || (entry.source.country !== country && sharing[entry.source.country] !== true)) return NextResponse.json({ error: "Sharing is not allowed for this country or the entry's country. The super user turns it on in Manage countries." }, { status: 403 });
    const actor = who.email ?? who.id;
    const note = `Adopted from the library: ${entry.title} (${entry.source.country}, ${entry.source.entity}, ${entry.source.use_case_ext})`;

    if (entry.kind === "targets") {
      const log = await loadTargetLog(who.org_id!, id);
      if (!verifyTargets(log).ok) return NextResponse.json({ error: "The target log failed verification" }, { status: 409 });
      const { goals } = await loadGoalsResolved(who.org_id!, uc.entity);
      const goalMap = b.goal_map && typeof b.goal_map === "object" ? Object.fromEntries(Object.entries(b.goal_map as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : ""])) : {};
      const a = adoptTargets(entry, goals, goalMap);
      if (!a.ok) return bad(a.error);
      const p = planTargets(replayTargets(log), { type: "propose", targets: a.targets, note: note.slice(0, 500) }, who.id, goals);
      if (!p.ok) return bad(p.error);
      const e = appendTargets(log[log.length - 1] ?? null, p.kind, actor, { ...p.payload, adopted_from: { entry: entry.id, country: entry.source.country, entity: entry.source.entity, use_case: entry.source.use_case_ext } }, new Date().toISOString());
      const err = await appendTargetLog(who.org_id!, id, e);
      if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the targets just now; reload and try again" : err }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
      return NextResponse.json({ ok: true, adopted: a.targets.length, skipped: a.skipped });
    }

    const profile = text(b.profile, 120);
    if (!profile) return bad("profile is required for tests");
    const need = await requiredFor(who.org_id!, id, profile);
    if (!need.ok) return NextResponse.json({ error: need.error }, { status: need.status });
    if (!need.sop) return NextResponse.json({ error: "Library tests are for job profiles built from an SOP" }, { status: 409 });
    const tlog = await loadTestLog(who.org_id!, id, profile);
    const glog = await loadGenLog(who.org_id!, id, profile);
    if (!verifyGen(glog).ok) return NextResponse.json({ error: "The proposal log failed verification" }, { status: 409 });
    const existing = new Set(replayGen(glog, replayTestSet(tlog).blueprints).proposals.map((p) => p.case.id));
    const a = adoptTests(entry, { context_hash: need.sop.hash, tasks: tasksOf(need.required), existing });
    if (!a.cases.length) return NextResponse.json({ error: `Nothing to adopt: ${a.skipped.map((s) => s.reason).filter((v, i, l) => l.indexOf(v) === i).join("; ") || "no cases"}` }, { status: 409 });
    const e = appendGen(glog[glog.length - 1] ?? null, "generated", actor, { scenario_id: `library:${entry.id}`, model: "library", prompt_hash: entry.id, calls: 0, repair: null, cases: a.cases, rejected: [], gaps: [], refused: null, adopted_from: { entry: entry.id, country: entry.source.country, entity: entry.source.entity, use_case: entry.source.use_case_ext } }, new Date().toISOString());
    const err = await appendGenLog(who.org_id!, id, profile, e);
    if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the proposals just now; reload and try again" : err }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
    return NextResponse.json({ ok: true, adopted: a.cases.length, skipped: a.skipped });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "The library could not be read" }, { status: 503 }); }
}
