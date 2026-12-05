"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** One request for the tests a person picked on a list (accept, reject or retire them together), and what came back, in words. */
export function useBulk(useCaseId: string, profile: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const run = async (body: Record<string, unknown>, say: (d: Record<string, unknown>) => string[]): Promise<boolean> => {
    setBusy(true); setNotes([]);
    const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, ...body }) });
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(false);
    if (!res.ok) { setNotes([`✕ ${String(d.error ?? "The request failed.")}`]); return false; }
    const skipped = Array.isArray(d.skipped) ? d.skipped.slice(0, 10).map((x) => `  · ${String(x)}`) : [];
    setNotes([...say(d), ...(skipped.length ? ["Not done:", ...skipped] : [])]);
    router.refresh();
    return true;
  };
  return { busy, notes, run };
}
