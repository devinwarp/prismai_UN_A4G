import { Suspense } from "react";
import { loadLedger } from "@/lib/un/cost-ledger-store";
import { T } from "../../_components/Lang";
import { card } from "../../_components/ui";
import { CostPanel } from "./CostPanel";

async function Loaded({ orgId, useCaseId, profiles }: { orgId: string; useCaseId: string; profiles: string[] }) {
  return <CostPanel ledger={await loadLedger(orgId, useCaseId, profiles)} />;
}

/** The cost ledger on a page that does not otherwise read it: it streams in after the page, because it reads every stage's log. */
export function CostSection(props: { orgId: string; useCaseId: string; profiles: string[] }) {
  return (
    <Suspense fallback={<section className={`${card} mt-4`}><p className="text-sm text-ink-soft"><T k="cost.loading" en="Reading what this has cost…" /></p></section>}>
      <Loaded {...props} />
    </Suspense>
  );
}
