import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nextActors } from "../src/lib/un/inbox-next.ts";
import { closesWith, INFO_KEEP_DAYS, isFinished, pendingOn, staleInfo, taskStateOf, type InboxItem } from "../src/lib/un/inbox.ts";

const item = (o: Partial<InboxItem>): InboxItem => ({
  id: "i", org_id: "o", created_at: "2026-11-26T10:00:00Z", kind: "people.position_missing", mode: "inform", letter: "I", handler: "human", status: "open", user_id: "platform",
  subject: "s", body: "b", entity: null, country: null, use_case_id: null, link: null, payload: {}, dedupe_key: "pos:UC04", attempts: 0, blocked_reason: null,
  escalate_at: null, escalated_at: null, escalated_from: null, read_at: null, resolved_at: null, resolved_by: null, created_by: "system", ...o,
});
const people: Record<string, { name: string; job_title: string | null }> = { admin: { name: "Latifa Al Mansoori", job_title: "AI Programme Director" }, platform: { name: "Hind", job_title: null } };

test("an information item names the people asked to act on the same event, and only those still open", () => {
  const info = item({ id: "a", user_id: "platform" });
  const action = item({ id: "b", user_id: "admin", mode: "action", letter: "AR", handler: "human" });
  const closed = item({ id: "c", user_id: "other", mode: "action", letter: "R", status: "done" });
  const elsewhere = item({ id: "d", user_id: "admin", mode: "action", letter: "AR", dedupe_key: "pos:UC07" });
  const open = [info, action, elsewhere].filter((i) => i.status === "open");
  const w = pendingOn(info, [...open, closed].filter((i) => i.status !== "done"), (id) => people[id]);
  assert.deepEqual(w, [{ name: "Latifa Al Mansoori", job_title: "AI Programme Director", letter: "AR", mode: "action", handler: "human", subject: "s", you: false }]);
});

test("information about something nobody is asked to do names nobody, and an action names nobody but its owner", () => {
  const info = item({});
  assert.deepEqual(pendingOn(info, [info], (id) => people[id]), []);
  const action = item({ mode: "action", letter: "AR" });
  assert.deepEqual(pendingOn(action, [action, item({ user_id: "admin", mode: "action" })], (id) => people[id]), []);
});

test("information left for more than the keep period is archived; fresh information, actions and closed items are not", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  const old = item({ id: "old", created_at: "2026-11-26T10:00:00Z" });
  const fresh = item({ id: "fresh", created_at: "2026-12-15T10:00:00Z" });
  const act = item({ id: "act", mode: "action", created_at: "2026-11-01T10:00:00Z" });
  const away = item({ id: "away", status: "dismissed", created_at: "2026-11-01T10:00:00Z" });
  assert.deepEqual(staleInfo([old, fresh, act, away], now).map((i) => i.id), ["old"]);
  assert.equal(INFO_KEEP_DAYS, 14);
});

test("the inbox offers put-all-away, restore, an archive, and who an item waits on", () => {
  const route = readFileSync("src/app/api/admin/un/inbox/route.ts", "utf8");
  assert.match(route, /act === "dismiss_all"/);
  assert.match(route, /act === "restore"/);
  assert.match(route, /waiting/);
  const view = readFileSync("src/app/admin/federal/inbox/InboxView.tsx", "utf8");
  assert.match(view, /ib\.dismissall/);
  assert.match(view, /ib\.archive/);
  assert.match(view, /ib\.waiting/);
});

test("information that was put away is not raised again by the next sweep", () => {
  const src = readFileSync("src/lib/un/inbox-store.ts", "utf8");
  assert.match(src, /i\.mode === "inform" && i\.status === "dismissed"/);
});

