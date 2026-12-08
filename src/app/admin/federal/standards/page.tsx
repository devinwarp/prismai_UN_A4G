import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUserAndProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireFederalToolAccess } from "@/lib/un/federal-read-access";
import { GAP_REGISTER, READINESS_DIMS, REPO_BLOB, STANDARDS_DOCS, Y3172_NODES, type Y3172Node } from "@/lib/un/standards-map";
import { T } from "../_components/Lang";
import ToolWorkspace from "../_components/ToolWorkspace";

export const metadata: Metadata = { title: "Standards", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const link = "font-medium underline decoration-line underline-offset-4 hover:decoration-ink";
const h2 = "font-display text-xl font-medium tracking-tight";
const tag = "ms-2 rounded border border-line bg-paper-deep px-1.5 py-0.5 align-middle text-xs font-medium uppercase tracking-wide rtl:tracking-normal text-ink-soft";
const byId = (id: string) => Y3172_NODES.find((n) => n.id === id)!;
const PIPE = ["SRC", "C", "PP", "M", "P", "D", "SINK"].map(byId);

function Box({ n }: { n: Y3172Node }) {
  const p = n.id === "P";
  return (
    <a href={`#node-${n.id}`} dir="ltr" className={`block rounded-md border px-3 py-2 text-center font-mono text-sm ${p ? "border-ink bg-paper-deep font-semibold" : "border-line"}`}>
      {n.label}<span className="block font-sans text-xs font-normal text-ink-soft">{n.name}</span>
    </a>
  );
}

export default async function StandardsPage() {
  const { user, profile } = await getUserAndProfile();
  if (!user) redirect("/login?next=/admin/federal/standards");
  if (!profile?.org_id) redirect("/login");
  await requireFederalToolAccess(profile.org_id, user.id, profile.role);
  const { data: org } = await createAdminClient().from("organizations").select("name").eq("id", profile.org_id).maybeSingle();
  return (
    <ToolWorkspace orgName={org?.name} viewer={profile.role === "viewer"}
      title={<T k="std.title" en="Standards" />}
      description={<T k="std.desc" en="How Prism maps to the ITU-T Y.3172 architecture and the 13 AI Readiness Report 2.0 dimensions." />}>
      <div className="space-y-8 overflow-y-auto pb-8">
        <p className="font-display text-2xl tracking-tight"><T k="std.claim" en="Prism's pipeline is the ITU-T Y.3172 logical architecture; nothing downstream of the P node can change a verdict." /></p>
        <p className="max-w-[80ch] text-sm text-ink-soft"><T k="std.caveat" en="Sijil attestation figures, the pilot and watchdog screens are simulated. The three rule sets (UAE, EU AI Act, Singapore IMDA) are simplified demo encodings, not legal advice." /></p>

        <section aria-labelledby="std-diagram" className="space-y-3">
          <h2 id="std-diagram" className={h2}><T k="std.diagram" en="The pipeline" /></h2>
          <div className="max-w-sm sm:max-w-none"><Box n={byId("MLFO")} /></div>
          <ol className="grid gap-2 sm:grid-cols-7" aria-label="SRC, C, PP, M, P, D, SINK">
            {PIPE.map((n, i) => (
              <li key={n.id} className="flex flex-col items-stretch gap-1">
                <Box n={n} />
                {i < PIPE.length - 1 && <span aria-hidden dir="ltr" className="text-center text-ink-soft sm:hidden">↓</span>}
              </li>
            ))}
          </ol>
          <div className="grid gap-2 sm:grid-cols-2">
            <Box n={byId("SANDBOX")} />
            <Box n={byId("INTENT")} />
          </div>
        </section>

        <section aria-labelledby="std-nodes" className="space-y-3">
          <h2 id="std-nodes" className={h2}><T k="std.nodes" en="Nodes, code and screens" /></h2>
          <ul className="divide-y divide-line border-y border-line">
            {Y3172_NODES.map((n) => (
              <li key={n.id} id={`node-${n.id}`} className="min-w-0 space-y-1 py-3">
                <p><span dir="ltr" className="font-mono font-medium">{n.label}</span> <span className="text-ink-soft">{n.name}</span>
                  {n.simulated && <span className={tag}><T k="std.sim" en="Simulated" /></span>}</p>
                <p className="max-w-[80ch] text-sm" dir="ltr" lang="en">{n.what}</p>
                <p className="text-sm text-ink-soft"><T k="std.files" en="Files" />:{" "}
                  {n.files.map((f, i) => (
                    <span key={f} dir="ltr" className="break-all font-mono text-xs">{i > 0 && ", "}<a href={REPO_BLOB + f} className={link} rel="noreferrer">{f}</a></span>
                  ))}
                </p>
                <p className="text-sm"><Link href={n.screen} className={link}><T k="std.open" en="Open the screen" />: {n.screenLabel}</Link>
                  <span dir="ltr" className="ms-3 font-mono text-xs text-ink-soft">Readiness 2.0: {n.readiness.join(", ")}</span></p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="std-readiness" className="space-y-3">
          <h2 id="std-readiness" className={h2}><T k="std.readiness" en="The 13 AI Readiness Report 2.0 dimensions" /></h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-start text-sm">
              <caption className="sr-only"><T k="std.readiness" en="The 13 AI Readiness Report 2.0 dimensions" /></caption>
              <thead><tr className="border-b border-line text-start">
                <th scope="col" className="py-2 pe-3 text-start font-medium"><T k="std.col.dim" en="Dimension" /></th>
                <th scope="col" className="py-2 pe-3 text-start font-medium"><T k="std.col.status" en="Status" /></th>
                <th scope="col" className="py-2 pe-3 text-start font-medium"><T k="std.col.nodes" en="Nodes" /></th>
                <th scope="col" className="py-2 text-start font-medium"><T k="std.col.evidence" en="Evidence" /></th>
              </tr></thead>
              <tbody>
                {READINESS_DIMS.map((d) => (
                  <tr key={d.n} className="border-b border-line align-top">
                    <th scope="row" className="py-2 pe-3 text-start font-medium" dir="ltr" lang="en">{d.n} {d.name}</th>
                    <td className="py-2 pe-3">{d.status === "covered" ? <T k="std.covered" en="Covered" /> : <strong><T k="std.partial" en="Partial" /></strong>}
                      {d.simulated && <span className={tag}><T k="std.sim" en="Simulated" /></span>}</td>
                    <td dir="ltr" className="py-2 pe-3 font-mono text-xs">{d.nodes.map((id) => byId(id).label).join(", ")}</td>
                    <td className="py-2" dir="ltr" lang="en">{d.evidence}{" "}
                      <a href={d.where.startsWith("/") ? d.where : REPO_BLOB + d.where} className={`${link} break-all font-mono text-xs`}>{d.where}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="std-contribute" className="space-y-3">
          <h2 id="std-contribute" className={h2}><T k="std.contribute" en="Standards we contribute" /></h2>
          <ul className="space-y-3 text-sm">
            <li><Link href={GAP_REGISTER.href} className={link}><T k="std.gaps" en="Gap register: 10 gaps, G1 to G10" /></Link>
              {" · "}<Link href={GAP_REGISTER.kbHref} className={link}><T k="std.kb" en="Knowledge base explorer" /></Link></li>
            {STANDARDS_DOCS.map((d) => (
              <li key={d.id}>
                <a href={"path" in d ? REPO_BLOB + d.path : d.href} rel="noreferrer" className={link} dir="ltr" lang="en">{d.title}</a><span className={tag}><T k="std.draft" en="Draft" /></span>
                <p className="mt-0.5 text-ink-soft"><T k={`std.note.${d.id}`} en={d.note} /></p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </ToolWorkspace>
  );
}
