import { NextResponse } from "next/server";
import { bad, forbidden, notFound, requirePermission } from "@/lib/api-auth";
import { isUuid } from "@/lib/un/model";
import { loadUseCase } from "@/lib/un/sijil-store";
import { appendTestLog, loadTestLog, requiredFor } from "@/lib/un/test-set-store";
import { appendTest, plan, replayTestSet, verifyTest } from "@/lib/un/test-sets";
import { metered } from "@/lib/un/cost";
import { loadPilots } from "@/lib/un/pilot-store";
import { countImport, mapImport, parseTestsMd } from "@/lib/un/test-import";
import { loadSkillVersionLog } from "@/lib/un/skill-version-store";
import { replaySkillVersions } from "@/lib/un/skill-versions";
import { applyRepair, casesToWrite, collectOldTests, countVerdicts, parseRepair, planRefresh, repairPrompt, type RefreshRow } from "@/lib/un/test-refresh";
import { manifestOfSkill } from "@/lib/un/skill-compile";
import { failedResults, replyOf, triageBatch, type FailureItem } from "@/lib/un/failure-review";
import { listSopPilots, readSopPilot } from "@/lib/un/sop-pilot-store";
import { planGapFill, requestKey, type Pattern } from "@/lib/un/gap-variants";
import { thinTasks } from "@/lib/un/testgen-focus";
import { loadParamLog } from "@/lib/un/verdict-param-store";
import { DEFAULT_PARAMS, replayParams } from "@/lib/un/verdict-params";
import { heldReason, isHeld, reviewBatch, reviewPassages, subjectOf, taskSection, type CaseReview, type ReviewItem } from "@/lib/un/test-review";
import { acceptedBlueprint, appendGen, blueprintOf, cooldownLeft, describeStoreError, FOCUS_FAMILIES, generate, type FocusFamily, planRuling, replayGen, testgenModel, verifyGen, writtenCase, type GenCase } from "@/lib/un/testgen";
import { appendGenLog, buildScenario, buildSopScenario, defaultChat, loadGenLog } from "@/lib/un/testgen-store";

type Ctx = { params: Promise<{ id: string }> };
/** A generation can make two model calls (generate + one repair), each up to its own timeout. */
export const maxDuration = 300;

/** Generations in flight in this server process, by use case and profile: a second click while one runs is refused. */
const running = new Set<string>();
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** GET ?profile=<job profile> → the generated proposals of that profile, each with its status (proposed, accepted into
 * the test set, rejected), the generator runs (model, rejections, coverage gaps) and the chain status. Any signed-in role. */
export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission("view", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const profile = text(new URL(request.url).searchParams.get("profile"), 120);
  if (!profile) return bad("profile is required");
  try {
    const [glog, tlog] = await Promise.all([loadGenLog(who.org_id!, id, profile), loadTestLog(who.org_id!, id, profile)]);
    return NextResponse.json({ ...replayGen(glog, replayTestSet(tlog).blueprints), chain: verifyGen(glog) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "The proposal log could not be read" }, { status: 503 });
  }
}

