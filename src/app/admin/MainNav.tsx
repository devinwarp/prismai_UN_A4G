"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DIR, tr } from "@/lib/un/i18n/dict";
import { useStoredLang } from "./federal/_components/JourneyBar";

const F = "/admin/federal";
/** The same places on every signed-in page. `also` are the paths that belong under an entry. `tools`: pages only for someone who reads every use case. */
export const MENU: { href: string; k: string; en: string; also?: string[]; tools?: boolean }[] = [
  { href: F, k: "nav.m.home", en: "Dashboard" },
  { href: `${F}/evals`, k: "nav.m.agents", en: "Agents", also: [`${F}/use-cases`] },
  { href: `${F}/scenarios`, k: "nav.m.decisions", en: "Decisions", also: [`${F}/runs`], tools: true },
  { href: `${F}/kb`, k: "nav.m.sources", en: "Policy sources", tools: true },
  { href: `${F}/gates`, k: "nav.m.rules", en: "Rules", also: [`${F}/gaps`], tools: true },
  { href: `${F}/setup`, k: "nav.m.setup", en: "Setup", also: [`${F}/country`, `${F}/goals`, `${F}/sop`], tools: true },
  { href: `${F}/inbox`, k: "nav.m.inbox", en: "Inbox", also: [`${F}/raci`, `${F}/outside`] },
];

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);
export const currentEntry = (path: string): string | undefined =>
  MENU.find((m) => (m.href === F ? path === F : under(path, m.href)) || m.also?.some((a) => under(path, a)))?.href;

export default function MainNav({ tools, dense }: { tools: boolean; /** the one-screen dashboard: line up with its full-width bar and take less height */ dense?: boolean }) {
  const lang = useStoredLang();
  const here = currentEntry(usePathname());
  return (
    <nav aria-label={tr(lang, "nav.m.aria", "Main")} dir={DIR[lang]} lang={lang} className={`mx-auto flex w-full max-w-6xl flex-wrap gap-x-1 px-2 sm:px-4 ${dense ? "desk:max-w-[120rem]" : ""}`}>
      {MENU.filter((m) => tools || !m.tools).map((m) => (
        <Link key={m.href} href={m.href} aria-current={here === m.href ? "page" : undefined}
          className={`border-b-2 px-2 py-2 text-sm ${dense ? "desk:py-1" : ""} ${here === m.href ? "border-lit font-semibold text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}>
          {tr(lang, m.k, m.en)}
        </Link>
      ))}
    </nav>
  );
}
