"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import { useLang } from "./Lang";
import { btnGhost } from "./ui";

/** The state of an attached SOP's knowledge base, always in view, with the button that builds or rebuilds it. A build that failed (a model that was not available
 * when it embedded the text, say) leaves the SOP attached, so the reason and the fix belong next to the SOP, not in a log. */
export default function KbStatus({ ucId, kb, canEdit, frozen }: { ucId: string; kb: { ok: boolean; reason: string }; canEdit: boolean; frozen: boolean }) {
  const lang = useLang();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const t = (k: string, en: string) => tr(lang, k, en);

  async function build() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/admin/un/use-cases/${ucId}/profiles`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "build_kb", force: kb.ok }) });
      const data = (await res.json().catch(() => ({}))) as { kb?: { ok?: boolean; reason?: string; built?: { chunks?: number; vectors?: boolean } }; error?: string };
      const built = data.kb?.built;
      setMsg(res.ok && data.kb?.ok
        ? built ? { ok: true, text: t("kb.status.rebuilt", "Rebuilt: {n} passages, {v}.").replace("{n}", String(built.chunks ?? 0)).replace("{v}", built.vectors ? t("kb.status.vec", "all with vectors") : t("kb.status.novec", "without vectors")) } : null
        : { ok: false, text: data.kb?.reason ?? data.error ?? t("gt.failed", "The request failed.") });
    } catch {
      setMsg({ ok: false, text: t("gt.failed", "The request failed.") });
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="mt-1">
      <p className="text-sm" role="status">
        {kb.ok ? <span className="text-lit-deep">✓ {t("su.auto.kb.ok", "Knowledge base ready.")}</span> : <span>✕ {t("kb.status.not_ready", "Knowledge base not ready:")} {kb.reason}</span>}
      </p>
      {canEdit && !frozen && (
        <button type="button" className={`${btnGhost} mt-2`} disabled={busy} onClick={() => void build()}>
          {busy ? t("kb.status.working", "Building…") : kb.ok ? t("kb.status.rebuild", "Rebuild the knowledge base") : t("su.auto.kb.build", "Build the knowledge base")}
        </button>
      )}
      {msg && <p className="mt-1 text-sm" role="status">{msg.ok ? "✓" : "✕"} {msg.text}</p>}
    </div>
  );
}