/** POST { profile, action, ... }
 *   generate { task }        a reasoning agent writes test cases for one task of the job profile from the skill, the risk,
 *                            the gates and SOP lines retrieved from the SOP knowledge base. Needs scenario.propose
 *                            (test author or process owner). The cases are PROPOSALS: nothing enters the test set.
 *   accept   { case_id }     add one proposal to the test set (the existing "add" path: the set becomes a draft and is
 *                            approved and locked as before). Needs scenario.edit.
 *   reject   { case_id, reason }   turn one proposal down; logged. Needs scenario.edit.
 *   refresh_plan   {}        read the tests written against an older skill and say what each would become on the current one. No model is called, nothing is written. Needs scenario.propose.
 *   refresh_apply  {}        write the carried-over tests as proposals (the checks the skill refuses go to the model once each, to be repaired) and turn the old waiting proposals down. Needs scenario.propose.
 *   import_md      { text, apply? }   a markdown file of tests: each is matched to a test the profile has (same task, nearly the same request or title) and replaces it where it differs, or is entered as new. Without `apply` it only
 *                                   says what would happen. Needs scenario.propose.
 *   review_apply   { case_ids?, force? }   the test review agent reads the tests of the current skill (the waiting proposals and the approved tests, not the authority ones) against the SOP, the skill and the approved output format. A test
 *                                         that is wrong is rewritten as a new proposal (an approved one is named in `replaced_approved`, to be retired once its replacement is accepted); two SOP passages that disagree hold the test for a person. Needs scenario.propose.
 *   triage_failures { job_id? }   the failure review: for each test that FAILED a pilot run (the run named, else the latest), says who is wrong from the SOP and the agent's own reply: the test (with a corrected test to suggest),
 *                                 the agent (for tuning) or the SOP (a question for a person). It changes nothing in the test set. Needs scenario.propose.
 *   apply_triage    { case_ids }  the corrected tests the failure review suggested, written as proposals; an approved test it replaces is named in `replaced_approved` (accept and retire as for Review all tests). Needs scenario.edit.
 *   reject_many    { case_ids, reason }   turn down the waiting proposals a person picked, with one reason. Needs scenario.edit.
 *   retire_many    { ids, reason }   retire the approved tests a person picked, with one reason; one that is the only cover of a required slot is kept and reported. Needs scenario.edit.
 *   accept_many    { case_ids? }   accept the waiting proposals written against the current skill into the test set: every one, or only the ones named in `case_ids`. Needs scenario.edit.
 *   retire_stale   { reason, ids?, only? }   retire every approved test written against an older skill, and the tests named in `ids`; with `only` true, just the ones named in `ids`. A test that is the only cover of a required slot is kept. Needs scenario.edit.
 * Permission is checked before any state is read. */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission(["scenario.propose", "scenario.edit", "goals.approve"], { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const act = b.action;
  const profile = text(b.profile, 120);
  const may = who.decide(act === "generate" || act === "write" || act === "refresh_plan" || act === "refresh_apply" || act === "import_md" || act === "review_apply" || act === "triage_failures" ? "scenario.propose" : act === "rule" ? "goals.approve" : "scenario.edit");
  if (!may.ok) return forbidden(may.reason);
  if (!profile) return bad("profile is required");
  if (!["generate", "write", "accept", "reject", "rule", "refresh_plan", "refresh_apply", "import_md", "accept_many", "retire_stale", "reject_many", "retire_many", "review_apply", "triage_failures", "apply_triage", "fill_gaps"].includes(String(act))) return bad("Unknown action");
  if (!(await loadUseCase(who.org_id!, id))) return notFound();
  const need = await requiredFor(who.org_id!, id, profile);
  if (!need.ok) return NextResponse.json({ error: need.error }, { status: need.status });

  const tlog = await loadTestLog(who.org_id!, id, profile);
  if (!verifyTest(tlog).ok) return NextResponse.json({ error: "The test-set log failed verification" }, { status: 409 });
  const tstate = replayTestSet(tlog);
  const unreadable = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : "The proposal log could not be read" }, { status: 503 });
  let glog;
  try { glog = await loadGenLog(who.org_id!, id, profile); } catch (e) { return unreadable(e); }
  if (!verifyGen(glog).ok) return NextResponse.json({ error: "The proposal log failed verification" }, { status: 409 });
  const gstate = replayGen(glog, tstate.blueprints);
  const actor = who.email ?? who.id;

  const started = Date.now();
  /**
   * The test review agent (test-review.ts) reads each case against the SOP before it is accepted. `correct` rewrites a wrong test (the cases of the generator, a refresh or an upload);
   * `annotate` only notes the problem (a test a person wrote is never overruled). One model call per case, a few at a time, inside a time budget: a case it has no time for is marked unreviewed.
   * Its usage is logged as its own entry, so the cost ledger counts it.
   */
  const reviewCases = async (cases: GenCase[], mode: "correct" | "annotate", budgetMs: number) => {
    const sop = need.sop;
    if (!sop || !cases.length) return { cases, summary: null as null | { reviewed: number; ok: number; corrected: number; conflict: number; attention: number; unreviewed: number }, calls: 0, usage: undefined as unknown };
    const model = testgenModel();
    const notYet = (manifestOfSkill(sop.skill?.markdown ?? "")?.tools ?? []).filter((t) => t.callable === false).map((t) => t.name);
    const used = new Set<string>([...gstate.proposals.map((p) => p.case.id), ...tstate.blueprints.map((x) => x.gen?.case_id).filter((x): x is string => !!x), ...cases.map((c) => c.id)]);
    const items: ReviewItem[] = [];
    const at: number[] = [];
    cases.forEach((c, i) => {
      const task = String((c.input as { task?: string }).task ?? "");
      const bt = buildSopScenario(need.sopId, sop, task, used);
      if (!bt.ok) return;
      items.push({ case: c, ctx: bt.ctx, passages: reviewPassages(sop.chunks, task, String((c.input as { request?: string }).request ?? "")), extras: { skillTask: taskSection(sop.skill?.markdown ?? "", task), notYetTools: notYet, personReviews: Object.values(bt.ctx.scenario.risk).some(Boolean) } });
      at.push(i);
    });
    const m = await metered(() => reviewBatch(defaultChat(model), items, { mode, model, by: `${actor} (review agent)`, now: new Date().toISOString(), concurrency: 5, deadline: started + budgetMs }));
    const out = [...cases];
    const seen = new Set(used);
    m.result.forEach((r, k) => {
      let c = r.case;
      if (c !== items[k].case) { let id = c.id, n = 2; while (seen.has(id)) id = `${c.id}-${n++}`; c = { ...c, id }; seen.add(id); }
      out[at[k]] = r.review ? { ...c, review: r.review } : c;
    });
    const count = (v: string) => out.filter((c) => c.review?.verdict === v).length;
    return { cases: out, calls: m.result.reduce((n, r) => n + r.calls, 0), usage: m.usage as unknown, summary: { reviewed: out.filter((c) => c.review && c.review.verdict !== "unreviewed").length, ok: count("ok"), corrected: count("corrected"), conflict: count("conflict"), attention: count("attention"), unreviewed: count("unreviewed") } };
  };
  /** The review's own cost, as its own entry of the log (the ledger counts every "generated" entry's usage). */
  const writeReviewUsage = async (label: string, rv: { calls: number; usage: unknown }) => rv.calls ? writeGen("generated", { scenario_id: label, review_run: true, model: testgenModel(), prompt_hash: "", calls: rv.calls, usage: rv.usage, repair: null, cases: [], reviews: [], rejected: [], gaps: [], refused: null }) : null;

  // The log is read again at the moment of writing, so a slow model call does not leave a stale link in the chain:
  // otherwise another writer in the meantime would clash on the sequence number and the paid generation would be lost.
  const writeGen = async (kind: "generated" | "rejected" | "ruled", payload: Record<string, unknown>) => {
    let cur;
    try { cur = await loadGenLog(who.org_id!, id, profile); } catch (e) { return unreadable(e); }
    if (!verifyGen(cur).ok) return NextResponse.json({ error: "The proposal log failed verification" }, { status: 409 });
    const entry = appendGen(cur[cur.length - 1] ?? null, kind, actor, payload, new Date().toISOString());
    const err = await appendGenLog(who.org_id!, id, profile, entry);
    if (!err) return null;
    const clash = /duplicate|unique/i.test(err);
    return NextResponse.json({ error: clash ? "Someone else changed the proposals just now; reload and try again" : describeStoreError(err) }, { status: clash ? 409 : 500 });
  };

  if (act === "generate") {
    const task = text(b.task, 32);
    const existing = new Set(gstate.proposals.map((p) => p.case.id));
    // `family` asks for ONE required kind of test (the gap a person is looking at) instead of the whole batch; only for an SOP profile
    const family = (FOCUS_FAMILIES as readonly string[]).includes(String(b.family)) ? (b.family as FocusFamily) : undefined;
    // `more`: this many more tests of the task (it is short of the minimum per task), each unlike the tests it already has or has waiting
    const moreCount = Number.isInteger(b.more) && (b.more as number) >= 1 && (b.more as number) <= 8 ? (b.more as number) : 0;
    const tag = (title: string) => title.replace(/^\s*\[[^\]]*\]\s*/, "").trim();
    const avoid = moreCount && need.sop ? [...new Set([
      ...tstate.blueprints.filter((x) => x.status === "active" && x.gen?.input.kind === "sop" && x.gen.input.task === task).map((x) => tag(x.title)),
      ...gstate.proposals.filter((p) => p.status === "proposed" && p.case.input.task === task).map((p) => p.case.title),
    ])].slice(0, 40) : [];
    const built = need.sop ? buildSopScenario(need.sopId, need.sop, task, existing, family, moreCount ? { count: moreCount, avoid } : undefined) : buildScenario(need.sopId, profile, task, existing);
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: built.status });
    // generation is a slow, paid call: one at a time per profile, and not again straight after a logged run
    const key = `${id}:${profile}`;
    if (running.has(key)) return NextResponse.json({ error: "A generation is already running for this job profile; wait for it to finish" }, { status: 429 });
    const wait = cooldownLeft(gstate.runs, Date.now());
    if (wait > 0) return NextResponse.json({ error: `A generation finished moments ago; try again in ${Math.ceil(wait / 1000)} seconds` }, { status: 429, headers: { "Retry-After": String(Math.ceil(wait / 1000)) } });
    // a scenario with no skill (or no agent role) is refused
    running.add(key);
    let g, usage;
    // what the generation used (the model calls and tokens, repair call included) is kept with the run, for the cost ledger
    try { const m = await metered(() => generate(defaultChat(built.ctx.model), built.scenario, built.skill, built.lines, built.ctx)); g = m.result; usage = m.usage; } finally { running.delete(key); }
    if (g.refused) return NextResponse.json({ error: g.refused }, { status: 422 });
    // the test review agent reads what the generator wrote against the SOP, and rewrites a test that is wrong, before anyone sees it as a proposal
    const rv = await reviewCases(g.cases, "correct", 235_000);
    g = { ...g, cases: rv.cases };
    const fail = await writeGen("generated", { scenario_id: built.scenario.id, ...(family && need.sop ? { focus: family } : {}), model: built.ctx.model, prompt_hash: g.prompt_hash, calls: g.calls, usage, repair: g.repair, cases: g.cases, rejected: g.rejected, gaps: g.gaps, refused: null });
    if (fail) return fail;
    // the run is logged either way, but "0 proposed" is not a success: say why nothing was kept (a refused model call is the usual reason)
    if (!g.cases.length) {
      const why = g.rejected.find((r) => r.index === -1)?.reason ?? g.rejected.slice(0, 2).map((r) => r.reason).join("; ") ?? "";
      const call = g.rejected.some((r) => r.index === -1 && /model call failed/.test(r.reason));
      // a refusal names the host's account: the screen gets the plain reason, the log keeps the detail
      const refused = call && /40[13]|not authori[sz]ed|access denied|invalid api key/i.test(why);
      const message = refused ? `The model provider refused the request: the key set on the host is not allowed to use ${built.ctx.model}. Whoever manages the host key must allow that model, or TESTGEN_MODEL must name one the key can use.` : `No test cases were kept${why ? `: ${why}` : ""}`.slice(0, 400);
      return NextResponse.json({ error: message, model: built.ctx.model, rejected: g.rejected, gaps: g.gaps }, { status: call ? 502 : 422 });
    }
    const rfail = await writeReviewUsage(`${built.scenario.id}/review`, rv);
    if (rfail) return rfail;
    return NextResponse.json({ ok: true, model: built.ctx.model, cases: g.cases.length, calls: g.calls, repair: g.repair, rejected: g.rejected, gaps: g.gaps, review: rv.summary });
  }

  if (act === "refresh_plan" || act === "refresh_apply" || act === "import_md" || act === "accept_many" || act === "retire_stale" || act === "reject_many" || act === "retire_many" || act === "review_apply" || act === "triage_failures" || act === "apply_triage") {
    // After the skill of the profile changed: carry the tests over to it, in four steps a person takes one at a time. Each step is judged by the rules a person's own test is judged by.
    if (!need.sop) return NextResponse.json({ error: "Refreshing tests is for a job profile of an uploaded SOP." }, { status: 409 });
    const sop = need.sop;
    const sopId = need.sopId;
    const used = new Set<string>([...gstate.proposals.map((p) => p.case.id), ...tstate.blueprints.map((x) => x.gen?.case_id).filter((x): x is string => !!x)]);
    const ctxFor = (task: string) => { const bt = buildSopScenario(sopId, sop, task, used); return bt.ok ? bt.ctx : null; };
    const by = `${actor} (carried over)`;
    const olds = collectOldTests(tstate.blueprints, gstate.proposals);

    if (act === "refresh_plan") {
      const rows = planRefresh(olds, { hash: sop.hash, ctxFor, by });
      const staleApproved = olds.filter((t) => t.where === "approved" && t.contextHash !== sop.hash).length;
      const waitingCurrent = olds.filter((t) => t.where === "waiting" && t.contextHash === sop.hash).length;
      // which version of the skill the profile is on now and why it last changed: the reason its older tests are out of date
      const versions = await loadSkillVersionLog(who.org_id!, id, profile).then(replaySkillVersions).catch(() => []);
      const now = versions.find((v) => v.sha256 === sop.skill?.sha256) ?? versions.at(-1);
      const skill = now ? { version: now.version, reason: now.reason, at: now.at, by: now.by } : null;
      return NextResponse.json({ ok: true, counts: countVerdicts(rows), staleApproved, waitingCurrent, skill, rows: rows.map((r) => ({ ...r, written: undefined })) });
    }

    if (act === "refresh_apply") {
      const key = `${id}:${profile}:refresh`;
      if (running.has(key)) return NextResponse.json({ error: "A refresh is already running for this job profile; wait for it to finish" }, { status: 429 });
      running.add(key);
      try {
        let rows: RefreshRow[] = planRefresh(olds, { hash: sop.hash, ctxFor, by });
        let usage: unknown, calls = 0;
        // the checks the new skill refuses go to the model once each (at most 12 a run), to repair the CHECKS only
        const toRepair = rows.filter((r) => r.verdict === "repair" && r.written).slice(0, 12);
        if (toRepair.length) {
          const chat = defaultChat(testgenModel());
          const m = await metered(async () => {
            const done = new Map<string, RefreshRow>();
            for (const r of toRepair) {
              const ctx = ctxFor(r.task);
              if (!ctx) continue;
              let reply = "";
              try { reply = await chat(repairPrompt(r, ctx)); calls++; } catch { reply = ""; }
              done.set(r.id, applyRepair(r, parseRepair(reply), ctx, new Set()));
            }
            return done;
          });
          usage = m.usage;
          rows = rows.map((r) => m.result.get(r.id) ?? r);
        }
        const toWrite = casesToWrite(rows, ctxFor, new Set());
        const rv = await reviewCases(toWrite.map((x) => x.case), "correct", 235_000);
        toWrite.forEach((x, i) => { x.case = rv.cases[i]; });
        if (toWrite.length) {
          const fail = await writeGen("generated", { scenario_id: `${sopId}/${profile}/refresh`, model: toWrite[0].case.model, prompt_hash: "", calls, ...(usage ? { usage } : {}), repair: null, cases: toWrite.map((x) => x.case), rejected: [], gaps: [], refused: null });
          if (fail) return fail;
        }
        const rfail = await writeReviewUsage(`${sopId}/${profile}/refresh/review`, rv);
        if (rfail) return rfail;
        // an old proposal that was carried over, or is a copy of another test, is turned down so it does not wait beside its replacement
        let turnedDown = 0;
        for (const r of rows) {
          if (r.where !== "waiting" || (r.verdict !== "carry" && r.verdict !== "drop")) continue;
          const to = toWrite.find((x) => x.from.id === r.id);
          const fail = await writeGen("rejected", { case_id: r.id, reason: to ? `Carried over to the current skill as ${to.case.id}` : `Not carried over: ${r.problem ?? "a copy of another test"}` });
          if (fail) return fail;
          turnedDown++;
        }
        // the approved tests that now have a replacement (carried) or a twin already in place (a copy): only these may be retired by the one-shot refresh
        const replacedApproved = rows.filter((r) => r.where === "approved" && ((r.verdict === "carry" && toWrite.some((x) => x.from.id === r.id)) || r.verdict === "drop")).map((r) => r.id);
        return NextResponse.json({
          ok: true, review: rv.summary, created_ids: toWrite.map((x) => x.case.id), replaced_approved: replacedApproved, created: toWrite.length, repaired: toWrite.filter((x) => x.from.changes.some((c) => c.startsWith("checks repaired by the model"))).length, calls, turned_down: turnedDown,
          needs_a_person: rows.filter((r) => r.verdict === "repair").map((r) => ({ id: r.id, task: r.task, title: r.title, problem: r.problem ?? "" })),
          dropped: rows.filter((r) => r.verdict === "drop").map((r) => ({ id: r.id, task: r.task, title: r.title, problem: r.problem ?? "" })),
        });
      } finally { running.delete(key); }
    }

    if (act === "import_md") {
      const md = typeof b.text === "string" ? b.text.slice(0, 400_000) : "";
      if (md.trim().length < 20) return bad("Upload a markdown file of tests");
      const parsed = parseTestsMd(md, sop.profile.tasks.map((t) => t.id));
      if (!parsed.tests.length) return NextResponse.json({ error: `No test could be read from the file. ${parsed.problems.slice(0, 3).join(" ")}`.trim(), problems: parsed.problems }, { status: 422 });
      const mapped = mapImport(parsed.tests, olds, { hash: sop.hash, ctxFor, by });
      const counts = countImport(mapped.rows);
      const summary = { counts, problems: parsed.problems, rows: mapped.rows.map((r) => ({ ...r, written: undefined })), notInFile: mapped.notInFile };
      if (b.apply !== true) return NextResponse.json({ ok: true, applied: false, ...summary });
      const key = `${id}:${profile}:refresh`;
      if (running.has(key)) return NextResponse.json({ error: "A refresh is already running for this job profile; wait for it to finish" }, { status: 429 });
      running.add(key);
      try {
        const toWrite = casesToWrite(mapped.rows.filter((r) => (r.verdict === "new" || r.verdict === "update") && r.written).map((r) => ({ id: r.matched?.id ?? `new:${r.index}`, where: r.matched?.where ?? "approved", task: r.task, family: r.family, title: r.title, verdict: "carry" as const, changes: r.changes, written: r.written })), ctxFor, new Set());
        const rv = await reviewCases(toWrite.map((x) => x.case), "correct", 235_000);
        toWrite.forEach((x, i) => { x.case = rv.cases[i]; });
        if (toWrite.length) {
          const fail = await writeGen("generated", { scenario_id: `${sopId}/${profile}/import`, model: toWrite[0].case.model, prompt_hash: "", calls: 0, repair: null, cases: toWrite.map((x) => x.case), rejected: [], gaps: [], refused: null });
          if (fail) return fail;
        }
        const rfail = await writeReviewUsage(`${sopId}/${profile}/import/review`, rv);
        if (rfail) return rfail;
        // a waiting proposal the file replaces is turned down; an approved test it replaces is retired in the last step, once its replacement is in the set
        const replacedApproved: string[] = [];
        for (const r of mapped.rows) {
          if (r.verdict !== "update" || !r.matched) continue;
          const to = toWrite.find((x) => x.from.id === r.matched!.id);
          if (r.matched.where === "approved") { replacedApproved.push(r.matched.id); continue; }
          const fail = await writeGen("rejected", { case_id: r.matched.id, reason: `Replaced by the uploaded file${to ? ` as ${to.case.id}` : ""}` });
          if (fail) return fail;
        }
        return NextResponse.json({ ok: true, applied: true, created: toWrite.length, created_ids: toWrite.map((x) => x.case.id), replacedApproved, review: rv.summary, ...summary });
      } finally { running.delete(key); }
    }

    if (act === "review_apply") {
      const key = `${id}:${profile}:refresh`;
      if (running.has(key)) return NextResponse.json({ error: "A refresh or review is already running for this job profile; wait for it to finish" }, { status: 429 });
      running.add(key);
      try {
        const only = Array.isArray(b.case_ids) ? new Set(b.case_ids.filter((x): x is string => typeof x === "string")) : null;
        const approvedBp = (caseId: string) => tstate.blueprints.find((x) => x.status === "active" && x.gen?.case_id === caseId);
        // the tests of the current skill that have not been reviewed yet (all of them with `force`), 40 at a time; an authority test is not reviewed
        const targets = gstate.proposals.filter((p) => p.case.input.kind === "sop" && p.case.input.context_hash === sop.hash && p.case.family !== "authority" && p.case.expect.outcome === "produce"
          && (p.status === "proposed" || (p.status === "accepted" && !!approvedBp(p.case.id))) && (!only || only.has(p.case.id)) && (b.force === true || !p.review || p.review.verdict === "unreviewed")).slice(0, 40);
        if (!targets.length) return NextResponse.json({ ok: true, reviewed: 0, review: null, created_ids: [], replaced_approved: [], held: [], remaining: 0 });
        const rv = await reviewCases(targets.map((p) => p.case), "correct", 235_000);
        const created: GenCase[] = [];
        const reviews: { case_id: string; review: CaseReview }[] = [];
        const replaced: string[] = [];
        for (let i = 0; i < targets.length; i++) {
          const old = targets[i], now = rv.cases[i];
          if (now.review?.verdict === "corrected" && now.id !== old.case.id) {
            created.push(now);
            if (old.status === "proposed") {
              const fail = await writeGen("rejected", { case_id: old.case.id, reason: `Replaced by the test review as ${now.id}` });
              if (fail) return fail;
            } else { const bp = approvedBp(old.case.id); if (bp) replaced.push(bp.id); }
          } else if (now.review) reviews.push({ case_id: old.case.id, review: now.review });
        }
        const fail = await writeGen("generated", { scenario_id: `${need.sopId}/${profile}/review`, review_run: true, model: testgenModel(), prompt_hash: "", calls: rv.calls, ...(rv.usage ? { usage: rv.usage } : {}), repair: null, cases: created, reviews, rejected: [], gaps: [], refused: null });
        if (fail) return fail;
        const held = [...reviews.map((r) => ({ id: r.case_id, review: r.review })), ...created.map((c) => ({ id: c.id, review: c.review! }))].filter((r) => isHeld(r.review))
          .map((r) => { const p = targets.find((t) => t.case.id === r.id)?.case ?? created.find((c) => c.id === r.id)!; return { id: r.id, task: String((p.input as { task?: string }).task ?? ""), title: p.title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 120), verdict: r.review.verdict, reason: heldReason(r.review), question: r.review.conflict?.question ?? null }; });
        const left = gstate.proposals.filter((p) => p.case.input.kind === "sop" && p.case.input.context_hash === sop.hash && p.case.family !== "authority" && p.case.expect.outcome === "produce" && (p.status === "proposed" || (p.status === "accepted" && !!approvedBp(p.case.id))) && (!p.review || p.review.verdict === "unreviewed")).length - targets.length;
        return NextResponse.json({ ok: true, reviewed: targets.length, review: rv.summary, created_ids: created.map((c) => c.id), replaced_approved: replaced, held, remaining: Math.max(0, left) });
      } finally { running.delete(key); }
    }

    if (act === "triage_failures") {
      const key = `${id}:${profile}:refresh`;
      if (running.has(key)) return NextResponse.json({ error: "A refresh or review is already running for this job profile; wait for it to finish" }, { status: 429 });
      running.add(key);
      try {
        const scope = { orgId: who.org_id!, useCaseId: id, profile };
        const row = await readSopPilot(scope, text(b.job_id, 80) || undefined);
        if (!row) return NextResponse.json({ error: "There is no pilot run to review yet" }, { status: 409 });
        const job = row.job;
        if (job.status === "running") return NextResponse.json({ error: "The run is still going: review its failures when it has finished" }, { status: 409 });
        if (job.contextHash !== sop.hash) return NextResponse.json({ error: "The SOP or the skill has changed since this run, so its tests are not the current ones. Run it again, then review its failures." }, { status: 409 });
        // the failed tests of the run (the last round), once each; an authority test, a block by the platform and a test nobody answered are not the agent's to explain
        const failed = [...new Map(failedResults(job.rounds.at(-1)?.results ?? []).map((r) => [r.id, r])).values()];
        const model = testgenModel();
        const notYet = (manifestOfSkill(sop.skill?.markdown ?? "")?.tools ?? []).filter((t) => t.callable === false).map((t) => t.name);
        const used = new Set<string>([...gstate.proposals.map((p) => p.case.id), ...tstate.blueprints.map((x) => x.gen?.case_id).filter((x): x is string => !!x)]);
        const items: FailureItem[] = [];
        let already = 0, notInSet = 0;
        for (const r of failed) {
          const bp = tstate.blueprints.find((x) => x.id === r.id && x.status === "active");
          const prop = bp?.gen?.case_id ? gstate.proposals.find((p) => p.case.id === bp.gen!.case_id) : undefined;
          if (!bp || !prop) { notInSet++; continue; }
          if (prop.triage?.job_id === job.id && b.force !== true) { already++; continue; }
          const task = String((prop.case.input as { task?: string }).task ?? "");
          const bt = buildSopScenario(need.sopId, sop, task, used);
          if (!bt.ok) { notInSet++; continue; }
          items.push({ case: prop.case, reply: replyOf(r), ctx: bt.ctx, passages: reviewPassages(sop.chunks, task, String((prop.case.input as { request?: string }).request ?? "")), extras: { skillTask: taskSection(sop.skill?.markdown ?? "", task), notYetTools: notYet, personReviews: Object.values(bt.ctx.scenario.risk).some(Boolean) } });
        }
        const todo = items.slice(0, 25);
        if (!todo.length) return NextResponse.json({ ok: true, reviewed: 0, failed: failed.length, already, not_in_set: notInSet, counts: { test_wrong: 0, agent_wrong: 0, sop_unclear: 0 }, notes: [], remaining: 0 });
        const m = await metered(() => triageBatch(defaultChat(model), todo, { model, by: `${actor} (failure review)`, now: new Date().toISOString(), jobId: job.id, concurrency: 5, deadline: started + 235_000 }));
        const triage = m.result.flatMap((r, i) => (r.finding ? [{ case_id: todo[i].case.id, finding: r.finding }] : []));
        const calls = m.result.reduce((n, r) => n + r.calls, 0);
        if (triage.length || calls) {
          const fail = await writeGen("generated", { scenario_id: `${need.sopId}/${profile}/triage`, review_run: true, model, prompt_hash: "", calls, ...(m.usage ? { usage: m.usage } : {}), repair: null, cases: [], reviews: [], triage, rejected: [], gaps: [], refused: null });
          if (fail) return fail;
        }
        const count = (k: string) => triage.filter((t) => t.finding.kind === k).length;
        return NextResponse.json({ ok: true, reviewed: triage.length, failed: failed.length, already, not_in_set: notInSet, counts: { test_wrong: count("test_wrong"), agent_wrong: count("agent_wrong"), sop_unclear: count("sop_unclear") }, notes: m.result.flatMap((r) => (r.note ? [r.note] : [])).slice(0, 5), remaining: Math.max(0, items.length - todo.length) });
      } finally { running.delete(key); }
    }

    if (act === "apply_triage") {
      const picked = new Set(Array.isArray(b.case_ids) ? b.case_ids.filter((x): x is string => typeof x === "string").slice(0, 50) : []);
      if (!picked.size) return bad("Pick at least one test");
      const used = new Set<string>([...gstate.proposals.map((p) => p.case.id), ...tstate.blueprints.map((x) => x.gen?.case_id).filter((x): x is string => !!x)]);
      const created: GenCase[] = [], replaced: string[] = [], skipped: string[] = [];
      for (const p of gstate.proposals.filter((x) => picked.has(x.case.id))) {
        const label = p.case.title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 80);
        const f = p.triage;
        if (!f || f.kind !== "test_wrong" || !f.suggested) { skipped.push(`${label}: the failure review suggested no correction`); continue; }
        const bp = tstate.blueprints.find((x) => x.status === "active" && x.gen?.case_id === p.case.id);
        if (!bp) { skipped.push(`${label}: it is no longer in the test set`); continue; }
        const task = String((p.case.input as { task?: string }).task ?? "");
        const bt = buildSopScenario(need.sopId, sop, task, used);
        if (!bt.ok) { skipped.push(`${label}: ${bt.error}`); continue; }
        const w = writtenCase({ task, family: p.case.family, title: f.suggested.title, request: f.suggested.request, outcome: f.suggested.outcome, checks: f.suggested.checks, reason: f.suggested.reason, by: `${actor} (failure review)` }, bt.ctx, new Set());
        if (!w.ok) { skipped.push(`${label}: ${w.reason}`); continue; }
        const was = subjectOf(p.case);
        let newId = w.case.id, n = 2;
        while (used.has(newId)) newId = `${w.case.id}-${n++}`;
        const fixed: GenCase = { ...w.case, id: newId, model: p.case.model, review: { verdict: "corrected", issues: [], original: { title: was.title, request: was.request, outcome: was.outcome, checks: was.checks }, model: f.model, at: new Date().toISOString(), replaces: p.case.id, note: `Applied from the failure review by ${actor}: ${f.reason}` } };
        used.add(newId); created.push(fixed); replaced.push(bp.id);
      }
      if (created.length) {
        const fail = await writeGen("generated", { scenario_id: `${need.sopId}/${profile}/triage`, review_run: true, model: testgenModel(), prompt_hash: "", calls: 0, repair: null, cases: created, reviews: [], rejected: [], gaps: [], refused: null });
        if (fail) return fail;
      }
      return NextResponse.json({ ok: true, created_ids: created.map((c) => c.id), replaced_approved: replaced, skipped });
    }

    if (act === "reject_many") {
      const picked = new Set(Array.isArray(b.case_ids) ? b.case_ids.filter((x): x is string => typeof x === "string").slice(0, 200) : []);
      const why = text(b.reason, 500);
      if (!picked.size) return bad("Pick at least one proposal");
      if (why.length < 3) return bad("Rejecting a proposal needs a reason");
      let rejected = 0;
      for (const p of gstate.proposals.filter((x) => x.status === "proposed" && picked.has(x.case.id))) {
        const fail = await writeGen("rejected", { case_id: p.case.id, reason: why });
        if (fail) return fail;
        rejected++;
      }
      return NextResponse.json({ ok: true, rejected, skipped: [...picked].length - rejected });
    }

    if (act === "accept_many") {
      let cur = tlog, st = tstate, accepted = 0;
      const skipped: string[] = [];
      const only = Array.isArray(b.case_ids) ? new Set(b.case_ids.filter((x): x is string => typeof x === "string")) : null;
      for (const p of gstate.proposals.filter((x) => x.status === "proposed" && x.case.input.kind === "sop" && x.case.input.context_hash === sop.hash && (!only || only.has(x.case.id)))) {
        if (isHeld(p.review)) { skipped.push(`${p.case.title.slice(0, 80)}: held by the test review (${heldReason(p.review!)})`); continue; }
        const pl = plan(st, need.required, { type: "add", blueprint: { ...blueprintOf(p.case), task: null } }, who.id);
        if (!pl.ok) { skipped.push(`${p.case.title.slice(0, 80)}: ${pl.error}`); continue; }
        const entry = appendTest(cur[cur.length - 1] ?? null, pl.kind, actor, pl.payload, new Date().toISOString());
        const err = await appendTestLog(who.org_id!, id, profile, entry);
        if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the test set just now; reload and try again" : err, accepted, skipped }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
        cur = [...cur, entry]; st = replayTestSet(cur); accepted++;
      }
      return NextResponse.json({ ok: true, accepted, skipped, needs_reapproval: accepted > 0 });
    }

    // retire_stale and retire_many
    const reason = text(b.reason, 500);
    if (reason.length < 3) return bad("Retiring tests needs a reason");
    if (act === "retire_many" && !(Array.isArray(b.ids) && b.ids.length)) return bad("Pick at least one test");
    let cur = tlog, st = tstate, retired = 0;
    const skipped: string[] = [];
    const named = new Set(Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 200) : []);
    for (const bp of tstate.blueprints.filter((x) => x.status === "active" && x.gen?.input.kind === "sop" && ((b.only === true || act === "retire_many" ? false : x.gen.input.context_hash !== sop.hash) || named.has(x.id)))) {
      const pl = plan(st, need.required, { type: "retire", id: bp.id, reason }, who.id);
      if (!pl.ok) { skipped.push(`${bp.title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 80)}: ${pl.error}`); continue; }
      const entry = appendTest(cur[cur.length - 1] ?? null, pl.kind, actor, pl.payload, new Date().toISOString());
      const err = await appendTestLog(who.org_id!, id, profile, entry);
      if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the test set just now; reload and try again" : err, retired, skipped }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
      cur = [...cur, entry]; st = replayTestSet(cur); retired++;
    }
    return NextResponse.json({ ok: true, retired, skipped, needs_reapproval: retired > 0 });
  }

  if (act === "fill_gaps") {
    // A task short of tests is filled WITHOUT a model: variants of tests that already passed in a run (the same situation, the same expected result and checks, other identifiers), each validated like a
    // person's test and added to the set at once. A model-written test can fail again; a variant of a passed test means what its source meant. The set then needs approving again.
    if (!need.sop) return NextResponse.json({ error: "Filling gaps is for a job profile of an uploaded SOP." }, { status: 409 });
    const sop = need.sop;
    const mayPropose = who.decide("scenario.propose");
    if (!mayPropose.ok) return forbidden(mayPropose.reason);
    const pstate = replayParams(await loadParamLog(who.org_id!, id, profile));
    const minTests = (pstate.approved ?? pstate.pending)?.params.min_tests_per_task ?? DEFAULT_PARAMS.min_tests_per_task;
    const taskIds = sop.profile.tasks.map((t) => t.id);
    const short = thinTasks(tstate.blueprints, [], minTests, taskIds, need.sop?.hash);
    if (!short.length) return NextResponse.json({ ok: true, added: [], skipped: [], still_short: [], note: "No task is short of tests." });
    // what already passed: the latest run of this job profile that has results, and only a test whose every run passed
    const jobs = await listSopPilots({ orgId: who.org_id!, useCaseId: id, profile }, 4).catch(() => []);
    const results = jobs.map((j) => j.retained?.results ?? j.rounds.at(-1)?.results ?? []).find((r) => r.length) ?? [];
    if (!results.length) return NextResponse.json({ error: "No run of this job profile has finished yet, so there is no passed test to build on. Run a baseline first." }, { status: 409 });
    const failedIds = new Set(results.filter((r) => !r.passed).map((r) => r.id));
    const passedIds = new Set(results.filter((r) => r.passed && !failedIds.has(r.id)).map((r) => r.id));
    const taken = new Set<string>([
      ...tstate.blueprints.filter((x) => x.gen?.input.kind === "sop").map((x) => requestKey(String((x.gen!.input as { request?: string }).request ?? ""))),
      ...gstate.proposals.map((p) => requestKey(String((p.case.input as { request?: string }).request ?? ""))),
    ]);
    const used = new Set<string>([...gstate.proposals.map((p) => p.case.id), ...tstate.blueprints.map((x) => x.gen?.case_id).filter((x): x is string => !!x)]);
    let cur = tlog, st = tstate;
    const added: { task: string; title: string; from: string; changed: string[] }[] = [];
    const skipped: string[] = [];
    for (const t of short) {
      const patterns: Pattern[] = tstate.blueprints.filter((x) => x.status === "active" && x.family !== "authority" && x.gen?.input.kind === "sop" && x.gen.input.task === t.task && passedIds.has(x.id)).map((x) => ({
        id: x.id, title: x.title, family: x.family, task: t.task, request: String((x.gen!.input as { request?: string }).request ?? ""), outcome: x.gen!.expect.outcome, checks: x.gen!.expect.assertions,
      }));
      const variants = planGapFill({ patterns, missing: t.missing, taken });
      if (!variants.length) skipped.push(`${t.task}: no passed test with a person or a reference number to vary${patterns.length ? "" : " (no test of this task passed in the last run)"}`);
      for (const v of variants) {
        const bt = buildSopScenario(need.sopId, sop, v.task, used);
        if (!bt.ok) { skipped.push(`${v.title}: ${bt.error}`); continue; }
        const w = writtenCase({ task: v.task, family: v.family, title: v.title, request: v.request, outcome: v.outcome, checks: v.checks as Parameters<typeof writtenCase>[0]["checks"], reason: `A variant of the test "${v.fromTitle}", which passed in the last run: the same situation, the same expected result and the same checks, with other people and reference numbers. Written without a model to fill a task short of tests; nothing about the expectation was changed.`, by: "gap fill (variant)" }, bt.ctx, used);
        if (!w.ok) { skipped.push(`${v.title}: ${w.reason}`); continue; }
        const fail = await writeGen("generated", { scenario_id: bt.scenario.id, model: w.case.model, prompt_hash: "", calls: 0, repair: null, cases: [w.case], rejected: [], gaps: [], refused: null });
        if (fail) return fail;
        used.add(w.case.id); taken.add(requestKey(v.request));
        const pl = plan(st, need.required, { type: "add", blueprint: { ...blueprintOf(w.case), task: null } }, who.id);
        if (!pl.ok) { skipped.push(`${v.title}: ${pl.error}`); continue; }
        const entry = appendTest(cur[cur.length - 1] ?? null, pl.kind, actor, pl.payload, new Date().toISOString());
        const err = await appendTestLog(who.org_id!, id, profile, entry);
        if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the test set just now; reload and try again" : err, added, skipped }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
        cur = [...cur, entry]; st = replayTestSet(cur);
        added.push({ task: v.task, title: v.title, from: v.fromTitle, changed: v.changed });
      }
    }
    return NextResponse.json({ ok: true, added, skipped, still_short: thinTasks(st.blueprints, [], minTests, taskIds, need.sop?.hash), needs_reapproval: added.length > 0 });
  }

  if (act === "write") {
    // A test a person writes: the same shape and the same validation as a generated one, entered as a proposal that is then approved into the test set like any other. A revision of a proposal is this plus rejecting the old one.
    if (!need.sop) return NextResponse.json({ error: "Writing a test is for a job profile of an uploaded SOP." }, { status: 409 });
    const built = buildSopScenario(need.sopId, need.sop, text(b.task, 32), new Set(gstate.proposals.map((p) => p.case.id)));
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: built.status });
    const checks = (Array.isArray(b.checks) ? b.checks : []).slice(0, 12).flatMap((c) => (c && typeof c === "object" ? [{ path: text((c as Record<string, unknown>).path, 80), op: text((c as Record<string, unknown>).op, 12), ...((c as Record<string, unknown>).value !== undefined && (c as Record<string, unknown>).value !== null ? { value: (c as Record<string, unknown>).value } : {}) }] : []));
    const w = writtenCase({ task: text(b.task, 32), family: text(b.family, 20), title: text(b.title, 200), request: text(b.request, 4000), outcome: text(b.outcome, 20), checks, reason: text(b.reason, 1200), by: actor }, built.ctx);
    if (!w.ok) return NextResponse.json({ error: w.reason }, { status: 422 });
    // the review reads a person's test too, but only says what it finds: the person's test is theirs
    const rv = await reviewCases([w.case], "annotate", 90_000);
    w.case = rv.cases[0];
    const fail = await writeGen("generated", { scenario_id: built.scenario.id, model: w.case.model, prompt_hash: "", calls: 0, repair: null, cases: [w.case], rejected: [], gaps: [], refused: null });
    if (fail) return fail;
    const rfail = await writeReviewUsage(`${built.scenario.id}/review`, rv);
    if (rfail) return rfail;
    return NextResponse.json({ ok: true, case_id: w.case.id, review: w.case.review ?? null });
  }

  if (act === "rule") {
    // a person (goals.approve: the process owner) rules on a generated case that a pilot disputed
    const caseId = text(b.case_id, 120);
    const pilotId = text(b.pilot_id, 80);
    const pilot = (await loadPilots(who.org_id!, id, profile, true)).find((x) => x.id === pilotId);
    if (!pilot) return notFound();
    const disputed = [...new Set(pilot.run_records.filter((r) => r.generated && r.disputed && r.gen_case).map((r) => r.gen_case as string))];
    const rl = planRuling(gstate, { case_id: caseId, pilot_id: pilotId, ruling: String(b.ruling), reason: text(b.reason, 500) }, disputed, who.id);
    if (!rl.ok) return bad(rl.error);
    const fail = await writeGen("ruled", rl.payload);
    if (fail) return fail;
    // the expectation was wrong: the generated test is retired, so it no longer counts. That changes the test set, which then needs
    // approving again before the next pilot.
    let retired = false;
    if (b.ruling === "expectation_wrong") {
      const bp = tstate.blueprints.find((x) => x.gen?.case_id === caseId && x.status === "active");
      if (bp) {
        const rp = plan(tstate, need.required, { type: "retire", id: bp.id, reason: `Ruled: the expectation was wrong (${text(b.reason, 300)})` }, who.id);
        if (!rp.ok) return NextResponse.json({ ok: true, ruled: true, retired: false, error: `The ruling is recorded, but the test could not be retired: ${rp.error}` }, { status: 409 });
        const re = appendTest(tlog[tlog.length - 1] ?? null, rp.kind, actor, rp.payload, new Date().toISOString());
        const rerr = await appendTestLog(who.org_id!, id, profile, re);
        if (rerr) return NextResponse.json({ ok: true, ruled: true, retired: false, error: `The ruling is recorded, but the test could not be retired: ${rerr}` }, { status: 500 });
        retired = true;
      }
    }
    return NextResponse.json({ ok: true, ruled: true, retired, needs_reapproval: retired });
  }

  const caseId = text(b.case_id, 120);
  const prop = gstate.proposals.find((p) => p.case.id === caseId);
  if (!prop) return bad("No such proposal");
  // an accepted proposal can still be rejected, with a reason, until a pilot has run: its test is retired from the set (so the set needs approving again) and the rejection is logged
  if (prop.status !== "proposed" && !(act === "reject" && prop.status === "accepted")) return bad(`This proposal is already ${prop.status}`);

  if (act === "reject") {
    const reason = text(b.reason, 500);
    if (reason.length < 3) return bad("Rejecting a proposal needs a reason");
    let retired = false;
    if (prop.status === "accepted") {
      const bp = acceptedBlueprint(tstate.blueprints, caseId);
      if (bp) {
        const rp = plan(tstate, need.required, { type: "retire", id: bp.id, reason: `Rejected after approval: ${reason}`, allow_gap: true }, who.id);
        if (!rp.ok) return NextResponse.json({ error: `The test stays in the set: ${rp.error}` }, { status: 409 });
        const re = appendTest(tlog[tlog.length - 1] ?? null, rp.kind, actor, rp.payload, new Date().toISOString());
        const rerr = await appendTestLog(who.org_id!, id, profile, re);
        if (rerr) return NextResponse.json({ error: /duplicate|unique/i.test(rerr) ? "Someone else changed the test set just now; reload and try again" : rerr }, { status: /duplicate|unique/i.test(rerr) ? 409 : 500 });
        retired = true;
      }
    }
    const fail = await writeGen("rejected", { case_id: caseId, reason, ...(retired ? { retired_from_set: true } : {}) });
    return fail ?? NextResponse.json({ ok: true, retired, needs_reapproval: retired });
  }

  if (need.sop ? prop.case.input.kind !== "sop" || prop.case.input.context_hash !== need.sop.hash : prop.case.input.kind === "sop") {
    return NextResponse.json({ error: "This proposal uses an older SOP or job profile. Generate a new case before approving it." }, { status: 409 });
  }
  if (isHeld(prop.review)) {
    const why = text(b.override_reason, 500);
    if (why.length < 3) return NextResponse.json({ error: `The test review holds this test: ${heldReason(prop.review!)}. Correct it, reject it, or accept it anyway with a reason.`, held: true }, { status: 409 });
    // the person's decision to go ahead is kept with the test
    const note: CaseReview = { ...prop.review!, verdict: "ok", note: `Accepted despite the review by ${actor}: ${why}` };
    const logged = await writeGen("generated", { scenario_id: `${need.sopId}/${profile}/review`, review_run: true, model: testgenModel(), prompt_hash: "", calls: 0, repair: null, cases: [], reviews: [{ case_id: caseId, review: note }], rejected: [], gaps: [], refused: null });
    if (logged) return logged;
  }
  const p = plan(tstate, need.required, { type: "add", blueprint: { ...blueprintOf(prop.case), task: null } }, who.id);
  if (!p.ok) return bad(p.error);
  const entry = appendTest(tlog[tlog.length - 1] ?? null, p.kind, actor, p.payload, new Date().toISOString());
  const err = await appendTestLog(who.org_id!, id, profile, entry);
  if (err) return NextResponse.json({ error: /duplicate|unique/i.test(err) ? "Someone else changed the test set just now; reload and try again" : err }, { status: /duplicate|unique/i.test(err) ? 409 : 500 });
  return NextResponse.json({ ok: true, hash: entry.hash, draft: true });
}
