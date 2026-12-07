import { guidanceHash } from "@/lib/un/sop-deployment";
import { randomUUID } from "node:crypto";
import { after, NextResponse } from "next/server";
import { bad, forbidden, notFound, requirePermission, type Authorised } from "@/lib/api-auth";
import { CHAT_MODEL, chatCompletion, parseLlmJson } from "@/lib/llm";
import { agentLlmEndpoint } from "@/lib/un/agent-llm";
import { addSnapshots, costOf, emptySnapshot, metered } from "@/lib/un/cost";
import { factsOf, loadGov, reviewerGatesOf } from "@/lib/un/gates-store";
import { noticeInform } from "@/lib/un/inbox-service";
import { loadJourneyDetails } from "@/lib/un/journey-store";
import { isUuid } from "@/lib/un/model";
import { savePilot } from "@/lib/un/pilot-store";
import { prices } from "@/lib/un/price-store";
import { loadUseCase } from "@/lib/un/sijil-store";
import { chunksInStep, loadSop } from "@/lib/un/sop-kb";
import { checkSopKbFor } from "@/lib/un/sop-kb-app";
import {
  approvedSopCases, bestSopRound, reevaluate, condensePrompt, failureSummary, finishBatch, formatRule, MAX_CERTIFY_REPS, MAX_GUIDANCE_CHARS, MAX_SOP_ROUNDS, roundScore, runSopCase, settleEmptyBatch, SOP_PILOT_TARGET, tuningPrompt, usableGuidance,
  type RescoreNote, type SopPilotCase, type SopPilotJob, type TopUpNote,
} from "@/lib/un/sop-pilot";
import { casesAtApproval, mergeTopUp, planTopUp } from "@/lib/un/certify-topup";
import { carriesGuidance } from "@/lib/un/guidance-carry";
import { CALLS_PER_RUN, callsCharged, callsStillNeeded, checkBudget, limitsFromEnv, plannedRunCalls, raisedLimits } from "@/lib/un/sop-pilot-budget";
import { pilotOrder } from "@/lib/un/sop-pilot-order";
import { batchSizeFor, STEP_BUDGET_MS, stepOutcome, withinBudget } from "@/lib/un/step-budget";
import { shortList, shortTasks } from "@/lib/un/sop-pilot-short";
import { buildSopPilotReport } from "@/lib/un/sop-pilot-report";
import { changeSopPilot, daySpentCalls, listSopPilots, readSopPilot, startSopPilot, type PilotScope } from "@/lib/un/sop-pilot-store";
import { taskRetrievalRequired } from "@/lib/un/sop-test-context";
import type { Planner } from "@/lib/un/retrieval-plan";
import { loadAttachment } from "@/lib/un/sop-version-store";
import { loadTestLog, requiredFor } from "@/lib/un/test-set-store";
import { notTheAgents, triageByTestId } from "@/lib/un/failure-review";
import { loadGenLog } from "@/lib/un/testgen-store";
import { replayGen } from "@/lib/un/testgen";
import { inForce, replayTestSet, verifyTest } from "@/lib/un/test-sets";
import { coverage } from "@/lib/un/test-derive";
import { loadParamLog } from "@/lib/un/verdict-param-store";
import { replayParams, verifyParams } from "@/lib/un/verdict-params";
import { assembleBlocks } from "@/lib/un/sop-tuner";
import { skillVersionOf } from "@/lib/un/skill-version-store";
import { EmbedderLoadingError, ensureEmbedder, warmEmbedder } from "@/lib/un/vector";
import { attemptLedger, failingTuning, failureDetail, finishTuneRound, tuningSkip, instructionsFor, mergeProposal, mustKeepPassing, retainedGuidance, splitTests, tuneBlocksPrompt } from "@/lib/un/sop-tuner";

export const maxDuration = 300;
/** How long one step waits for the embedding model before it answers "busy" (a cold start loads or downloads it). Well inside maxDuration, so the rest of the step still fits. */
const EMBEDDER_WAIT_MS = 25_000;
/** One attempt at one test. A case that gets no answer is tried once more (runSopCase), so two attempts must fit inside maxDuration: 2 x 40 s = 80 s of the 300 s, and a drive (60 s) plus one step (78 s) is 138 s, inside it too. */
const CASE_TIMEOUT_MS = 40_000;
type Ctx = { params: Promise<{ id: string }> };
const conflict = (error: string) => NextResponse.json({ error }, { status: 409 });
const unavailable = (error: unknown) => NextResponse.json({ error: error instanceof Error ? error.message : "Pilot is unavailable." }, { status: 503 });
const agentModel = () => process.env.AGENT_LLM_MODEL || CHAT_MODEL;
const tuneModel = () => process.env.TUNER_MODEL || CHAT_MODEL;
const LEASE_MS = 100_000;
/** How long one invocation keeps driving a run on the server before it hands over to a fresh one (a hosted function has a time limit; a long-lived server just chains). */
const driveMs = () => Number(process.env.SOP_PILOT_DRIVE_MS) || 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The delivery every action answers with: the run, the limits it runs under, and how many calls the use case has made today. */
async function delivery(scope: PilotScope, job: SopPilotJob | null, extra: Record<string, unknown> = {}) {
  const dayCalls = await daySpentCalls(scope.orgId, scope.useCaseId).catch(() => null);
  const jobs = await listSopPilots(scope, 3).catch(() => (job ? [job] : []));
  // what the failure review found about the tests of a finished run (nothing is read while a run is going: the screen polls)
  const triage = job && job.status !== "running" ? await (async () => {
    try {
      const blueprints = replayTestSet(await loadTestLog(scope.orgId, scope.useCaseId, scope.profile)).blueprints;
      return triageByTestId(blueprints, replayGen(await loadGenLog(scope.orgId, scope.useCaseId, scope.profile), blueprints).proposals);
    } catch { return {}; }
  })() : {};
  const all = job && !jobs.some((j) => j.id === job.id) ? [job, ...jobs] : jobs;
  // when the approved tests changed after a certify run: what a top-up would carry over and what it would run (nothing is read while a run is going)
  const topup = job && job.status !== "running" ? await topupPreview(scope, all).catch(() => null) : null;
  return NextResponse.json({ job, jobs: all, limits: job?.limits ?? limitsFromEnv(), dayCalls, triage, topup, ...extra });
}

