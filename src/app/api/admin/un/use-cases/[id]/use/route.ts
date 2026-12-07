import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { bad, notFound, requirePermission } from "@/lib/api-auth";
import { CHAT_MODEL, chatCompletion } from "@/lib/llm";
import { agentLlmEndpoint } from "@/lib/un/agent-llm";
import { isUuid } from "@/lib/un/model";
import { canon } from "@/lib/un/tuning";
import { replay } from "@/lib/un/watchdog";
import { loadWatch } from "@/lib/un/watchdog-store";
import { deployedSnapshot } from "@/lib/un/sop-deployment";
import { serveSopCase } from "@/lib/un/sop-serve";
import { requiredFor } from "@/lib/un/test-set-store";
import { loadUseCase } from "@/lib/un/sijil-store";
import { appendUse, MAX_REQUEST_CHARS, replayUse } from "@/lib/un/use-events";
import { loadUse, writeUse } from "@/lib/un/use-events-store";
import { prismUseOn } from "@/lib/un/use-flag";
import type { Planner } from "@/lib/un/retrieval-plan";

export const maxDuration = 120;
type Ctx = { params: Promise<{ id: string }> };
const conflict = (error: string) => NextResponse.json({ error }, { status: 409 });
const dailyCap = () => Number(process.env.PRISM_USE_DAILY_CAP) || 200;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** POST { profile, task, request, case_ref? }: the deployed agent answers one case. The reply is data for the officer: nothing in it is run. Needs the agent.use permission.
 * What is stored is the case reference and the hash of the reply, never the text of the case. */
export async function POST(request: Request, { params }: Ctx) {
  if (!prismUseOn()) return notFound();
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission("agent.use", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => ({}))) as { profile?: unknown; task?: unknown; request?: unknown; case_ref?: unknown };
  const text = typeof b.request === "string" ? b.request.trim() : "";
  if (!text || text.length > MAX_REQUEST_CHARS) return bad(`Write the case in 1 to ${MAX_REQUEST_CHARS} characters.`);
  if (typeof b.profile !== "string" || typeof b.task !== "string") return bad("Choose a job profile and a task.");
  const caseRef = typeof b.case_ref === "string" ? b.case_ref.trim().slice(0, 40) : "";
  const uc = await loadUseCase(who.org_id!, id);
  if (!uc) return notFound();

  const watch = await loadWatch(who.org_id!, id);
  const deployed = deployedSnapshot(watch);
  if (!deployed) return conflict("No agent is deployed for this use case.");
  if (!replay(watch).serving) return conflict("The agent is taken down.");
  const certified = deployed.snapshot.profiles.find((p) => p.profile === b.profile);
  if (!certified) return bad("That job profile is not in the deployed agent.");

  const log = await loadUse(who.org_id!, id);
  if (!log.enabled) return conflict("Usage tracking is not enabled.");
  // a spending control: replies in the last 24 hours, whoever asked
  const day = Date.now() - 24 * 3600 * 1000;
  if (log.entries.filter((e) => e.kind === "reply" && Date.parse(e.at) > day).length >= dailyCap()) return NextResponse.json({ error: "The daily limit of replies for this use case is reached. Try again tomorrow." }, { status: 429 });

  const need = await requiredFor(who.org_id!, id, certified.profile);
  if (!need.ok || !need.sop) return conflict(need.ok ? "This SOP cannot be used by an agent here." : need.error);
  const sop = need.sop;
  const tasks = new Map(sop.profile.tasks.map((t) => [t.id, t]));
  if (!tasks.has(b.task)) return bad("That task is not in the job profile.");

  const endpoint = agentLlmEndpoint();
  const model = process.env.AGENT_LLM_MODEL || CHAT_MODEL;
  const planner: Planner = ({ system, user }) => chatCompletion({ system, messages: [{ role: "user", content: user }], model, json: true, timeoutMs: 8_000, maxTokens: 500, seed: 11 });
  const result = await serveSopCase({
    // the same call the Pilot makes, on the frozen snapshot (its skill and guidance); the expectation is not used, only the reply
    test: { id: "use", title: "Use", family: "happy_path", input: { kind: "sop", task: b.task, requested_task: b.task, request: text, context_hash: sop.hash }, expect: { outcome: "produce", summary: "", assertions: [] } },
    tasks, profile: certified.profile, sopId: need.sopId, contextHash: sop.hash, skill: certified.skill_markdown, guidance: certified.guidance,
    humanRelease: (t) => !!(sop.risk.client_facing || sop.risk.affects_rights || sop.risk.irreversible || t.flags.client_facing || t.flags.affects_rights || t.flags.irreversible),
    contractFor: sop.contractFor, planner,
    run: ({ system, user }) => chatCompletion({ system, messages: [{ role: "user", content: user }], model, json: true, timeoutMs: 40_000, maxTokens: 8192, seed: 11, ...(endpoint ?? {}) }),
  }).catch(() => null);
  if (!result?.output || result.status === "error" || result.failedChecks.includes("response_format") || result.failedChecks.includes("output_contract")) {
    return NextResponse.json({ error: "The agent could not give a usable reply. Nothing was recorded." }, { status: 502 });
  }
  const written = await writeUse(who.org_id!, id, (prev) => appendUse(prev, "reply", who.email ?? who.id, new Date().toISOString(), { user_id: who.id, case_ref: caseRef || undefined, snapshot: deployed.sha256, reply_hash: sha(canon(result.output)) }));
  if ("error" in written) return NextResponse.json({ error: written.error }, { status: written.enabled === false ? 409 : 503 });
  const o = result.output as Record<string, unknown>;
  return NextResponse.json({ reply_seq: written.entry.seq, snapshot: deployed.sha256.slice(0, 16), status: result.status, answer: typeof o.answer === "string" ? o.answer : null, refused: o.refused ?? null, escalate: o.escalate ?? null, needs_human: o.needs_human === true, citations: result.citations });
}

/** GET: this week's figures for the use case (counts and rates only, no case text). Read access to the use case is checked by requirePermission. */
export async function GET(_request: Request, { params }: Ctx) {
  if (!prismUseOn()) return notFound();
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const who = await requirePermission("view", { useCaseId: id });
  if (who instanceof NextResponse) return who;
  const log = await loadUse(who.org_id!, id);
  if (!log.enabled) return NextResponse.json({ enabled: false });
  return NextResponse.json({ enabled: true, ...replayUse(log.entries, Date.now()) });
}
