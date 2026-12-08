import assert from "node:assert/strict";
import { test } from "node:test";
import { runDemo } from "../scripts/demo.ts";

test("npm run demo: S1 to S4 match their expected verdicts, chains verify, tamper is caught", async () => {
  const { ok, text } = await runDemo();
  assert.ok(ok, text);
  assert.match(text, /BROKEN at tr_\d{6}/);
  assert.doesNotMatch(text, /MISMATCH/);
});
