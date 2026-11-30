import { NextResponse } from "next/server";
import { bad, forbidden, notFound, requirePermission } from "@/lib/api-auth";
import { entityCountryOf } from "@/lib/un/country";
import { loadState } from "@/lib/un/country-actions";
import { appCountryDeps } from "@/lib/un/country-app";
import { buildTargetsEntry, buildTestsEntry, isLive, LIBRARY_KINDS, targetsFit, tasksOf, testsFit, type LibraryKind, type LibrarySource } from "@/lib/un/library";
import { addEntry, loadEntries, loadSharing, withdrawEntry } from "@/lib/un/library-store";
import { isUuid } from "@/lib/un/model";
import { loadUseCase } from "@/lib/un/sijil-store";
import { loadGoalsResolved, loadTargetLog } from "@/lib/un/target-store";
import { replayTargets } from "@/lib/un/targets";
import { replayGen } from "@/lib/un/testgen";
import { loadGenLog } from "@/lib/un/testgen-store";
import { loadTestLog, requiredFor } from "@/lib/un/test-set-store";
import { inForce, replayTestSet } from "@/lib/un/test-sets";

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const failed = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : "The library could not be read" }, { status: 503 });

/** GET ?use_case=<id>&kind=targets|tests[&profile=] → what the library offers this use case: the entries of countries that allow sharing, each
 * with how well it fits. Browsing needs the use case's own country to allow sharing too. Any signed-in person who can read the use case. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ucId = url.searchParams.get("use_case") ?? "";
  const kind = url.searchParams.get("kind") as LibraryKind;
  const profile = text(url.searchParams.get("profile"), 120);
  if (!isUuid(ucId) || !LIBRARY_KINDS.includes(kind)) return bad("use_case and kind are required");
  const who = await requirePermission("view", { useCaseId: ucId });
  if (who instanceof NextResponse) return who;
  const uc = await loadUseCase(who.org_id!, ucId);
  if (!uc) return notFound();
  try {
    const { state } = await loadState(appCountryDeps(who.org_id!));
    const country = entityCountryOf(state, uc.entity);
    const sharing = await loadSharing(who.org_id!);
    const allowed = sharing[country] === true;
    const mayPublish = who.decide("scenario.approve").ok && allowed;
    if (!allowed) return NextResponse.json({ allowed, country, mayPublish, entries: [] });
    const all = (await loadEntries(who.org_id!, kind)).filter((e) => isLive(e) && (e.source.country === country || sharing[e.source.country] === true));
    let entries;
    if (kind === "targets") {
      const { goals } = await loadGoalsResolved(who.org_id!, uc.entity);
      entries = all.map((e) => ({ ...e, fit: targetsFit(e, { ext_id: uc.ext_id, entity: uc.entity, goals }) }));
    } else {
      if (!profile) return bad("profile is required for tests");
      const need = await requiredFor(who.org_id!, ucId, profile);
      const local = need.ok ? { ext_id: uc.ext_id, profile, context_hash: need.sop?.hash ?? null, tasks: tasksOf(need.required) } : { ext_id: uc.ext_id, profile, context_hash: null, tasks: [] };
      entries = all.map((e) => ({ ...e, fit: testsFit(e, local) }));
    }
    return NextResponse.json({ allowed, country, mayPublish, mayAdmin: who.decide("users.manage").ok, me: who.email ?? who.id, entries });
  } catch (e) { return failed(e); }
}

/** POST
 *   { action: "publish", use_case_id, kind, profile?, title? }   snapshot the approved targets, or the generated cases of the approved test set
 *   { action: "withdraw", id, reason }                          stop offering an entry (copies already adopted stay)
 * Publishing needs the use case's approval permission and the country's sharing switch; withdrawing needs the super user or the person who published. */
export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (b.action === "withdraw") {
    const who = await requirePermission("view");
    if (who instanceof NextResponse) return who;
    const id = text(b.id, 64);
    const reason = text(b.reason, 300);
    if (reason.length < 3) return bad("Withdrawing an entry needs a reason");
    try {
      const entry = (await loadEntries(who.org_id!)).find((e) => e.id === id);
      if (!entry) return notFound();
      if (!who.decide("users.manage").ok && entry.published_by !== (who.email ?? who.id)) return forbidden("Only the super user or the person who published an entry can withdraw it");
      const err = await withdrawEntry(who.org_id!, id, who.email ?? who.id, reason);
      return err ? NextResponse.json({ error: err }, { status: 500 }) : NextResponse.json({ ok: true });
    } catch (e) { return failed(e); }
  }
  if (b.action !== "publish") return bad("Unknown action");
  const ucId = text(b.use_case_id, 64);
  const kind = b.kind as LibraryKind;
  if (!isUuid(ucId) || !LIBRARY_KINDS.includes(kind)) return bad("use_case_id and kind are required");
  const who = await requirePermission("scenario.approve", { useCaseId: ucId });
  if (who instanceof NextResponse) return who;
  const may = who.decide("scenario.approve");
  if (!may.ok) return forbidden(may.reason);
  const uc = await loadUseCase(who.org_id!, ucId);
  if (!uc) return notFound();
  try {
    const { state } = await loadState(appCountryDeps(who.org_id!));
    const country = entityCountryOf(state, uc.entity);
    if ((await loadSharing(who.org_id!))[country] !== true) return NextResponse.json({ error: `Sharing is not allowed for ${country}. Ask the super user to allow it on the Manage countries tab.` }, { status: 403 });
    const base = { country, entity: uc.entity, use_case_id: ucId, use_case_ext: uc.ext_id, use_case_title: uc.title };
    const title = text(b.title, 120);
    let built, source: LibrarySource;
    if (kind === "targets") {
      source = base;
      const { goals } = await loadGoalsResolved(who.org_id!, uc.entity);
      built = buildTargetsEntry({ source, goals, approved: replayTargets(await loadTargetLog(who.org_id!, ucId)).approved, title });
    } else {
      const profile = text(b.profile, 120);
      if (!profile) return bad("profile is required for tests");
      const need = await requiredFor(who.org_id!, ucId, profile);
      if (!need.ok) return NextResponse.json({ error: need.error }, { status: need.status });
      const tstate = replayTestSet(await loadTestLog(who.org_id!, ucId, profile));
      if (!inForce(tstate)) return NextResponse.json({ error: "Only an approved test set can be published. Approve this profile's test set first." }, { status: 409 });
      const gstate = replayGen(await loadGenLog(who.org_id!, ucId, profile), tstate.blueprints);
      source = { ...base, profile, ...(need.sop ? { context_hash: need.sop.hash } : {}) };
      built = buildTestsEntry({ source, cases: gstate.proposals.filter((p) => p.status === "accepted").map((p) => p.case), title });
    }
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: 409 });
    const r = await addEntry(who.org_id!, { kind, title: built.title, source, payload: built.payload }, who.email ?? who.id);
    return "error" in r ? NextResponse.json({ error: r.error }, { status: 500 }) : NextResponse.json({ ok: true, id: r.id });
  } catch (e) { return failed(e); }
}
