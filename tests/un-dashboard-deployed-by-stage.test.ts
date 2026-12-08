import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { computeDashboard, DEFAULT_POLICY, type UnUseCaseState } from "../src/lib/un/model.ts";

const uc = (id: string, stage: string, verdict: UnUseCaseState["verdict"], compliant = true) =>
  ({ id, ext_id: id, entity: "E", quadrant: "Internal Agents", stage, verdict, compliant, description: null }) as unknown as UnUseCaseState;

test("by stage: only a use case whose stage is deployed counts, whatever verdicts the others hold", () => {
  const all = [uc("UC01", "intake", "GO_SUPERVISED"), uc("UC02", "deployed", "GO_SUPERVISED"), uc("UC03", "pilot", "GO_SUPERVISED"), uc("UC09", "deployed", "GO_SUPERVISED"), uc("UC10", "intake", null)];
  const d = computeDashboard(DEFAULT_POLICY, all, "stage");
  assert.equal(d.deployed, 2);
  assert.equal(d.deployedPct, 40);
  assert.deepEqual(d.byEntity.find((t) => t.key === "E"), { key: "E", total: 5, deployed: 2, aligned: 2 });
});

test("by stage: aligned still needs deployed, and is reported beside it", () => {
  const d = computeDashboard(DEFAULT_POLICY, [uc("A", "deployed", "GO_SUPERVISED", false), uc("B", "deployed", "GO_SUPERVISED", true), uc("C", "pilot", "GO_SUPERVISED", true)], "stage");
  assert.equal(d.deployed, 2);
  assert.equal(d.aligned, 1);
});

test("the default is still by verdict, so the staged scenarios read as before", () => {
  const all = [uc("UC01", "intake", "GO_SUPERVISED"), uc("UC02", "deployed", null)];
  assert.equal(computeDashboard(DEFAULT_POLICY, all).deployed, 1);
  assert.equal(computeDashboard(DEFAULT_POLICY, all, "verdict").deployed, 1);
});

test("the dashboard page reads deployed by stage", () => {
  assert.match(readFileSync("src/app/admin/federal/page.tsx", "utf8"), /computeDashboard\(shown, scoped, "stage"\)/);
});
