import { NextResponse } from "next/server";
import { bad, forbidden, notFound, requirePermission } from "@/lib/api-auth";
import { isHumanDecision } from "@/lib/un/raci";
import { closeAlong, refresh, runAgent, sweepPeople } from "@/lib/un/inbox-service";
import { countsOf as counts, isFinished, isOpen, pendingOn } from "@/lib/un/inbox";
import { loadAgentLog, loadAgentSettings, loadItem, loadItemsOf, loadOpenItems, updateItem, verifyAgentLog } from "@/lib/un/inbox-store";
import { nextStepsFor } from "@/lib/un/inbox-next-service";
import { loadPeople } from "@/lib/un/roles-store";

/** An LLM, embedding or Sijil call can take longer than the platform's short default: without this a slow step is cut off as an HTTP 504. */
export const maxDuration = 120;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * GET → the signed-in person's inbox, their agent's settings and its recent log. Opening it makes the People agent sweep, escalates what has waited too long,
 * and lets the person's agent work its items (event-driven: nothing polls). GET ?summary=1 → only the counts, for the bell, with no work done.
 */
export async function GET(request: Request) {
  const who = await requirePermission("view");
  if (who instanceof NextResponse) return who;
  const orgId = who.org_id!;
  const url = new URL(request.url);
  if (url.searchParams.get("summary") === "1") return NextResponse.json({ counts: counts(await loadItemsOf(orgId, who.id)) });
  const ran = who.role === "viewer" ? null : await refresh(orgId, { id: who.id, legacy_role: who.role }).catch((e: Error) => ({ error: e.message }));
  const [items, settings, log] = await Promise.all([loadItemsOf(orgId, who.id), loadAgentSettings(orgId, who.id), loadAgentLog(orgId, who.id)]);
  // who an information item is waiting on: the people asked for the same event who have not dealt with it
  const mine = items.filter((i) => i.mode === "inform" && isOpen(i));
  const waiting: Record<string, ReturnType<typeof pendingOn>> = {};
  let next: Awaited<ReturnType<typeof nextStepsFor>> = {};
  if (mine.length) {
    const [open, people] = await Promise.all([loadOpenItems(orgId), loadPeople(orgId)]);
    const nameOf = (id: string) => { const p = people.find((x) => x.id === id); return p ? { name: p.full_name ?? p.email ?? "Someone", job_title: p.job_title } : undefined; };
    for (const i of mine) { const w = pendingOn(i, open, nameOf); if (w.length) waiting[i.id] = w; }
    // nothing asked of anyone: name who the use case's next step is with. A failure here costs the line, not the inbox.
    next = await nextStepsFor(orgId, mine.filter((i) => !waiting[i.id]), people).catch(() => ({}));
  }
  return NextResponse.json({ items, counts: counts(items), settings, log: log.slice(-30).reverse(), log_ok: verifyAgentLog(log).ok, ran, waiting, next });
}

/**
 * POST { action, id?, ... } on the signed-in person's own items.
 *   read      { id }             mark an item read
 *   done      { id }             a person has dealt with an action item (never an approval: that closes when the decision is made)
 *   dismiss   { id }             put information away (archive: it can be restored)
 *   dismiss_all                  put all my open information away
 *   dismiss_finished             put away the information about tasks that have ended (completed or withdrawn); what is still open stays
 *   restore   { id }             bring put-away information back
 *   send      { id, reply }      send the reply to a consult (the agent's draft, edited), which closes it
 *   run_agent                    let my agent work my items now
 *   sweep                        the People agent looks for unfilled positions now
 */
export async function POST(request: Request) {
  const who = await requirePermission("view");
  if (who instanceof NextResponse) return who;
  if (who.role === "viewer") return forbidden("Read-only judge account: this action is disabled.");
  const orgId = who.org_id!;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const act = text(b.action, 20);
  if (act === "run_agent") return NextResponse.json({ ok: true, agent: await runAgent(orgId, { id: who.id, legacy_role: who.role }) });
  if (act === "sweep") return NextResponse.json({ ok: true, ...(await sweepPeople(orgId)) });
  if (act === "dismiss_all") {
    const now = new Date().toISOString();
    const open = (await loadItemsOf(orgId, who.id)).filter((i) => i.mode === "inform" && isOpen(i));
    for (const i of open) await updateItem(orgId, i.id, { status: "dismissed", read_at: i.read_at ?? now, resolved_at: now, resolved_by: who.id });
    return NextResponse.json({ ok: true, archived: open.length });
  }
  if (act === "dismiss_finished") {
    const now = new Date().toISOString();
    const done = (await loadItemsOf(orgId, who.id)).filter(isFinished);
    for (const i of done) await updateItem(orgId, i.id, { status: "dismissed", read_at: i.read_at ?? now, resolved_at: now, resolved_by: who.id });
    return NextResponse.json({ ok: true, archived: done.length });
  }
  if (!["read", "done", "dismiss", "send", "restore"].includes(act)) return bad("Unknown action");
  const item = await loadItem(orgId, text(b.id, 80));
  if (!item) return notFound();
  if (item.user_id !== who.id) return forbidden("That item is not in your inbox");
  const now = new Date().toISOString();
  if (act === "read") return respond(await updateItem(orgId, item.id, { read_at: item.read_at ?? now }));
  if (act === "restore") {
    if (item.status !== "dismissed") return bad("Only information that was put away can be brought back");
    return respond(await updateItem(orgId, item.id, { status: "open", resolved_at: null, resolved_by: null }));
  }
  if (!isOpen(item)) return bad("That item is already closed");
  if (act === "dismiss") {
    if (item.mode !== "inform") return bad("Only information can be put away; an action or a decision closes when it is dealt with");
    return respond(await updateItem(orgId, item.id, { status: "dismissed", read_at: item.read_at ?? now, resolved_at: now, resolved_by: who.id }));
  }
  if (act === "done") {
    if (item.mode === "approval" || isHumanDecision(item.kind)) return bad("A decision is closed by making it, on its own page: open it from the link");
    if (item.mode !== "action") return bad("Only an action can be marked done");
    const error = await updateItem(orgId, item.id, { status: "done", resolved_at: now, resolved_by: who.id });
    // the same request went to the others who are responsible: it is done for them too, so it does not stay in their inbox
    if (!error) await closeAlong(orgId, item, who.id).catch(() => 0);
    return respond(error);
  }
  // send: a consult's reply, which is the person's, not the agent's
  if (item.mode !== "consult") return bad("Only a consult takes a reply");
  const reply = text(b.reply, 4000);
  if (!reply) return bad("Write the reply first");
  return respond(await updateItem(orgId, item.id, { status: "done", resolved_at: now, resolved_by: who.id, payload: { ...item.payload, response: reply, responded_at: now } }));
}

const respond = (error: string | null) => (error ? NextResponse.json({ error }, { status: 500 }) : NextResponse.json({ ok: true }));
