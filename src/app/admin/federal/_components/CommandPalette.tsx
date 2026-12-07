"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DIR, tr } from "@/lib/un/i18n/dict";
import { getPaletteJourney, subscribePalette } from "@/lib/un/palette-state";
import { demoEntries, goEntries, results, stageEntries, caseEntries, type Entry, type Group, type T } from "@/lib/un/palette";
import type { StageId } from "@/lib/un/journey";
import { MENU } from "../../MainNav";
import { STAGE_EN, STATE_EN, stageHref, useStoredLang } from "./JourneyBar";

// The command palette (Ctrl or Command + K): jump to a page, a use case or a stage of the use case on screen.
// Phase 1 only navigates: no model, no writes, one read the first time it opens. A native <dialog> gives the
// focus trap, Escape and the return of focus; the list is a combobox with the active option announced.

interface UseCase { id: string; ext_id: string; title: string }
// In memory only (a sign-out reloads the page and clears it), so one person's list can never be shown to the next.
let cache: { at: number; rows: UseCase[] } | null = null;
const FRESH_MS = 5 * 60_000;

export default function CommandPalette({ tools, guide = false }: { tools: boolean; guide?: boolean }) {
  const lang = useStoredLang();
  const router = useRouter();
  const dlg = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [ucs, setUcs] = useState<UseCase[] | null>(() => (cache && Date.now() - cache.at < FRESH_MS ? cache.rows : null));
  const [failed, setFailed] = useState(false);
  const cur = useSyncExternalStore(subscribePalette, getPaletteJourney, () => null);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (dlg.current?.open) dlg.current.close();
      else setOpen(true);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  useEffect(() => {
    const d = dlg.current;
    if (open && d && !d.open) d.showModal();
  }, [open]);

  // the use-case list: read once, the first time the palette opens
  useEffect(() => {
    if (!open || ucs) return;
    let live = true;
    fetch("/api/admin/un/palette")
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((j: { useCases: UseCase[] }) => { cache = { at: Date.now(), rows: j.useCases }; if (live) setUcs(j.useCases); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [open, ucs]);

  const shown = useMemo(() => {
    const t: T = (k, en) => tr(lang, k, en);
    const name = (id: StageId) => tr(lang, `jb.stage.${id}`, STAGE_EN[id]);
    const entries: Entry[] = [
      ...goEntries(MENU, tools, t),
      ...demoEntries(tools, t),
      // first, so the default list (nothing typed) shows the main pages; typing finds stages and use cases
      ...(cur ? stageEntries(cur.journey, { t, href: (id) => stageHref(cur.base, id), name, state: (s) => tr(lang, `jb.state.${s}`, STATE_EN[s]) }) : []),
      ...caseEntries(ucs ?? [], t),
    ];
    return results(entries, q, t, guide);
  }, [lang, cur, tools, ucs, q, guide]);
  const hits = shown.filter((e) => e.group !== "ask").length;
  const at = Math.min(sel, shown.length - 1);

  const go = (e: Entry) => {
    if (e.id === "ask-guide") { const text = q.trim(); dlg.current?.close(); window.dispatchEvent(new CustomEvent("prism-guide-open", { detail: { text } })); return; }
    dlg.current?.close(); router.push(e.href);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSel((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(shown.length, 1));
    } else if (e.key === "Enter" && shown[at]) { e.preventDefault(); go(shown[at]); }
  };
  const title: Record<Group, string> = { do: tr(lang, "pal.group.do", "Needs you now"), go: tr(lang, "pal.group.go", "Go to"), ask: tr(lang, "pal.group.ask", "Ask") };
  let flat = -1;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={tr(lang, "pal.open", "Search and jump (Ctrl or Command + K)")}
        className="inline-flex items-center gap-2 rounded-lg border border-line px-2.5 py-1 text-ink-soft hover:border-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-lit">
        <span>{tr(lang, "pal.btn", "Search")}</span>
        <kbd aria-hidden className="hidden font-mono text-xs sm:inline">⌘K</kbd>
      </button>
      <dialog ref={dlg} dir={DIR[lang]} lang={lang} aria-label={tr(lang, "pal.label", "Command palette")}
        onClose={() => { setOpen(false); setQ(""); setSel(0); setFailed(false); }}
        className="m-auto mt-[12vh] w-[min(36rem,92vw)] rounded-2xl border border-line bg-paper p-0 text-ink backdrop:bg-ink/40">
        <div className="p-3">
          <input type="text" value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey}
            role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={shown[at] ? `${listId}-${at}` : undefined}
            aria-label={tr(lang, "pal.label", "Command palette")} placeholder={tr(lang, "pal.placeholder", "Go to a page, use case or stage…")}
            className="w-full rounded-xl border border-line bg-card px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-lit" />
          <div id={listId} role="listbox" aria-label={tr(lang, "pal.label", "Command palette")} className="mt-2 max-h-[50vh] overflow-y-auto">
            {(["do", "go", "ask"] as Group[]).map((g) => {
              const rows = shown.filter((e) => e.group === g);
              if (!rows.length) return null;
              return (
                <div key={g} role="group" aria-label={title[g]} className="mb-1">
                  <p aria-hidden className="px-2 pt-2 pb-1 font-mono text-xs tracking-widest text-ink-soft uppercase">{title[g]}</p>
                  {rows.map((e) => {
                    const i = ++flat;
                    return (
                      <button key={e.id} id={`${listId}-${i}`} type="button" role="option" aria-selected={i === at} tabIndex={-1} onClick={() => go(e)} onMouseMove={() => setSel(i)}
                        className={`flex w-full items-baseline justify-between gap-3 rounded-lg px-2 py-1.5 text-start text-sm ${i === at ? "bg-lit-soft/40 text-ink" : "text-ink-soft"}`}>
                        <span className="min-w-0 truncate">{e.label}</span>
                        {e.hint && <span className="shrink-0 text-xs text-ink-soft">{e.hint}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <p role="status" className="px-2 pt-1 text-xs text-ink-soft">
            {hits === 0 ? tr(lang, "pal.none", "Nothing matches")
              : failed ? tr(lang, "pal.error", "Could not load use cases")
              : !ucs ? tr(lang, "pal.loading", "Loading use cases…")
              : tr(lang, "pal.count", "{n} results").replace("{n}", String(hits))}
          </p>
          <div className="flex items-center justify-between gap-3 border-t border-line px-2 pt-2 text-xs text-ink-soft">
            <span>{tr(lang, "pal.hint", "↑ ↓ to move, Enter to open, Esc to close")}</span>
            <button type="button" onClick={() => dlg.current?.close()} className="underline underline-offset-2 hover:text-ink">{tr(lang, "pal.close", "Close")}</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
