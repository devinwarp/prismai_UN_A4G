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
