import type { TriagedFinding } from "@/lib/un/test-review-types";
import { btnGhost } from "../../../_components/ui";

const WORD = { test_wrong: "✕ The test is wrong", agent_wrong: "! The agent is wrong", sop_unclear: "? The SOP is unclear" } as const;
const checkText = (c: { path: string; op: string; value?: unknown }) => `${c.path} ${c.op}${c.value === undefined ? "" : ` ${JSON.stringify(c.value)}`}`;
const tails = (ids: string[]) => ids.map((c) => c.split("#").pop()).join(", ");

/**
 * What the failure review found out about one failed test, in words: whose fault it is (the test, the agent or the SOP), why, and the passages it rests on. A wrong test shows the corrected
 * test it would write and a button to apply it; an unclear SOP puts the question to a person; a wrong agent is left for tuning. Nothing here changes a test until a person presses the button.
 */
export function TriageNote({ finding, canApply, busy, onApply }: { finding: TriagedFinding; canApply: boolean; busy: boolean; onApply: () => void }) {
  const f = finding;
  return (
    <div className="mt-2 rounded-lg border border-line px-3 py-2 text-xs" role="note" data-testid={`triage-${f.kind}`}>
      <p className="font-medium">{WORD[f.kind]}. <span className="font-normal">{f.reason}</span> <span className="font-mono text-ink-soft" dir="ltr">({tails(f.cites)})</span></p>
      {f.kind === "agent_wrong" && <p className="mt-1 text-ink-soft">The test is right and stays as it is. Tuning is for this.</p>}
      {f.kind === "sop_unclear" && f.question && (
        <>
          <p className="mt-1">{f.question.summary} <span className="font-mono text-ink-soft" dir="ltr">({tails(f.question.cites)})</span></p>
          <p className="mt-1 font-medium">Question for a person: {f.question.question}</p>
        </>
      )}
      {f.kind === "test_wrong" && f.suggested && (
        <>
          <details className="mt-1">
            <summary className="cursor-pointer underline underline-offset-2">The corrected test</summary>
            <p className="mt-1 whitespace-pre-wrap text-ink-soft">{f.suggested.request}</p>
            <p className="mt-1 text-ink-soft">Expected: {f.suggested.outcome}. Checks: {f.suggested.checks.map(checkText).join(" · ") || "none"}</p>
          </details>
          {canApply && <p className="mt-2"><button type="button" className={btnGhost} disabled={busy} onClick={onApply} data-testid="triage-apply">Apply the corrected test</button><span className="ms-2 text-ink-soft">It replaces this test; the set then needs approving again.</span></p>}
        </>
      )}
      {f.note && <p className="mt-1 text-ink-soft">{f.note}</p>}
    </div>
  );
}