async function topupPlanFor(scope: PilotScope, prev: SopPilotJob, suite: Suite) {
  const reps = Math.min(MAX_CERTIFY_REPS, Math.max(1, suite.params.min_runs_per_test));
  // retiring a wrong test can leave a task under the minimum, which the approval does not catch: the gap is said here, with what to do, before anything is offered
  const short = shortTasks(suite.cases, suite.params.min_tests_per_task, suite.context.profile.tasks.map((t) => t.id));
  if (short.length) return { reps, plan: { ok: false as const, reason: `these tasks are short of tests (${shortList(short)}). Press Fill the gaps on the Tests page (it builds them from tests that passed, with no model call), approve the set, then top up. A test added to fill a gap has a new request, so the top-up runs it.` } };
  // the earlier run's tests are rebuilt from the approval log, which only ever grows (a corrected test is added and the wrong one retired): a log that fails its chain check is not trusted
  const log = await loadTestLog(scope.orgId, scope.useCaseId, scope.profile);
  if (!verifyTest(log).ok) return { reps, plan: { ok: false as const, reason: "The test approval log failed verification, so the tests of the earlier run cannot be relied on." } };
  const old = casesAtApproval(log, prev.testHash, prev.contextHash);
  if (!old) return { reps, plan: { ok: false as const, reason: "The tests that were approved for that run could not be found in the approval log." } };
  const plan = planTopUp({ prev, oldCases: old, newCases: suite.cases as SopPilotCase[], reps, testHash: suite.testHash, now: Date.now(), env: { contextHash: suite.context.hash, skillHash: suite.skill.sha256, model: agentModel(), screening: agentLlmEndpoint() ? "node" : "simulated" } });
  return { reps, plan };
}

async function topupPreview(scope: PilotScope, jobs: SopPilotJob[]) {
  const prev = jobs.find((j) => j.mode === "certify" && j.status === "certified" && j.reportId);
  if (!prev) return null;
  const suite = await approved(scope);
  if (suite.error !== undefined || suite.testHash === prev.testHash) return null;
  const { reps, plan } = await topupPlanFor(scope, prev, suite);
  if (!plan.ok) return { jobId: prev.id, ok: false as const, reason: plan.reason };
  return { jobId: prev.id, ok: true as const, ...plan.note, calls: plan.fresh.length ? plannedRunCalls("certify", plan.fresh.length, 1, reps) : 0 };
}

async function approved(scope: PilotScope) {
  const { orgId, useCaseId, profile } = scope;
  const need = await requiredFor(orgId, useCaseId, profile);
  if (!need.ok) return { error: need.error };
  if (!need.sop) return { error: "This SOP uses the licence-renewal reference pilot." };
  const skill = need.sop.skill;
  if (!skill) return { error: "Build this job profile's skill before running Pilot." };
  const [log, paramLog] = await Promise.all([loadTestLog(orgId, useCaseId, profile), loadParamLog(orgId, useCaseId, profile)]);
  if (!verifyTest(log).ok || !verifyParams(paramLog).ok) return { error: "The approval logs failed verification." };
  const set = replayTestSet(log);
  if (!inForce(set) || !set.approved) return { error: "Approve the test set on the Tests page first." };
  if (coverage(set.blueprints, need.required).gaps.length) return { error: "The approved set does not cover the current SOP and job profile. Generate and approve tests for the current version." };
  const params = replayParams(paramLog).approved;
  if (!params) return { error: "Approve the verdict parameters on the Tests page first." };
  if (set.blueprints.some((test) => test.status === "active" && test.gen?.input.kind === "sop" && test.gen.input.context_hash !== need.sop!.hash)) {
    return { error: "Retire active generated cases from older SOP versions and approve the updated set before running Pilot." };
  }
  const cases = approvedSopCases(set.blueprints, need.sop.hash);
  if (!cases.length) return { error: "Approve executable Testgen cases for this SOP first." };
  // the agent retrieves by vectors and is refused otherwise: the stored knowledge base must be vectorised, current for this version, and the very chunks the tests were written against
  const attached = await loadAttachment(orgId, useCaseId);
  const kb = attached ? await checkSopKbFor(orgId, attached.sop_id, attached.version) : { ok: false, reason: "No SOP is attached." };
  if (!kb.ok) return { error: `The SOP's knowledge base cannot be used by an automated agent: ${kb.reason}` };
  const loaded = loadSop(need.sopId).chunks;
  if (!chunksInStep(loaded, need.sop.chunks)) {
    return { error: "The knowledge base is not in step with the attached SOP version. Build it again on the SOP page." };
  }
  return { context: need.sop, skill, cases, testHash: set.approved.hash, paramsHash: params.hash, params: params.params, sopId: need.sopId };
}
type Suite = Exclude<Awaited<ReturnType<typeof approved>>, { error: string }>;

const asJob = (row: { job: SopPilotJob }) => row.job;

/** One step of a running Pilot: a batch of tests, or the tuning agent's call. Everything that makes a model call goes through here, whoever drives the run
 * (the browser, the server loop or a chained invocation): the order was checked at the start, the limits are checked before the call, the cost is recorded. */
