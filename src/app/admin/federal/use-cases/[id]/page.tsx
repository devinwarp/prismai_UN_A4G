import { isOrgAdmin } from "@/lib/roles";
import { loadPeople } from "@/lib/un/roles-store";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { mayReadUseCase } from "@/lib/un/federal-read-access";
import { getUserAndProfile } from "@/lib/auth";
import { permissionsFor } from "@/lib/un/permissions-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadEntityGoals } from "@/lib/un/store";
import { attest, TARGET_RUNS, DEFAULT_THRESHOLDS } from "@/lib/un/sijil";
import { loadReports, loadRuns, loadUseCase } from "@/lib/un/sijil-store";
import { liveConfigFromEnv, liveNode } from "@/lib/un/sijil-live";
import SijilPanel from "./SijilPanel";
import { RealPilotSummary } from "./RealPilotSummary";
import { loadAttachedSop, loadProfileRows } from "@/lib/un/profiles-store";
import { profilesForUseCase } from "@/lib/un/sop-version-store";
import { loadPilots } from "@/lib/un/pilot-store";
import { usesLicensingReference } from "@/lib/un/sop-test-context";
import UseCaseGates from "./UseCaseGates";
import LangShell, { T, TV } from "../../_components/Lang";
import { effectiveGates } from "@/lib/un/gates";
import { approversForUseCase } from "@/lib/un/approvers-store";
import { factsOf, loadGov, rulesetOfEntity } from "@/lib/un/gates-store";
import { sijilIntegrated, withAlignment } from "@/lib/un/alignment";
import { loadRun, signatureOf } from "@/lib/un/runs";
import { evidenceEffective, latestEvidenceRun } from "@/lib/un/evidence-store";
import { currentVerdict, evidenceLines, missingEvidence } from "@/lib/un/evidence-scenario";
import EvidencePanel from "./EvidencePanel";
import { loadReleaseCached } from "@/lib/un/release-cached";

const DUBAI = { timeZone: "Asia/Dubai" } as const;
interface ChangeRow { seq: number; at: string; op: string; changes: Record<string, { from: unknown; to: unknown }>; actor: string; hash: string }
const show = (v: unknown) => (v === null || v === undefined ? "none" : typeof v === "string" ? v : JSON.stringify(v));

/** Tamper-evident history of this use case (un_change_log, supabase/un-federal-t2.sql). Renders nothing if the table is absent. */
async function ChangeHistory({ ext_id }: { ext_id: string }) {
  const admin = createAdminClient();
  const [{ data, error }, ver] = await Promise.all([
    admin.from("un_change_log").select("seq, at, op, changes, actor, hash").eq("table_name", "un_use_cases").like("row_id", `${ext_id} (%`).order("seq", { ascending: false }).limit(20),
    admin.rpc("un_verify_change_log"),
  ]);
  if (error) return null;
  const v = (ver.data as { ok: boolean; length: number; broken_seq: number | null; reason: string | null }[] | null)?.[0];
  const rows = (data ?? []) as ChangeRow[];
  return (
    <section className="mx-auto mt-10 max-w-6xl px-4 sm:px-6">
      <h2 className="text-lg font-semibold"><T k="uc.ch.title" en="Change history" /></h2>
      <p className="mt-1 text-sm text-ink-soft">
        <T k="uc.ch.lede" en="Every change to this use case's stage, verdict or alignment flag is stored with its old and new value in an append-only, hash-chained log. History starts when the log was installed." />{" "}
        {v ? (v.ok ? <TV k="uc.ch.ok" en="✓ Chain verified: {n} records, intact." v={{ n: v.length }} /> : <><TV k="uc.ch.bad" en="✕ Chain broken at record {n}:" v={{ n: v.broken_seq ?? "" }} /> {v.reason}</>) : ""}
      </p>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft"><T k="uc.ch.none" en="No changes recorded for this use case yet." /></p>
      ) : (
        <details className="mt-3">
        <summary className="cursor-pointer text-sm underline underline-offset-4"><TV k="ucsum.hist.show" en="Show the history ({n})" v={{ n: rows.length }} /></summary>
        <ul className="mt-3 divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.seq} className="py-2">
              <bdi dir="ltr" className="tabular-nums text-ink-soft">#{r.seq} · {new Date(r.at).toLocaleString("en-GB", DUBAI)} · {r.actor}</bdi>
              <div>
                {Object.entries(r.changes).filter(([k]) => !k.startsWith("verdict_") || k === "verdict").map(([k, c]) => (
                  <span key={k} className="me-4"><bdi dir="ltr">{k}: {show(c.from)} → <strong>{show(c.to)}</strong></bdi></span>
                ))}
              </div>
              <code dir="ltr" className="block text-start text-xs break-all text-ink-soft">{r.hash.slice(0, 16)}…</code>
            </li>
          ))}
        </ul>
        </details>
      )}
    </section>
  );
}

/** The person behind a signature, by name: an id tells a reader nothing. The id itself stays on the trace. */
const signerName = async (orgId: string, id: string) => { const p = (await loadPeople(orgId)).find((x) => x.id === id); return p?.full_name ?? p?.email ?? id; };

export const metadata: Metadata = { title: "Pilot and Sijil", robots: { index: false, follow: false } };

