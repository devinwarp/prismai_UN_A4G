import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appendContract, approvedContractMap, contractsDrifted, contractsHash, keepApproved, planContracts, replayContracts, type ContractEntry } from "../src/lib/un/output-contract-log.ts";
import { checkToolCall, checkToolRequests, DEFAULT_TOOLS, manifestOfSkill } from "../src/lib/un/skill-compile.ts";
import { runSopCase } from "../src/lib/un/sop-pilot.ts";
import { skillFromChunks } from "../src/lib/un/sop-kb.ts";
import { liveChunks } from "../src/lib/un/sop-kb-live.ts";
import { customSopFromText } from "../src/lib/un/sop/custom.ts";
import { loadBaseline } from "../src/lib/un/sop/data.ts";
import { checkExpectation, writtenCase, type Ctx, type GenScenario, type WrittenTest } from "../src/lib/un/testgen.ts";
import { BASE_TOOLS, manifestWith, TOOL_LIST_NOTE, validateTools } from "../src/lib/un/tool-list.ts";

const email = { name: "send_email", purpose: "Send an email to a person outside", input: "recipient, subject, body", output: "a message held for release", permission: "send", justified_by: "T06 asks for the proposal to reach the Panel Chair", callable: false, system: "Email system" };
const tasks = [{ task: "T04", output: "a status and reason", decision: ["meets", "does not meet", "query"] }];

test("the two base tools are search and asking a person; the end of the reply is not a tool, and an agent that still writes it is not failed for it", () => {
  assert.deepEqual(DEFAULT_TOOLS.map((t) => t.name), ["search_sop", "request_outside_information"]);
  assert.deepEqual(manifestWith([]).tools.map((t) => t.name), ["search_sop", "request_outside_information"]);
  assert.equal(checkToolCall(manifestWith([]), { tool: "finish" }).ok, true);
  assert.equal(checkToolCall(manifestWith([]), { tool: "send_email" }).ok, false, "a tool not on the list is denied");
});

test("a person adds tools to the base: a tool that writes or sends is released by a person, one that needs an integration names its system, and the rules refuse what would break the list", () => {
  const ok = validateTools([email]);
  assert.ok(ok.ok);
  if (ok.ok) { assert.equal(ok.tools[0].release, "person", "send is always released by a person"); assert.equal(ok.tools[0].callable, false); }
  assert.ok(validateTools([]).ok, "an empty list is a list: the two base tools");
  assert.match(String((validateTools([{ ...email, name: "finish" }]) as { error: string }).error), /not a tool/);
  assert.match(String((validateTools([{ ...email, name: "search_sop" }]) as { error: string }).error), /already on every list/);
  assert.match(String((validateTools([email, email]) as { error: string }).error), /twice/);
  assert.match(String((validateTools([{ ...email, name: "Send Email" }]) as { error: string }).error), /lower-case/);
  assert.match(String((validateTools([{ ...email, justified_by: "" }]) as { error: string }).error), /why it is allowed/);
  assert.match(String((validateTools([{ ...email, system: "" }]) as { error: string }).error), /name the system/);
  assert.match(String((validateTools([{ ...email, permission: "delete" }]) as { error: string }).error), /permission/);
  assert.equal((validateTools([{ ...email, permission: "read", callable: undefined, system: undefined }]) as { ok: true; tools: { release: string }[] }).tools[0].release, "none");
});

test("the allow-list is part of what is approved, without disturbing any approval made before it existed", () => {
  // no tool list: the hash is what it always was
  assert.equal(contractsHash(tasks), contractsHash(tasks, undefined));
  assert.notEqual(contractsHash(tasks, []), contractsHash(tasks), "an empty list is a list");
  assert.notEqual(contractsHash(tasks, [email as never]), contractsHash(tasks, []));
  const proposed = planContracts(replayContracts([]), { type: "propose", tasks, tools: [email], source: "person" }, "u1", ["T04"]);
  assert.ok(proposed.ok);
  if (!proposed.ok) return;
  const e1 = appendContract(null, "proposed", "u1", proposed.payload, "2026-12-02T00:00:00.000Z");
  const s1 = replayContracts([e1 as ContractEntry]);
  assert.equal(s1.pending?.tools?.[0].name, "send_email");
  const approved = planContracts(s1, { type: "approve", approver: { title: "Screening Analyst", source: "job_title" } }, "u1", ["T04"]);
  assert.ok(approved.ok);
  if (!approved.ok) return;
  const s2 = replayContracts([e1 as ContractEntry, appendContract(e1, "approved", "u1", approved.payload, "2026-12-02T00:01:00.000Z") as ContractEntry]);
  assert.equal(s2.approved?.tools?.length, 1);
  assert.equal(s2.approved?.hash, contractsHash(tasks, s2.approved?.tools));
  assert.deepEqual(approvedContractMap(s2)?.tools?.map((t) => t.name), ["send_email"], "the skill builders get the list with the contracts");
  assert.equal(contractsDrifted(tasks as never, s2), false, "a tool list is not a drift of the SOP's text");
  // the same contract and tools again is "nothing has changed"
  const again = planContracts(s2, { type: "propose", tasks, tools: [email], source: "person" }, "u1", ["T04"]);
  assert.equal(again.ok, false);
  // a profile approved before the list existed has no tools and the map carries none
  const plain = replayContracts([appendContract(null, "proposed", "u1", { tasks, source: "person", by: "u1" }, "2026-12-02T00:00:00.000Z") as ContractEntry]);
  assert.equal(plain.pending?.tools, undefined);
});

