// The simulated demo use cases. One definition: the dashboard filter and the Demo hub both read it. Pure: no node:* imports.
// UC01 and UC02 carry the hard-coded eval sets (evalset.ts), UC02's simulated tuning and watchdog logs, and the licensing-reference path.
// They leave the dashboard table and its counts; their pages and URLs still work. Nothing here deletes or changes data.
export const DEMO_CASES: readonly { ext_id: string; k: string; en: string }[] = [
  { ext_id: "UC01", k: "demo.uc01", en: "UC01: a simulated use case with an empty tuning log and one eval run." },
  { ext_id: "UC02", k: "demo.uc02", en: "UC02: the simulated licence-renewal use case, with its tuning, certification and watchdog logs." },
];

const IDS: ReadonlySet<string> = new Set(DEMO_CASES.map((d) => d.ext_id));
export const isDemoCase = (u: { ext_id: string }): boolean => IDS.has(u.ext_id);
/** The real use cases only: what the dashboard table and its counts are built from. */
export const withoutDemoCases = <U extends { ext_id: string }>(rows: U[]): U[] => rows.filter((u) => !isDemoCase(u));

/** The simulated pages the Demo hub lists (and the palette offers). `canCompare`: Compare is only for people who may compare countries. */
const F = "/admin/federal";
export const DEMO_PAGES: readonly { href: string; k: string; en: string; hint: string; canCompare?: boolean }[] = [
  { href: `${F}/evals`, k: "nav.m.agents", en: "Agents", hint: "Simulated evals of the two demo agents." },
  { href: `${F}/scenarios`, k: "nav.m.decisions", en: "Decisions", hint: "Staged scenarios S1 to S4 on sandbox data, and the runs behind them." },
  { href: `${F}/outside`, k: "demo.outside", en: "Outside questions", hint: "Questions from outside the organisation, on simulated cases." },
  { href: `${F}/compare`, k: "demo.compare", en: "Compare", hint: "Compare business processes across rule sets.", canCompare: true },
  { href: `${F}/tuning`, k: "demo.tuning", en: "Tuning board", hint: "The simulated tuning board for the licence-renewal agent." },
];