test("a notice that something finished names who holds the open requests of its use case, including the reader, but not position gaps", () => {
  const info = item({ id: "a", user_id: "me", kind: "targets.approved", use_case_id: "u1", dedupe_key: "targets:u1:3:approved" });
  const ask = item({ id: "b", user_id: "admin", kind: "tests.approve", mode: "approval", letter: "A", use_case_id: "u1", dedupe_key: "tests:u1:open", subject: "Tests: approval needed" });
  const mine = item({ id: "c", user_id: "me", kind: "tests.proposed", mode: "consult", letter: "C", use_case_id: "u1", dedupe_key: "tests:u1:open" });
  const gap = item({ id: "d", user_id: "platform", mode: "action", letter: "AR", use_case_id: "u1", dedupe_key: "pos:u1" });
  const other = item({ id: "e", user_id: "admin", mode: "action", letter: "AR", use_case_id: "u2", dedupe_key: "tests:u2:open" });
  const w = pendingOn(info, [info, ask, mine, gap, other], (id) => (id === "me" ? { name: "Noor", job_title: null } : people[id]));
  assert.deepEqual(w.map((x) => [x.name, x.subject, x.you]), [["Latifa Al Mansoori", "Tests: approval needed", false], ["Noor", "s", true]]);
});

test("with no open request, the next step of the use case names who does it and who decides, by the RACI table", () => {
  const holders = [{ user_id: "ea", positions: ["entity_admin" as const] }, { user_id: "own", positions: ["owner" as const] }, { user_id: "op", positions: ["operator" as const] }, { user_id: "gov", positions: ["governance_admin" as const] }, { user_id: "plat", positions: ["platform" as const] }];
  const ids = (s: Parameters<typeof nextActors>[0]) => nextActors(s, holders).map((r) => `${r.user_id}:${r.letter}`).sort();
  assert.deepEqual(ids("sop"), ["ea:AR"]);
  assert.deepEqual(ids("tests"), ["gov:A", "own:R"]);
  assert.deepEqual(ids("pilot"), ["op:R", "own:A"]);
  // only a process owner signs a verdict, so nobody else is named for it
  assert.deepEqual(ids("verdict"), ["own:A"]);
  assert.deepEqual(nextActors("verdict", holders.filter((h) => h.user_id !== "own")), []);
});

test("when one responsible person has done an action, the same request closes for the others and for its escalated copy", () => {
  const act = (id: string, user: string, o: Partial<InboxItem> = {}) => item({ id, user_id: user, mode: "action", letter: "AR", dedupe_key: "pos:UC04", kind: "people.position_missing", ...o });
  const a = act("a", "admin"), b = act("b", "deputy", { letter: "R" });
  const esc = act("e", "platform", { dedupe_key: "escalated:a", payload: { escalated_item: "a" } });
  const other = act("x", "admin", { dedupe_key: "pos:UC07" });
  const info = item({ id: "i", user_id: "viewer", dedupe_key: "pos:UC04" });
  const open = [a, b, esc, other, info];
  assert.deepEqual(closesWith(a, open).map((i) => i.id).sort(), ["b", "e"], "the other responsible person and the escalated copy, not another position and not information");
  assert.deepEqual(closesWith(esc, open).map((i) => i.id).sort(), ["a", "b"], "done by the person it was escalated to: the original and its siblings close too");
  assert.deepEqual(closesWith(item({ id: "c1", mode: "consult", letter: "C" }), [item({ id: "c2", mode: "consult", letter: "C", user_id: "z" })]), [], "a consult is each person's own answer");
  assert.deepEqual(closesWith(a, [a]), []);
});

test("the corner tag: ended tasks are completed or withdrawn, the rest are in progress, and only ended information is put away as finished", () => {
  for (const k of ["targets.approved", "tests.approved", "contract.approved", "goals.approved", "version.signed", "monitor.reinstated", "rerun.done", "pilot.filed", "info.deployed", "tuning.approved"]) assert.equal(taskStateOf(k), "completed", k);
  for (const k of ["targets.withdrawn", "version.withheld", "contract.withdrawn", "tuning.rejectd"]) assert.equal(taskStateOf(k), "withdrawn", k);
  for (const k of ["targets.proposed", "version.ready", "monitor.warned", "monitor.suspended", "people.position_missing"]) assert.equal(taskStateOf(k), "open", k);
  assert.equal(isFinished(item({ kind: "targets.approved" })), true);
  assert.equal(isFinished(item({ kind: "targets.proposed" })), false);
  assert.equal(isFinished(item({ kind: "targets.approved", status: "dismissed" })), false);
  assert.equal(isFinished(item({ kind: "targets.approved", mode: "action" })), false, "only information is put away");
});
