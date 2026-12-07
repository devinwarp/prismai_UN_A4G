import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserAndProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEMO_CASES, DEMO_PAGES } from "@/lib/un/demo-cases";
import { requireFederalToolAccess } from "@/lib/un/federal-read-access";
import { canCompareCountries } from "@/lib/un/people-directory";
import { loadUnUseCases } from "@/lib/un/store";
import { T } from "../_components/Lang";
import ToolWorkspace from "../_components/ToolWorkspace";

export const metadata: Metadata = { title: "Demo", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const link = "text-base font-medium underline decoration-line underline-offset-4 hover:decoration-ink";

export default async function DemoPage() {
  const { user, profile } = await getUserAndProfile();
  if (!user) redirect("/login?next=/admin/federal/demo");
  if (!profile?.org_id) redirect("/login");
  await requireFederalToolAccess(profile.org_id, user.id, profile.role);
  const [{ data: org }, useCases] = await Promise.all([
    createAdminClient().from("organizations").select("name").eq("id", profile.org_id).maybeSingle(),
    loadUnUseCases(profile.org_id).catch(() => []),
  ]);
  const compare = canCompareCountries(user.id, profile.role);
  return (
    <ToolWorkspace orgName={org?.name} viewer={profile.role === "viewer"}
      title={<><T k="nav.m.demo" en="Demo" /> <span className="ms-2 rounded border border-line bg-paper-deep px-1.5 py-0.5 align-middle text-xs font-medium uppercase tracking-wide rtl:tracking-normal text-ink-soft"><T k="nav.m.simulated" en="Simulated" /></span></>}
      description={<T k="demo.desc" en="Everything here runs on simulated or sandbox data. None of it counts toward the dashboard." />}>
      <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {DEMO_PAGES.filter((p) => !p.canCompare || compare).map((p) => (
          <li key={p.href}>
            <Link href={p.href} className={link}><T k={p.k} en={p.en} /> <span aria-hidden className="inline-block rtl:rotate-180">→</span></Link>
            <p className="mt-0.5 text-sm text-ink-soft"><T k={`${p.k}.h`} en={p.hint} /></p>
          </li>
        ))}
        {DEMO_CASES.map((d) => {
          const uc = useCases.find((u) => u.ext_id === d.ext_id);
          return (
            <li key={d.ext_id}>
              {uc ? (
                <Link href={`/admin/federal/use-cases/${uc.id}`} className={link}>{d.ext_id} <span aria-hidden className="inline-block rtl:rotate-180">→</span></Link>
              ) : <span className="text-base font-medium">{d.ext_id}</span>}
              <p className="mt-0.5 text-sm text-ink-soft"><T k={d.k} en={d.en} /></p>
              {uc && <p className="mt-0.5 text-sm"><Link href={`/admin/federal/use-cases/${uc.id}/improve`} className="underline decoration-line underline-offset-4 hover:decoration-ink"><T k="demo.improve" en="Improve page" /></Link></p>}
            </li>
          );
        })}
      </ul>
    </ToolWorkspace>
  );
}
