import { NextResponse } from "next/server";
import { bad, requirePermission } from "@/lib/api-auth";
import { allCountries } from "@/lib/un/country";
import { loadState } from "@/lib/un/country-actions";
import { appCountryDeps } from "@/lib/un/country-app";
import { loadSharing, setSharing } from "@/lib/un/library-store";

/** GET → which countries allow their goals, targets and tests to be shared. Any signed-in role. */
export async function GET() {
  const who = await requirePermission("view");
  if (who instanceof NextResponse) return who;
  try { return NextResponse.json({ sharing: await loadSharing(who.org_id!) }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "The library could not be read" }, { status: 503 }); }
}

/** POST { country, allowed } → the super user turns sharing on or off for one country. Off stops new publishing and adopting there; copies already adopted stay. */
export async function POST(request: Request) {
  const who = await requirePermission("users.manage");
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => ({}))) as { country?: unknown; allowed?: unknown };
  const { state } = await loadState(appCountryDeps(who.org_id!));
  const country = allCountries(state).find((c) => c.id === b.country);
  if (!country) return bad("Unknown country");
  if (typeof b.allowed !== "boolean") return bad("allowed must be true or false");
  const err = await setSharing(who.org_id!, country.id, b.allowed, who.email ?? who.id);
  return err ? NextResponse.json({ error: err }, { status: 500 }) : NextResponse.json({ ok: true, country: country.id, allowed: b.allowed });
}
