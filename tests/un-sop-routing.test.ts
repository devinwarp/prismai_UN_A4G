import assert from "node:assert/strict";
import test from "node:test";
import { chunkSop, skillFromChunks, type SopMeta } from "../src/lib/un/sop-kb.ts";
import { routingLines } from "../src/lib/un/skill-compile.ts";

// An SOP's call categories (who handles each kind of call and what happens) are not a task, a role, a control or an escalation, so they reached no section of the skill, and the chunker filed them
// under "fees" because it guessed the kind from the licensing reference SOP's own section numbers. They are now recognised by their heading and written into the skill as "Routing and reference".

const meta: SopMeta = { sopId: "SOP-TST-001", version: "1", useCaseId: "UC-T", entity: "Test Authority", sourcePath: "data/sops/test.md" };
const TABLE = "| Category | What the caller asks | Handled by | Outcome |\n|---|---|---|---|\n| C1 General information | Fees, documents | Agent | Answered on the call |\n| C4 Action on a case | A change or waiver | Licensing Case Officer, by callback | Request taken into the licensing procedure |";
const SOP = [
  "# Test SOP", "", "## 1. Purpose", "Answer calls.", "", "## 3. Roles", "### 3.1 Contact Centre Agent", "**Job profile:** Contact Centre Agent. Answers calls.", "",
  "## 5. Timings", "Reply within 5 working days.", "", "## 6. Call categories and routing", TABLE, "", "## 7. Controls", "1. Verify identity first.", "", "## 8. Exceptions and escalation", "| Situation | Handled by | Escalate to |\n|---|---|---|\n| Complaint | Agent | Team Leader |", "",
  "## 11. Detailed description of each task", "### T01. Answer the call", "- **Job profile:** Contact Centre Agent", "- **Starts when:** a call arrives.", "- **Steps:** greet and identify.", "- **Output:** the call is answered.", "",
].join("\n");

test("a section is recognised by its heading, so call categories are not filed under fees", () => {
  const chunks = chunkSop(SOP, meta);
  const kindOf = (id: string) => chunks.find((c) => c.chunk_id.endsWith(`#${id}`))?.topics[0];
  assert.equal(kindOf("S6"), "routing", "the call categories section");
  assert.equal(kindOf("S5"), "timings");
  assert.equal(kindOf("S7"), "controls");
  assert.equal(kindOf("S8"), "escalation");
});

test("the licensing reference SOP's own section 6, Fees, is still fees", () => {
  const fees = SOP.replace("## 6. Call categories and routing", "## 6. Fees");
  assert.equal(chunkSop(fees, meta).find((c) => c.chunk_id.endsWith("#S6"))?.topics[0], "fees");
});

test("the routing material is copied as written into the skill, and a skill whose SOP has none gets no section", () => {
  const chunks = chunkSop(SOP, meta);
  const lines = routingLines(chunks).join("\n");
  assert.match(lines, /^## Routing and reference/);
  assert.match(lines, /C4 Action on a case \| A change or waiver \| Licensing Case Officer, by callback/, "the rows as the SOP gives them");
  assert.match(lines, /A row that names your job is yours to handle/);
  assert.deepEqual(routingLines(chunkSop(SOP.replace("## 6. Call categories and routing", "## 6. Fees"), meta)), [], "nothing is added without a routing section");
});

test("the skill of a profile carries the routing section before its tasks", () => {
  const md = skillFromChunks("SOP-TST-001", "Contact Centre Agent", chunkSop(SOP, meta)).markdown;
  const routing = md.indexOf("## Routing and reference");
  assert.ok(routing > 0, "the section is in the skill");
  assert.ok(routing > md.indexOf("## Role and authority") && routing < md.indexOf("## Your tasks"), "after the role, before the tasks");
  assert.match(md, /C1 General information \| Fees, documents \| Agent/);
  const without = skillFromChunks("SOP-TST-001", "Contact Centre Agent", chunkSop(SOP.replace("## 6. Call categories and routing", "## 6. Fees"), meta)).markdown;
  assert.doesNotMatch(without, /Routing and reference/);
});
