"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Noto_Sans_Arabic } from "next/font/google";
import { DIR, tr, type Lang } from "@/lib/un/i18n/dict";
import { VERDICTS, type Verdict } from "@/lib/un/model";
import { verdictHint, verdictName } from "@/app/admin/federal/_components/labels";
import { isSandboxOutcome, SANDBOX_EN, SANDBOX_KEY } from "@/lib/un/sandbox";
import type { ReplayKit } from "@/lib/un/replay";

const arabic = Noto_Sans_Arabic({ subsets: ["arabic"], variable: "--font-arabic" });
const KEY = "prism-un-lang";

/** Public replay page. Same language toggle and storage key as the federal screens. */
export default function ReplayView({ kit }: { kit: ReplayKit }) {
  const [lang, setLang] = useState<Lang>("en");
  useEffect(() => {
    const read = () => { try { setLang(localStorage.getItem(KEY) === "ar" ? "ar" : "en"); } catch {} };
    read();
    window.addEventListener("prism-un-lang", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("prism-un-lang", read); window.removeEventListener("storage", read); };
  }, []);
  const pick = (l: Lang) => {
    setLang(l);
    try { localStorage.setItem(KEY, l); } catch {}
    window.dispatchEvent(new Event("prism-un-lang"));
  };
  const outcome = (o: string) => ((VERDICTS as readonly string[]).includes(o) ? verdictName(lang, o as Verdict) : o);
  return (
    <main dir={DIR[lang]} lang={lang} className={`mx-auto max-w-4xl px-4 py-10 sm:px-6 ${arabic.variable} ${lang === "ar" ? "[&_*]:font-[family-name:var(--font-arabic)]" : ""}`}>
      <div className="flex items-center justify-between gap-3">
        <Link href="/" className="text-sm underline underline-offset-4"><span aria-hidden className="inline-block rtl:rotate-180">←</span> {tr(lang, "rp.home", "Prism home")}</Link>
        <button type="button" onClick={() => pick(lang === "en" ? "ar" : "en")} className="rounded-lg border border-line bg-paper px-3 py-1 text-xs font-medium hover:border-ink-soft" aria-label={lang === "en" ? "Switch to Arabic" : "التبديل إلى الإنجليزية"}>
          {lang === "en" ? "العربية" : "English"}
        </button>
      </div>
      <h1 className="font-display mt-2 text-3xl font-medium sm:text-4xl">{tr(lang, "rp.title", "How Prism reaches a decision: four examples")}</h1>
      <p className="mt-2 max-w-[68ch]">{tr(lang, "rp.lede", "In each example, evidence arrives one step at a time. After every step the rules decide again, and the decision can change. Each step shows what arrived, what was decided and why.")}</p>
      <p className="mt-2 max-w-[68ch] text-sm text-ink-soft">
        {tr(lang, "uc.rp.note", kit.note)} {tr(lang, "uc.rp.recorded", "Recorded")} <bdi dir="ltr">{kit.recorded_at.slice(0, 10)}</bdi>. {tr(lang, "uc.rp.raw", "Raw file:")}{" "}
        <a className="underline" href="/replay/backup-run.json"><bdi dir="ltr">backup-run.json</bdi></a>.
      </p>
      <div className="mt-8 space-y-6">
        {kit.runs.map((r) => (
          <section key={r.scenario_id} aria-labelledby={`h-${r.scenario_id}`} className="rounded-2xl border border-line bg-card p-5">
            <h2 id={`h-${r.scenario_id}`} className="text-xl font-medium">{tr(lang, "rp.example", "Example")} <bdi dir="ltr">{r.scenario_id.replace(/^S/, "")}</bdi>: {r.title}</h2>
            <p className="mt-1 font-mono text-xs">
              {r.chain_ok ? tr(lang, "uc.rp.chain_ok", "Hash chain verified") : tr(lang, "uc.rp.chain_bad", "Hash chain BROKEN")} · {r.records} {tr(lang, "uc.rp.records", "records")} · {tr(lang, "uc.rp.head", "head")} <bdi dir="ltr" className="break-all">{r.head_hash.slice(0, 16)}</bdi>
            </p>
            <ol className="mt-4 space-y-3">
              {r.steps.map((s, n) => (
                <li key={s.step} className="border-t border-line pt-3">
                  <p className="font-medium">
                    {tr(lang, "rp.step", "Step")} {n + 1}: {outcome(s.outcome)}{" "}
                    {isSandboxOutcome(s.outcome) && <span className="rounded-md border border-ember/60 px-2 py-0.5 font-mono text-xs text-ember">{tr(lang, SANDBOX_KEY, SANDBOX_EN)}</span>}{" "}
                    <span className="font-mono text-xs">{s.match ? tr(lang, "uc.rp.as_expected", "(as expected)") : `${tr(lang, "uc.rp.expected", "(expected {v})").replace("{v}", outcome(s.expected))}`}</span>
                  </p>
                  {(VERDICTS as readonly string[]).includes(s.outcome) && <p className="text-sm text-ink-soft">{verdictHint(lang, s.outcome as Verdict)}</p>}
                  {s.events.map((e, i) => <p key={i} className="text-sm">{e}</p>)}
                  {s.reasons.length > 0 && <ul className="mt-1 list-disc ps-5 text-sm">{s.reasons.slice(0, 4).map((x, i) => <li key={i}>{x}</li>)}</ul>}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </main>
  );
}
