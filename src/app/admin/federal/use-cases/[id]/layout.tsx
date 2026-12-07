import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { mayReadUseCase } from "@/lib/un/federal-read-access";
import { getUserAndProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadJourneys } from "@/lib/un/journey-store";
import { isUuid } from "@/lib/un/model";
import { loadUseCase } from "@/lib/un/sijil-store";
import AdminHeader from "../../../AdminHeader";
import { nextStep } from "@/lib/un/next-step";
import { loadEntityCountry } from "@/lib/un/entity-country-cached";
import { loadReleaseCached } from "@/lib/un/release-cached";
import { evalSetFor } from "@/lib/un/evalset";
import { loadAttachedSop } from "@/lib/un/profiles-store";
import { usesLicensingReference } from "@/lib/un/sop-test-context";
import { AutoTuneBanner } from "./AutoTuneBanner";
import NextStepCard from "./NextStepCard";
import StageStrip from "./StageStrip";
import UseCaseHeader from "./UseCaseHeader";
import UseCaseTabs from "./UseCaseTabs";

/** Header and the journey bar for every use-case page. The bar is derived from the stored records on each request. */
export default async function UseCaseLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, profile } = await getUserAndProfile();
  if (!user) redirect(`/login?next=/admin/federal/use-cases/${id}`);
  if (!profile?.org_id) redirect("/login");
  if (!isUuid(id)) notFound();
  if (!(await mayReadUseCase(profile.org_id, user.id, profile.role, id))) notFound();
  const uc = await loadUseCase(profile.org_id, id);
  if (!uc) notFound();
  const [{ data: org }, journeys, release, country] = await Promise.all([
    createAdminClient().from("organizations").select("name").eq("id", profile.org_id).maybeSingle(),
    loadJourneys(profile.org_id, [uc]),
    loadReleaseCached(profile.org_id, id),
    loadEntityCountry(profile.org_id, uc.entity),
  ]);
  const journey = journeys.get(id)!;
  const base = `/admin/federal/use-cases/${id}`;
  // an SOP use case has no built-in eval set, so the Tuning page would only send the visitor on to the Pilot page: its tuning is on the Pilot page, its approval on the Production page
  const sopId = await loadAttachedSop(profile.org_id, id).catch(() => null);
  const sopOnly = !!sopId && !usesLicensingReference(uc.ext_id, sopId) && evalSetFor(uc.ext_id).length === 0;
  const signed = uc.verdict ? { verdict: uc.verdict, by: uc.verdict_signed_by ?? null, at: uc.verdict_signed_at ?? null } : null;
  const step = nextStep({ readiness: release, journey, signed });
  return (
    <div className="conduit-bg min-h-dvh">
      <AdminHeader active="federal" orgName={org?.name} viewer={profile.role === "viewer"} />
      <UseCaseHeader uc={{ ext_id: uc.ext_id, entity: uc.entity, title: uc.title, quadrant: uc.quadrant, client_facing: uc.client_facing, verdict: uc.verdict, stage: uc.stage, country: country?.name ?? null }} />
      <Suspense fallback={null}>
        <div className="mt-3"><StageStrip base={base} journey={journey} /></div>
      </Suspense>
      <AutoTuneBanner orgId={profile.org_id} id={id} />
      <NextStepCard id={id} step={step} readOnly={profile.role === "viewer"} />
      <Suspense fallback={null}>
        <UseCaseTabs base={base} hide={sopOnly ? ["tuning"] : []} />
      </Suspense>
      {children}
    </div>
  );
}
