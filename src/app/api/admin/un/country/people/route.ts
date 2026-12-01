import { NextResponse } from "next/server";
import { bad, requirePermission } from "@/lib/api-auth";
import { allCountries } from "@/lib/un/country";
import { loadState } from "@/lib/un/country-actions";
import { appCountryDeps } from "@/lib/un/country-app";
import { provisionCountry, reissueTemporaryLogins } from "@/lib/un/people-provision";

/**
 * POST { country } → creates the people this country still needs (the positions nobody holds): a fictitious name that fits the country, a fictitious address
 * and a temporary password each. Needs users.manage (the super user). Only missing positions are filled, so pressing it again creates nothing new. A country
 * with no entity gets a message instead: onboard one first. The passwords go to the host's copy address by email; they are in the answer only when that email
 * did not go out.
 */
export async function POST(request: Request) {
  const who = await requirePermission("users.manage");
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const id = typeof b.country === "string" ? b.country.trim().toUpperCase() : "";
  if (!id) return bad("Choose a country");
  const { state } = await loadState(appCountryDeps(who.org_id!));
  const country = allCountries(state).find((c) => c.id === id);
  if (!country) return bad("Unknown country");
  // { country, action: "reissue" } issues new temporary passwords to everyone still on a temporary login, for a fresh download (the old ones stop working)
  if (b.action === "reissue") return NextResponse.json(await reissueTemporaryLogins(who.org_id!, { id: country.id, name: country.name }, { id: who.id }));
  const out = await provisionCountry(who.org_id!, { id: country.id, name: country.name }, { id: who.id });
  return NextResponse.json(out, { status: out.blocked ? 409 : 200 });
}
