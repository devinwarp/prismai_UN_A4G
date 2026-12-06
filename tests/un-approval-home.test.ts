import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TABS } from "../src/lib/un/use-case-tabs.ts";

const read = (f: string) => readFileSync(f, "utf8");
const D = "src/app/admin/federal/use-cases/[id]";

test("an SOP use case has no Tuning tab (its page only redirected to the Pilot page); a use case with a built-in eval set keeps it", () => {
  assert.ok(TABS.some((t) => t.id === "tuning"), "the tab list itself is unchanged, so a use case with an eval set still has it");
  const tabs = read(`${D}/UseCaseTabs.tsx`);
  assert.match(tabs, /TABS\.filter\(\(t\) => !hide\.includes\(t\.id\)\)/);
  const layout = read(`${D}/layout.tsx`);
  assert.match(layout, /const sopOnly = !!sopId && !usesLicensingReference\(uc\.ext_id, sopId\) && evalSetFor\(uc\.ext_id\)\.length === 0/);
  assert.match(layout, /hide=\{sopOnly \? \["tuning"\] : \[\]\}/);
});

test("the approval of an SOP use case is on the Production page: the stage link opens it there, and it shows the decision form, the signed state, or what is missing", () => {
  const tuning = read(`${D}/tuning/page.tsx`);
  assert.match(tuning, /redirect\(stage === "approval" \? `\/admin\/federal\/use-cases\/\$\{id\}\/production#approval` : `\/admin\/federal\/use-cases\/\$\{id\}\/pilot#sop-pilot`\)/);
  const prod = read(`${D}/production/page.tsx`);
  assert.match(prod, /id="approval"/);
  assert.match(prod, /data-testid="sop-approval"/);
  assert.match(prod, /import \{ ApproveForm \} from "\.\.\/tuning\/TuningControls"/);
  assert.match(prod, /approval === "ready"/);
  assert.match(prod, /mayApprove \?/);
  assert.match(prod, /Nothing is certified and waiting for a decision yet/);
  assert.match(prod, /Approved\{signer \? ` by \$\{signer\}` : ""\}/);
  // the deploy button still needs the approval and a met pilot
  assert.match(prod, /canDeploy=\{approved && release\.ok\}/);
  // the journey bar's approval stage is the link that now lands there
  assert.match(read("src/app/admin/federal/_components/JourneyBar.tsx"), /approval: "\/tuning\?stage=approval"/);
});

test("the release panel points to where the approval and the deploy are, not to a page that redirects", () => {
  const panel = read(`${D}/ReleasePanel.tsx`);
  assert.match(panel, /production#approval/);
  assert.doesNotMatch(panel, /approve it on the Tuning page/);
});
