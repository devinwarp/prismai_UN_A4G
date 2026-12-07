import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { can, ACTIONS, ROLES, type RoleId } from "../src/lib/un/authz.ts";
import { AR } from "../src/lib/un/i18n/dict.ts";
import type { Target } from "../src/lib/un/targets.ts";
import { appendUse, activeOfficers, feedbackProblem, MIN_OFFICERS, observe, operatorsOf, replayUse, verifyUse, WEEK_MS, type UseEntry } from "../src/lib/un/use-events.ts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const H = 3600 * 1000;

/** A chain from [kind, officer, msAgo, extra] rows, oldest first. */
function chain(rows: [("reply" | "accept" | "reject"), string, number, Record<string, unknown>?][]): UseEntry[] {
  const out: UseEntry[] = [];
  for (const [kind, user_id, ago, extra] of rows) out.push(appendUse(out.at(-1) ?? null, kind, user_id, at(ago), { user_id, ...extra }));
  return out;
}

test("chain: links hold, and a changed entry, a gap or a swapped order is found", () => {
  const log = chain([["reply", "u1", 3 * H], ["accept", "u1", 2 * H, { reply_seq: 1 }], ["reply", "u2", H]]);
  assert.deepEqual(verifyUse(log), { ok: true });
  assert.deepEqual(verifyUse(log.slice(1)), { ok: true }, "a window that starts mid-chain is checked inside itself");
  const edited = log.map((e, i) => (i === 1 ? { ...e, payload: { ...e.payload, user_id: "u9" } } : e));
  assert.deepEqual(verifyUse(edited), { ok: false, broken_seq: 2, reason: "entry was changed after it was written" });
  const flagged = log.map((e, i) => (i === 0 ? { ...e, payload: { ...e.payload, synthetic: true } } : e));
  assert.equal(verifyUse(flagged).ok, false, "the synthetic flag is covered by the hash");
  assert.equal(verifyUse([log[0], log[2]]).ok, false);
});

test("replay: counts replies, accepts and rejects, and the accept rate is accepted over answered", () => {
  const rows: Parameters<typeof chain>[0] = [];
  for (let i = 0; i < 20; i++) rows.push(["reply", `u${i % 5}`, (30 - i) * H]);
  for (let i = 1; i <= 10; i++) rows.push([i <= 7 ? "accept" : "reject", `u${(i - 1) % 5}`, 5 * H, { reply_seq: i, reason: "no" }]);
  const f = replayUse(chain(rows), NOW);
  assert.deepEqual([f.replies, f.accepted, f.rejected, f.decided, f.acceptRate, f.officers, f.insufficient], [20, 7, 3, 10, 0.7, 5, false]);
  assert.equal(replayUse([], NOW).acceptRate, null);
});

test("weekly active: the window is the 7 days up to now, edges included at now and excluded at exactly 7 days", () => {
  const log = chain([["reply", "old", WEEK_MS + H], ["reply", "edge", WEEK_MS], ["reply", "in", WEEK_MS - 1], ["reply", "now", 0], ["reply", "future", -H]]);
  assert.deepEqual(activeOfficers(log, NOW), ["in", "now"]);
  assert.equal(replayUse(log, NOW).replies, 2);
});

test("synthetic rows are left out unless asked for, in every figure", () => {
  const log = chain([["reply", "real", H], ["reply", "fake1", H, { synthetic: true }], ["reply", "fake2", H, { synthetic: true }], ["accept", "fake1", H, { synthetic: true, reply_seq: 2 }]]);
  assert.deepEqual(activeOfficers(log, NOW), ["real"]);
  assert.deepEqual(activeOfficers(log, NOW, true), ["fake1", "fake2", "real"]);
  assert.deepEqual([replayUse(log, NOW).replies, replayUse(log, NOW).accepted], [1, 0]);
  assert.deepEqual([replayUse(log, NOW, true).replies, replayUse(log, NOW, true).accepted], [3, 1]);
});

