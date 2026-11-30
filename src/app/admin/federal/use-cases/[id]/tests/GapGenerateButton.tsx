"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import type { FocusFamily } from "@/lib/un/testgen-focus";
import { useLang } from "../../../_components/Lang";
import { btnGhost } from "../../../_components/ui";

/** One button on a coverage gap ("T17: verify unauthorised work is blocked before inference: no test"): asks the generator for exactly that
 * kind of test for that task. What comes back is a proposal; a person approves it into the test set below. */
export function GapGenerateButton({ useCaseId, profile, task, family }: { useCaseId: string; profile: string; task: string; family: FocusFamily }) {
  const lang = useLang();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setNote(null);
    for (let tries = 0; ; tries++) {
      const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, action: "generate", task, family }) });
      const d = (await res.json().catch(() => ({}))) as { error?: string; cases?: number };
      // the server pauses a few seconds between runs: wait as it asks and try again
      if (res.status === 429 && tries < 5 && /moments ago/.test(d.error ?? "")) { await new Promise((r) => setTimeout(r, (Number(res.headers.get("Retry-After")) || 3) * 1000 + 500)); continue; }
      setBusy(false);
      if (!res.ok) { setNote(d.error ?? tr(lang, "tg.failed", "The request failed.")); return; }
      setNote(`${d.cases ?? 0} ${tr(lang, "tg.proposed", "proposed. Approve the good ones into the test set below.")}`);
      router.refresh();
      return;
    }
  };
  return (
    <span className="ms-2 inline-flex flex-wrap items-center gap-2">
      <button type="button" className={`${btnGhost} px-2 py-0.5 text-xs`} disabled={busy} onClick={run}>
        {busy ? tr(lang, "tg.working", "Working...") : tr(lang, "tg.gap.go", "Generate this test")}
      </button>
      {note && <span className="text-xs text-ink-soft" role="status">{note}</span>}
    </span>
  );
}
