import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getUserAndProfile } from "@/lib/auth";
import { mayReadUseCase } from "@/lib/un/federal-read-access";
import { isUuid } from "@/lib/un/model";
import { permissionsFor } from "@/lib/un/permissions-server";
import { loadUseCase } from "@/lib/un/sijil-store";
import { deployedSnapshot } from "@/lib/un/sop-deployment";
import { requiredFor } from "@/lib/un/test-set-store";
import { loadUse } from "@/lib/un/use-events-store";
import { prismUseOn } from "@/lib/un/use-flag";
import { replay } from "@/lib/un/watchdog";
import { loadWatch } from "@/lib/un/watchdog-store";
import LangShell, { T } from "../../../_components/Lang";
import { card } from "../../../_components/ui";
import { UseAgent, type UseProfile } from "./UseAgent";

export const metadata: Metadata = { title: "Use the agent", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic"; // PRISM_USE is read when the page is asked for, not when it is built

export default async function UsePage({ params }: { params: Promise<{ id: string }> }) {
  if (!prismUseOn()) notFound();
  const { id } = await params;
  const { user, profile } = await getUserAndProfile();
  if (!user) redirect(`/login?next=/admin/federal/use-cases/${id}/use`);
  if (!profile?.org_id) redirect("/login");
  if (!isUuid(id)) notFound();
  if (!(await mayReadUseCase(profile.org_id, user.id, profile.role, id))) notFound();
  const uc = await loadUseCase(profile.org_id, id);
  if (!uc) notFound();
  const watch = await loadWatch(profile.org_id, id);
  const deployed = deployedSnapshot(watch);
  const serving = deployed && replay(watch).serving;
  const log = deployed ? await loadUse(profile.org_id, id) : null;
  const may = (await permissionsFor(profile, user.id)).can("agent.use", id);
  // the tasks of each deployed job profile, from the live SOP (the snapshot freezes the skill and guidance, not the task list)
  const profiles: UseProfile[] = deployed && serving && log?.enabled && may
    ? (await Promise.all(deployed.snapshot.profiles.map(async (p) => { const n = await requiredFor(profile.org_id!, id, p.profile).catch(() => null); return { profile: p.profile, tasks: n?.ok && n.sop ? n.sop.profile.tasks.map((t) => ({ id: t.id, title: t.title })) : [] }; }))).filter((p) => p.tasks.length)
    : [];

  return (
    <div>
      <LangShell>
        <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
          <p className="font-mono text-xs tracking-[0.25em] text-ink-soft uppercase">
            <Link href={`/admin/federal/use-cases/${id}/production`} className="underline underline-offset-4">{uc.ext_id}</Link> · <T k="use.eyebrow" en="Use the agent" />
          </p>
          <h1 className="font-display mt-2 text-3xl font-medium tracking-tight sm:text-4xl">{uc.title}</h1>
          <p className="mt-2 text-sm text-ink-soft"><T k="use.intro" en="Ask the deployed agent about a case. Its frozen snapshot answers with its sources, and you say whether the reply helped." /></p>
          <p className="mt-2 rounded-lg border border-line px-3 py-2 text-sm font-medium"><T k="use.synthetic" en="Synthetic demo: type invented cases only. Do not enter real personal data." /></p>
          {!deployed || !serving ? <p className={`${card} mt-6 text-sm`} role="status"><T k="use.notdeployed" en="No agent is deployed for this use case yet. Deploy one on the Production page first." /></p>
            : !log?.enabled ? <p className={`${card} mt-6 text-sm`} role="status"><T k="use.notenabled" en="Usage tracking is not enabled: the use log table is missing, so nothing can be asked or recorded." /></p>
            : !may ? <p className={`${card} mt-6 text-sm`} role="status"><T k="use.readonly" en="You can read this page but not use the agent: that needs the operator, entity admin or process owner role." /></p>
            : <UseAgent useCaseId={id} profiles={profiles} />}
        </main>
      </LangShell>
    </div>
  );
}
