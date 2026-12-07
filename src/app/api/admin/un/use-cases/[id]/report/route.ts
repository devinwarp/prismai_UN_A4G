import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { reportFileName } from "@/lib/un/report-filename";
import { loadReports, loadUseCase } from "@/lib/un/sijil-store";

/** GET → the latest filed pilot report as a Markdown download. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const who = await requirePermission("view", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const uc = await loadUseCase(who.org_id!, id);
  const report = uc && (await loadReports(who.org_id!, id))[0];
  if (!uc || !report) return NextResponse.json({ error: "No report filed yet" }, { status: 404 });
  return new NextResponse(report.content, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${reportFileName(uc.ext_id)}"`,
    },
  });
}
