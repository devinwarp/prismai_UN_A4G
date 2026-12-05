import { card } from "../../../_components/ui";

export interface SopQuestion { profile: string; task: string; title: string; question: string; summary: string; cites: string[]; source: "Failure review" | "Review"; at: string }

/**
 * The questions the SOP leaves to a person, gathered from every job profile of the use case: a case where two SOP passages disagree, or where the SOP is silent, found by the review before
 * approval or by the failure review after a run. No test is changed for these: an answer (and, where needed, a line in the SOP) is what settles them.
 */
export function SopQuestions({ items }: { items: SopQuestion[] }) {
  if (!items.length) return null;
  return (
    <section className={`${card} mt-6`} aria-labelledby="sop-questions" data-testid="sop-questions">
      <h2 id="sop-questions" className="font-display text-xl font-medium">Questions for a person ({items.length})</h2>
      <p className="mt-1 max-w-[72ch] text-sm text-ink-soft">The SOP says two things, or nothing, about these cases, so neither the test nor the agent can be called wrong. Decide each one; the tests that depend on it wait for the answer.</p>
      <ul className="mt-3 space-y-3">
        {items.map((q, i) => (
          <li key={`${q.profile}-${q.title}-${i}`} className="rounded-xl border border-line p-3 text-sm">
            <p className="font-medium">{q.question}</p>
            <p className="mt-1 text-xs text-ink-soft">{q.summary} <span className="font-mono" dir="ltr">({q.cites.map((c) => c.split("#").pop()).join(", ")})</span></p>
            <p className="mt-1 text-xs text-ink-soft">{q.profile} · {q.task} · {q.title} · found by the {q.source.toLowerCase()}, {new Date(q.at).toLocaleDateString("en-GB")}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
