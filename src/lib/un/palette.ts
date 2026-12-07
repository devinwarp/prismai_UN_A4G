import { DEMO_PAGES } from "./demo-cases.ts";
import type { Journey, StageId, StageState } from "./journey.ts";

// The command palette's matcher (Cmd/Ctrl+K). Pure: no model, no database, no node:* imports (it runs in the browser).
// Phase 1 only NAVIGATES: every entry is a link. Nothing here changes data or calls an agent.

export type Group = "do" | "go" | "ask";
export interface Entry { id: string; group: Group; label: string; hint?: string; href: string; keywords?: string }
/** The caller's translator: tr(lang, key, english). */
export type T = (k: string, en: string) => string;

const ORDER: Record<Group, number> = { do: 0, go: 1, ask: 2 };
export const PER_GROUP = 8;
export const OUTSIDE = "/admin/federal/outside";

/** lower case, no Arabic diacritics, one space between words */
export const norm = (s: string): string => s.toLowerCase().replace(/[ً-ٰٟ]/g, "").replace(/\s+/g, " ").trim();

/** 0 = no match. Every word of the query must match somewhere; a word that starts the label, or a word in it, counts more than one inside it. */
function score(e: Entry, q: string): number {
  const label = norm(e.label);
  const rest = norm(`${e.keywords ?? ""} ${e.hint ?? ""}`);
  let total = 0;
  for (const w of q.split(" ")) {
    if (label.startsWith(w)) total += 100;
    else if (label.includes(` ${w}`)) total += 60;
    else if (label.includes(w)) total += 30;
    else if (rest.includes(w)) total += 10;
    else return 0;
  }
  return total;
}

/** Best matches per group, groups in the order Do, Go to. An empty query lists the defaults. */
export function rank(entries: Entry[], query: string, cap = PER_GROUP): Entry[] {
  const q = norm(query);
  const scored = entries.map((e, i) => ({ e, i, s: q ? score(e, q) : 1 })).filter((x) => x.s > 0);
  scored.sort((a, b) => ORDER[a.e.group] - ORDER[b.e.group] || b.s - a.s || a.i - b.i);
  const seen: Record<string, number> = {};
  return scored.filter((x) => (seen[x.e.group] = (seen[x.e.group] ?? 0) + 1) <= cap).map((x) => x.e);
}

/** What the palette shows: the ranked entries, then, once something is typed, an Ask line. With the Guide on it opens Prism Guide with the typed words (`ask-guide`); otherwise it is the honest "coming" line. */
export function results(entries: Entry[], query: string, t: T, guide = false): Entry[] {
  const out = rank(entries, query);
  if (!norm(query)) return out;
  if (guide) return [...out, { id: "ask-guide", group: "ask", label: t("pal.ask.guide", "Ask Prism Guide: {q}").replace("{q}", query.trim().slice(0, 80)), href: "#guide" }];
  return [...out, { id: "ask", group: "ask", label: t("pal.ask.soon", "Prism Guide is coming. Open Outside requests"), href: OUTSIDE }];
}

/** The menu pages. `tools` entries are for someone who reads every use case, as in the main menu. */
export function goEntries(menu: { href: string; k: string; en: string; tools?: boolean }[], tools: boolean, t: T): Entry[] {
  return menu.filter((m) => tools || !m.tools).map((m) => ({ id: `go:${m.href}`, group: "go" as const, label: t(m.k, m.en), href: m.href }));
}

/** The Demo pages as Go-to lines (the Demo menu entry itself comes from goEntries). Only for someone who reads every use case. */
// Compare is left out: it is for people who may compare countries, and the hub checks that.
export const demoEntries = (tools: boolean, t: T): Entry[] =>
  !tools ? [] : DEMO_PAGES.filter((p) => !p.canCompare && p.href !== "/admin/federal/evals").map((p) => ({ id: `demo:${p.href}`, group: "go" as const, label: t(p.k, p.en), hint: t("nav.m.demo", "Demo"), keywords: "demo simulated", href: p.href }));

export const caseEntries = (ucs: { id: string; ext_id: string; title: string }[], t: T): Entry[] =>
  ucs.map((u) => ({ id: `uc:${u.id}`, group: "go" as const, label: `${u.ext_id} ${u.title}`.trim(), hint: t("pal.uc", "Use case"), keywords: u.ext_id, href: `/admin/federal/use-cases/${u.id}` }));

/** The use-case rows a caller may read: everything for someone who reads all cases, otherwise only the ids they are assigned. */
export const readableUseCases = <U extends { id: string }>(rows: U[], access: { allCases: boolean; caseIds: Set<string> }): U[] =>
  access.allCases ? rows : rows.filter((u) => access.caseIds.has(u.id));

/** For the use case on screen: a "Do" line for each stage waiting on someone or stopped, and a "Go to" line for every stage. All are links. */
export function stageEntries(journey: Journey, o: { t: T; href: (id: StageId) => string; name: (id: StageId) => string; state: (s: StageState) => string }): Entry[] {
  const out: Entry[] = [];
  for (const s of journey.stages) {
    if (s.state !== "needs_you" && s.state !== "stopped") continue;
    const stage = o.name(s.id);
    const label = s.state === "stopped" ? o.t("pal.do.stopped", "Open why {stage} stopped") : o.t("pal.do.open", "Open {stage}");
    out.push({ id: `do:${s.id}`, group: "do", label: label.replace("{stage}", stage), hint: o.state(s.state), keywords: stage, href: o.href(s.id) });
  }
  for (const s of journey.stages) out.push({ id: `stage:${s.id}`, group: "go", label: o.name(s.id), hint: o.state(s.state), href: o.href(s.id) });
  return out;
}
