import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { loadFederalReadAccess } from "@/lib/un/federal-read-access";
import { readableUseCases } from "@/lib/un/palette";
import { loadUseCaseChoices } from "@/lib/un/roles-store";

/** GET → the use cases this caller may read (id, short id, title), for the command palette's "Go to". Read-only, one light query, cached a minute by the browser. */
export async function GET() {
  const who = await requirePermission("view");
  if (who instanceof NextResponse) return who;
  try {
    const access = await loadFederalReadAccess(who.org_id!, who.id, who.role);
    const rows = readableUseCases(await loadUseCaseChoices(who.org_id!), access);
    return NextResponse.json({ useCases: rows.map((u) => ({ id: u.id, ext_id: u.ext_id, title: u.title })) }, { headers: { "Cache-Control": "private, max-age=60" } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
