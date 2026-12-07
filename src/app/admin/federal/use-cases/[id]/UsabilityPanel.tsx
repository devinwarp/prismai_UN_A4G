import Link from "next/link";
import { loadAssignmentRows, scopeOfRow } from "@/lib/un/roles-store";
import { contextOfUseCase } from "@/lib/un/scope-context";
import { loadTargetLog } from "@/lib/un/target-store";
import { replayTargets } from "@/lib/un/targets";
import { ROLES, type RoleId } from "@/lib/un/authz";
import { activeOfficers, MIN_OFFICERS, MIN_REPLIES, observe, operatorsOf, replayUse, verifyUse } from "@/lib/un/use-events";
import { loadUse } from "@/lib/un/use-events-store";
import { T, TV } from "../../_components/Lang";
import { card } from "../../_components/ui";

const pct = (n: number) => Math.round(n * 100);

/** Is the deployed agent used, and does it help? Worked out from the use log only. The monitoring windows above it are simulated and separate. Shown only when PRISM_USE=1 and an agent is deployed. */
export async function UsabilityPanel({ orgId, useCaseId, withSynthetic }: { orgId: string; useCaseId: string; withSynthetic: boolean }) {
  const log = await loadUse(orgId, useCaseId).catch(() => null);
  const href = `/admin/federal/use-cases/${useCaseId}/production${withSynthetic ? "" : "?synthetic=1"}#usability`;
  return (
    <section id="usability" className={`${card} mt-8`} aria-labelledby="up-h">
      <h2 id="up-h" className="font-display text-xl font-medium"><T k="up.title" en="Usability" /></h2>
      <p className="mt-1 max-w-[72ch] text-sm text-ink-soft"><T k="up.sim" en="Production monitoring above (monitoring windows, drift, Sijil) is simulated and separate. These figures come from the use log only." /></p>
      {!log?.enabled ? <p className="mt-3 text-sm" role="status"><T k="up.notenabled" en="Usage tracking is not enabled." /></p> : await body(orgId, useCaseId, log.entries, withSynthetic, href)}
    </section>
  );
}

async function body(orgId: string, useCaseId: string, entries: Parameters<typeof replayUse>[0], withSynthetic: boolean, href: string) {
  const now = Date.now();
  const f = replayUse(entries, now, withSynthetic);
  // operators of this use case who used the agent this week, over the operators it has (invented officers join both sides only when demo data is shown)
  const ctx = await contextOfUseCase(orgId, useCaseId);
  const rows = await loadAssignmentRows(orgId).catch(() => []);
  const operators = operatorsOf(rows.filter((r) => !r.revoked_at && (ROLES as readonly string[]).includes(r.role)).map((r) => ({ user_id: r.user_id, assignment: { role: r.role as RoleId, scope: scopeOfRow(r) } })), ctx);
  const invented = withSynthetic ? activeOfficers(entries, now, true).filter((u) => !activeOfficers(entries, now, false).includes(u)) : [];
  const all = new Set([...operators, ...invented]);
  const active = activeOfficers(entries, now, withSynthetic).filter((u) => all.has(u)).length;
  const approved = await loadTargetLog(orgId, useCaseId).then((l) => replayTargets(l).approved).catch(() => null);
  const targets = observe(approved?.targets ?? [], { active, operators: all.size, insufficient: f.insufficient });
  const chain = verifyUse(entries);
  const hasSynthetic = entries.some((e) => e.payload.synthetic === true);
  return (
    <>
      {withSynthetic && <p className="mt-3 rounded-lg border border-line px-3 py-2 text-sm font-medium" role="note"><T k="up.synthetic" en="SYNTHETIC DEMO DATA included" /></p>}
      <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
        <div><dt className="text-ink-soft"><T k="up.weekly" en="Officers using the agent this week" /></dt><dd className="text-2xl font-medium tabular-nums"><TV k="up.weekly.value" en="{a} of {b} operators" v={{ a: active, b: all.size }} /></dd></div>
        <div><dt className="text-ink-soft"><T k="up.rate" en="Replies accepted" /></dt><dd className="text-2xl font-medium tabular-nums">{f.insufficient || f.acceptRate === null ? "-" : <TV k="up.rate.value" en="{a} of {b} answered replies ({p}%)" v={{ a: f.accepted, b: f.decided, p: pct(f.acceptRate) }} />}</dd></div>
        <div><dt className="text-ink-soft"><T k="up.replies" en="Replies this week" /></dt><dd className="text-2xl font-medium tabular-nums">{f.replies}</dd></div>
      </dl>
      {f.insufficient && <p className="mt-2 text-sm text-ink-soft" role="status"><TV k="up.insufficient" en="Not enough use yet to show a rate: it needs at least {o} officers and {r} replies this week." v={{ o: MIN_OFFICERS, r: MIN_REPLIES }} /></p>}
      <h3 className="mt-5 text-base font-medium"><T k="up.targets" en="Go-live targets" /></h3>
      {targets.length === 0 ? <p className="mt-1 text-sm text-ink-soft"><T k="up.notargets" en="No approved go-live targets." /></p> : (
        <ul className="mt-2 space-y-2 text-sm">
          {targets.map((t) => (
            <li key={t.id} className="rounded-lg border border-line px-3 py-2">
              <span className="font-mono text-xs">{t.id}</span> {t.statement} <span className="text-ink-soft" dir="ltr">({t.comparator === "min" ? "≥" : "≤"} {t.value}{t.unit === "percent" ? "%" : ` ${t.unit}`})</span>
              {" · "}<strong><T k={`up.s.${t.status}`} en={{ met: "Met", not_met: "Not met", insufficient_data: "Insufficient data", not_measured: "Not measured here" }[t.status]} /></strong>
              {t.observed !== null && <> · <TV k="up.observed" en="Observed {v}%" v={{ v: Math.round(t.observed) }} /></>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm text-ink-soft">{chain.ok ? <TV k="up.chain.ok" en="✓ Use log verified: {n} entries in the window." v={{ n: entries.length }} /> : <TV k="up.chain.bad" en="✕ Use log broken at entry {seq}: {reason}" v={{ seq: chain.broken_seq, reason: chain.reason }} />}</p>
      <p className="mt-3 flex flex-wrap gap-4 text-sm">
        <Link href={`/admin/federal/use-cases/${useCaseId}/use`} className="underline underline-offset-4"><T k="up.open" en="Use the agent" /></Link>
        {(hasSynthetic || withSynthetic) && <Link href={href} className="underline underline-offset-4"><T k={withSynthetic ? "up.hide" : "up.show"} en={withSynthetic ? "Hide synthetic demo data" : "Show synthetic demo data"} /></Link>}
      </p>
    </>
  );
}
