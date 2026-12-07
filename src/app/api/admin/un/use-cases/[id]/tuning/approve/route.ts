import { NextResponse } from "next/server";
import { noticeDone } from "@/lib/un/inbox-service";
import { bad, notFound, requirePermission } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/un/model";
import { approvalBlockers, effectiveGates, evidenceFor } from "@/lib/un/gates";
import { factsOf, loadGov, rulesetOfEntity } from "@/lib/un/gates-store";
import { loadLedger } from "@/lib/un/cost-ledger-store";
import { loadRelease } from "@/lib/un/release-store";
import { loadRun } from "@/lib/un/runs";
import { loadUseCase } from "@/lib/un/sijil-store";
import { targetsHash } from "@/lib/un/targets";
import { appendEntry, approvalState, configOf, verifyChain } from "@/lib/un/tuning";
import { appendLog, loadLog } from "@/lib/un/tuning-store";

/** POST { decision: "SIGN" | "WITHHOLD", comment } → a person's decision on a certified agent version,
 * appended to the tuning log. SIGN moves the use case to the "approved" stage. It does not write a
 * verdict: verdicts come only from a signed scenario run (guard.ts). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission("tuning.approve", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => ({}))) as { decision?: unknown; comment?: unknown };
  if (b.decision !== "SIGN" && b.decision !== "WITHHOLD") return bad('decision must be "SIGN" or "WITHHOLD"');
  const comment = typeof b.comment === "string" ? b.comment.trim().slice(0, 1000) : "";
  if (b.decision === "WITHHOLD" && !comment) return bad("Withholding approval needs a comment");
  const uc = await loadUseCase(who.org_id!, id);
  if (!uc) return notFound();

  const log = await loadLog(who.org_id!, id);
  const v = verifyChain(log);
  if (!v.ok) return NextResponse.json({ error: `The tuning log failed verification at entry ${v.broken_seq}: ${v.reason}` }, { status: 409 });
  if (approvalState(log) !== "ready") return NextResponse.json({ error: "Nothing is certified and waiting for a decision." }, { status: 409 });

  // Every effective gate (rule set, admin-added, use-case-added) must be pass, or waived, before approval.
  if (b.decision === "SIGN") {
    const eff = effectiveGates({ ext: uc.ext_id, facts: factsOf(uc), ruleset: await rulesetOfEntity(who.org_id!, uc.entity), gov: await loadGov(who.org_id!) });
    const run = uc.verdict_run_id ? await loadRun(who.org_id!, uc.verdict_run_id) : null;
    const blockers = approvalBlockers(eff, evidenceFor(eff, uc.ext_id, run?.state.state?.gates ?? {}));
    if (blockers.length) return NextResponse.json({ error: `Approval needs every effective gate to pass. Not yet passing: ${blockers.map((x) => `${x.label} (${x.status})`).join("; ")}.` }, { status: 409 });
  }
  // and a met pilot: the final report is what the person signs, and the entry records exactly which reports and targets that was
  let release: Awaited<ReturnType<typeof loadRelease>> | null = null;
  if (b.decision === "SIGN") {
    release = await loadRelease(who.org_id!, id);
    if (!release.ok) return NextResponse.json({ error: `Approval needs a met pilot. Not ready: ${release.blockers.slice(0, 6).map((x) => x.message).join(" ")}${release.blockers.length > 6 ? ` (and ${release.blockers.length - 6} more)` : ""}`, blockers: release.blockers }, { status: 409 });
  }
  const signer = who.email ?? who.id;
  // the gross cost of everything recorded so far goes into the approval, so the signed record shows what getting here cost
  const spent = release ? (await loadLedger(who.org_id!, id, release.profiles)).summary : null;
  const entry = appendEntry(log[log.length - 1], "approval", signer, { version: configOf(log)?.version ?? null, decision: b.decision, signer, comment, ...(release ? { release: { reports: release.reports, targets_hash: release.targets ? targetsHash(release.targets) : null }, cost: spent ? { usd: spent.usd, partial: spent.unpriced.length > 0, unpriced: spent.unpriced, gross_calls: spent.gross_calls, elapsed_ms: spent.usage.elapsed_ms ?? 0, model_calls: spent.usage.total.calls, tool_calls: spent.usage.total.tool_calls, by_stage: spent.by_stage } : null } : {}) }, new Date().toISOString());
  const err = await appendLog(who.org_id!, id, [entry]);
  if (err) return NextResponse.json({ error: err }, { status: 500 });
  await noticeDone(who.org_id!, id, { step: "approval", key: `version:${id}`, kind: `version.${b.decision === "SIGN" ? "signed" : "withheld"}`, subject: `The agent version of ${uc.ext_id} was ${b.decision === "SIGN" ? "approved" : "withheld"}`, body: `${signer} ${b.decision === "SIGN" ? "approved" : "withheld approval of"} the certified agent version.${comment ? ` Comment: ${comment}` : ""}`, link: `/admin/federal/use-cases/${id}/tuning`, by: who.id, ref: entry.hash.slice(0, 8) });
  if (b.decision === "SIGN") await createAdminClient().from("un_use_cases").update({ stage: "approved", updated_at: new Date().toISOString() }).eq("id", id).eq("org_id", who.org_id!);
  return NextResponse.json({ ok: true, decision: b.decision, hash: entry.hash });
}
