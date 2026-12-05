import type { CaseReview } from "@/lib/un/test-review-types";

const KIND: Record<string, string> = {
  request_contradicts_sop: "The request contradicts the SOP",
  premise_false: "The request's premise is false",
  outcome_wrong: "The expected outcome is not what the SOP gives",
  check_brittle: "A check is too literal",
  check_unsupported: "A check is not supported",
  sop_conflict: "The SOP conflicts with itself",
};

const checkText = (c: { path: string; op: string; value?: unknown }) => `${c.path} ${c.op}${c.value === undefined ? "" : ` ${JSON.stringify(c.value)}`}`;

/**
 * What the test review agent found in a test, in words (a mark never carries the meaning alone). A test that is held says so and says why; a corrected one shows what it was before;
 * a conflict puts the question to a person. The same note is shown on a waiting proposal and on a test already in the set.
 */
export function ReviewNote({ review }: { review?: CaseReview | null }) {
  if (!review) return null;
  const issues = review.issues.length > 0 && (
    <ul className="mt-1 list-disc ps-5 text-xs">
      {review.issues.map((i, k) => <li key={k}><span className="font-medium">{KIND[i.kind] ?? i.kind}:</span> {i.detail}{i.cites.length > 0 && <> <span className="font-mono text-ink-soft" dir="ltr">({i.cites.map((c) => c.split("#").pop()).join(", ")})</span></>}</li>)}
    </ul>
  );
  if (review.verdict === "ok") return <p className="mt-1 text-xs text-ink-soft" data-testid="review-ok">✓ Reviewed against the SOP: no problem found.{review.note ? ` ${review.note}` : ""}</p>;
  if (review.verdict === "unreviewed") return <p className="mt-1 text-xs text-ink-soft" data-testid="review-unreviewed">Not reviewed yet.{review.note ? ` ${review.note}` : ""}</p>;
  if (review.verdict === "corrected") {
    return (
      <div className="mt-1 text-xs" data-testid="review-corrected">
        <p className="font-medium">✓ Corrected by the review against the SOP.</p>
        {issues}
        {review.original && (
          <details className="mt-1">
            <summary className="cursor-pointer underline underline-offset-2">What the test said before</summary>
            <p className="mt-1 text-ink-soft">{review.original.title}</p>
            <p className="mt-1 whitespace-pre-wrap text-ink-soft">{review.original.request}</p>
            <p className="mt-1 text-ink-soft">Expected: {review.original.outcome}. Checks: {review.original.checks.map(checkText).join(" · ") || "none"}</p>
          </details>
        )}
      </div>
    );
  }
  const conflict = review.verdict === "conflict";
  return (
    <div className="mt-1 rounded-lg border border-ember px-3 py-2 text-xs" role="note" data-testid={conflict ? "review-conflict" : "review-attention"}>
      <p className="font-medium text-ember">{conflict ? "✕ The SOP conflicts with itself on this case. The test is held until a person decides." : "! The review found a problem it could not correct. The test is held."}</p>
      {conflict && review.conflict && (
        <>
          <p className="mt-1">{review.conflict.summary} <span className="font-mono text-ink-soft" dir="ltr">({review.conflict.cites.map((c) => c.split("#").pop()).join(", ")})</span></p>
          <p className="mt-1 font-medium">Question for a person: {review.conflict.question}</p>
        </>
      )}
      {issues}
      {review.note && <p className="mt-1 text-ink-soft">{review.note}</p>}
      {review.suggested && (
        <details className="mt-1">
          <summary className="cursor-pointer underline underline-offset-2">What the review suggests instead</summary>
          <p className="mt-1 whitespace-pre-wrap text-ink-soft">{review.suggested.request}</p>
          <p className="mt-1 text-ink-soft">Expected: {review.suggested.outcome}. Checks: {review.suggested.checks.map(checkText).join(" · ") || "none"}</p>
        </details>
      )}
    </div>
  );
}
