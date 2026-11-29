"use client";

import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import { MAX_SOP_CHARS } from "@/lib/un/sop/custom-limits";
import { useLang } from "../_components/Lang";
import { btnGhost, btnPrimary, field } from "../_components/ui";

/** Onboard a company into the selected country from its SOP: a use case, its knowledge base, the country link and the attached SOP. */
export function OnboardCompany({ country, countryName, busy, onboard }: { country: string; countryName: string; busy: boolean; onboard: (body: Record<string, unknown>) => void }) {
  const lang = useLang();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  return (
    <div className="rounded-xl border border-line p-4" data-testid="onboard-company">
      <h3 className="font-medium">{tr(lang, "cn.ob.h", "Onboard a company into {c}").replace("{c}", countryName)}</h3>
      <p className="mt-1 text-sm text-ink-soft">{tr(lang, "cn.ob.hint", "From its SOP this creates a use case, builds the knowledge base, links the company to this country and attaches the SOP. Every step is written to the country log. Use synthetic data only.")}</p>
      {country === "SG" && (
        <button type="button" className={`${btnPrimary} mt-3`} disabled={busy} onClick={() => onboard({ country, sample: "sg-mbla" })}>{tr(lang, "cn.ob.sample", "Onboard the sample company (fictitious)")}</button>
      )}
      <div className="mt-3 grid gap-2">
        <label className="block text-sm font-medium" htmlFor="ob-name">{tr(lang, "cn.ob.name", "Company name")}</label>
        <input id="ob-name" className={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <label className="block text-sm font-medium" htmlFor="ob-sop">{tr(lang, "cn.ob.sop", "SOP text (Markdown or plain text)")}</label>
        <textarea id="ob-sop" className={`${field} h-36 text-xs`} value={text} maxLength={MAX_SOP_CHARS} onChange={(e) => setText(e.target.value)} />
      </div>
      <button type="button" className={`${btnGhost} mt-3`} disabled={busy || name.trim().length < 3 || !text.trim()} onClick={() => onboard({ country, name: name.trim(), sop_text: text })}>{tr(lang, "cn.ob.own", "Onboard with this SOP")}</button>
    </div>
  );
}
