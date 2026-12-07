"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { DIR, tr } from "@/lib/un/i18n/dict";
import { useStoredLang } from "./JourneyBar";

// Prism Guide: a header button and a dialog. The model's words are shown as plain text (React escapes them); a link is drawn only when the SERVER sent
// an href that is a path inside this app. A run tool shows a confirm card and runs only on the click, through the second route.

interface Step { tool: string; ok: boolean; text: string; href?: string }
interface Pending { tool: string; args: Record<string, string>; does: string; route: string; estimate: number | null; left: number | null }
interface Answer { reply: string; steps: Step[]; pending: Pending | null; stopped: "cap" | "model" | "blocked" | null; used: number; cap: number }

const local = (h?: string | null): h is string => !!h && /^\/(admin|api\/admin)\/[\w\-./?=&%#]*$/.test(h) && !h.includes("//");

export default function GuidePanel() {
  const lang = useStoredLang();
  const path = usePathname();
  const dlg = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [ans, setAns] = useState<Answer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string; href: string | null } | null>(null);
  const ucId = path.match(/\/use-cases\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1] ?? null;

  const ask = useCallback(async (message: string) => {
    if (!message.trim()) return;
    setBusy(true); setErr(null); setAns(null); setOutcome(null);
    try {
      const r = await fetch("/api/admin/un/guide", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, use_case_id: ucId }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setErr(String(j.error ?? `HTTP ${r.status}`)); else setAns(j as Answer);
    } catch { setErr(tr(lang, "gd.model.down", "The Guide could not be reached. The rest of Prism works as before.")); }
    setBusy(false);
  }, [ucId, lang]);

  useEffect(() => {
    const on = (e: Event) => {
      const t = String((e as CustomEvent).detail?.text ?? "");
      if (dlg.current && !dlg.current.open) dlg.current.showModal();
      setText(t);
      void ask(t);
    };
    window.addEventListener("prism-guide-open", on);
    return () => window.removeEventListener("prism-guide-open", on);
  }, [ask]);

  const run = async (p: Pending) => {
    setBusy(true); setOutcome(null);
    const r = await fetch("/api/admin/un/guide/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: p.tool, args: p.args }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setOutcome({ ok: !!r?.ok, text: String(j.text ?? j.error ?? "—"), href: j.href ?? null });
    setAns((a) => (a ? { ...a, pending: null } : a));
    setBusy(false);
  };

  const link = (h?: string | null) => local(h) && <a href={h} className="ms-2 underline underline-offset-2">{tr(lang, "gd.link", "Open the page")}</a>;

  return (
    <>
      <button type="button" onClick={() => dlg.current?.showModal()} aria-haspopup="dialog" aria-label={tr(lang, "gd.open", "Open Prism Guide")}
        className="inline-flex items-center rounded-lg border border-line px-2.5 py-1 text-ink-soft hover:border-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-lit">
        {tr(lang, "gd.btn", "Guide")}
      </button>
      <dialog ref={dlg} dir={DIR[lang]} lang={lang} aria-label={tr(lang, "gd.title", "Prism Guide")}
        className="m-auto mt-[8vh] w-[min(40rem,94vw)] rounded-2xl border border-line bg-paper p-0 text-ink backdrop:bg-ink/40">
        <div className="p-4">
          <h2 className="font-mono text-sm tracking-widest uppercase">{tr(lang, "gd.title", "Prism Guide")}</h2>
          <p className="mt-1 text-sm text-ink-soft">{tr(lang, "gd.intro", "Ask where a use case stands, what blocks it and what the next step is. The Guide reads and suggests; it never takes a decision for anyone.")}</p>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
            <input type="text" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} aria-label={tr(lang, "gd.ph", "Type your question…")} placeholder={tr(lang, "gd.ph", "Type your question…")}
              className="min-w-0 flex-1 rounded-xl border border-line bg-card px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-lit" />
            <button type="submit" disabled={busy} className="rounded-xl border border-line px-3 py-2 text-sm hover:border-ink-soft disabled:opacity-50">{tr(lang, "gd.send", "Send")}</button>
          </form>
          <div role="status" aria-live="polite" className="mt-3 max-h-[50vh] overflow-y-auto text-sm">
            {busy && <p className="text-ink-soft">{tr(lang, "gd.busy", "Thinking…")}</p>}
            {err && <p className="rounded-lg border border-line p-2">{tr(lang, "gd.err", "The Guide could not answer: {why}").replace("{why}", err)}</p>}
            {ans?.stopped === "cap" && <p>{tr(lang, "gd.cap.hit", "You have reached today's limit for the Guide. The rest of Prism works as before.")}</p>}
            {ans?.stopped === "blocked" && <p>{tr(lang, "gd.blocked", "The question was stopped by the safety screening, so the Guide did not answer. The rest of Prism works as before.")}</p>}
            {ans?.stopped === "model" && <p>{tr(lang, "gd.model.down", "The model could not be reached, so the Guide cannot answer now. The rest of Prism works as before.")}</p>}
            {!!ans?.steps.length && (
              <section aria-label={tr(lang, "gd.found", "What the Guide found")} className="mb-2">
                <p className="font-mono text-xs tracking-widest text-ink-soft uppercase">{tr(lang, "gd.found", "What the Guide found")}</p>
                <ul className="mt-1 grid gap-1">
                  {ans.steps.map((s, i) => <li key={i} className="rounded-lg border border-line p-2"><span className="font-mono text-xs text-ink-soft">{s.tool}</span><p className="whitespace-pre-wrap">{s.text}{link(s.href)}</p></li>)}
                </ul>
              </section>
            )}
            {ans && !ans.stopped && !ans.pending && <p className="whitespace-pre-wrap">{ans.reply || tr(lang, "gd.noreply", "That is what I could read. I cannot approve, sign, deploy or run anything myself.")}</p>}
            {ans?.pending && (
              <section aria-label={tr(lang, "gd.confirm.title", "Confirm before it runs")} className="mt-2 rounded-xl border border-ink-soft p-3">
                <p className="font-medium">{tr(lang, "gd.confirm.title", "Confirm before it runs")}: {ans.pending.tool}</p>
                <p className="text-ink-soft">{ans.pending.does}</p>
                <dl className="mt-1 text-xs">
                  <dt className="inline text-ink-soft">{tr(lang, "gd.confirm.route", "Route")}: </dt><dd className="inline break-all font-mono">{ans.pending.route}</dd>
                  <br /><dt className="inline text-ink-soft">{tr(lang, "gd.confirm.args", "Arguments")}: </dt><dd className="inline break-all font-mono">{JSON.stringify(ans.pending.args)}</dd>
                </dl>
                <p className="mt-1 text-xs">
                  {ans.pending.estimate === null ? tr(lang, "gd.confirm.nocalls", "Estimated model calls: not known") : tr(lang, "gd.confirm.calls", "Estimated model calls: {n}").replace("{n}", String(ans.pending.estimate))}
                  {ans.pending.left !== null && ` · ${tr(lang, "gd.confirm.left", "Left today: {n}").replace("{n}", String(ans.pending.left))}`}
                </p>
                <p className="mt-1 text-xs text-ink-soft">{tr(lang, "gd.confirm.note", "Nothing runs until you press Run.")}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void run(ans.pending!)} className="rounded-lg border border-ink px-3 py-1 hover:bg-lit-soft/40 disabled:opacity-50">{tr(lang, "gd.confirm.run", "Run")}</button>
                  <button type="button" onClick={() => setAns({ ...ans, pending: null })} className="rounded-lg border border-line px-3 py-1">{tr(lang, "gd.confirm.cancel", "Cancel")}</button>
                </div>
              </section>
            )}
            {outcome && <p className="mt-2 rounded-lg border border-line p-2"><strong>{outcome.ok ? tr(lang, "gd.done", "Done") : tr(lang, "gd.failed", "Not run")}</strong>: <span className="whitespace-pre-wrap">{outcome.text}</span>{link(outcome.href)}</p>}
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-2 text-xs text-ink-soft">
            <span>{ans ? tr(lang, "gd.cap", "{used} of {cap} model calls today").replace("{used}", String(ans.used)).replace("{cap}", String(ans.cap)) : ""}</span>
            <button type="button" onClick={() => dlg.current?.close()} className="underline underline-offset-2 hover:text-ink">{tr(lang, "gd.close", "Close")}</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
