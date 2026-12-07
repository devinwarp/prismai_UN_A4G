"use client";

import { useState } from "react";
import { btnGhost, btnPrimary, card, field } from "../../../_components/ui";
import { T, TV } from "../../../_components/Lang";

export interface UseProfile { profile: string; tasks: { id: string; title: string }[] }
interface Reply { reply_seq: number; snapshot: string; answer: string | null; refused: string | null; escalate: string | null; needs_human: boolean; citations: string[] }

/** Ask the deployed agent about one case, then say whether the reply helped (Accept or Reject; a reason is needed to reject). */
export function UseAgent({ useCaseId, profiles }: { useCaseId: string; profiles: UseProfile[] }) {
  const [profile, setProfile] = useState(profiles[0]?.profile ?? "");
  const tasks = profiles.find((p) => p.profile === profile)?.tasks ?? [];
  const [task, setTask] = useState(tasks[0]?.id ?? "");
  const [text, setText] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [rated, setRated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask() {
    setBusy(true); setError(null); setReply(null); setRated(false); setRejecting(false); setReason("");
    const r = await fetch(`/api/admin/un/use-cases/${useCaseId}/use`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, task, request: text, case_ref: ref }) });
    const j = (await r.json().catch(() => ({}))) as Reply & { error?: string };
    setBusy(false);
    if (r.ok) setReply(j); else setError(j.error ?? "");
  }
  async function rate(kind: "accept" | "reject") {
    if (!reply) return;
    setBusy(true); setError(null);
    const r = await fetch("/api/admin/un/use/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ use_case_id: useCaseId, reply_seq: reply.reply_seq, kind, reason }) });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (r.ok) setRated(true); else setError(j.error ?? "");
  }

  return (
    <section className={`${card} mt-6`} aria-label="Use the agent">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium"><T k="use.profile" en="Job profile" />
          <select className={field} value={profile} onChange={(e) => { setProfile(e.target.value); setTask(profiles.find((p) => p.profile === e.target.value)?.tasks[0]?.id ?? ""); }}>
            {profiles.map((p) => <option key={p.profile} value={p.profile}>{p.profile}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium"><T k="use.task" en="Task" />
          <select className={field} value={task} onChange={(e) => setTask(e.target.value)}>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.id} · {t.title}</option>)}
          </select>
        </label>
      </div>
      <label className="mt-4 block text-sm font-medium"><T k="use.case" en="Case" />
        <textarea className={`${field} min-h-32`} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label className="mt-4 block text-sm font-medium"><T k="use.ref" en="Case reference (optional)" />
        <input className={field} maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} />
      </label>
      <button type="button" className={`${btnPrimary} mt-4`} disabled={busy || !text.trim() || !task} onClick={() => void ask()}>{busy && !reply ? <T k="use.asking" en="Asking…" /> : <T k="use.ask" en="Ask the agent" />}</button>
      {error !== null && <p role="alert" className="mt-3 text-sm text-ember">✕ {error || <T k="use.failed" en="The request could not be completed." />}</p>}

      {reply && (
        <div className="mt-6 rounded-lg border border-line px-4 py-3" aria-live="polite">
          <h2 className="text-base font-medium"><T k="use.reply" en="Reply" /></h2>
          {reply.answer && <p className="mt-2 text-sm whitespace-pre-wrap">{reply.answer}</p>}
          {reply.refused && <p className="mt-2 text-sm"><TV k="use.refused" en="Refused: {text}" v={{ text: reply.refused }} /></p>}
          {reply.escalate && <p className="mt-2 text-sm"><TV k="use.escalate" en="Hand to a person: {text}" v={{ text: reply.escalate }} /></p>}
          {reply.needs_human && <p className="mt-2 text-sm font-medium"><T k="use.needshuman" en="A person must review this reply before it is used." /></p>}
          {reply.citations.length > 0 && <p className="mt-2 text-xs text-ink-soft" dir="ltr"><TV k="use.sources" en="Sources: {ids}" v={{ ids: reply.citations.join(", ") }} /></p>}
          <p className="mt-1 font-mono text-xs text-ink-soft"><TV k="use.snapshot" en="Snapshot {hash}" v={{ hash: reply.snapshot }} /></p>
          {rated ? <p role="status" className="mt-3 text-sm">✓ <T k="use.rated" en="Thank you. Your answer is recorded." /></p> : rejecting ? (
            <div className="mt-3">
              <label className="block text-sm font-medium"><T k="use.reason" en="Why is it rejected?" />
                <input className={field} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="mt-2 flex gap-2">
                <button type="button" className={btnPrimary} disabled={busy || !reason.trim()} onClick={() => void rate("reject")}><T k="use.confirmreject" en="Reject this reply" /></button>
                <button type="button" className={btnGhost} onClick={() => setRejecting(false)}><T k="use.cancel" en="Cancel" /></button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex gap-2">
              <button type="button" className={btnPrimary} disabled={busy} onClick={() => void rate("accept")}><T k="use.accept" en="Accept" /></button>
              <button type="button" className={btnGhost} disabled={busy} onClick={() => setRejecting(true)}><T k="use.reject" en="Reject" /></button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
