import Link from "next/link";
import type { ReactNode } from "react";
import { blockerHref } from "@/lib/un/next-step";
import { releaseTagSummary } from "@/lib/un/release-tag";
import type { Release } from "@/lib/un/release-store";
import { T, TV } from "../../../_components/Lang";

/** A round tag: glyph, then the words, on a tint of the state colour (the verdict badge's recipe). Pine is "nothing blocks", ember is a gap;
 * the glyph and the words say it too, so the colour never carries it alone. */
function Tag({ ok, testid, children }: { ok: boolean; testid: string; children: ReactNode }) {
  const c = ok ? "var(--color-lit)" : "var(--color-ember)";
  return (
    <span
      data-testid={testid}
      data-state={ok ? "clear" : "blocked"}
      className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] text-ink"
      style={{ borderColor: `color-mix(in srgb, ${c} 55%, transparent)`, background: `color-mix(in srgb, ${c} 13%, transparent)` }}
    >
      <span aria-hidden style={{ color: c }}>{ok ? "✓" : "✕"}</span>
      {children}
    </span>
  );
}

/** Whether anything still blocks approval, said at the top of the Pilot page so it is clear as soon as the goal judgments are made: one tag for
 * the job profile being looked at, one for the use case (the release gate covers every automated job profile and the process targets), and
 * under them each blocker with where to fix it. The same answer approval and go-live give. */
export function ReleaseTag({ id, release, profile }: { id: string; release: Release; profile: string | null }) {
  const s = releaseTagSummary(release.blockers, profile);
  return (
    <div className="mt-4" data-testid="release-tag">
      <p className="flex flex-wrap items-center gap-2" role="status">
        {profile && (s.mine.length === 0
          ? <Tag ok testid="release-tag-profile"><TV k="rt.profile.ok" en="{p}: no blockers" v={{ p: profile }} /></Tag>
          : <Tag ok={false} testid="release-tag-profile"><TV k="rt.profile.n" en="{p}: {n} blockers" one="{p}: 1 blocker" v={{ p: profile, n: s.mine.length }} /></Tag>)}
        {release.ok
          ? <Tag ok testid="release-tag-use-case"><T k="rt.uc.ok" en="Use case: ready to approve" /></Tag>
          : <Tag ok={false} testid="release-tag-use-case"><TV k="rt.uc.n" en="Use case: {n} blockers" one="Use case: 1 blocker" v={{ n: s.total }} /></Tag>}
      </p>
      {release.ok ? (
        <p className="mt-2 text-sm text-ink-soft" data-testid="release-tag-next">
          <T k="rt.next" en="Next:" /> <Link className="underline" href={`/admin/federal/use-cases/${id}/production#approval`}><T k="rt.next.go" en="approve it, then deploy it, on the Production page" /></Link>.
        </p>
      ) : (
        <details className="mt-2 text-sm" open={s.mine.length > 0} data-testid="release-tag-list">
          <summary className="cursor-pointer text-ink-soft"><T k="rt.list" en="What still blocks approval" /></summary>
          <ul className="mt-1 list-disc ps-5">
            {s.ordered.map((b, i) => (
              <li key={i}>{b.message} <Link className="text-xs underline" href={blockerHref(id, b)}><T k="rr.fix" en="Fix it" /></Link></li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
