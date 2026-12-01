import { NextResponse } from "next/server";
import { bad, requirePermission } from "@/lib/api-auth";
import { allCountries } from "@/lib/un/country";
import { loadState } from "@/lib/un/country-actions";
import { appCountryDeps } from "@/lib/un/country-app";
import { provisionCountry } from "@/lib/un/people-provision";
import { countryOfEntity } from "@/lib/un/scope-context";

/**
 * POST { entity } creates the people one entity still lacks (its process owners, operators, test authors and the holders of its ticked job profiles), each with a
 * fictitious name, a fictitious address and a temporary password, and closes the open items for positions that are filled. Needs entity.people for THAT entity: its
 * entity admin, or the super user. The entity admin and governance admin positions are not created here: the super user does that for a whole country.
 */
export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const entity = typeof b.entity === "string" ? b.entity.trim() : "";
  if (!entity) return bad("Choose an entity");
  const who = await requirePermission("entity.people", { entity });
  if (who instanceof NextResponse) return who;
  const countryId = await countryOfEntity(who.org_id!, entity);
  const { state } = await loadState(appCountryDeps(who.org_id!));
  const country = allCountries(state).find((c) => c.id === countryId);
  if (!country) return bad("Unknown country");
  const out = await provisionCountry(who.org_id!, { id: country.id, name: country.name }, { id: who.id }, new Date(), { entity });
  return NextResponse.json(out, { status: out.blocked ? 409 : 200 });
}