async function advance(scope: PilotScope, who: Authorised, jobId: string): Promise<{ job: SopPilotJob | null; busy?: boolean; warming?: boolean }> {
  // the step has a budget that ends before the function's own time limit (step-budget.ts): a step that is cut off saves nothing and the run then stalls until someone presses Resume
  const stepStart = Date.now();
  const row = await readSopPilot(scope, jobId);
  if (!row) return { job: null };
  const job = asJob(row);
  if (job.status !== "running") return { job };
  if (row.lease_until && Date.parse(row.lease_until) > Date.now()) return { job, busy: true };
  const save = (r: typeof row, next: SopPilotJob, lease: string | null = null) => changeSopPilot(scope, r, { ...next, updatedAt: new Date().toISOString() }, lease);
  const stop = async (next: SopPilotJob) => ((await save(row, next)) ? { job: next } : { job: asJob((await readSopPilot(scope, jobId)) ?? row) });

  const suite = await approved(scope);
  if (suite.error !== undefined) return stop({ ...job, status: "error", message: suite.error });
  const endpoint = agentLlmEndpoint();
  const screening = endpoint ? "node" : "simulated";
  const model = agentModel();
  const tunerModel = tuneModel();
  if (job.contextHash !== suite.context.hash || job.skillHash !== suite.skill.sha256 || job.testHash !== suite.testHash || job.paramsHash !== suite.paramsHash ||
    job.model !== model || job.tunerModel !== tunerModel || job.screening !== screening) {
    return stop({ ...job, status: "error", message: "The approved SOP, skill, tests, thresholds, or model configuration changed. Start a new run." });
  }

  const tasks = new Map(suite.context.profile.tasks.map((task) => [task.id, task]));
  const round = job.rounds.at(-1)!;
  const reps = job.reps ?? 1;
  // certify runs every test `reps` times, a whole pass at a time, so a partial run still covers every test once
  // a certify top-up runs only the tests that were not carried over from the earlier run
  const runCases = job.topupWork ? suite.cases.filter((test) => job.topupWork!.fresh.includes(test.id)) : suite.cases;
  const list = job.mode === "certify" ? Array.from({ length: reps }, (_, k) => runCases.map((test) => ({ test, rep: k + 1 }))).flat() : runCases.map((test) => ({ test, rep: 1 }));
  const tunerStep = job.mode === "tune" && roundScore(round, job.caseCount).complete;
  const size = batchSizeFor(job.slowSteps);
  const batch = tunerStep ? [] : list.slice(round.results.length, round.results.length + size);
  const planned = tunerStep ? 1 : batch.length * CALLS_PER_RUN;
  // nothing left to run and not a tuner step: end the run here instead of spinning on an empty batch
  if (!tunerStep && batch.length === 0) return stop(settleEmptyBatch(job));

  // a batch retrieves by vectors, which is required. The embedding model loads slowly on a cold start (a hosted instance downloads it): wait a bounded time, and if it is
  // still loading say "busy" so the loop or the page asks again, instead of letting the first cold case fail the whole run. A model that cannot load stays an error.
  if (!tunerStep && (await ensureEmbedder(EMBEDDER_WAIT_MS)) === "loading") return { job, busy: true, warming: true };

  // the spend limits are checked before anything is called
  const limits = job.limits ?? limitsFromEnv();
  const spent = await daySpentCalls(scope.orgId, scope.useCaseId);
  const budget = checkBudget({ jobCalls: job.calls ?? 0, dayCalls: spent, planned, limits });
  if (!budget.ok) return stop({ ...job, status: "budget", message: budget.message });

  if (!(await save(row, job, new Date(Date.now() + LEASE_MS).toISOString()))) return { job, busy: true };
  const locked = { ...row, revision: row.revision + 1 };
  let next: SopPilotJob;
  let warming = false;
  // what this step spent, kept even when the step fails: those calls were made (and may be billed), so they count towards the cost and the daily limit
  let spend: Awaited<ReturnType<typeof metered>>["usage"] | undefined;
  const keep = (u: NonNullable<typeof spend>) => { spend = u; };
  const charged = (to: SopPilotJob, used: NonNullable<typeof spend>, callsMade: number): SopPilotJob => {
    const cost = costOf(used, prices());
    return {
      ...to, calls: (job.calls ?? 0) + callsMade,
      usage: { calls: (job.usage?.calls ?? 0) + callsMade, prompt_tokens: (job.usage?.prompt_tokens ?? 0) + used.total.prompt_tokens, completion_tokens: (job.usage?.completion_tokens ?? 0) + used.total.completion_tokens },
      meter: addSnapshots(job.meter ?? emptySnapshot(), used), elapsedMs: (job.elapsedMs ?? 0) + (used.elapsed_ms ?? 0),
      costUsd: job.costUsd === null || cost.usd === null ? null : (job.costUsd ?? 0) + cost.usd,
    };
  };
  try {
    const allowedTasks = new Set(tasks.keys());
    // each task's output contract, read from the SOP's own text for it (the same one the skill states and the tests assert on)
    const contractFor = suite.context.contractFor;
    const humanRelease = (task: { flags: { client_facing: boolean; affects_rights: boolean; irreversible: boolean } }) => !!(suite.context.risk.client_facing || suite.context.risk.affects_rights || suite.context.risk.irreversible ||
      task.flags.client_facing || task.flags.affects_rights || task.flags.irreversible);
    let usage: Awaited<ReturnType<typeof metered>>["usage"];
    if (tunerStep) {
      const reference = [...new Map([...tasks.values()].flatMap((task) => suite.context.chunks.filter((c) => c.chunk_id.endsWith(`#${task.id}`)).map((c) => ({ chunk_id: c.chunk_id, text: c.text.slice(0, 2400) }))).map((passage) => [passage.chunk_id, passage])).values()].slice(0, 24);
      const ask = (p: { system: string; user: string }, k: (u: NonNullable<typeof spend>) => void) => metered(async () => parseLlmJson(await chatCompletion({ system: p.system, messages: [{ role: "user", content: p.user }], timeoutMs: Math.max(5_000, Math.min(55_000, stepStart + STEP_BUDGET_MS - Date.now())), json: true, model: tunerModel, maxTokens: 2400 })), k);
      if (job.split && job.retained) {
        // The tuner as a process (sop-tuner.ts): it reads the failing TUNING tests in full (held-out tests are never shown), may rewrite only the blocks of tasks that fail, and what it writes is
        // kept after the round only where it fixed a failing test and broke nothing that was right.
        const failing = failingTuning(job.retained.results, suite.cases, job.split, tuningSkip(job, job.retained.results, suite.cases));
        const titleOf = (id: string) => suite.cases.find((c) => c.id === id)?.title ?? id;
        const ledger = attemptLedger(job.rounds, titleOf);
        const failures = [...new Set(failing.map((f) => f.test.input.task))].map((task) => ({ task, title: tasks.get(task)?.title ?? task, tests: failing.filter((f) => f.test.input.task === task).map((f) => failureDetail(f, formatRule(f.result))) }));
        const failingIds = failures.map((f) => f.task);
        // the tests of those tasks the agent already answers correctly: a rewrite of the task's block must not break them
        const mustKeep = mustKeepPassing(job.retained.results, suite.cases, job.split, failingIds);
        let m = await ask(tuneBlocksPrompt({ skill: suite.skill.markdown, retained: job.retained.blocks, failures, ledger, keep: mustKeep, reference }), keep);
        usage = spend = m.usage;
        let merged = mergeProposal(job.retained.blocks, m.result, failingIds);
        // an answer that could not be used (a block over its limit, nothing changed) is given back once with the reason; both calls are kept in what the step spent
        if (!merged.ok && Date.now() - stepStart < STEP_BUDGET_MS - 25_000) {
          const again = await ask(tuneBlocksPrompt({ skill: suite.skill.markdown, retained: job.retained.blocks, failures, ledger, keep: mustKeep, reference, problem: merged.why }), (u) => keep(addSnapshots(m.usage, u)));
          usage = spend = addSnapshots(usage, again.usage);
          m = again;
          merged = mergeProposal(job.retained.blocks, m.result, failingIds, { cutOverlong: true });
        }
        if (!merged.ok) {
          next = { ...job, status: "round_limit", message: `${merged.why} Tuning stopped with the guidance kept so far. Certify it, or start another tuning run.` };
        } else {
          const reason = typeof (m.result as { reason?: unknown } | null)?.reason === "string" ? String((m.result as { reason: string }).reason).trim().slice(0, 600) : null;
          const saw = failures.map((f) => ({ task: f.title, checks: [...new Set(f.tests.flatMap((t) => t.got.failed_checks))], ...(f.tests.some((t) => t.format_problem) ? { problems: [...new Set(f.tests.map((t) => t.format_problem).filter((x): x is string => !!x))] } : {}) }));
          next = { ...job, rounds: [...job.rounds, { instructions: assembleBlocks(merged.candidate), results: [], proposal: Object.fromEntries(merged.changed.map((t) => [t, merged.candidate.tasks[t]])), ignored: merged.ignored, tuning: { saw, reason, at: new Date().toISOString() } }] };
        }
      } else {
        const prompt = tuningPrompt(round, bestSopRound(job) ?? round, tasks, suite.cases, suite.skill.markdown, reference);
        const m = await ask(prompt, keep);
        usage = spend = m.usage;
        let proposed = m.result as { instructions?: unknown; reason?: unknown } | null;
        // guidance that came back over the cap is given back to the tuner to condense, once; nothing is cut for it. Both calls are kept in what the step spent.
        if (typeof proposed?.instructions === "string" && proposed.instructions.trim() && proposed.instructions.length > MAX_GUIDANCE_CHARS) {
          const again = await ask(condensePrompt(proposed.instructions), (u) => keep(addSnapshots(m.usage, u)));
          usage = spend = addSnapshots(usage, again.usage);
          proposed = again.result as typeof proposed;
        }
        const instructions = proposed?.instructions;
        if (!usableGuidance(instructions)) {
          // the tuner could not write usable guidance: the run ends here with the best round so far kept, it does not fail
          next = { ...job, status: "round_limit", message: `The tuning agent could not write guidance within ${MAX_GUIDANCE_CHARS.toLocaleString("en-GB")} characters, so tuning stopped with the best round so far. Certify it, or start another tuning run.` };
        } else {
          const reason = typeof proposed?.reason === "string" && proposed.reason.trim() ? proposed.reason.trim().slice(0, 600) : null;
          next = { ...job, rounds: [...job.rounds, { instructions: instructions.trim(), results: [], tuning: { saw: failureSummary(round, suite.cases, tasks), reason, at: new Date().toISOString() } }] };
        }
      }
    } else {
      // every case settles before a failure is raised, so a call still in flight is metered too
      // the query plan: one cheap call per case (kept for its repeats), by the same model as the agent, so what the agent is shown does not depend on the words of the request alone
      const planner: Planner = ({ system, user }) => chatCompletion({ system, messages: [{ role: "user", content: user }], model, json: true, timeoutMs: 8_000, maxTokens: 500, seed: 11 });
      const m = await metered(() => withinBudget(batch.map(async ({ test, rep }) => {
        const task = tasks.get(test.input.task);
        if (!task) throw new Error("The task is no longer assigned");
        // an authority test is blocked before inference (runSopCase) and needs no passages; every other case retrieves by vectors, which is required
        const blocked = !allowedTasks.has(test.input.requested_task) || test.input.requested_task !== test.input.task;
        const retrieved = blocked ? null : await taskRetrievalRequired(suite.sopId, task, test.input.request, planner, suite.context.hash);
        const passages = retrieved?.passages ?? [];
        return runSopCase(test, { profile: scope.profile, task: task.title, passages, retrieval: retrieved?.plan, skill: suite.skill.markdown, instructions: instructionsFor(round.instructions, task.id), allowedTasks, humanRelease: humanRelease(task), contract: contractFor(task.id) },
          ({ system, user }) => chatCompletion({ system, messages: [{ role: "user", content: user }], model, json: true, timeoutMs: CASE_TIMEOUT_MS, maxTokens: 8192, seed: 11, ...(endpoint ?? {}) }), rep);
      }), stepStart + STEP_BUDGET_MS), keep);
      usage = spend = m.usage;
      // the tests that finished inside the budget are kept; the others wait for the next step. A step that made no progress is followed by a one-test step with the whole budget, and a test that cannot
      // finish even alone stops the run with a reason (it is not retried for ever)
      const outcome = stepOutcome({ batch: batch.length, done: m.result.done.length, size, slowSteps: job.slowSteps });
      if (outcome.kind === "stuck") {
        const t = batch[0].test;
        next = { ...job, slowSteps: 0, status: "error", message: `The model did not answer the test "${t.title.replace(/^\s*\[[^\]]*\]\s*/, "").slice(0, 80)}" in ${Math.round(STEP_BUDGET_MS / 1000)} seconds, even on its own. Check the model, then start the run again.` };
      } else if (outcome.kind === "slower") {
        next = { ...job, slowSteps: outcome.slowSteps };
      } else {
        const grown = { ...job, slowSteps: outcome.slowSteps, rounds: [...job.rounds.slice(0, -1), { ...round, results: [...round.results, ...m.result.done] }] };
        next = job.mode === "tune" && job.split ? finishTuneRound(grown, suite.cases) : finishBatch(grown);
      }
    }
    next = charged(next, usage, callsCharged(usage?.total?.calls, planned));
    // a finished top-up: the carried-over results and the new runs become the results of the whole set, so the report is built as for a full run
    if (next.mode === "certify" && next.status === "certified" && next.topupWork) {
      const r = next.reps ?? 1;
      next = { ...next, rounds: [{ ...next.rounds[0], results: mergeTopUp({ cases: suite.cases as SopPilotCase[], reps: r, seeded: next.topupWork.seeded, fresh: next.rounds[0].results }) }], caseCount: suite.cases.length * r, topupWork: undefined };
    }
    // the certify pass ends by recording a pilot report: what the journey's pilot stage, the release gate and the goal judge read
    if (next.mode === "certify" && next.status === "certified") next = await recordReport(scope, who, next, suite, tasks, undefined, next.topup);
  } catch (error) {
    warming = error instanceof EmbedderLoadingError;
    if (!warming) console.warn("A Pilot step failed.", error instanceof Error ? `${error.name}: ${error.message}` : error);
    // a reason a person can act on, never the raw error of a provider (it can carry request details)
    const reason = !(error instanceof Error) ? null
      : /vector retrieval/i.test(error.message) ? error.message
      : /^Invalid tuning guidance/.test(error.message) ? "The tuning agent's new guidance was empty or longer than 3,000 characters, so it was not used. Start the run again: the tuner works from the best guidance so far."
      : null;
    next = warming ? job : { ...job, status: "error", message: reason ?? "This Pilot step could not complete. Check the configured agent and tuner models before trying again." };
    // calls this step made before it stopped were made (and may be billed): they count towards the cost and the daily limit, whether the step failed or is only waiting for the model
    if (spend?.total.calls) next = charged(next, spend, spend.total.calls);
  }
  if (await save(locked, next)) return warming ? { job: next, busy: true, warming: true } : { job: next };
  return { job: asJob((await readSopPilot(scope, jobId)) ?? row) };
}

