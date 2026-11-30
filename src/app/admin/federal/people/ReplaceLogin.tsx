"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import { useLang } from "../_components/Lang";
import { btnGhost, btnPrimary, field } from "../_components/ui";

/** For a person still on a fictitious login: the authorised person enters the real name and address. The person keeps their roles and position; the
 * temporary login stops working and a new temporary password is issued (emailed, and shown here only if the email did not go out). */
export function ReplaceLogin({ userId, entity, current }: { userId: string; entity: string | null; current: string }) {
  const lang = useLang();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const send = async () => {
    setBusy(true); setMsg(null);
    const res = await fetch("/api/admin/un/users/replace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user_id: userId, name, email, ...(entity ? { entity } : {}) }) });
    const d = (await res.json().catch(() => ({}))) as { error?: string; mail?: { sent: boolean; reason?: string }; password?: string };
    setBusy(false);
    if (!res.ok) { setMsg({ text: d.error ?? tr(lang, "tg.failed", "The request failed."), ok: false }); return; }
    setMsg({ text: d.mail?.sent ? tr(lang, "pe.rl.sent", "Done. The new temporary password was emailed.") : `${tr(lang, "pe.rl.nomail", "Done. The email did not go out")}${d.password ? `. ${tr(lang, "pe.rl.once", "Temporary password, shown once")}: ${d.password}` : ""}`, ok: true });
    setOpen(false);
    router.refresh();
  };
  return (
    <section className="mt-4 rounded-lg border border-line p-3" aria-labelledby={`rl-${userId}`}>
      <h3 id={`rl-${userId}`} className="text-sm font-medium">{tr(lang, "pe.rl.h", "Temporary login")}</h3>
      <p className="mt-1 text-xs text-ink-soft">{tr(lang, "pe.rl.lede", "This person was created with a fictitious name and login so the process could start. Replace them with the person who holds the position: roles and history stay, and the temporary login stops working.")} <bdi dir="ltr">{current}</bdi></p>
      {!open ? (
        <button type="button" className={`${btnGhost} mt-2`} onClick={() => setOpen(true)}>{tr(lang, "pe.rl.open", "Replace the name and login")}</button>
      ) : (
        <div className="mt-2 grid gap-2">
          <label className="text-sm" htmlFor={`rl-n-${userId}`}>{tr(lang, "pe.rl.name", "Name")}</label>
          <input id={`rl-n-${userId}`} className={field} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" />
          <label className="text-sm" htmlFor={`rl-e-${userId}`}>{tr(lang, "pe.rl.email", "Email address (the new login)")}</label>
          <input id={`rl-e-${userId}`} className={field} type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="off" />
          <div className="flex gap-2">
            <button type="button" className={btnPrimary} disabled={busy || name.trim().length < 2 || !email.includes("@")} onClick={() => void send()}>{busy ? tr(lang, "tg.working", "Working...") : tr(lang, "pe.rl.go", "Replace and issue a new password")}</button>
            <button type="button" className={btnGhost} disabled={busy} onClick={() => setOpen(false)}>{tr(lang, "cn.m.cancel", "Cancel")}</button>
          </div>
        </div>
      )}
      {msg && <p className="mt-2 text-xs" role={msg.ok ? "status" : "alert"} style={msg.ok ? undefined : { color: "var(--color-v-nogo)" }}>{msg.text}</p>}
    </section>
  );
}
