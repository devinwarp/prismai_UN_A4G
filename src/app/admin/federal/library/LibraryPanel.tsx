"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import type { EntityGoal } from "@/lib/un/goals";
import type { Applicability, LibraryEntry, TargetsPayload } from "@/lib/un/library";
import { describeTarget } from "@/lib/un/targets";
import { useLang } from "../_components/Lang";
import { btnGhost, btnPrimary, card, field } from "../_components/ui";

type Row = LibraryEntry & { fit: Applicability & { unmapped?: string[]; usable?: number; total?: number } };
interface Listing { allowed: boolean; country: string; mayPublish: boolean; mayAdmin?: boolean; me?: string; entries: Row[]; error?: string }

/** The shared library on a use case: publish this use case's approved targets (or a job profile's approved generated tests) so other countries can
 * start from them, and adopt an entry from another. An adopted entry is only a proposal here; this country edits and approves it. */
export function LibraryPanel({ useCaseId, kind, profile, goals, mayAdopt }: { useCaseId: string; kind: "targets" | "tests"; profile?: string; goals?: EntityGoal[]; mayAdopt: boolean }) {
  const lang = useLang();
  const router = useRouter();
  const [data, setData] = useState<Listing | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [maps, setMaps] = useState<Record<string, Record<string, string>>>({});
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);

  const [tick, setTick] = useState(0);
  const load = () => setTick((n) => n + 1);
  useEffect(() => {
    let off = false;
    const q = new URLSearchParams({ use_case: useCaseId, kind, ...(profile ? { profile } : {}) });
    fetch(`/api/admin/un/library?${q}`).then(async (res) => {
      const d = (await res.json().catch(() => ({}))) as Listing;
      if (!off) setData(res.ok ? d : { allowed: false, country: "", mayPublish: false, entries: [], error: d.error ?? tr(lang, "lib.failed", "The request failed.") });
    }).catch(() => { if (!off) setData({ allowed: false, country: "", mayPublish: false, entries: [], error: tr(lang, "lib.failed", "The request failed.") }); });
    return () => { off = true; };
  }, [useCaseId, kind, profile, lang, tick]);

  const post = async (url: string, body: object, key: string, done: (d: Record<string, unknown>) => string) => {
    setBusy(key); setNote(null);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) { setNote(String(d.error ?? tr(lang, "lib.failed", "The request failed."))); return; }
    setNote(done(d));
    load();
    router.refresh();
  };

  if (!data) return <section className={card}><p className="text-sm text-ink-soft" role="status">{tr(lang, "lib.loading", "Loading the library...")}</p></section>;
  const title = kind === "targets" ? tr(lang, "lib.h.targets", "Shared library: targets") : tr(lang, "lib.h.tests", "Shared library: generated tests");
  return (
    <section className={`${card} space-y-3`} aria-label={title}>
      <button type="button" className="flex w-full items-center justify-between text-start" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h3 className="font-display text-lg">{title}</h3>
        <span className="text-xs text-ink-soft">{open ? tr(lang, "lib.hide", "Hide") : `${data.entries.length} ${tr(lang, "lib.entries", "available")}`}</span>
      </button>
      {open && (
        <div className="space-y-3">
          <p className="text-sm text-ink-soft">{kind === "targets"
            ? tr(lang, "lib.lede.targets", "Approved targets that other countries published, with where they came from. Adopting one copies it here as a proposal: you edit it and approve it for yourself.")
            : tr(lang, "lib.lede.tests", "Generated test cases that were approved into a test set elsewhere, with where they came from. Adopting copies them here as proposals: each one is accepted or rejected below as usual.")}</p>
          {data.error && <p className="text-sm text-ember" role="alert">{data.error}</p>}
          {!data.allowed && !data.error && <p className="text-sm text-ink-soft">{tr(lang, "lib.off", "Sharing is off for this country. The super user turns it on in Manage countries.")} <bdi>{data.country}</bdi></p>}
          {data.mayPublish && (
            <div>
              <button type="button" className={btnGhost} disabled={busy === "publish"} onClick={() => post("/api/admin/un/library", { action: "publish", use_case_id: useCaseId, kind, ...(profile ? { profile } : {}) }, "publish", () => tr(lang, "lib.published", "Published. Other countries that allow sharing can now see it."))}>
                {busy === "publish" ? tr(lang, "lib.working", "Working...") : kind === "targets" ? tr(lang, "lib.publish.targets", "Publish these approved targets to the library") : tr(lang, "lib.publish.tests", "Publish this profile's approved generated tests to the library")}
              </button>
            </div>
          )}
          {data.allowed && !data.entries.length && <p className="text-sm text-ink-soft">{tr(lang, "lib.none", "Nothing has been published yet.")}</p>}
          <ul className="space-y-3">
            {data.entries.map((e) => {
              const fitText = e.fit.fit === "same" ? tr(lang, "lib.fit.same", "Fits") : e.fit.fit === "partial" ? tr(lang, "lib.fit.partial", "Fits in part") : tr(lang, "lib.fit.diff", "Different");
              const mark = e.fit.fit === "same" ? "●" : e.fit.fit === "partial" ? "◐" : "○";
              const p = e.payload as TargetsPayload;
              const unmapped = e.fit.unmapped ?? [];
              const map = maps[e.id] ?? {};
              return (
                <li key={e.id} className="rounded-xl border border-line p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{e.title}</span>
                    <span className="text-xs"><span aria-hidden="true">{mark}</span> {fitText}</span>
                  </div>
                  <p className="text-xs text-ink-soft">
                    <bdi>{e.source.country}</bdi> · <bdi>{e.source.entity}</bdi> · <bdi dir="ltr" className="font-mono">{e.source.use_case_ext}</bdi>{e.source.profile ? <> · <bdi>{e.source.profile}</bdi></> : null} · {tr(lang, "lib.by", "published by")} <bdi>{e.published_by}</bdi> · {e.published_at.slice(0, 10)}
                  </p>
                  <ul className="mt-1 list-disc ps-5 text-xs text-ink-soft">{e.fit.notes.map((n) => <li key={n}>{n}</li>)}</ul>
                  {kind === "targets" && (
                    <ul className="mt-2 space-y-0.5 text-xs">
                      {p.targets.map((t) => <li key={t.id}><bdi dir="ltr" className="font-mono">{t.id}</bdi> {t.statement} <span className="text-ink-soft">({describeTarget(t)}, {t.measured_by === "go_live" ? tr(lang, "lib.golive", "after go-live") : tr(lang, "lib.pilot", "in the pilot")})</span></li>)}
                    </ul>
                  )}
                  {kind === "targets" && unmapped.length > 0 && mayAdopt && (
                    <div className="mt-2 space-y-1">
                      <p className="text-xs text-ink-soft">{tr(lang, "lib.map", "These goals do not exist here. Match each to one of this entity's goals, or skip the targets linked to it.")}</p>
                      {unmapped.map((g) => (
                        <label key={g} className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="max-w-[24rem]">{p.goals.find((x) => x.id === g)?.text ?? g}</span>
                          <select className={`${field} max-w-[22rem]`} value={map[g] ?? ""} onChange={(ev) => setMaps({ ...maps, [e.id]: { ...map, [g]: ev.target.value } })}>
                            <option value="">{tr(lang, "lib.skip", "Skip these targets")}</option>
                            {(goals ?? []).map((x) => <option key={x.id} value={x.id}>{x.text}</option>)}
                          </select>
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {mayAdopt && data.allowed && (
                      <button type="button" className={btnPrimary} disabled={busy === e.id}
                        onClick={() => post(`/api/admin/un/use-cases/${useCaseId}/library`, { entry_id: e.id, ...(profile ? { profile } : {}), ...(kind === "targets" ? { goal_map: Object.fromEntries(unmapped.map((g) => [g, map[g] ?? ""])) } : {}) }, e.id,
                          (d) => `${String(d.adopted ?? 0)} ${tr(lang, "lib.adopted", "adopted as proposals. Review them, edit what needs changing, then approve as usual.")}`)}>
                        {busy === e.id ? tr(lang, "lib.working", "Working...") : tr(lang, "lib.adopt", "Adopt as a proposal")}
                      </button>
                    )}
                    {(data.mayAdmin || e.published_by === data.me) && (
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <input className={`${field} max-w-[14rem]`} value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder={tr(lang, "lib.why", "Reason to withdraw")} aria-label={tr(lang, "lib.why", "Reason to withdraw")} />
                        <button type="button" className={btnGhost} disabled={busy === `w${e.id}` || reason.trim().length < 3} onClick={() => post("/api/admin/un/library", { action: "withdraw", id: e.id, reason }, `w${e.id}`, () => tr(lang, "lib.withdrawn", "Withdrawn. Copies already adopted stay."))}>{tr(lang, "lib.withdraw", "Withdraw")}</button>
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {note && <p className="text-sm" role="status">{note}</p>}
        </div>
      )}
    </section>
  );
}