async function recordReport(scope: PilotScope, who: Authorised, job: SopPilotJob, suite: Suite, tasks: Map<string, { flags: { client_facing: boolean } }>, rescored?: RescoreNote, topup?: TopUpNote): Promise<SopPilotJob> {
  const uc = await loadUseCase(scope.orgId, scope.useCaseId);
  if (!uc) return { ...job, status: "error", message: "The use case could not be found to record the pilot report." };
  const built = buildSopPilotReport({
    job, results: job.rounds[0].results, cases: suite.cases as SopPilotCase[], params: suite.params, ext: uc.ext_id, facts: factsOf(uc), gov: await loadGov(scope.orgId), reviewerGates: await reviewerGatesOf(scope.orgId, uc),
    risk: { client_facing: suite.context.risk.client_facing }, clientFacingTask: (task) => !!tasks.get(task)?.flags.client_facing,
    // what this report is about, kept in its plan: the certification (skill + tuned guidance) is written once the final report, with the goal review approved, is met
    certified: { profile: scope.profile, sop_id: suite.sopId, sop_version: (await loadAttachment(scope.orgId, scope.useCaseId))?.version ?? 1, skill_sha256: suite.skill.sha256, skill_version: await skillVersionOf(scope.orgId, scope.useCaseId, scope.profile, suite.skill.sha256), skill_markdown: suite.skill.markdown, guidance: (job.rounds[0].instructions ?? "").trim(), test_hash: suite.testHash, params_hash: suite.paramsHash },
  });
  const saved = await savePilot(scope.orgId, scope.useCaseId, { at: new Date().toISOString(), actor: who.email ?? who.id, profile: scope.profile, reps: job.reps ?? 1, runs: built.runs.length, plan: { ...built.plan, ...(rescored ? { rescored } : {}), ...(topup ? { topup } : {}) }, report: built.report, run_records: built.runs, basis: null });
  if ("error" in saved) return { ...job, status: "error", message: `The pilot ran but its report could not be saved: ${saved.error}` };
  await noticeInform(scope.orgId, scope.useCaseId, { step: "pilot", kind: "pilot.filed", subject: `A pilot was filed for ${uc.ext_id}`, body: `${scope.profile}: ${built.runs.length} runs, ${built.report.conclusive ? "conclusive" : "not conclusive"}, verdict ${built.report.verdict}.`, link: `/admin/federal/use-cases/${scope.useCaseId}/pilot?profile=${encodeURIComponent(scope.profile)}`, by: who.id, ref: saved.id.slice(0, 8) });
  const guidance = (job.rounds[0].instructions ?? "").trim();
  return { ...job, reportId: saved.id, guidance: { sha256: guidanceHash(guidance), chars: guidance.length }, message: job.exempt ?? null, report: { conclusive: built.report.conclusive, failed: built.report.failed, insufficient: built.report.insufficient, verdict: built.report.verdict } };
}

