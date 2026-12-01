import type { Ledger } from "@/lib/un/cost-ledger";
import { STAGES } from "@/lib/un/cost";
import { T, TV } from "../../_components/Lang";
import { card } from "../../_components/ui";

const usd = (v: number | null) => (v === null ? "—" : `$${v.toFixed(v < 1 ? 4 : 2)}`);
const secs = (ms: number) => (ms < 1000 ? "0s" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
/** How many runs the list shows; older ones are counted, not listed. */
const SHOWN = 40;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const STAGE_EN: Record<(typeof STAGES)[number], string> = { setup: "Setup steps", generation: "Test generation", pilot: "Pilot runs", judging: "Goal judging", tuning: "Tuning", production: "Production monitoring" };

/** What the whole process has cost so far: every model call and tool call recorded for test generation, pilots, judging, tuning and production, with
 * the gross total. Dollars come from the price table (data/model-prices.json); a model without a price is listed and the total says it is partial. */
export function CostPanel({ ledger }: { ledger: Ledger }) {
  const s = ledger.summary;
  return (
    <section className={`${card} mt-4`} aria-labelledby="cost-h" data-testid="cost-panel">
      <h2 id="cost-h" className="text-lg font-semibold"><T k="cost.h" en="What this has cost" /></h2>
      <p className="mt-1 max-w-[68ch] text-sm text-ink-soft"><T k="cost.lede" en="Every model call and tool call made for testing, evaluating, tuning and monitoring this use case, recorded as it happened. Calls and tokens are counted exactly; dollars use the price table the organisation keeps for its models." /></p>
      {s.entries === 0 ? (
        <p className="mt-2 text-sm" role="status"><T k="cost.none" en="No usage has been recorded yet." /></p>
      ) : (
        <>
          <p className="mt-2 text-sm font-medium" role="status">
            <TV k="cost.total" en="Gross total: {calls} model calls and {tools} tool calls ({tokens} tokens) · {usd} · {time} of work" v={{ time: secs(s.usage.elapsed_ms ?? 0), calls: s.usage.total.calls, tools: s.usage.total.tool_calls, tokens: s.usage.total.prompt_tokens + s.usage.total.completion_tokens, usd: usd(s.usd) }} />
          </p>
          {s.unpriced.length > 0 && <p className="mt-1 text-sm text-ink-soft"><TV k="cost.partial" en="Partial: no price is set for {models}, so their calls are counted but not in the dollar figure." v={{ models: s.unpriced.join(", ") }} /></p>}
          <table className="mt-2 w-full max-w-[68ch] text-sm">
            <thead><tr className="text-xs text-ink-soft"><th className="text-start font-normal"><T k="cost.stage" en="Stage" /></th><th className="text-end font-normal"><T k="cost.calls" en="Model calls" /></th><th className="text-end font-normal"><T k="cost.tools" en="Tool calls" /></th><th className="text-end font-normal"><T k="cost.time" en="Time" /></th><th className="text-end font-normal"><T k="cost.usd" en="Cost" /></th></tr></thead>
            <tbody>{STAGES.map((st) => { const r = s.by_stage[st]; return <tr key={st}><td><T k={`cost.stage.${st}`} en={STAGE_EN[st]} /></td><td className="text-end tabular-nums">{r.calls}</td><td className="text-end tabular-nums">{r.tool_calls}</td><td className="text-end tabular-nums">{secs(r.elapsed_ms)}</td><td className="text-end tabular-nums">{usd(r.usd)}</td></tr>; })}</tbody>
          </table>
          <details className="mt-4" data-testid="cost-entries">
            <summary className="cursor-pointer text-sm font-medium"><TV k="cost.runs" en="Every run ({n}), newest first" v={{ n: ledger.entries.length }} /></summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead><tr className="text-xs text-ink-soft"><th className="text-start font-normal"><T k="cost.when" en="When" /></th><th className="text-start font-normal"><T k="cost.what" en="What" /></th><th className="text-start font-normal"><T k="cost.model" en="Model" /></th><th className="text-end font-normal"><T k="cost.calls" en="Model calls" /></th><th className="text-end font-normal"><T k="cost.tokens" en="Tokens in / out" /></th><th className="text-end font-normal"><T k="cost.usd" en="Cost" /></th><th className="text-end font-normal"><T k="cost.percall" en="Per model call" /></th></tr></thead>
                <tbody>{[...ledger.entries].reverse().slice(0, SHOWN).map((e) => (
                  <tr key={`${e.stage}:${e.ref}`} className="border-t border-line align-top">
                    <td className="py-1 pe-2 tabular-nums"><time dateTime={e.at} dir="ltr">{when(e.at)}</time></td>
                    <td className="py-1 pe-2"><bdi dir="ltr">{e.label}</bdi></td>
                    <td className="py-1 pe-2 font-mono text-xs"><bdi dir="ltr">{Object.keys(e.usage.by_model).join(", ") || "—"}</bdi></td>
                    <td className="py-1 text-end tabular-nums">{e.usage.total.calls}</td>
                    <td className="py-1 text-end tabular-nums" dir="ltr">{e.usage.total.prompt_tokens.toLocaleString("en-GB")} / {e.usage.total.completion_tokens.toLocaleString("en-GB")}</td>
                    <td className="py-1 text-end tabular-nums">{usd(e.usd)}{e.unpriced.length > 0 && <span className="text-ink-soft"> *</span>}</td>
                    <td className="py-1 text-end tabular-nums">{e.usd !== null && e.usage.total.calls > 0 ? usd(e.usd / e.usage.total.calls) : "—"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {ledger.entries.length > SHOWN && <p className="mt-1 text-xs text-ink-soft"><TV k="cost.older" en="{n} older runs are counted in the totals above but not listed." v={{ n: ledger.entries.length - SHOWN }} /></p>}
            <p className="mt-1 max-w-[68ch] text-xs text-ink-soft"><T k="cost.percall.note" en="The per-call figure is the run's cost divided by its model calls: the app records each run's totals, not every call separately. A * marks a run with a model that has no price, so its cost is not complete." /></p>
          </details>
        </>
      )}
    </section>
  );
}
