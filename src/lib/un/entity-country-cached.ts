import { cache } from "react";
import { countryState } from "./scope-context";
import { countryIn, entityCountryOf } from "./country";

/** The country an entity is linked to (id and name), read from the country log once per request. The use-case header asks for it. A log that cannot be read gives null. */
export const loadEntityCountry = cache(async (orgId: string, entity: string): Promise<{ id: string; name: string } | null> => {
  const state = await countryState(orgId); // the one cached country-state read of this request (scope-context)
  if (!state) return null;
  const id = entityCountryOf(state, entity);
  return { id, name: countryIn(state, id)?.name ?? id };
});
