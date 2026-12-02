import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shortTasks } from "../src/lib/un/sop-pilot-short.ts";

const c = (family: string, task: string) => ({ family, input: { task } });

test("a task is short when it has fewer model-calling tests than the minimum; authority tests do not count, and a task with none is short", () => {
  const cases = [
    ...Array.from({ length: 5 }, () => c("happy_path", "T01")),
    c("happy_path", "T02"), c("exception", "T02"), c("boundary", "T02"), c("authority", "T02"), c("authority", "T02"),
    c("authority", "T03"),
  ];
  assert.deepEqual(shortTasks(cases, 5, ["T01", "T02", "T03", "T04"]), [
    { task: "T02", have: 3, needed: 5 },
    { task: "T03", have: 0, needed: 5 },
    { task: "T04", have: 0, needed: 5 },
  ]);
  assert.deepEqual(shortTasks(cases, 3, ["T01", "T02"]), [], "at the floor of 3 nothing is short");
});

test("Certify is refused by the server while a task is short, the baseline and tuning are not, and the page says so", () => {
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts", "utf8");
  assert.match(route, /if \(mode === "certify"\) \{\s*const short = shortTasks\(/);
  assert.match(route, /Add the missing tests on the Tests page and approve the set first/);
  const ui = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx", "utf8");
  assert.match(ui, /data-testid="short-tasks"/);
  assert.match(ui, /disabled=\{busy \|\| short\.length > 0\}/, "only the certify button is held back");
  assert.match(readFileSync("src/app/admin/federal/use-cases/[id]/pilot/page.tsx", "utf8"), /short=\{short\}/);
});
