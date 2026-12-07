import { countryIn, entityCountryOf, rulesetOf } from "./country.ts";
import { UAE_FEDERAL, type RuleSet } from "./rulesets.ts";

/** The rule set that judges an entity's use cases: its linked country's (every entity is UAE until an admin links it elsewhere).
 * effectiveGates() falls back to the UAE set when it is given none, so every use-case caller passes this. Pure: callers load the country state
 * (country-actions loadState) or reuse the one they already have; gates-store.ts rulesetOfEntity() loads it for those that do not. */
/** The rule set the verdict engine (decide) is given for a use case. UAE: nothing, which is today's behaviour byte for byte. Any other country: its
 * rule set with the use case's added requirements folded in. Without it the engine judges a Singapore use case against the UAE gates. */
export const verdictRuleset = (eff: { ruleset: string; ruleset_effective: RuleSet }): RuleSet | undefined => (eff.ruleset === UAE_FEDERAL.id ? undefined : eff.ruleset_effective);

export function rulesetForEntity(state: Parameters<typeof countryIn>[0] & { entityCountries: Record<string, string> }, entity: string): RuleSet {
  const country = countryIn(state, entityCountryOf(state, entity));
  return (country && rulesetOf(country)) || UAE_FEDERAL;
}
