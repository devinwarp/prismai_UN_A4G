import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The Production page has three layouts: built-in eval set, uploaded SOP, and neither. What a use case has cost belongs on all of them.
test("every layout of the Production page shows what the use case has cost", () => {
  const page = readFileSync("src/app/admin/federal/use-cases/[id]/production/page.tsx", "utf8");
  const body = page.slice(page.indexOf("{!hasSet && (sopCerts.size > 0 || sopDeployed) ?"));
  const [sop, rest] = body.split(") : !hasSet ? (");
  const [neither, evalSet] = rest.split(") : (");
  for (const [name, layout] of [["uploaded SOP", sop], ["no eval set", neither], ["built-in eval set", evalSet]]) assert.match(layout, /<CostPanel ledger=\{ledger\} \/>/, name);
});
