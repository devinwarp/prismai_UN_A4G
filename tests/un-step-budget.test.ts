import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BATCH_SIZE, batchSizeFor, SLOW_MEMORY, STEP_BUDGET_MS, stepOutcome, withinBudget } from "../src/lib/un/step-budget.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const after = <T>(ms: number, v: T) => sleep(ms).then(() => v);

test("work that finishes inside the budget is all kept, and the step does not wait for the budget to end", async () => {
  const t0 = Date.now();
  const r = await withinBudget([after(5, "a"), after(10, "b"), after(15, "c")], Date.now() + 2000);
  assert.deepEqual(r, { done: ["a", "b", "c"], deferred: 0 });
  assert.ok(Date.now() - t0 < 500, "it returned when the work finished, not when the budget ended");
});

test("a test that does not finish is left for the next step, and so is everything after it (results are kept by position)", async () => {
  const t0 = Date.now();
  const r = await withinBudget([after(5, "a"), after(600, "slow"), after(5, "c")], Date.now() + 80);
  assert.deepEqual(r.done, ["a"], "only the tests before the first gap are kept");
  assert.equal(r.deferred, 2);
  assert.ok(Date.now() - t0 < 400, "the step stopped waiting at the budget, long before the slow test");
  const none = await withinBudget([after(600, "slow"), after(5, "b")], Date.now() + 60);
  assert.deepEqual(none, { done: [], deferred: 2 });
  assert.deepEqual(await withinBudget([], Date.now() + 10), { done: [], deferred: 0 });
});

test("an error from a test that finished before the gap is raised as before; one after the gap is not", async () => {
  await assert.rejects(withinBudget([after(5, "a"), Promise.reject(new Error("model refused")), after(5, "c")], Date.now() + 500), /model refused/);
  const late = await withinBudget([after(5, "a"), after(600, "slow"), Promise.reject(new Error("after the gap"))], Date.now() + 80);
  assert.deepEqual(late.done, ["a"]);
});

test("the budget is a deadline, not a duration: a budget already spent keeps only what has finished", async () => {
  const r = await withinBudget([Promise.resolve("ready"), after(100, "later")], Date.now() - 1);
  assert.deepEqual(r.done, ["ready"]);
  assert.equal(r.deferred, 1);
});

test("what a step did decides the next: progress, a slower step, or an error that names the test", () => {
  // a full batch: back towards normal
  assert.deepEqual(stepOutcome({ batch: 3, done: 3, size: 3, slowSteps: 0 }), { kind: "progress", slowSteps: 0 });
  // some finished, some not: the next steps go one test at a time, and stay so for a few good steps
  assert.deepEqual(stepOutcome({ batch: 3, done: 1, size: 3, slowSteps: 0 }), { kind: "progress", slowSteps: SLOW_MEMORY });
  assert.deepEqual(stepOutcome({ batch: 1, done: 1, size: 1, slowSteps: SLOW_MEMORY }), { kind: "progress", slowSteps: SLOW_MEMORY - 1 });
  assert.deepEqual(stepOutcome({ batch: 1, done: 1, size: 1, slowSteps: 1 }), { kind: "progress", slowSteps: 0 });
  // none finished in a batch: try one at a time with the whole budget
  assert.deepEqual(stepOutcome({ batch: 3, done: 0, size: 3, slowSteps: 0 }), { kind: "slower", slowSteps: SLOW_MEMORY });
  // none finished although it was alone: stop, with a reason, instead of retrying for ever
  assert.deepEqual(stepOutcome({ batch: 1, done: 0, size: 1, slowSteps: SLOW_MEMORY }), { kind: "stuck" });
  assert.equal(batchSizeFor(undefined), BATCH_SIZE);
  assert.equal(batchSizeFor(0), BATCH_SIZE);
  assert.equal(batchSizeFor(2), 1);
});

// The whole loop, with real timers at a small scale: a model that is slow under load is waited out and the run finishes; one that cannot answer a test stops the run with a reason. Before, both stalled.
async function simulate(cost: (batchLength: number, index: number) => number, count: number, budgetMs: number) {
  let i = 0, slow: number | undefined = 0, steps = 0;
  const sizes: number[] = [];
  while (i < count) {
    if (++steps > 500) return { stalled: true, steps, i, sizes };
    const size = batchSizeFor(slow);
    const batch = Array.from({ length: Math.min(size, count - i) }, (_, k) => i + k);
    sizes.push(batch.length);
    const r = await withinBudget(batch.map((idx) => after(cost(batch.length, idx), idx)), Date.now() + budgetMs);
    const o = stepOutcome({ batch: batch.length, done: r.done.length, size, slowSteps: slow });
    if (o.kind === "stuck") return { stuck: i, steps, sizes };
    if (o.kind === "slower") { slow = o.slowSteps; continue; }
    i += r.done.length; slow = o.slowSteps;
  }
  return { finished: true, steps, sizes };
}

test("a model that is slow only under load: the run still finishes (it did not before: it stalled)", async () => {
  // a test takes 10 ms alone but 90 ms when three run together; the step budget is 50 ms
  const r = await simulate((n) => (n === 1 ? 10 : 90), 9, 50);
  assert.equal(r.finished, true, JSON.stringify(r));
  assert.ok(r.sizes.includes(1) && r.sizes.includes(3), "it went to single tests after the slow batch, and tried a batch again later");
});

test("a model that answers every test in time is never slowed: batches of three throughout", async () => {
  const r = await simulate(() => 5, 9, 50);
  assert.deepEqual(r.sizes, [3, 3, 3]);
  assert.equal(r.finished, true);
});

test("a test that cannot answer even alone stops the run with the test named, after a bounded number of steps", async () => {
  const r = await simulate((n, idx) => (idx === 4 ? 400 : 5), 9, 50);
  assert.equal(r.stuck, 4, "it names the test it was stuck on");
  assert.ok(r.steps < 12);
});

test("the pilot route uses the budget: it ends before the function's limit, the plan and the tuner are bounded, and a stuck test is an error with a reason", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts", "utf8");
  const limit = Number(/export const maxDuration = (\d+);/.exec(route)?.[1]);
  assert.ok(STEP_BUDGET_MS + 8_000 <= limit * 1000, `the budget (${STEP_BUDGET_MS}) leaves room to save inside the function limit (${limit}s)`);
  assert.match(route, /const stepStart = Date\.now\(\);/);
  assert.match(route, /withinBudget\(batch\.map/);
  assert.match(route, /stepStart \+ STEP_BUDGET_MS\), keep\)/);
  assert.match(route, /batchSizeFor\(job\.slowSteps\)/);
  assert.match(route, /stepOutcome\(\{ batch: batch\.length, done: m\.result\.done\.length, size, slowSteps: job\.slowSteps \}\)/);
  assert.match(route, /even on its own\. Check the model, then start the run again/);
  assert.match(route, /timeoutMs: 8_000, maxTokens: 500, seed: 11/, "the query plan cannot use up the step");
  assert.match(route, /Math\.min\(55_000, stepStart \+ STEP_BUDGET_MS - Date\.now\(\)\)/, "a tuner call never waits past the budget");
  assert.match(route, /Date\.now\(\) - stepStart < STEP_BUDGET_MS - 25_000/, "the tuner's one retry is made only if there is time for it");
  assert.doesNotMatch(route, /settleAll/, "the step no longer waits for every test whatever it takes");
  assert.match(readFileSync("src/lib/un/sop-pilot.ts", "utf8"), /slowSteps\?: number;/);
});
