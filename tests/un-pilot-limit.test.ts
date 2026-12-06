import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { can, type Assignment, type RoleId, type Subject } from "../src/lib/un/authz.ts";
import { DEFAULT_DAY_CALLS, DEFAULT_RUN_CALLS, MAX_DAY_CALLS, MAX_RUN_CALLS, plannedRunCalls, raisedLimits } from "../src/lib/un/sop-pilot-budget.ts";

const base = { run: DEFAULT_RUN_CALLS, day: DEFAULT_DAY_CALLS };

test("a person can raise the limits of a run, up to a ceiling, and never lower them", () => {
  const r = raisedLimits(base, { run: 300, day: 900 });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual([r.limits, r.raised], [{ run: 300, day: 900 }, true]);
  // asking for less than what is in force keeps what is in force
  const lower = raisedLimits(base, { run: 50, day: 100 });
  assert.ok(lower.ok && !lower.raised);
  if (lower.ok) assert.deepEqual(lower.limits, base);
  // nothing asked is nothing changed
  const none = raisedLimits(base, {});
  assert.ok(none.ok && !none.raised);
  // the day's limit is never below the run's
  const day = raisedLimits(base, { run: 800 });
  assert.ok(day.ok);
  if (day.ok) assert.deepEqual(day.limits, { run: 800, day: 800 });
  // a ceiling on each, and whole numbers only
  const high = raisedLimits(base, { run: MAX_RUN_CALLS + 1 });
  assert.ok(!high.ok && /above 2,000/.test(high.error));
  assert.ok(!raisedLimits(base, { day: MAX_DAY_CALLS + 1 }).ok);
  assert.ok(!raisedLimits(base, { run: 12.5 }).ok);
  assert.ok(!raisedLimits(base, { run: "many" }).ok);
  assert.ok(!raisedLimits(base, { run: -4 }).ok);
});

test("the run the screen refused (a tuning run of 49 tests and 5 rounds) fits under the limit it asks for, with the query plans counted", () => {
  const need = plannedRunCalls("tune", 49, 5);
  assert.equal(need, 49 * 2 + 4 * (49 * 2 + 1), "every test run counts its own call and its query plan: the screen said 249, then 298, and a real run needs about this");
  assert.ok(need > DEFAULT_RUN_CALLS && need <= MAX_RUN_CALLS);
  const r = raisedLimits(base, { run: need, day: need });
  assert.ok(r.ok && r.limits.run >= need);
});

test("raising the limit is for the process owner, the entity admin and the governance admin, not the operator", () => {
  const s = (role: RoleId): Subject => ({ legacyRole: null, assignments: [{ role, scope: { kind: "org" } } as Assignment] });
  const at = { use_case_id: "uc", entity: "E", country: "C" };
  for (const role of ["process_owner", "entity_admin", "governance_admin"] as RoleId[]) assert.equal(can(s(role), "pilot.limit", at).ok, true, role);
  for (const role of ["operator", "test_author", "viewer"] as RoleId[]) assert.equal(can(s(role), "pilot.limit", at).ok, false, role);
  // an entity admin reaches only the use cases of their entity and country
  const own: Subject = { legacyRole: "employee", assignments: [{ role: "entity_admin", scope: { kind: "entity", entity: "E", country: "C" } }] };
  assert.equal(can(own, "pilot.limit", at).ok, true);
  assert.equal(can(own, "pilot.limit", { ...at, entity: "Other" }).ok, false);
});

test("the pilot route checks the permission, applies the ceiling, records who raised it, and says what a refused run needs", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts", "utf8");
  assert.match(route, /who\.decide\("pilot\.limit"\)/);
  assert.match(route, /raisedLimits\(inForce, \{ run: body\.limit_run, day: body\.limit_day \}\)/);
  assert.match(route, /limitsRaised: \{ by: who\.email \?\? who\.id, at: new Date\(\)\.toISOString\(\), from: inForce \}/);
  assert.match(route, /limit_needed: need/);
  assert.match(route, /const limits = raised\.limits;/);
  // the permission is asked only when a limit is asked for: an ordinary start needs no more than before
  assert.match(route, /const asked = body\.limit_run !== undefined \|\| body\.limit_day !== undefined;/);
});

test("the Pilot page offers the button to those who may raise the limit, and tells the others who can", () => {
  const ui = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx", "utf8");
  assert.match(ui, /data-testid="raise-limit"/);
  assert.match(ui, /Raise the limit to \{need\.calls\} calls and start/);
  assert.match(ui, /data-testid="limits-panel"/);
  assert.match(ui, /data-testid="raise-limit-ask"/);
  assert.match(ui, /limit_run: need\.calls/);
  assert.match(ui, /job\.limitsRaised \?/);
  assert.match(readFileSync("src/app/admin/federal/use-cases/[id]/pilot/page.tsx", "utf8"), /mayRaise=\{perms\.can\("pilot\.limit", id\)\}/);
  // a client screen: it imports the pure budget module only
  assert.equal(readFileSync("src/lib/un/sop-pilot-budget.ts", "utf8").match(/^import /gm), null);
  // it is for every use case: nothing here names one
  assert.doesNotMatch(readFileSync("src/lib/un/sop-pilot-budget.ts", "utf8"), /UC\d{2}|Recruitment|Onboarding|Screening|HR Approving|Coordinator/);
});
