import { NextResponse } from "next/server";
import { CHAT_MODEL, chatCompletion } from "@/lib/llm";
import { agentLlmEndpoint } from "@/lib/un/agent-llm";
import { CATALOGUE, RUN_ROUTE, guideModel, guideOn, guideRunOn, runGuide, type Call } from "@/lib/un/guide";
import { estimateRun, execHandOff, execRead, viewer } from "@/lib/un/guide-exec";
import { openGuideLog } from "@/lib/un/guide-store";
import { requirePermission } from "@/lib/api-auth";

export const maxDuration = 120;

/** POST { message, use_case_id? } -> the Guide's answer: what its read tools found, a plain-text reply, and (at most) one run it proposes. Nothing here runs a run tool:
 * that is guide/run, after a click. Off (404) unless PRISM_GUIDE=1. Fails closed with 503 when the log or the model is not there. */
export async function POST(request: Request) {
  if (!guideOn()) return NextResponse.json({ error: "Prism Guide is switched off." }, { status: 404 });
  const who = await requirePermission("view");
  if (who instanceof NextResponse) return who;
  const b = (await request.json().catch(() => null)) as { message?: unknown; use_case_id?: unknown } | null;
  const message = typeof b?.message === "string" ? b.message.trim() : "";
  if (!message || message.length > 1000) return NextResponse.json({ error: "Write a message of up to 1000 characters." }, { status: 400 });
  if (!(process.env.LLM_API_KEY ?? process.env.OPENROUTER_API_KEY) && !agentLlmEndpoint()) return NextResponse.json({ error: "No model is configured, so the Guide cannot answer. The rest of Prism works as before." }, { status: 503 });
  const log = await openGuideLog(who.org_id!, who.id);
  if ("error" in log) return NextResponse.json({ error: log.error }, { status: 503 });
  const ucId = typeof b?.use_case_id === "string" && /^[0-9a-f-]{36}$/i.test(b.use_case_id) ? b.use_case_id.toLowerCase() : null;
  const ep = (() => { try { return agentLlmEndpoint(); } catch { return null; } })();
  const runOn = guideRunOn();
  try {
    const r = await runGuide(message, ucId, {
      runOn,
      chat: ({ system, user }) => chatCompletion({ system, messages: [{ role: "user", content: user }], json: true, maxTokens: 400, timeoutMs: 20_000, seed: 7, model: guideModel(CHAT_MODEL), ...(ep ? { baseUrl: ep.baseUrl, apiKey: ep.apiKey } : {}) }),
      reserve: log.reserve, log: log.log,
      exec: async (c: Call) => {
        const w = await viewer(c.args.use_case_id);
        if ("error" in w) { return { ok: false, text: `${w.status}: ${w.error}` }; }
        return c.tool === "hand_off" ? execHandOff(c.args, w) : execRead(c, w);
      },
    });
    let pending = null;
    if (r.pending && runOn) {
      const w = await viewer(r.pending.args.use_case_id);
      if ("error" in w) r.steps.push({ tool: r.pending.tool, ok: false, text: `${w.status}: ${w.error}` });
      else {
        const est = await estimateRun(r.pending.tool, r.pending.args, request, w).catch(() => ({ estimate: null, left: null }));
        pending = { tool: r.pending.tool, args: r.pending.args, does: CATALOGUE[r.pending.tool].does, route: `POST /api/admin/un/use-cases/${r.pending.args.use_case_id}/${RUN_ROUTE[r.pending.tool](r.pending.args, "-").path}`, ...est };
      }
    }
    return NextResponse.json({ reply: r.reply, steps: r.steps, pending, stopped: r.stopped, used: log.used(), cap: log.cap });
  } catch {
    return NextResponse.json({ error: "The Guide hit a problem and stopped. Try again, or use the pages directly." }, { status: 500 });
  }
}
