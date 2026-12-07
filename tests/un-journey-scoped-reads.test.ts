import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Every page of a use case loads its journey. Each of the nine reads used to take the whole organization's rows (several MB per page, thousands of times a day,
// 11 GB of Supabase egress in a month). They must stay scoped to the use cases asked about.
const src = readFileSync("src/lib/un/journey-store.ts", "utf8");
const block = src.slice(src.indexOf("export async function loadJourneyDetails"), src.indexOf("const sopOf = new Map"));

test("loadJourneyDetails reads only the requested use cases", () => {
  assert.match(block, /const ids = ucs\.map\(\(u\) => u\.id\)/);
  const reads = block.split("\n").filter((l) => /^\s+db\.from\("un_/.test(l));
  assert.equal(reads.length, 9, "nine bulk reads");
  for (const l of reads) assert.match(l, /\.in\("use_case_id", ids\)/, `unscoped read: ${l.trim().slice(0, 60)}`);
});
