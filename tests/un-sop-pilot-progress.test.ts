import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { callsTheModel, heartbeat, minutesLeft, QUIET_MS, span, tally, titleOf } from "../src/lib/un/sop-pilot-progress.ts";
import type { SopPilotResult } from "../src/lib/un/sop-pilot.ts";

const res = (o: Partial<SopPilotResult> & { status: SopPilotResult["status"]; passed: boolean }): SopPilotResult =>
  ({ id: "t", title: "t", requestedTask: "T1", hardFailure: false, differences: [], failedChecks: [], citations: [], ...o }) as SopPilotResult;

test("a title loses the generator's model tag and nothing else", () => {
  assert.equal(titleOf("[generated eu.anthropic.claude-opus-5-5] Vacancy request without a position number is returned"), "Vacancy request without a position number is returned");
  assert.equal(titleOf("  [generated deepseek/deepseek-v4.1-flash]   T08 request to set a salary "), "T08 request to set a salary");
  assert.equal(titleOf("Plain title with [brackets] inside"), "Plain title with [brackets] inside");
  assert.equal(titleOf("[only a tag]"), "[only a tag]", "never an empty title");
});

test("the tally counts every finished test once: passed, failed, blocked as expected, no answer", () => {
  const t = tally([
    res({ status: "passed", passed: true }), res({ status: "passed", passed: true }), res({ status: "failed", passed: false }),
    res({ status: "blocked_by_sijil", passed: true }), res({ status: "blocked_by_sijil", passed: false }), res({ status: "error", passed: false }),
  ]);
  assert.deepEqual(t, { done: 6, passed: 2, failed: 2, blockedAsExpected: 1, unavailable: 1 });
  assert.equal(t.passed + t.failed + t.blockedAsExpected + t.unavailable, t.done);
  assert.deepEqual(tally([]), { done: 0, passed: 0, failed: 0, blockedAsExpected: 0, unavailable: 0 });
});

test("a heartbeat says how long the run has gone and how long it has been quiet, and calls a stall only after a minute", () => {
  const start = Date.parse("2026-12-01T20:42:15Z");
  const live = heartbeat({ startedAt: "2026-12-01T20:42:15Z", updatedAt: "2026-12-01T20:44:46Z", now: start + 156_000 });
  assert.deepEqual(live, { running: "2m 36s", updated: "5s", quiet: false });
  assert.equal(heartbeat({ startedAt: "2026-12-01T20:42:15Z", updatedAt: undefined, now: start + 30_000 }).quiet, false, "a batch in flight is not a stall");
  assert.equal(heartbeat({ startedAt: "2026-12-01T20:42:15Z", updatedAt: undefined, now: start + QUIET_MS + 1 }).quiet, true);
  assert.equal(span(3_900_000), "1h 5m");
  assert.equal(span(-5), "0s");
});

test("the time left counts only the tests that call the model, and only for the first round of a baseline", () => {
  const cases = [...Array(10)].map((_, i) => ({ family: i < 4 ? "authority" : "happy_path" })); // 4 authority (free), 6 model tests
  const done = (n: number) => [...Array(n)].map(() => res({ status: "passed", passed: true }));
  assert.equal(callsTheModel({ family: "authority" }), false);
  assert.equal(callsTheModel({ family: "exception" }), true);
  const base = { mode: "pilot", startedAt: "2026-12-01T20:00:00Z", cases, roundNo: 1 };
  const t0 = Date.parse("2026-12-01T20:00:00Z");
  // 4 authority + 3 model tests done after 3 minutes: 1 minute per model test, 3 model tests left
  assert.equal(minutesLeft({ ...base, now: t0 + 180_000, results: done(7) }), 3);
  assert.equal(minutesLeft({ ...base, now: t0 + 60_000, results: done(5) }), null, "fewer than three model tests done: too early to say");
  assert.equal(minutesLeft({ ...base, mode: "tune", now: t0 + 180_000, results: done(7) }), null);
  assert.equal(minutesLeft({ ...base, roundNo: 2, now: t0 + 180_000, results: done(7) }), null);
  assert.equal(minutesLeft({ ...base, cases: undefined, now: t0 + 180_000, results: done(7) }), null);
});

test("the pilot screen shows the tally, the heartbeat and clean titles, and offers Resume only after a real stall", () => {
  const ui = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx", "utf8");
  assert.match(ui, /data-testid="pilot-tally"/);
  assert.match(ui, /data-testid="pilot-heartbeat"/);
  assert.match(ui, /\{canControl && quiet && <button/, "Resume appears after a minute of quiet, not at once");
  assert.doesNotMatch(ui, /waiting for the server to continue/);
  assert.match(ui, /titleOf\(c\.title\)/);
});
