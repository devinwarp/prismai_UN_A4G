import assert from "node:assert/strict";
import test from "node:test";
import { checkExpectation, writtenCase, type Ctx, type GenScenario, type WrittenTest } from "../src/lib/un/testgen.ts";
import { normaliseChecks } from "../src/lib/un/testgen-focus.ts";

test("a yes/no field is checked with the operators true and false: `eq true` as a value or as text becomes the operator, so a revised test can pass", () => {
  assert.deepEqual(normaliseChecks([{ path: "ok", op: "eq", value: true }]), [{ path: "ok", op: "true" }]);
  assert.deepEqual(normaliseChecks([{ path: "ok", op: "eq", value: "true" }]), [{ path: "ok", op: "true" }], "the text a form hands over");
  assert.deepEqual(normaliseChecks([{ path: "needs_human", op: "eq", value: "false" }]), [{ path: "needs_human", op: "false" }]);
  assert.deepEqual(normaliseChecks([{ path: "ok", op: "ne", value: true }]), [{ path: "ok", op: "false" }]);
  assert.deepEqual(normaliseChecks([{ path: "ok", op: "true", value: "true" }]), [{ path: "ok", op: "true" }], "a value left on an operator that takes none is dropped");
  assert.deepEqual(normaliseChecks([{ path: "output.answer", op: "eq", value: "true" }]), [{ path: "output.answer", op: "eq", value: "true" }], "text fields are left alone");
  const twice = normaliseChecks(normaliseChecks([{ path: "ok", op: "eq", value: true }]));
  assert.deepEqual(twice, [{ path: "ok", op: "true" }]);
  // and the result passes the agent's yes/no, which the text "true" never did
  const e = { outcome: "produce" as const, summary: "x", assertions: normaliseChecks([{ path: "ok", op: "eq", value: "true" }]) as never };
  assert.deepEqual(checkExpectation(e, { ok: true, output: {} }), []);
  const broken = { outcome: "produce" as const, summary: "x", assertions: [{ path: "ok", op: "eq" as const, value: "true" }] };
  assert.equal(checkExpectation(broken, { ok: true, output: {} }).length, 1, "what the revision used to save");
});

test("a person's written test is saved with the operator, whatever the form handed over", () => {
  const scenario = { context_hash: "h", id: "custom/P/T01", title: "T", sop_id: "custom", profile: "P", task: "T01", skill_id: "s", risk: { client_facing: true, affects_rights: true, irreversible: true }, gates: [{ id: "ai_disclosure", label: "AI disclosure", testable: true }] } as unknown as GenScenario;
  const ctx = { scenario, chunkIds: new Set(["custom#T01"]), profileTasks: ["T01"], model: "m", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } } as unknown as Ctx;
  const w: WrittenTest = { task: "T01", family: "happy_path", title: "Opened", request: "Please open the vacancy with everything attached.", outcome: "produce", checks: [{ path: "ok", op: "eq", value: "true" }, { path: "output.answer", op: "contains", value: "opened" }], reason: "T01", by: "x@y" };
  const r = writtenCase(w, ctx);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.case.expect.assertions.find((a) => a.path === "ok"), { path: "ok", op: "true" });
});
