import { countryIn, entityCountryOf, rulesetOf } from "./country.ts";
import { UAE_FEDERAL, type RuleSet } from "./rulesets.ts";

/** The rule set that judges an entity's use cases: its linked country's (every entity is UAE until an admin links it elsewhere).
 * effectiveGates() falls back to the UAE set when it is given none, so every use-case caller passes this. Pure: callers load the country state
 * (country-actions loadState) or reuse the one they already have; gates-store.ts rulesetOfEntity() loads it for those that do not. */
export function rulesetForEntity(state: Parameters<typeof countryIn>[0] & { entityCountries: Record<string, string> }, entity: string): RuleSet {
  const country = countryIn(state, entityCountryOf(state, entity));
  return (country && rulesetOf(country)) || UAE_FEDERAL;
}