test("insufficient_data: under 5 officers or under 20 replies, whichever is lacking", () => {
  const many = (officers: number, replies: number) => chain(Array.from({ length: replies }, (_, i) => ["reply", `u${i % officers}`, H] as [string, string, number]) as never);
  assert.equal(replayUse(many(MIN_OFFICERS - 1, 40), NOW).insufficient, true);
  assert.equal(replayUse(many(MIN_OFFICERS, 19), NOW).insufficient, true);
  assert.equal(replayUse(many(MIN_OFFICERS, 20), NOW).insufficient, false);
});

test("observe: a go-live G1 target is met exactly at its value, for min and for max; pilot targets are ignored; G2 is not measured here", () => {
  const t = (id: string, o: Partial<Target>): Target => ({ id, statement: id, comparator: "min", value: 60, unit: "percent", measured_by: "go_live", evidence: "x", ...o });
  const w = (active: number) => ({ active, operators: 10, insufficient: false });
  const status = (target: Target, active: number) => observe([target], w(active))[0].status;
  assert.equal(status(t("M-G1", {}), 6), "met");
  assert.equal(status(t("M-G1", {}), 5), "not_met");
  assert.equal(status(t("M-G1", { comparator: "max" }), 6), "met");
  assert.equal(status(t("M-G1", { comparator: "max" }), 7), "not_met");
  assert.equal(observe([t("M-G1", {})], w(6))[0].observed, 60);
  assert.equal(observe([t("M-G1", { measured_by: "pilot" })], w(9)).length, 0);
  assert.equal(status(t("M-G2", { value: 100 }), 10), "not_measured");
  assert.equal(status(t("M-G3", { unit: "count" }), 10), "not_measured");
  assert.equal(observe([t("M-G1", {})], { active: 6, operators: 10, insufficient: true })[0].status, "insufficient_data");
  assert.equal(observe([t("M-G1", {})], { active: 0, operators: 0, insufficient: false })[0].status, "insufficient_data");
});

test("feedback rules: only the officer who got the reply, once per reply, and a reason to reject", () => {
  const log = chain([["reply", "u1", 3 * H], ["reply", "u2", 2 * H], ["accept", "u1", H, { reply_seq: 1 }]]);
  const p = (f: Partial<Parameters<typeof feedbackProblem>[1]>) => feedbackProblem(log, { reply_seq: 2, kind: "accept", user_id: "u2", ...f });
  assert.equal(p({}), null);
  assert.match(p({ user_id: "u1" }) ?? "", /Only the officer who received/);
  assert.match(p({ reply_seq: 1, user_id: "u1" }) ?? "", /already been rated/);
  assert.match(p({ reply_seq: 9 }) ?? "", /not found/);
  assert.match(p({ kind: "reject" }) ?? "", /Say why/);
  assert.match(p({ kind: "reject", reason: "   " }) ?? "", /Say why/);
  assert.equal(p({ kind: "reject", reason: "fee wrong" }), null);
  assert.match(p({ kind: "escalate" }) ?? "", /Accept or Reject/);
  assert.match(p({ kind: "reject", reason: "x".repeat(301) }) ?? "", /at most/);
  assert.match(p({ reply_seq: 3 }) ?? "", /not found/, "an accept is not a reply");
});

test("agent.use: operator, entity admin and process owner may; no other role, and a viewer never", () => {
  const ctx = { use_case_id: "uc", entity: "Marsa", country: "UAE" };
  const may = ROLES.filter((r) => can({ legacyRole: null, assignments: [{ role: r, scope: { kind: "org" } }] }, "agent.use", ctx).ok).sort();
  assert.deepEqual(may, ["entity_admin", "operator", "process_owner"]);
  assert.equal(can({ legacyRole: "viewer", assignments: [] }, "agent.use", ctx).ok, false);
  assert.equal(ACTIONS["agent.use"].scoped, true);
  assert.equal(can({ legacyRole: null, assignments: [{ role: "operator", scope: { kind: "use_case", use_case_id: "other" } }] }, "agent.use", ctx).ok, false, "a role held for another use case does not reach this one");
});

