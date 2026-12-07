import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { clearPlans, fuse, parsePlan, plannerPrompt, referencedChunks, retrieveTaskPassages, withReferences, type ChunkLike } from "../src/lib/un/retrieval-plan.ts";

const id = (t: string) => `custom-uploaded-sop-v1#${t}`;
const chunk = (t: string, text: string, topics: string[] = []): ChunkLike => ({ chunk_id: id(t), text, topics });
const T02 = chunk("T02", "T02. Publish the advertisement. Steps: build it from the approved job description and section 6; the open period is fixed (see S5). If the request fails, return to T01.");
const S6 = chunk("S6", "6. Grade table. G5: band 11,000 to 15,000, minimum 3 years. G7: band 18,000 to 25,000, minimum 5 years.");
const S5 = chunk("S5", "5. Open period. An advertisement is open 14 calendar days.");
const T01 = chunk("T01", "T01. Open the vacancy. Needs a position number and budget approval.");
const S7 = chunk("S7", "7. Controls. 1. Only the approving officer approves an exception.", ["controls"]);
const S9 = chunk("S9", "9. Escalation. A declined offer goes to the approving officer.", ["escalation"]);
const NOISE = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => chunk(`D${n}`, `Document ${n}. Candidate Mariam, vacancy VAC-${n}, received on a Sunday.`));
const ALL = [chunk("S1", "1. Purpose of this SOP."), chunk("S2", "2. Scope."), chunk("S3", "3. Roles."), T01, T02, S5, S6, S7, S9, ...NOISE];
const task = { id: "T02", title: "Publish the advertisement" };
const tails = (ps: { chunk_id: string }[]) => ps.map((p) => p.chunk_id.split("#")[1]);

test("a passage that names another brings it along: section 6, S5 and T01, never itself", () => {
  const refs = referencedChunks(ALL, [T02.text], new Set([T02.chunk_id]));
  assert.deepEqual(tails(refs), ["S6", "S5", "T01"]);
  assert.deepEqual(referencedChunks(ALL, ["nothing here"]), []);
  assert.equal(referencedChunks(ALL, [T02.text], new Set(), 2).length, 2, "at most the limit");
});

test("fusion keeps what ranks well for any query", () => {
  const out = fuse([[T01, T02, S5], [S6, T02]], 3).map((c) => c.chunk_id.split("#")[1]);
  assert.equal(out[0], "T02", "in both lists");
  assert.ok(out.includes("S6"));
});

