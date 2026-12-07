import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { rulesetForEntity } from "../src/lib/un/entity-ruleset.ts";
import { acceptanceOf, affectedUseCases, effectiveGates, EMPTY_GOV } from "../src/lib/un/gates.ts";
import { SG_IMDA, UAE_FEDERAL } from "../src/lib/un/rulesets.ts";

// Synthetic fixtures only: one entity linked to Singapore, one never linked (so UAE, the default).
const state = { countries: {}, entityCountries: { "SG Licensing Authority": "SG" } };
const facts = { client_facing: true, affects_rights: false, irreversible: false };
const ids = (e: ReturnType<typeof effectiveGates>) => e.gates.map((g) => g.id);

test("a Singapore-mapped entity gets Singapore's rule set and gates", () => {
  const rs = rulesetForEntity(state, "SG Licensing Authority");
  assert.equal(rs.id, SG_IMDA.id);
  const eff = effectiveGates({ ext: "SG1", facts, ruleset: rs, gov: EMPTY_GOV });
  assert.equal(eff.ruleset, "sg-imda");
  assert.deepEqual(ids(eff), ids(effectiveGates({ ext: "SG1", facts, ruleset: SG_IMDA })));
  assert.notDeepEqual(ids(eff), ids(effectiveGates({ ext: "SG1", facts })), "the Singapore list differs from the UAE default");
  assert.match(eff.gates.find((g) => g.source === "ruleset" && g.id !== "ai_disclosure")!.reason, /Singapore|IMDA/);
});

test("a UAE entity (linked or never linked) keeps exactly today's list", () => {
  for (const s of [state, { countries: {}, entityCountries: { "Some Federal Entity": "UAE" } }]) {
    const rs = rulesetForEntity(s, "Some Federal Entity");
    assert.equal(rs.id, UAE_FEDERAL.id);
    for (const f of [facts, { ...facts, affects_rights: true, irreversible: true }]) {
      assert.deepEqual(effectiveGates({ ext: "UC09", facts: f, ruleset: rs, gov: EMPTY_GOV }), effectiveGates({ ext: "UC09", facts: f, gov: EMPTY_GOV }));
    }
  }
});

test("the journey gates stage (acceptanceOf) judges a Singapore use case against Singapore's set", () => {
  const uae = effectiveGates({ ext: "SG1", facts });
  const sg = effectiveGates({ ext: "SG1", facts, ruleset: rulesetForEntity(state, "SG Licensing Authority") });
  const onlySg = ids(sg).filter((g) => !ids(uae).includes(g));
  assert.ok(onlySg.length > 0, "Singapore requires a gate the UAE set does not");
  // a verdict signed with evidence for every UAE gate is accepted under UAE gates, and not accepted under Singapore's
  const run = Object.fromEntries(ids(uae).map((g) => [g, "pass" as const]));
  assert.equal(acceptanceOf(uae, "SG1", run, EMPTY_GOV).accepted, true);
  const under = acceptanceOf(sg, "SG1", run, EMPTY_GOV);
  assert.equal(under.accepted, false);
  assert.deepEqual(under.lacking.sort(), onlySg.sort());
});

test("affectedUseCases honours a per-use-case rule set", () => {
  const gov = { ...EMPTY_GOV, added: { SG1: [{ gate: "fee_accuracy", approver: "x", approver_source: "" as const, source: "task" as const, reason: "r", by: "b", at: "2026-01-01T00:00:00Z" }] } };
  assert.deepEqual(affectedUseCases([{ ext_id: "SG1", facts, ruleset: SG_IMDA }], EMPTY_GOV, gov, "fee_accuracy"), ["SG1"]);
});

// Source pin: every effectiveGates() call outside gates.ts passes a rule set, or is listed here with the reason it may not.
test("every effectiveGates call passes a ruleset (or is on the allow-list)", () => {
  const ALLOW: string[] = []; // "path:reason" for a call that may use the UAE default; none today
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p); } };
  walk("src");
  const bad: string[] = [];
  for (const f of files) {
    if (f.endsWith("src/lib/un/gates.ts")) continue;
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\beffectiveGates\(\s*\{/g)) {
      let depth = 0, i = m.index! + m[0].length - 1;
      const start = i;
      for (; i < src.length; i++) { if (src[i] === "{") depth++; else if (src[i] === "}" && --depth === 0) break; }
      if (!/\bruleset\b/.test(src.slice(start, i)) && !ALLOW.some((a) => a.startsWith(f + ":"))) bad.push(f);
    }
  }
  assert.deepEqual(bad, [], "effectiveGates() without a ruleset falls back to the UAE set: pass rulesetForEntity()/rulesetOfEntity()");
});

test("verdict engine: a UAE use case gets no rule set (today's behaviour), a Singapore one gets its own, and every env builder passes it", async () => {
  const { effectiveGates } = await import("../src/lib/un/gates.ts");
  const { verdictRuleset } = await import("../src/lib/un/entity-ruleset.ts");
  const { RULESETS, UAE_FEDERAL } = await import("../src/lib/un/rulesets.ts");
  const facts = { client_facing: true, affects_rights: false, irreversible: false };
  assert.equal(verdictRuleset(effectiveGates({ ext: "X", facts, ruleset: UAE_FEDERAL })), undefined);
  const sg = RULESETS.find((r) => r.id !== UAE_FEDERAL.id)!;
  const e = effectiveGates({ ext: "X", facts, ruleset: sg });
  assert.equal(verdictRuleset(e)?.id, sg.id);
  for (const f of ["src/app/api/admin/un/use-cases/[id]/evidence/route.ts", "src/lib/un/gates-rerun.ts", "src/app/api/admin/un/runs/[id]/adhoc/route.ts"]) {
    assert.match(readFileSync(f, "utf8"), /verdictRuleset\(/, f);
  }
});
