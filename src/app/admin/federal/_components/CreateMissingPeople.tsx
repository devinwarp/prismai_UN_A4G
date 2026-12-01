"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import { useLang } from "./Lang";
import DownloadCredentials from "./DownloadCredentials";
import { btnGhost } from "./ui";

type Out = {
  blocked?: string; error?: string; closed?: number;
  created?: { name: string; email: string; label: string }[]; failed?: { label: string; error: string }[];
  mail?: { sent: boolean; reason?: string; to?: string }; credentials?: { name: string; email: string; label: string; job_title: string; password?: string | null }[];
};

/** Creates the people an entity still lacks (fictitious names, temporary logins, to be replaced later) and closes the open items for positions that are now filled,
 * old ones included. One entity at a time; the API checks the person may manage that entity. */
export default function CreateMissingPeople({ entity, onDone }: { entity: string; onDone?: () => void }) {
  const lang = useLang();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: string; list: string[]; creds: { label: string; name: string; job_title: string; email: string; password: string | null }[] } | null>(null);

  async function run() {
    setBusy(true); setOut(null);
    let d: Out = {}; let ok = false;
    try {
      const res = await fetch("/api/admin/un/people/missing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ entity }) });
      d = (await res.json().catch(() => ({}))) as Out; ok = res.ok;
    } catch { d = { error: tr(lang, "gt.failed", "The request failed.") }; }
    setBusy(false);
    if (!ok || d.blocked) { setOut({ ok: false, text: d.blocked ?? d.error ?? tr(lang, "gt.failed", "The request failed."), list: [], creds: [] }); return; }
    const made = d.created ?? [];
    const closed = d.closed ?? 0;
    const parts = [made.length ? tr(lang, "pp.entity.made", "{n} people created.").replace("{n}", String(made.length)) : tr(lang, "cn.pp.none", "Nobody is missing: every position already has a person."),
      closed ? tr(lang, "pp.entity.closed", "{n} open items closed.").replace("{n}", String(closed)) : ""].filter(Boolean);
    const mail = made.length ? (d.mail?.sent ? `${tr(lang, "cn.pp.mailed", "The temporary passwords were emailed to")} ${d.mail.to}.` : `${tr(lang, "cn.pp.notmailed", "The email did not go out")}: ${d.mail?.reason ?? ""}`) : "";
    const creds = (d.credentials ?? []).map((p) => ({ label: p.label, name: p.name, job_title: p.job_title, email: p.email, password: p.password ?? null }));
    const failed = (d.failed ?? []).map((f) => `${f.label}: ${f.error}`);
    setOut({ ok: failed.length === 0, text: [...parts, mail].filter(Boolean).join(" "), list: [...made.map((p) => `${p.label}: ${p.name}, ${p.email}`), ...failed], creds });
    router.refresh();
    onDone?.();
  }

  return (
    <div className="mt-3">
      <button type="button" className={btnGhost} disabled={busy} onClick={() => void run()} title={tr(lang, "pp.entity.hint", "Creates a person, with a fictitious name and a temporary login, for each position of this entity that has nobody, then closes the open items that are now done. Pressing it again creates nothing new. Replace each login later on the People page.")}>
        {busy ? tr(lang, "tg.working", "Working...") : tr(lang, "pp.entity.go", "Create the missing people for this entity")}
      </button>
      {out && (
        <div className="mt-2 rounded-lg border border-line px-3 py-2 text-sm" role="status">
          <p>{out.ok ? "✓" : "✕"} {out.text}</p>
          {out.list.length > 0 && <ul className="mt-1 list-disc ps-5 text-xs text-ink-soft" dir="ltr">{out.list.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          <DownloadCredentials rows={out.creds} scope={entity} />
        </div>
      )}
    </div>
  );
}
