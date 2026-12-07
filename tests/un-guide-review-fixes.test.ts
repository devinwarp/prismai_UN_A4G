import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Defects an independent review found in the Guide and the use log. The database paths cannot run offline, so these pin the fixes in the source.
const read = (p: string) => readFileSync(p, "utf8");

test("pilot_report says passed or did not pass: un_pilot_reports.pass is a boolean, never printed as 'true/5'", () => {
  const src = read("src/lib/un/guide-exec.ts");
  assert.doesNotMatch(src, /\$\{r\.pass\}\s*\/\s*\$\{r\.runs\}/);
  assert.match(src, /passed" : "did not pass"/);
});

test("a double submit is not reported as 'limit reached': a clash on (user, seq) reads the tail again and retries once", () => {
  const src = read("src/lib/un/guide-store.ts");
  assert.match(src, /retried = false/);
  assert.match(src, /if \(retried\) return false;/);
  assert.match(src, /await lastLogRow\(orgId, userId\);/);
});

test("the use log reads the newest 1000 rows of the week, ordered, so the daily cap and the chain check never see an arbitrary slice", () => {
  assert.match(read("src/lib/un/use-events-store.ts"), /\.gte\("at", [^)]*\)[^;]*\.order\("seq", \{ ascending: false \}\)\.limit\(1000\)/);
});

// Found in the live smoke test: "how did the last pilot go?" answered "No pilot run yet" because pilot_status needed a profile name the model cannot know.
import { validate } from "../src/lib/un/guide.ts";
const UC = "352a33d4-a9da-48b5-ab3e-fecd023209b5";

test("pilot_status needs no profile (it then reports every profile); a bad profile is still refused; run tools still need one", () => {
  assert.equal(validate("pilot_status", { use_case_id: UC }).ok, true);
  assert.equal(validate("pilot_status", { use_case_id: UC, profile: "Licensing Front-Desk Officer" }).ok, true);
  assert.equal(validate("pilot_status", { use_case_id: UC, profile: "<script>alert(1)</script>" }).ok, false);
  assert.equal(validate("review_failures", { use_case_id: UC }).ok, false);
  assert.equal(validate("start_pilot", { use_case_id: UC }).ok, false);
});

test("without a profile pilot_status lists the use case's profiles with a narrow read, never the whole job rows", () => {
  const src = readFileSync("src/lib/un/guide-exec.ts", "utf8");
  assert.match(src, /from\("un_sop_pilot_jobs"\)\.select\("profile, started_at"\)/);
});