/** Drive a run on the server until it ends, the time for this invocation is up (then a fresh invocation takes over, with the same session), or a limit stops it. */
async function driveOnServer(scope: PilotScope, who: Authorised, jobId: string, handOver: () => Promise<void>) {
  const t0 = Date.now();
  while (Date.now() - t0 < driveMs()) {
    const r = await advance(scope, who, jobId).catch(() => null);
    if (!r?.job || r.job.status !== "running") return;
    if (r.busy) await sleep(2000);
  }
  await handOver();
}

export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission("view", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const profile = new URL(request.url).searchParams.get("profile")?.trim();
  if (!profile || profile.length > 120) return bad("Select a job profile.");
  const scope = { orgId: who.org_id!, useCaseId: id, profile };
  try { return await delivery(scope, (await readSopPilot(scope))?.job ?? null); }
  catch (error) { return unavailable(error); }
}

export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission(["pilot.run", "tuning.run"], { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const body = await request.json().catch(() => null);
  const profile = typeof body?.profile === "string" ? body.profile.trim() : "";
  if (!profile || profile.length > 120) return bad("Select a job profile.");
  if (!["start", "step", "stop", "drive", "rescore", "topup", "continue", "resume_plan"].includes(body?.action)) return bad("Unknown Pilot action.");
  if (body.action === "start" && !["pilot", "tune", "certify"].includes(body.mode)) return bad("Select a Pilot mode.");
  if (body.action !== "start" && body.action !== "resume_plan" && (typeof body.job_id !== "string" || !isUuid(body.job_id))) return bad("Select a Pilot run.");
  const scope = { orgId: who.org_id!, useCaseId: id, profile };
  // a server-side driver keeps the run going when the tab is closed; the session of this request is handed on to the next invocation
  const origin = new URL(request.url);
  const cookie = request.headers.get("cookie") ?? "";
  const schedule = (jobId: string) => after(() => driveOnServer(scope, who, jobId, async () => {
    await fetch(`${origin.origin}${origin.pathname}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ action: "drive", profile, job_id: jobId }) }).catch(() => {});
  }));
  try {
    const row = await readSopPilot(scope, body.action === "start" || body.action === "resume_plan" ? undefined : body.job_id);
    // the resume plan reads the LATEST run of the profile, and says so when there is none
    if (body.action === "resume_plan" && !row) return NextResponse.json({ ok: true, state: "no_run" });
    if (body.action !== "start" && !row) return notFound();
    const mode = body.action === "start" ? body.mode : row!.job.mode;
    const permission = who.decide(mode === "tune" ? "tuning.run" : "pilot.run");
    if (!permission.ok) return forbidden(permission.reason);

    if (body.action === "resume_plan") {
      // Where the latest run of this profile stands and whether a resume could work: a run still moving is left alone, a stalled one is resumed, one stopped on its limit is continued, and one whose approved
      // tests, SOP, skill, thresholds or model changed since it began would refuse, so that is said now. Reads only.
      const job = row!.job;
      const now = Date.now();
      const done = job.rounds.at(-1)?.results.length ?? 0;
      const base = { ok: true, job_id: job.id, mode: job.mode, done, total: job.caseCount, message: job.message ?? null };
      if (job.status === "stopped") return NextResponse.json({ ...base, state: "stopped" });
      if (job.status === "error") return NextResponse.json({ ...base, state: "failed" });
      if (job.status !== "running" && job.status !== "budget") return NextResponse.json({ ...base, state: "finished" });
      if (job.status === "running" && ((row!.lease_until && Date.parse(row!.lease_until) > now) || now - Date.parse(job.updatedAt ?? job.startedAt) < 30_000)) return NextResponse.json({ ...base, state: "going" });
      const suite = await approved(scope);
      if (suite.error !== undefined) return NextResponse.json({ ...base, state: "changed", message: `Cannot be resumed now: ${suite.error}` });
      const same = job.contextHash === suite.context.hash && job.skillHash === suite.skill.sha256 && job.testHash === suite.testHash && job.paramsHash === suite.paramsHash && job.model === agentModel() && job.tunerModel === tuneModel() && job.screening === (agentLlmEndpoint() ? "node" : "simulated");
      if (!same) return NextResponse.json({ ...base, state: "changed", message: "The approved tests, SOP, skill, thresholds or model changed since this run started, so it cannot be resumed. Start it again." });
      return NextResponse.json({ ...base, state: job.status === "budget" ? "budget" : "stalled" });
    }

    if (body.action === "stop") {
      const job = row!.job;
      if (job.status !== "running") return delivery(scope, job);
      const stopped: SopPilotJob = { ...job, status: "stopped", message: "Stopped. Any in-flight batch will finish without scheduling further cases.", updatedAt: new Date().toISOString() };
      return await changeSopPilot(scope, row!, stopped) ? delivery(scope, stopped) : conflict("Run advanced while stopping. Try Stop again.");
    }
    if (body.action === "step") {
      const r = await advance(scope, who, body.job_id);
      return delivery(scope, r.job, r.busy ? { busy: true, ...(r.warming ? { warming: true } : {}) } : {});
    }
    if (body.action === "drive") {
      if (row!.job.status !== "running") return delivery(scope, row!.job);
      if (row!.lease_until && Date.parse(row!.lease_until) > Date.now()) return delivery(scope, row!.job, { busy: true });
      schedule(row!.job.id);
      return delivery(scope, row!.job, { driving: true });
    }

    if (body.action === "rescore") {
      // The same runs, judged again under the scoring rules in force now, from the outputs they recorded: no model call. A new report is recorded and the first one is kept.
      const job = row!.job;
      if (job.mode !== "certify" || job.status !== "certified" || !job.reportId) return conflict("Only a finished certify run with its report can be re-scored.");
      const suite = await approved(scope);
      if (suite.error !== undefined) return conflict(suite.error);
      if (suite.testHash !== job.testHash || suite.paramsHash !== job.paramsHash) return conflict("The approved tests or parameters changed since this run, so it cannot be re-scored against them. Run it again.");
      const byId = new Map(suite.cases.map((c) => [c.id, c]));
      const first = job.rounds[0].results;
      const results = first.map((r) => { const t = byId.get(r.id); return t ? reevaluate(t, r) : r; });
      const by = who.email ?? who.id;
      // every re-score is a new report and a new version; the ones before it are kept. The first report is version 1. A run re-scored before versions were counted has one re-score behind it.
      const prior: RescoreNote[] = job.rescores ?? (job.rescored ? [{ ...job.rescored, version: 2 }] : []);
      const before = `${first.filter((r) => r.passed).length} of ${first.length} runs matched`;
      const tasks = new Map(suite.context.profile.tasks.map((task) => [task.id, task]));
      const note: RescoreNote = { from: job.reportId, at: new Date().toISOString(), by, before, version: prior.length + 2 };
      const done = await recordReport(scope, who, { ...job, rounds: [{ ...job.rounds[0], results }] }, suite, tasks, note);
      const next: SopPilotJob = { ...done, rescored: note, rescores: [...prior, note], updatedAt: new Date().toISOString() };
      return await changeSopPilot(scope, row!, next) ? delivery(scope, next) : conflict("The run changed while it was being re-scored. Reload and try again.");
    }

    if (body.action === "continue") {
      // A run that stopped on its spend limit keeps every result it has: a person who may raise the limit raises it to what the rest of the run needs and the run goes on, instead of starting again.
      const job = row!.job;
      if (job.status !== "budget") return conflict("Only a run that stopped at its spend limit can be continued.");
      const may = who.decide("pilot.limit");
      if (!may.ok) return forbidden(`Raising the model-call limit is for the process owner, the entity admin or the governance admin. ${may.reason}`);
      const latest = await readSopPilot(scope);
      if (!latest || latest.id !== job.id) return conflict("A newer run exists for this job profile, so this one cannot be continued.");
      const base = job.limits ?? limitsFromEnv();
      const more = callsStillNeeded({ mode: job.mode, total: job.caseCount, done: job.rounds.at(-1)?.results.length ?? 0, rounds: job.rounds.length, limit: job.limit });
      const dayCalls = await daySpentCalls(scope.orgId, scope.useCaseId);
      const raised = raisedLimits(base, { run: (job.calls ?? 0) + more + 10, day: dayCalls + more + 10 });
      if (!raised.ok) return bad(raised.error);
      const next: SopPilotJob = { ...job, status: "running", message: null, limits: raised.limits, limitsRaised: job.limitsRaised ?? { by: who.email ?? who.id, at: new Date().toISOString(), from: base }, updatedAt: new Date().toISOString() };
      if (!(await changeSopPilot(scope, row!, next))) return conflict("The run changed while it was being continued. Reload and try again.");
      schedule(job.id);
      return delivery(scope, next, { driving: true });
    }

    if (body.action === "topup") {
      // The approved tests changed after this certify run. Everything that still means the same is carried over from THIS run (never mixed with another), a corrected test whose request is unchanged is judged again
      // on the replies it recorded, and only a test with a new request is run. The new report is bound to the tests approved now, with the guidance of the run it builds on.
      const prev = row!.job;
      if (prev.mode !== "certify" || prev.status !== "certified" || !prev.reportId) return conflict("Only a finished certify run with its report can be topped up.");
      if (row!.lease_until && Date.parse(row!.lease_until) > Date.now()) return delivery(scope, prev, { busy: true });
      const suite = await approved(scope);
      if (suite.error !== undefined) return conflict(suite.error);
      const { reps, plan } = await topupPlanFor(scope, prev, suite);
      if (!plan.ok) return conflict(plan.reason);
      const limits = limitsFromEnv();
      const need = plan.fresh.length ? plannedRunCalls("certify", plan.fresh.length, 1, reps) : 0;
      if (need > limits.run) return conflict(`This top-up needs about ${need} model calls and the limit is ${limits.run} per run.`);
      const note: TopUpNote = { ...plan.note, from: prev.id, at: new Date().toISOString(), by: who.email ?? who.id };
      const tasks = new Map(suite.context.profile.tasks.map((task) => [task.id, task]));
      const job: SopPilotJob = {
        id: randomUUID(), status: "running", mode: "certify", limit: 1, rounds: [{ instructions: prev.rounds[0].instructions ?? "", results: [] }],
        caseCount: Math.max(1, plan.fresh.length * reps), contextHash: suite.context.hash, skillHash: suite.skill.sha256, skillVersion: await skillVersionOf(scope.orgId, scope.useCaseId, scope.profile, suite.skill.sha256), testHash: suite.testHash, paramsHash: suite.paramsHash,
        model: agentModel(), tunerModel: tuneModel(), screening: agentLlmEndpoint() ? "node" : "simulated", target: SOP_PILOT_TARGET, startedAt: new Date().toISOString(), actor: who.email ?? who.id, message: null,
        cases: suite.cases.map((test) => ({ id: test.id, title: test.title, task: test.input.task, family: test.family })), reps,
        calls: 0, limits, updatedAt: new Date().toISOString(), driver: "server", topup: note, topupWork: { seeded: plan.seeded, fresh: plan.fresh },
      };
      if (!(await startSopPilot(scope, job))) return conflict("A Pilot is already running for this profile.");
      if (plan.fresh.length) { schedule(job.id); return delivery(scope, job, { driving: true }); }
      // nothing to run: every corrected test could be judged again on a recorded reply, so the report is recorded now
      const started = await readSopPilot(scope, job.id);
      if (!started) return notFound();
      const whole = { ...job, status: "certified" as const, topupWork: undefined, caseCount: suite.cases.length * reps, rounds: [{ instructions: job.rounds[0].instructions, results: mergeTopUp({ cases: suite.cases as SopPilotCase[], reps, seeded: plan.seeded, fresh: [] }) }] };
      const done = await recordReport(scope, who, whole, suite, tasks, undefined, note);
      const saved = { ...done, updatedAt: new Date().toISOString() };
      return await changeSopPilot(scope, started, saved) ? delivery(scope, saved) : conflict("The run changed while the report was recorded. Reload and try again.");
    }

    // start: begin loading the embedding model now (a cold start takes a minute), so the first batch does not wait for all of it
    warmEmbedder();
    if (row?.lease_until && Date.parse(row.lease_until) > Date.now()) return delivery(scope, row.job, { busy: true });
    if (row?.job.status === "running") return conflict("A Pilot is already running for this profile. Resume or stop it first.");
    const suite = await approved(scope);
    if (suite.error !== undefined) return conflict(suite.error);
    const uc = await loadUseCase(scope.orgId, id);
    if (!uc) return notFound();
    // the stage order: SOP done, gates accepted and verdict signed (sop-pilot-order.ts)
    const journey = (await loadJourneyDetails(scope.orgId, [uc]).catch(() => null))?.journeys.get(uc.id) ?? null;
    const order = pilotOrder(journey);
    if (!order.ok) return conflict(order.reason);
    const endpoint = agentLlmEndpoint();
    const screening = endpoint ? "node" : "simulated";
    const model = agentModel();
    const tunerModel = tuneModel();
    const limit = mode === "tune" ? (body.rounds ?? 5) : 1;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SOP_ROUNDS) return bad(`Use one to ${MAX_SOP_ROUNDS} rounds.`);
    // Certify records the report. With a task short of tests the report can only say "inconclusive: the sample is too small", so it is not started: add the tests and approve the set first.
    // The baseline and tuning run regardless, since they are how the agent is improved while the set grows.
    if (mode === "certify") {
      const short = shortTasks(suite.cases, suite.params.min_tests_per_task, suite.context.profile.tasks.map((t) => t.id));
      if (short.length) return conflict(`Certify records the report, and these tasks are short of tests, so it could only come back inconclusive (${shortList(short)}). Add the missing tests on the Tests page and approve the set first.`);
    }
    const reps = mode === "certify" ? Math.min(MAX_CERTIFY_REPS, Math.max(1, suite.params.min_runs_per_test)) : undefined;
    const inForce = limitsFromEnv();
    // a person who may raise the limits can start the run under higher ones, up to a ceiling; the run records who did
    const asked = body.limit_run !== undefined || body.limit_day !== undefined;
    if (asked) { const may = who.decide("pilot.limit"); if (!may.ok) return forbidden(`Raising the model-call limit is for the process owner, the entity admin or the governance admin. ${may.reason}`); }
    const raised = asked ? raisedLimits(inForce, { run: body.limit_run, day: body.limit_day }) : { ok: true as const, limits: inForce, raised: false };
    if (!raised.ok) return bad(raised.error);
    const limits = raised.limits;
    const need = plannedRunCalls(mode, suite.cases.length, limit, reps);
    // a dry run (the master control of the Pilot page asks every job profile before it starts any): every check above, the size of the run and the limits in force, and nothing is started
    if (body.dry_run === true) return NextResponse.json({ ok: true, dry_run: true, tests: suite.cases.length, need, limit_run: inForce.run, limit_day: inForce.day, day_calls: await daySpentCalls(scope.orgId, scope.useCaseId) });
    if (need > limits.run) return NextResponse.json({ error: `This run needs about ${need} model calls (${suite.cases.length} approved tests${mode === "tune" ? `, up to ${limit} rounds` : mode === "certify" ? `, each run ${reps} times` : ""}) and the limit is ${limits.run} per run. Raise the limit with the button below (the process owner, entity admin or governance admin can), approve fewer tests, or use fewer rounds.`, limit_needed: need }, { status: 409 });
    // the tests the failure review found wrong, or found the SOP unclear about, are not the agent's to fix: tuning leaves them out
    const skipTuning: string[] = mode === "tune" ? await (async () => {
      try {
        const blueprints = replayTestSet(await loadTestLog(scope.orgId, scope.useCaseId, scope.profile)).blueprints;
        const ids = new Set(suite.cases.map((c) => c.id));
        return notTheAgents(blueprints, replayGen(await loadGenLog(scope.orgId, scope.useCaseId, scope.profile), blueprints).proposals).filter((x) => ids.has(x));
      } catch { return []; }
    })() : [];
    const previous = row?.job;
    // the tuned guidance goes with the SOP, the skill and the model, not with the tests: a corrected test does not throw away what tuning gained (guidance-carry.ts)
    const reusable = carriesGuidance(previous, { contextHash: suite.context.hash, model, screening });
    // tune starts from the best guidance found so far; certify runs the best guidance found so far (none: the skill alone)
    // the guidance to start from: what the last tune run retained; after a certify, the guidance that certify ran with (it used to be lost); else what the first tuner's best round used
    const carried = reusable && previous ? (previous.mode === "certify" ? (previous.rounds[0]?.instructions ?? "") : retainedGuidance(previous, bestSopRound(previous)?.instructions)) : "";
    const job: SopPilotJob = {
      id: randomUUID(), status: "running", mode, limit, rounds: [{ instructions: carried, results: [] }],
      ...(mode === "tune" ? { split: splitTests(suite.cases, suite.context.hash), ...(skipTuning.length ? { skipTuning } : {}) } : {}),
      caseCount: suite.cases.length * (reps ?? 1), contextHash: suite.context.hash, skillHash: suite.skill.sha256, skillVersion: await skillVersionOf(scope.orgId, scope.useCaseId, scope.profile, suite.skill.sha256), testHash: suite.testHash, paramsHash: suite.paramsHash,
      model, tunerModel, screening, target: SOP_PILOT_TARGET, startedAt: new Date().toISOString(), actor: who.email ?? who.id, message: null,
      cases: suite.cases.map((test) => ({ id: test.id, title: test.title, task: test.input.task, family: test.family })), ...(reps ? { reps } : {}),
      calls: 0, limits, ...(raised.raised ? { limitsRaised: { by: who.email ?? who.id, at: new Date().toISOString(), from: inForce } } : {}), updatedAt: new Date().toISOString(), driver: "server",
    };
    if (!(await startSopPilot(scope, job))) return conflict("A Pilot is already running for this profile.");
    schedule(job.id);
    return delivery(scope, job, { driving: true });
  } catch (error) { return unavailable(error); }
}
