import assert from "node:assert/strict";
import test from "node:test";
import type { Blocker } from "../src/lib/un/release-gate.ts";
import { releaseTagSummary } from "../src/lib/un/release-tag.ts";

const b = (code: Blocker["code"], profile?: string): Blocker => ({ code, profile, message: `${profile ?? "use case"}: ${code}` });

test("no blockers: nothing for the profile and nothing for the use case", () => {
  const s = releaseTagSummary([], "HR Approving Officer");
  assert.equal(s.total, 0);
  assert.deepEqual([s.mine, s.others, s.general, s.blockedProfiles], [[], [], [], []]);
});

test("a blocker is the profile's when it names it, another profile's when it names another, and the use case's when it names none", () => {
  const s = releaseTagSummary([b("goals_unapproved", "HR"), b("no_pilot", "Onboarding"), b("no_pilot", "Screening"), b("no_targets")], "HR");
  assert.deepEqual(s.mine.map((x) => x.code), ["goals_unapproved"]);
  assert.deepEqual(s.others.map((x) => x.profile), ["Onboarding", "Screening"]);
  assert.deepEqual(s.general.map((x) => x.code), ["no_targets"]);
  assert.equal(s.total, 4);
});

test("the list reads the profile's own blockers first, then the use case's, then the other profiles'", () => {
  const s = releaseTagSummary([b("no_pilot", "Onboarding"), b("no_targets"), b("goals_unapproved", "HR"), b("threshold_failed", "HR")], "HR");
  assert.deepEqual(s.ordered.map((x) => `${x.profile ?? "-"}:${x.code}`), ["HR:goals_unapproved", "HR:threshold_failed", "-:no_targets", "Onboarding:no_pilot"]);
  assert.equal(s.ordered.length, s.total);
});

test("a profile with several blockers is listed once among the blocked profiles, in the order it first appears", () => {
  const s = releaseTagSummary([b("no_pilot", "Onboarding"), b("threshold_failed", "Screening"), b("goals_unapproved", "Onboarding")], "HR");
  assert.deepEqual(s.blockedProfiles, ["Onboarding", "Screening"]);
  assert.equal(s.mine.length, 0);
});

test("with no profile chosen every profile blocker counts as another profile's", () => {
  const s = releaseTagSummary([b("no_pilot", "HR"), b("no_targets")], null);
  assert.equal(s.mine.length, 0);
  assert.deepEqual(s.blockedProfiles, ["HR"]);
  assert.equal(s.total, 2);
});

test("the profile's own blockers do not appear among the others", () => {
  const s = releaseTagSummary([b("stale_set", "HR"), b("stale_params", "HR")], "HR");
  assert.equal(s.mine.length, 2);
  assert.equal(s.others.length, 0);
  assert.deepEqual(s.blockedProfiles, []);
});