test("operatorsOf: live operator roles that reach the use case, once each", () => {
  const ctx = { use_case_id: "uc", entity: "Marsa", country: "UAE" };
  const row = (user_id: string, role: RoleId, scope: Parameters<typeof can>[0]["assignments"][0]["scope"]) => ({ user_id, assignment: { role, scope } });
  assert.deepEqual(operatorsOf([
    row("a", "operator", { kind: "use_case", use_case_id: "uc" }), row("a", "operator", { kind: "org" }), row("b", "operator", { kind: "entity", entity: "Marsa" }),
    row("c", "operator", { kind: "use_case", use_case_id: "other" }), row("d", "process_owner", { kind: "org" }),
  ], ctx), ["a", "b"]);
});

test("the Use route is off unless PRISM_USE=1, the pilot route calls the shared serve function, and the panel is hidden when off", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  assert.match(read("src/lib/un/use-flag.ts"), /PRISM_USE === "1"/);
  for (const f of ["src/app/api/admin/un/use-cases/[id]/use/route.ts", "src/app/api/admin/un/use/feedback/route.ts", "src/app/admin/federal/use-cases/[id]/use/page.tsx"]) assert.match(read(f), /if \(!prismUseOn\(\)\) (return notFound\(\)|notFound\(\))/, f);
  assert.match(read("src/app/admin/federal/use-cases/[id]/production/page.tsx"), /prismUseOn\(\) && sopDeployed && <UsabilityPanel/);
  const pilot = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  const use = read("src/app/api/admin/un/use-cases/[id]/use/route.ts");
  for (const src of [pilot, use]) assert.match(src, /import \{ serveSopCase \} from "@\/lib\/un\/sop-serve"/);
  for (const src of [pilot, use]) assert.match(src, /serveSopCase\(\{/);
  assert.doesNotMatch(pilot, /runSopCase\(|taskRetrievalRequired\(/, "the pilot no longer builds the call inline");
  assert.match(read("src/lib/un/sop-serve.ts"), /runSopCase\(test,/);
});

test("the use log SQL is its own file, says NOT APPLIED and how to roll back, and guards update and delete with the shared functions", () => {
  const sql = readFileSync("supabase/un-use-events.sql", "utf8");
  assert.match(sql, /NOT APPLIED/);
  assert.match(sql, /drop table public\.un_use_events/);
  assert.match(sql, /un_log_no_update/);
  assert.match(sql, /un_log_no_delete/);
  assert.match(sql, /unique \(use_case_id, seq\)/);
  assert.match(sql, /enable row level security/);
  assert.doesNotMatch(readFileSync("supabase/schema.sql", "utf8"), /un_use_events/);
});

test("Arabic: every string of the Use page and the usability panel has an Arabic text with the same placeholders", () => {
  const src = ["src/app/admin/federal/use-cases/[id]/use/page.tsx", "src/app/admin/federal/use-cases/[id]/use/UseAgent.tsx", "src/app/admin/federal/use-cases/[id]/UsabilityPanel.tsx"].map((f) => readFileSync(f, "utf8")).join("\n");
  const keys = new Set([...src.matchAll(/\bk=\{?[`"]((?:use|up)\.[\w.]+)/g)].map((m) => m[1]).filter((k) => !k.endsWith(".")));
  for (const s of ["met", "not_met", "insufficient_data", "not_measured"]) keys.add(`up.s.${s}`);
  assert.ok(keys.size >= 30, `found ${keys.size} keys`);
  assert.deepEqual([...keys].filter((k) => !AR[k]), []);
  const bad: string[] = [];
  for (const m of src.matchAll(/\bk="([^"]+)"\s+en="([^"]*)"/g)) {
    const want = [...m[2].matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join();
    const got = [...(AR[m[1]] ?? "").matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join();
    if (want !== got) bad.push(m[1]);
  }
  assert.deepEqual(bad, []);
});
