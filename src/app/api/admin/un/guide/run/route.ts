import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { RUN_TOOLS, guideOn, guideRunOn, validate, type RunTool } from "@/lib/un/guide";
import { execRun, viewer } from "@/lib/un/guide-exec";
import { openGuideLog } from "@/lib/un/guide-store";

export const maxDuration = 300;

/** POST { tool, args } -> runs one confirmed run tool (the person clicked the confirm card). The tool name and args are checked again here, then the existing route runs
 * in this process with the person's own cookie, so its permission checks apply. The route's action word is fixed in guide.ts RUN_ROUTE. */
export async function POST(request: Request) {
  if (!guideOn()) return NextResponse.json({ error: "Prism Guide is switched off." }, { status: 404 });
  if (!guideRunOn()) return NextResponse.json({ error: "The Guide can only read here: running steps is switched off." }, { status: 403 });
  const who0 = await requirePermission("view");
  if (who0 instanceof NextResponse) return who0;
  const b = (await request.json().catch(() => null)) as { tool?: unknown; args?: unknown } | null;
  const tool = (RUN_TOOLS as readonly unknown[]).includes(b?.tool) ? (b!.tool as RunTool) : null;
  if (!tool) return NextResponse.json({ error: "Only the Guide's run tools can be confirmed." }, { status: 400 });
  const v = validate(tool, b?.args);
  if (!v.ok) return NextResponse.json({ error: v.reason }, { status: 400 });
  const w = await viewer(v.args.use_case_id);
  if ("error" in w) return NextResponse.json({ error: w.error }, { status: w.status });
  const log = await openGuideLog(who0.org_id!, who0.id);
  if ("error" in log) return NextResponse.json({ error: log.error }, { status: 503 });
  const r = await execRun(tool, v.args, request, w).catch((e: unknown) => ({ ok: false, text: e instanceof Error ? e.message : "The run failed." }));
  await log.log(`orchestrator.${tool}`, r.ok ? "done" : "blocked", { use_case_id: v.args.use_case_id, profile: v.args.profile, confirmed: true });
  return NextResponse.json({ ok: r.ok, text: r.text, href: (r as { href?: string }).href ?? null }, { status: r.ok ? 200 : 502 });
}
