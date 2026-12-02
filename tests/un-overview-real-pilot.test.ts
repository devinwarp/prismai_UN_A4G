import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the overview of a use case on an uploaded SOP shows the real pilot reports; the simulated Sijil panel stays for the licensing reference and for use cases with no SOP", () => {
  const page = readFileSync("src/app/admin/federal/use-cases/[id]/page.tsx", "utf8");
  assert.match(page, /const realPilot = sopId && !usesLicensingReference\(uc\.ext_id, sopId\)/);
  assert.match(page, /\{realPilot \? \(/);
  assert.match(page, /<RealPilotSummary useCaseId=\{id\} items=\{pilotItems\}/);
  assert.match(page, /<SijilPanel/, "the Sijil panel is still there for the other use cases");
  assert.match(page, /loadPilots\(orgId, id, p\.name\)\)\[0\]/, "the newest report of each automated profile");
});

test("the summary reads the stored report itself: verdict, conclusive or not, why not, and each measure against its threshold in words", () => {
  const ui = readFileSync("src/app/admin/federal/use-cases/[id]/RealPilotSummary.tsx", "utf8");
  assert.match(ui, /data-testid="real-pilot-summary"/);
  for (const needle of ["last.report.verdict", "last.report.conclusive", "last.report.insufficient", "last.report.findings", "✓ Holds", "✕ Fails", "re-scored (version"]) assert.ok(ui.includes(needle), needle);
});