test("a plan is two to four short distinct queries; anything else is no plan", () => {
  assert.deepEqual(parsePlan(JSON.stringify({ queries: ["G5 salary band", "g5 salary band", "advertisement open period", "who approves an exception", "a fifth query", "x"] })), ["G5 salary band", "advertisement open period", "who approves an exception", "a fifth query"]);
  assert.deepEqual(parsePlan("not json"), []);
  assert.deepEqual(parsePlan(JSON.stringify({ queries: "no" })), []);
  assert.deepEqual(parsePlan(JSON.stringify({ queries: [] })), []);
  const p = plannerPrompt({ task, taskText: T02.text, sections: ["S6 Grade table"], request: "Please publish VAC-6120 for Mariam" });
  assert.match(p.system, /SOP's own words/);
  assert.match(p.system, /Do not invent figures/);
  assert.match(p.user, /Grade table/);
});

// the search of the case's own request finds noise that shares its narrative words, not the table: the bug seen in the pilot
const narrative = async (q: string) => (q.includes("VAC-6120") ? [...NOISE.slice(0, 6), T02] : q.includes("salary band") ? [S6] : q.includes("exception") ? [S9, S7] : []);

test("the table the task points to is shown even when the request's own words never find it", async () => {
  const r = await retrieveTaskPassages({ chunks: ALL, task, request: "Please publish VAC-6120 for Mariam, received Sunday", search: narrative });
  assert.ok(tails(r.passages).includes("S6"), `shown: ${tails(r.passages).join(",")}`);
  assert.equal(r.plan.used, false, "no planner was given");
  assert.equal(tails(r.passages)[0], "T02", "the task's own passage comes first");
});

test("the plan finds what no reference names, merged with the case's own search", async () => {
  clearPlans();
  const hidden = chunk("D4", "Document 4. The salary band for each grade is in the table.");
  const chunks = [...ALL.filter((c) => c !== T02), chunk("T02", "T02. Publish the advertisement. Build it from the approved job description."), S6];
  let calls = 0;
  const plan = async () => { calls++; return JSON.stringify({ queries: ["G5 salary band", "who approves an exception"] }); };
  const r = await retrieveTaskPassages({ chunks, task, request: "Please publish VAC-6120 for Mariam, received Sunday", search: narrative, plan, scope: "v1" });
  assert.ok(tails(r.passages).includes("S6"), "found by the planned query, not by the request");
  assert.ok(tails(r.passages).includes("S9"));
  assert.deepEqual(r.plan, { used: true, queries: ["G5 salary band", "who approves an exception"] });
  void hidden;
  // run again (another round or repetition): the same plan, no second call
  const again = await retrieveTaskPassages({ chunks, task, request: "Please publish VAC-6120 for Mariam, received Sunday", search: narrative, plan, scope: "v1" });
  assert.equal(calls, 1);
  assert.equal(again.plan.cached, true);
  assert.deepEqual(tails(again.passages), tails(r.passages), "the same passages every time");
});

test("when the plan cannot be made the case still runs on its own query and the references, and the failure is recorded", async () => {
  clearPlans();
  const fail = await retrieveTaskPassages({ chunks: ALL, task, request: "VAC-6120", search: narrative, plan: async () => { throw new Error("model down"); }, scope: "v2" });
  assert.equal(fail.plan.used, false);
  assert.match(fail.plan.error ?? "", /model down/);
  assert.ok(tails(fail.passages).includes("S6"), "the references still apply");
  const junk = await retrieveTaskPassages({ chunks: ALL, task, request: "VAC-6120 again", search: narrative, plan: async () => "prose", scope: "v2" });
  assert.match(junk.plan.error ?? "", /no usable query/);
  // a search that cannot run is an error, not a quiet downgrade
  await assert.rejects(retrieveTaskPassages({ chunks: ALL, task, request: "r", search: async () => { throw new Error("vectors required"); } }), /vectors required/);
});

test("the passages are capped and keep the controls and the escalation passage", async () => {
  const r = await retrieveTaskPassages({ chunks: ALL, task, request: "VAC-6120", search: narrative, cap: 6 });
  assert.equal(r.passages.length, 6);
  const wide = await retrieveTaskPassages({ chunks: ALL, task, request: "VAC-6120", search: narrative });
  assert.ok(tails(wide.passages).includes("S7") && tails(wide.passages).includes("S9"));
});

test("the agent's own search gets the passages its best hits refer to, after the hits", () => {
  const hits = [{ chunk: T02 as never, score: 1 }, { chunk: T01 as never, score: 0.5 }];
  const out = withReferences(hits, ALL as never);
  assert.deepEqual(out.slice(0, 2), hits);
  assert.ok(out.slice(2).every((h) => h.score === 0));
  assert.ok(out.some((h) => h.chunk.chunk_id.endsWith("#S6")));
});

test("every retrieval for a model goes through the shared module, and it names no use case", () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f)) files.push(p); } };
  walk("src");
  const direct = files.filter((f) => /\bsearchSop(Required|ForAgent)\(/.test(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/")).sort();
  assert.deepEqual(direct, ["src/lib/un/retrieval-plan.ts", "src/lib/un/sop-kb.ts", "src/lib/un/sop-test-context.ts"], "no other code searches for a model: it goes through retrieval-plan");
  const read = (p: string) => readFileSync(p, "utf8");
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /serveSopCase\(\{\s*test, tasks, profile: scope\.profile, sopId: suite\.sopId, contextHash: suite\.context\.hash,[^}]*\bplanner\b/, "the pilot serves every case with the plan");
  assert.match(read("src/lib/un/sop-serve.ts"), /taskRetrievalRequired\(a\.sopId, task, test\.input\.request, a\.planner, a\.contextHash\)/, "and the shared serve function retrieves with it");
  assert.doesNotMatch(route, /taskPassagesRequired/);
  assert.match(read("src/lib/un/react-sop.ts"), /retrieveForAgent\(sopId, q/);
  assert.match(read("src/lib/un/sop-test-context.ts"), /referencedChunks\(chunks/, "the lines the tests are written against follow references too");
  assert.doesNotMatch(read("src/lib/un/retrieval-plan.ts"), /UC\d{2}|Recruitment|Onboarding|Screening|HR Approving|Coordinator/);
});
