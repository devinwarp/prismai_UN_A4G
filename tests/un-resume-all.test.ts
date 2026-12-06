import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { failureText, readReply } from "../src/lib/un/http-reply.ts";
import { MODE_WORDS, planResume, type ResumeProbe } from "../src/lib/un/run-all.ts";

const read = (f: string) => readFileSync(f, "utf8");

// ---- the error page of the platform, read as what it is ------------------------------------------------------------------------------------------------

test("an error page from the platform is named as one, never shown as a JSON parse error; the route's own message and a 200 without a body still work", async () => {
  const page = await readReply(new Response("An error occurred with your deployment", { status: 504 }), "Could not load the Pilot.");
  assert.equal(page.ok, false);
  assert.match(page.message, /The server returned an error page \(HTTP 504\)/);
  assert.match(page.message, /a run on the server is not lost/);
  assert.doesNotMatch(page.message, /not valid JSON|Unexpected token/);
  const html = await readReply(new Response("<!DOCTYPE html><html>bad gateway</html>", { status: 502 }), "x");
  assert.match(html.message, /HTTP 502/);
  const own = await readReply(new Response(JSON.stringify({ error: "Approve the test set on the Tests page first." }), { status: 409 }), "x");
  assert.equal(own.message, "Approve the test set on the Tests page first.");
  assert.equal(own.ok, false);
  const fine = await readReply<{ job: null }>(new Response(JSON.stringify({ job: null }), { status: 200 }), "x");
  assert.equal(fine.ok, true);
  assert.equal(fine.message, "");
  assert.deepEqual(fine.body, { job: null });
  const empty = await readReply(new Response("", { status: 200 }), "x");
  assert.deepEqual([empty.ok, empty.message, empty.body], [true, "", {}], "an empty success is not an error");
  assert.equal(failureText(400, JSON.stringify({ nope: 1 }), "The fallback"), "The fallback", "JSON with no message gets the fallback");
  assert.equal(failureText(404, "", "Not found here"), "Not found here");
});

// ---- resuming every run where it left off ---------------------------------------------------------------------------------------------------------------------

const p = (profile: string, state: ResumeProbe["state"], over: Partial<ResumeProbe> = {}): ResumeProbe => ({ profile, state, job_id: `job-${profile}`, mode: "certify", done: 120, total: 147, ...over });

test("a stalled run is resumed, one stopped on its limit is continued by someone who may raise it, and the rest are left alone with the reason", () => {
  const plan = planResume([p("A", "stalled", { mode: "tune", done: 20, total: 49 }), p("B", "budget"), p("C", "going", { mode: "pilot" }), p("D", "stopped"), p("E", "failed", { message: "The model did not answer." }), p("F", "finished"), p("G", "changed", { message: "The approved tests changed since this run started: start it again." }), p("H", "no_run", { job_id: undefined })], true);
  assert.equal(plan.actions, 2);
  const by = Object.fromEntries(plan.rows.map((r) => [r.profile, r]));
  assert.deepEqual([by.A.action, by.A.jobId], ["drive", "job-A"]);
  assert.match(by.A.text, /tuning run stopped moving at 20 of 49: it will be resumed from there/);
  assert.deepEqual([by.B.action, by.B.jobId], ["continue", "job-B"]);
  assert.match(by.B.text, /certify run stopped on its call limit at 120 of 147/);
  for (const k of ["C", "D", "E", "F", "G", "H"]) assert.equal(by[k].action, null, `${k} is left alone`);
  assert.match(by.C.text, /baseline is still going/);
  assert.match(by.D.text, /stopped by a person/);
  assert.match(by.E.text, /failed: The model did not answer\. A failed run is started again, not resumed/);
  assert.match(by.F.text, /finished: nothing to resume/);
  assert.match(by.G.text, /start it again/);
  assert.match(by.H.text, /no run yet/);
});

test("a run stopped on its call limit is not continued for someone who may not raise limits, and the plan names who can", () => {
  const plan = planResume([p("A", "budget"), p("B", "stalled")], false);
  assert.equal(plan.actions, 1);
  assert.equal(plan.rows[0].action, null);
  assert.match(plan.rows[0].text, /process owner, entity admin or governance admin has to continue it/);
  assert.equal(plan.rows[1].action, "drive");
  assert.equal(planResume([], true).actions, 0);
  assert.equal(MODE_WORDS.resume.all, "Resume every run that stopped");
});

test("the route reads the latest run for a resume plan, leaves a moving run alone, says when what the run ran on has changed, and the screens read every answer through the safe reader", () => {
  const route = read("src/app/api/admin/un/use-cases/[id]/pilot/sop/route.ts");
  assert.match(route, /"continue", "resume_plan"\]/);
  assert.match(route, /body\.action === "start" \|\| body\.action === "resume_plan" \? undefined : body\.job_id/, "the latest run, not a named one");
  assert.match(route, /if \(body\.action === "resume_plan" && !row\) return NextResponse\.json\(\{ ok: true, state: "no_run" \}\)/);
  const block = route.slice(route.indexOf('if (body.action === "resume_plan") {'), route.indexOf('if (body.action === "stop") {'));
  assert.match(block, /state: "stopped"/);
  assert.match(block, /state: "failed"/);
  assert.match(block, /state: "going"/);
  assert.match(block, /now - Date\.parse\(job\.updatedAt \?\? job\.startedAt\) < 30_000/);
  assert.match(block, /job\.contextHash === suite\.context\.hash && job\.skillHash === suite\.skill\.sha256 && job\.testHash === suite\.testHash/);
  assert.match(block, /state: job\.status === "budget" \? "budget" : "stalled"/);
  assert.doesNotMatch(block, /changeSopPilot|schedule\(|chatCompletion/, "a plan changes nothing and calls no model");
  const ctl = read("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx");
  assert.match(ctl, /import \{ readReply \} from "@\/lib\/un\/http-reply"/);
  assert.equal((ctl.match(/readReply</g) ?? []).length >= 3, true, "the request, the poll and the first load");
  assert.doesNotMatch(ctl, /\(await response\.json\(\)\) as Delivery/, "no bare JSON parse of the Pilot answer");
  const panel = read("src/app/admin/federal/use-cases/[id]/pilot/RunAllPanel.tsx");
  for (const id of ["all-resume"]) assert.match(panel, new RegExp(`testid: "${id}"`));
  for (const id of ["run-all-resume-plan", "run-all-resume-go"]) assert.match(panel, new RegExp(`data-testid="${id}"`));
  assert.match(panel, /action: "resume_plan"/);
  assert.match(panel, /action: rows\[i\]\.action, profile: rows\[i\]\.profile, job_id: rows\[i\]\.jobId/);
  assert.match(panel, /you can close this page or move between the profiles, and each profile shows its own progress/);
  for (const f of ["src/lib/un/http-reply.ts", "src/lib/un/run-all.ts", "src/app/admin/federal/use-cases/[id]/pilot/RunAllPanel.tsx"]) assert.doesNotMatch(read(f), /UC\d{2}|Recruitment|Onboarding|Screening Analyst|HR Approving|Coordinator/, f);
});