export default async function UseCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, profile } = await getUserAndProfile();
  if (!user) redirect(`/login?next=/admin/federal/use-cases/${id}`);
  if (!profile?.org_id) redirect("/login");
  if (!(await mayReadUseCase(profile.org_id, user.id, profile.role, id))) notFound();
  const uc = await loadUseCase(profile.org_id, id);
  if (!uc) notFound();
  const [goals, runs, reports] = await Promise.all([
    loadEntityGoals(profile.org_id, uc.entity),
    loadRuns(profile.org_id, id),
    loadReports(profile.org_id, id),
  ]);
  const eff = effectiveGates({ ext: uc.ext_id, facts: factsOf(uc), ruleset: await rulesetOfEntity(profile.org_id, uc.entity), gov: await loadGov(profile.org_id) });
  const verdictRun = uc.verdict_run_id ? await loadRun(profile.org_id, uc.verdict_run_id) : null;
  const perms = await permissionsFor(profile, user.id);
  const evidence = await evidenceEffective(profile.org_id, uc);
  const evidenceRun = await latestEvidenceRun(profile.org_id, uc.ext_id);
  const evidenceSignature = evidenceRun ? signatureOf(evidenceRun.state) : null;
  const release = await loadReleaseCached(profile.org_id, id);
  // A use case on an uploaded SOP is measured by the SOP pilot, not by the Sijil attestation (whose accuracy, hallucination and goal alignment are simulated): its overview shows the real reports.
  const sopId = await loadAttachedSop(profile.org_id, id);
  const realPilot = sopId && !usesLicensingReference(uc.ext_id, sopId);
  let pilotItems: { profile: string; last: Awaited<ReturnType<typeof loadPilots>>[number] | null }[] = [];
  const orgId = profile.org_id;
  if (sopId && realPilot) {
    try {
      const automated = new Set((await loadProfileRows(profile.org_id, id, sopId)).filter((r) => r.automate).map((r) => r.profile));
      const profiles = ((await profilesForUseCase(profile.org_id, id, sopId)) ?? []).filter((p) => automated.has(p.name));
      pilotItems = await Promise.all(profiles.map(async (p) => ({ profile: p.name, last: (await loadPilots(orgId, id, p.name))[0] ?? null })));
    } catch { /* the overview still shows the rest when the pilot reports cannot be read */ }
  }
  let liveMode = false;
  try { liveMode = liveConfigFromEnv() !== null; } catch { liveMode = true; /* misconfigured: the pull reports the error */ }
  return (
    <LangShell>
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <p className="mb-4 text-sm" data-testid="real-pilot">
          <strong><T k="ucsum.pilot" en="Real pilot:" /></strong>{" "}
          {release.ok ? <T k="ucsum.pilot.met" en="met" /> : <TV k="ucsum.pilot.notmet" en="not met, {n} to fix" v={{ n: release.blockers.length }} one="not met, 1 to fix" />}
          {" · "}
          <Link href={`/admin/federal/use-cases/${id}/pilot`} className="underline underline-offset-4"><T k="ucsum.pilot.link" en="Open the pilot" /></Link>
        </p>
        {realPilot ? (
          <>
            {uc.hitl_rule && <p className="mb-4 max-w-[68ch] text-sm text-ink-soft"><T k="uc.sj.hitl" en="Human-in-the-loop rule:" /> {uc.hitl_rule}</p>}
            <RealPilotSummary useCaseId={id} items={pilotItems} />
          </>
        ) : (
          <>
        <p className="mb-4 text-sm text-ink-soft">
          <strong><T k="ucsum.sim.att" en="Alignment:" /></strong>{" "}
          {withAlignment(uc).compliant ? <T k="uc.sj.compliant" en="✓ aligned" /> : <T k="uc.sj.notcompliant" en="not yet aligned" />}{!sijilIntegrated() && <> <T k="uc.sj.assumed" en="(assumed: the Sijil attestation is not yet integrated)" /></>}
        </p>
        <SijilPanel
          uc={uc}
          runs={runs}
          goals={goals}
          attestation={attest(runs)}
          thresholds={DEFAULT_THRESHOLDS}
          target={TARGET_RUNS}
          liveMode={liveMode}
          liveNode={liveNode(runs)}
          reports={reports}
          canEdit={isOrgAdmin(profile.role)}
        />
          </>
        )}
      </main>
      <div>
        <div className="mx-auto max-w-6xl px-4 pb-4 sm:px-6">
          <EvidencePanel useCaseId={id} lines={evidenceLines(evidence.effective, evidenceRun?.state ?? null)} missing={missingEvidence(evidenceLines(evidence.effective, evidenceRun?.state ?? null))} ruleset={evidence.effective.ruleset} canEdit={isOrgAdmin(profile.role)}
            run={evidenceRun ? { id: evidenceRun.id, requested: evidenceRun.state.state?.requested ?? null, steps: evidenceRun.state.steps.length, verdict: currentVerdict(evidenceRun.state), signed: evidenceSignature ? { decision: evidenceSignature.signature!.decision, by: await signerName(profile.org_id, evidenceSignature.signature!.signer_id), at: evidenceSignature.timestamp, comment: evidenceSignature.signature!.comment } : null } : null} />
          <UseCaseGates useCaseId={id} ext={uc.ext_id} eff={eff} runGates={verdictRun?.state.state?.gates ?? {}} canEdit={perms.can("gate.add", id) || perms.can("gate.waive", id)} approvers={await approversForUseCase(profile.org_id, id)} />
        </div>
      </div>
      <ChangeHistory ext_id={uc.ext_id} />
      <div className="h-12" />
    </LangShell>
  );
}