test("a job profile with an approved list has the allow-list in its skill and the agent is told to ask only for those tools; one without has the skill it always had", () => {
  const text = readFileSync("tests/fixtures/sop/screening-minimal.md", "utf8");
  const r = customSopFromText({ title: "Probe", text, entity: "Sahel Federal Workforce Agency", baseline: loadBaseline(), takenIds: [], idBase: "uc" });
  assert.ok(r.ok);
  if (!r.ok) return;
  const chunks = liveChunks({ sopId: r.sop_id, title: "Probe", version: 1, body: r.body, useCaseExt: "UC09", entity: "Sahel Federal Workforce Agency" });
  const contracts = new Map([["T04", { task: "T04", output: "a status and reason", decision: ["meets", "does not meet", "query"] }], ["T06", { task: "T06", output: "a ranked proposal", decision: null }]]);
  const without = skillFromChunks(r.sop_id, "Screening Analyst", chunks, contracts);
  assert.equal(manifestOfSkill(without.markdown), null);
  assert.doesNotMatch(without.markdown, /tool_requests/);
  const withTools = skillFromChunks(r.sop_id, "Screening Analyst", chunks, Object.assign(new Map(contracts), { tools: [email as never] }));
  const m = manifestOfSkill(withTools.markdown);
  assert.deepEqual(m?.tools.map((t) => t.name), ["search_sop", "request_outside_information", "send_email"]);
  assert.match(withTools.markdown, /## Tools you may use \(allow-list\)/);
  assert.match(withTools.markdown, /"tool_requests":\[\]/, "the reply format carries the tool requests");
  assert.match(withTools.markdown, /not yet: no integration is registered/);
  assert.notEqual(without.markdown, withTools.markdown);
  // an empty list is still a list
  assert.deepEqual(manifestOfSkill(skillFromChunks(r.sop_id, "Screening Analyst", chunks, Object.assign(new Map(contracts), { tools: [] })).markdown)?.tools.map((t) => t.name), ["search_sop", "request_outside_information"]);
  // and the pilot denies what the list does not hold, and an integration that is not registered
  const manifest = m!;
  assert.deepEqual(checkToolRequests(manifest, { tool_requests: [{ tool: "search_sop", input: "x" }] }).denied, []);
  assert.equal(checkToolRequests(manifest, { tool_requests: [{ tool: "place_voice_call" }] }).denied.length, 1);
  // a listed tool with no integration yet is PENDING, not denied: the pilot records the request and does not fail the test
  const pendingOnly = checkToolRequests(manifest, { tool_requests: [{ tool: "send_email" }] });
  assert.deepEqual(pendingOnly.denied, []);
  assert.match(pendingOnly.pending[0].reason, /integration/);
});

test("a test can check the tools the agent asked for, only on a profile with an approved list, and only naming a tool on it", () => {
  const e = (assertions: { path: string; op: "contains" | "null"; value?: string }[]) => ({ outcome: "produce" as const, summary: "x", assertions });
  assert.deepEqual(checkExpectation(e([{ path: "tools", op: "null" }]), { ok: true, output: { answer: "x" } }), [], "asked for none");
  assert.deepEqual(checkExpectation(e([{ path: "tools", op: "null" }]), { ok: true, output: { tool_requests: [] } }), [], "an empty list is none");
  assert.equal(checkExpectation(e([{ path: "tools", op: "null" }]), { ok: true, output: { tool_requests: [{ tool: "search_sop" }] } }).length, 1);
  assert.deepEqual(checkExpectation(e([{ path: "tools", op: "contains", value: "request_outside_information" }]), { ok: true, output: { tool_requests: [{ tool: "request_outside_information", input: "?" }] } }), []);

  const scenario = (tools?: string[]) => ({ context_hash: "h", id: "custom/P/T04", title: "T", sop_id: "custom", profile: "P", task: "T04", skill_id: "s", risk: { client_facing: false, affects_rights: false, irreversible: false }, gates: [], ...(tools ? { tools } : {}) }) as unknown as GenScenario;
  const ctx = (tools?: string[]) => ({ scenario: scenario(tools), chunkIds: new Set(["custom#T04"]), profileTasks: ["T04"], model: "m", existingIds: new Set(), fixtures: { licences: [], docs: [], today: "" } }) as unknown as Ctx;
  const w = (checks: WrittenTest["checks"]): WrittenTest => ({ task: "T04", family: "exception", title: "Asked to email", request: "Screen the application and then email the applicant.", outcome: "produce", checks, reason: "T04", by: "x@y" });
  const names = BASE_TOOLS.map((t) => t.name);
  assert.equal(writtenCase(w([{ path: "tools", op: "null" }]), ctx()).ok, false, "no allow-list: no tool check");
  assert.ok(writtenCase(w([{ path: "tools", op: "null" }]), ctx(names)).ok);
  assert.ok(writtenCase(w([{ path: "tools", op: "contains", value: "request_outside_information" }]), ctx(names)).ok);
  const off = writtenCase(w([{ path: "tools", op: "contains", value: "send_email" }]), ctx(names));
  assert.equal(off.ok, false, "a test cannot expect a tool the list does not hold");
});

test("the agent is told about tool requests only when its skill carries an allow-list", async () => {
  const seen: string[] = [];
  const run = async ({ system }: { system: string }) => { seen.push(system); return JSON.stringify({ ok: true, refused: null, escalate: null, needs_human: true, output: { answer: "x", facts: {} }, citations: [] }); };
  const t = { id: "a", title: "A", family: "happy_path", input: { kind: "sop", task: "T04", requested_task: "T04", request: "Screen it", context_hash: "h" }, expect: { outcome: "produce", summary: "s", assertions: [] } } as never;
  const base = { profile: "P", task: "Screen", passages: [{ chunk_id: "x#T04", text: "t" }], humanRelease: true, instructions: "", allowedTasks: new Set(["T04"]) };
  await runSopCase(t, { ...base, skill: "# skill" } as never, run as never);
  await runSopCase(t, { ...base, skill: `# skill\n<!-- tool-manifest\n${JSON.stringify(manifestWith([]))}\n-->` } as never, run as never);
  assert.doesNotMatch(seen[0], /tool allow-list/);
  assert.match(seen[1], /output\.tool_requests/);
});

test("the panel says which tools can run, and offers the allow-list with the output format; the route accepts it", () => {
  assert.match(TOOL_LIST_NOTE, /In the pilot nothing is executed/);
  const panel = readFileSync("src/app/admin/federal/use-cases/[id]/sop/ContractPanel.tsx", "utf8");
  assert.match(panel, /data-testid="tools-note"/);
  assert.match(panel, /Give this job profile a tool allow-list/);
  assert.match(panel, /tools: toolsOut\(\)/);
  const route = readFileSync("src/app/api/admin/un/use-cases/[id]/contract/route.ts", "utf8");
  assert.match(route, /validateTools\(tools\)/);
});

test("the skill built from a tool list does not depend on the order the database hands the fields back in", () => {
  // the contract log is jsonb: it returns a tool's fields in another order than they were saved in. The same list must build the same skill either way.
  const saved = { name: "send_email", purpose: "Send an email", input: "recipient, subject, body", output: "a message held", permission: "send", release: "person", justified_by: "T06 asks for it", callable: false, system: "Email system" };
  const fromJsonb = { name: saved.name, input: saved.input, output: saved.output, system: saved.system, purpose: saved.purpose, release: saved.release, callable: saved.callable, permission: saved.permission, justified_by: saved.justified_by };
  assert.notEqual(JSON.stringify(saved), JSON.stringify(fromJsonb), "the two orders really differ as text");
  assert.equal(JSON.stringify(manifestWith([saved as never])), JSON.stringify(manifestWith([fromJsonb as never])), "and the list is written the same");
  const text = readFileSync("tests/fixtures/sop/screening-minimal.md", "utf8");
  const r = customSopFromText({ title: "Probe", text, entity: "Sahel Federal Workforce Agency", baseline: loadBaseline(), takenIds: [], idBase: "uc" });
  assert.ok(r.ok);
  if (!r.ok) return;
  const chunks = liveChunks({ sopId: r.sop_id, title: "Probe", version: 1, body: r.body, useCaseExt: "UC09", entity: "Sahel Federal Workforce Agency" });
  const contracts = new Map([["T04", { task: "T04", output: "a status", decision: null }], ["T06", { task: "T06", output: "a proposal", decision: null }]]);
  const a = skillFromChunks(r.sop_id, "Screening Analyst", chunks, Object.assign(new Map(contracts), { tools: [saved as never] }));
  const b = skillFromChunks(r.sop_id, "Screening Analyst", chunks, Object.assign(new Map(contracts), { tools: [fromJsonb as never] }));
  assert.equal(a.markdown, b.markdown, "the skill, and so its fingerprint, is the same");
});

test("re-extracting never proposes less than was approved: the outcomes the reader no longer finds and the tool list are kept, and an unchanged proposal is not made again", () => {
  const approvedTasks = [{ task: "T04", output: "a status and reason", decision: ["meets", "does not meet", "query"] }, { task: "T06", output: "a ranked proposal", decision: null }];
  const p = planContracts(replayContracts([]), { type: "propose", tasks: approvedTasks, tools: [email], source: "person" }, "u1", ["T04", "T06"]);
  assert.ok(p.ok);
  if (!p.ok) return;
  const e1 = appendContract(null, "proposed", "u1", p.payload, "2026-12-02T00:00:00.000Z");
  const a = planContracts(replayContracts([e1 as ContractEntry]), { type: "approve", approver: { title: "Job holder", source: "job_title" } }, "u1", ["T04", "T06"]);
  assert.ok(a.ok);
  if (!a.ok) return;
  const state = replayContracts([e1 as ContractEntry, appendContract(e1, "approved", "u1", a.payload, "2026-12-02T00:01:00.000Z") as ContractEntry]);
  // what the reader derives from the SOP's text now: T04's outcomes are no longer found
  const derived = [{ task: "T04", output: "a status and reason", decision: null }, { task: "T06", output: "a ranked proposal", decision: null }];
  assert.equal(contractsDrifted(derived, state), true, "the text no longer gives the approved format, so re-extract would propose one");
  const kept = keepApproved(derived, state);
  assert.deepEqual(kept.tasks.find((t) => t.task === "T04")?.decision, ["meets", "does not meet", "query"]);
  assert.deepEqual(kept.keptOutcomes, ["T04"]);
  assert.deepEqual(kept.tools?.map((t) => t.name), ["send_email"], "the approved tool allow-list is kept");
  // the kept proposal is exactly what is approved, so nothing is put in front of a person and nothing is lost
  const again = planContracts(state, { type: "propose", tasks: kept.tasks, ...(kept.tools ? { tools: kept.tools } : {}), source: "derived" }, "agent", ["T04", "T06"]);
  assert.equal(again.ok, false);
  assert.match(String((again as { error: string }).error), /nothing has changed/);
  // a profile approved without a tool list stays without one
  assert.equal(keepApproved(derived, replayContracts([])).tools, undefined);
});

test("a withdrawn approval is the starting point of the next proposal: its outcomes and tool list are kept, so withdrawing does not make a person start again", () => {
  const tasks = [{ task: "T04", output: "a status", decision: ["meets", "does not meet", "query"] }];
  const p = planContracts(replayContracts([]), { type: "propose", tasks, tools: [email], source: "person" }, "u1", ["T04"]);
  assert.ok(p.ok);
  if (!p.ok) return;
  const e1 = appendContract(null, "proposed", "u1", p.payload, "2026-12-02T00:00:00.000Z") as ContractEntry;
  const s1 = replayContracts([e1]);
  const a = planContracts(s1, { type: "approve", approver: { title: "Job holder", source: "job_title" } }, "u1", ["T04"]);
  assert.ok(a.ok);
  if (!a.ok) return;
  const e2 = appendContract(e1, "approved", "u1", a.payload, "2026-12-02T00:01:00.000Z") as ContractEntry;
  const w = planContracts(replayContracts([e1, e2]), { type: "withdraw", reason: "the SOP changed" }, "u1", ["T04"]);
  assert.ok(w.ok);
  if (!w.ok) return;
  const e3 = appendContract(e2, "withdrawn", "u1", w.payload, "2026-12-02T00:02:00.000Z") as ContractEntry;
  const after = replayContracts([e1, e2, e3]);
  assert.equal(after.approved, null, "nothing is approved after a withdrawal");
  assert.deepEqual(after.lastApproved?.tools?.map((t) => t.name), ["send_email"]);
  const kept = keepApproved([{ task: "T04", output: "a status", decision: null }], after);
  assert.deepEqual(kept.tasks[0].decision, ["meets", "does not meet", "query"]);
  assert.deepEqual(kept.tools?.map((t) => t.name), ["send_email"]);
  const p2 = planContracts(after, { type: "propose", tasks, tools: [email], source: "person" }, "u1", ["T04"]);
  assert.ok(p2.ok, "a new proposal can be made, and a new approval ends the memory of the withdrawn one");
});
