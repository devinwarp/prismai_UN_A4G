import Link from "next/link";
import type { StoredPilot } from "@/lib/un/pilot-store";
import { card, VerdictBadge } from "../../_components/ui";

// What the real pilot measured, on the use case's overview: for each job profile that is automated, its latest report from the approved tests run on the real agent, against the approved thresholds.
// It reads the pilot reports themselves, so the Pilot page and this one never disagree. A mark is always a word as well (✓ holds, ✕ fails): colour only repeats it.

const pct = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(1)}%`);
const plainMeasure = (m: string) => m.includes("latency") || m.includes("rejected") || m.includes("cost");
const show = (m: string, v: number | null) => (v === null ? "–" : plainMeasure(m) ? String(v) : pct(v));

export function RealPilotSummary({ useCaseId, items }: { useCaseId: string; items: { profile: string; last: StoredPilot | null }[] }) {
  return (
    <section className={`${card} mt-2`} aria-labelledby="rp-h" data-testid="real-pilot-summary">
      <h2 id="rp-h" className="font-display text-xl font-medium">What the pilot measured</h2>
      <p className="mt-1 max-w-[72ch] text-sm text-ink-soft">
        The approved tests run on the real agent, one job profile at a time, judged against the approved verdict parameters. This is each profile&apos;s latest report, the same one the Pilot page shows.
      </p>
      <div className="mt-4 space-y-6">
        {items.map(({ profile, last }) => (
          <div key={profile} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-medium">{profile}</h3>
              <Link className="text-sm underline underline-offset-4" href={`/admin/federal/use-cases/${useCaseId}/pilot?profile=${encodeURIComponent(profile)}`}>Open the pilot</Link>
            </div>
            {!last ? <p className="mt-2 text-sm text-ink-soft">No pilot has been recorded for this profile yet.</p> : (
              <>
                <p className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                  <VerdictBadge verdict={last.report.verdict} />
                  <span>{last.report.conclusive ? "Conclusive" : "Inconclusive: the sample is too small to pass anything"}</span>
                </p>
                <p className="mt-1 text-xs text-ink-soft">
                  {last.runs} runs ({last.reps} repetitions of each test) · {new Date(last.at).toLocaleString("en-GB", { timeZone: "Asia/Dubai" })} · {last.actor}
                  {last.plan.rescored ? ` · re-scored (version ${last.plan.rescored.version ?? 2})` : ""}{last.basis ? " · recomputed with the approved goal judgments" : ""}
                </p>
                {last.report.insufficient.length > 0 && <ul className="mt-2 list-disc ps-5 text-sm">{last.report.insufficient.map((x, i) => <li key={i}>{x}</li>)}</ul>}
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="text-ink-soft"><th className="py-1 pe-3 text-start font-normal">Measure</th><th className="py-1 pe-3 text-start font-normal">Observed</th><th className="py-1 pe-3 text-start font-normal">Threshold</th><th className="py-1 text-start font-normal">Result</th></tr></thead>
                    <tbody>
                      {last.report.findings.map((f) => (
                        <tr key={f.measure} className="border-t border-line align-top">
                          <td className="py-1 pe-3">{f.measure}</td>
                          <td className="py-1 pe-3 tabular-nums">{show(f.measure, f.value)}</td>
                          <td className="py-1 pe-3 tabular-nums">{f.threshold === null ? "–" : `${f.op} ${show(f.measure, f.threshold)}`}</td>
                          <td className="py-1">{f.ok === null ? "No threshold" : f.ok ? "✓ Holds" : <span className="font-medium text-ember">✕ Fails</span>}{f.note ? <span className="ms-1 text-xs text-ink-soft">{f.note}</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
