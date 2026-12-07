import { NextResponse } from "next/server";
import { bad, notFound, requirePermission } from "@/lib/api-auth";
import { isUuid } from "@/lib/un/model";
import { appendUse, feedbackProblem, MAX_REASON_CHARS, type UseKind } from "@/lib/un/use-events";
import { loadUse, writeUse } from "@/lib/un/use-events-store";
import { prismUseOn } from "@/lib/un/use-flag";

/** POST { use_case_id, reply_seq, kind: "accept" | "reject", reason? }: the officer who got a reply says whether it helped. One answer per reply; a reason is needed to reject. */
export async function POST(request: Request) {
  if (!prismUseOn()) return notFound();
  const b = (await request.json().catch(() => ({}))) as { use_case_id?: unknown; reply_seq?: unknown; kind?: unknown; reason?: unknown };
  if (typeof b.use_case_id !== "string" || !isUuid(b.use_case_id)) return notFound();
  const id = b.use_case_id;
  const who = await requirePermission("agent.use", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const seq = Number(b.reply_seq);
  if (!Number.isInteger(seq) || seq < 1) return bad("Say which reply you are answering.");
  const kind = String(b.kind);
  const reason = typeof b.reason === "string" ? b.reason.trim().slice(0, MAX_REASON_CHARS + 1) : "";
  const log = await loadUse(who.org_id!, id);
  if (!log.enabled) return NextResponse.json({ error: "Usage tracking is not enabled." }, { status: 409 });
  const problem = feedbackProblem(log.entries, { reply_seq: seq, kind, user_id: who.id, reason });
  if (problem) return bad(problem);
  const written = await writeUse(who.org_id!, id, (prev) => appendUse(prev, kind as UseKind, who.email ?? who.id, new Date().toISOString(), { user_id: who.id, reply_seq: seq, ...(kind === "reject" ? { reason } : {}) }));
  if ("error" in written) return NextResponse.json({ error: written.error }, { status: written.enabled === false ? 409 : 503 });
  return NextResponse.json({ ok: true, seq: written.entry.seq });
}
