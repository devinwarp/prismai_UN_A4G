import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultManifest, manifestOfSkill } from "../src/lib/un/skill-compile.ts";

test("a skill copied from an unstructured SOP has no tool allow-list; a compiled one carries its list", () => {
  assert.equal(manifestOfSkill("# skill\nplain text, no manifest"), null);
  const compiled = `# skill\n<!-- tool-manifest\n${JSON.stringify(defaultManifest())}\n-->`;
  assert.deepEqual(manifestOfSkill(compiled)?.tools.map((t) => t.name), ["search_sop", "request_outside_information", "finish"]);
});

test("the front end says so where it matters: the Tests page, the Pilot page and the SOP page, with the way to fix it", () => {
  const notice = readFileSync("src/app/admin/federal/use-cases/[id]/ToolListNotice.tsx", "utf8");
  assert.match(notice, /data-testid="tool-list-missing"/);
  assert.match(notice, /No tool allow-list is assigned to/);
  assert.match(notice, /sop#sop-structure/, "links to the structuring step");
  assert.match(notice, /approved again/, "says what structuring does to approved tests");
  for (const page of ["tests/page.tsx", "pilot/page.tsx"]) assert.match(readFileSync(`src/app/admin/federal/use-cases/[id]/${page}`, "utf8"), /<ToolListNotice /);
  const sop = readFileSync("src/app/admin/federal/use-cases/[id]/sop/SopStructure.tsx", "utf8");
  assert.match(sop, /no tool allow-list assigned/);
  assert.match(sop, /No job profile of this SOP has a tool allow-list yet/);
});
