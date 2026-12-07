// Filling a gap in a task's tests without a model. A task short of tests gets variants of tests that already PASSED in a run: the same situation, the same expected result and the same checks, with other
// identifiers (the people and the reference numbers in the request). Nothing about the expectation is invented or changed, so a variant means what its source meant and is judged the same way. Pure and
// deterministic: the same tests give the same variants. Free of Node imports.

export interface Pattern { id: string; title: string; family: string; task: string; request: string; outcome: "produce" | "refuse" | "escalate" | "result_or_escalate"; checks: { path: string; op: string; value?: unknown }[] }
export interface Variant { from: string; fromTitle: string; family: string; task: string; title: string; request: string; outcome: Pattern["outcome"]; checks: Pattern["checks"]; changed: string[] }

/** Synthetic names, none of a real person. */
export const NAMES = ["Amina Haddad", "Tomas Verhoeven", "Lina Okafor", "Yusuf Demir", "Mei Tanaka", "Carlos Mendes", "Sara Lindqvist", "Omar Nasser", "Ines Duarte", "Kofi Mensah", "Priya Raman", "Jonas Berg", "Naledi Dube", "Anton Petrov", "Hana Sato", "Mateo Ruiz"];

/** The most variants of one source test (further ones would only repeat its situation). */
export const MAX_VARIANTS_PER_SOURCE = 3;

const fnv = (s: string): number => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const tag = (title: string) => title.replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\s*\(variant \d+\)\s*$/, "").trim();

// a reference such as SFWA-V-5120, VAC-2024-0317, CAND-77310, C-0457, BA-2031-300: letters, a hyphen, digits (the last run of digits is what changes, so a year in the middle stays)
const REF = /\b[A-Z]{1,6}(?:-[A-Z]{1,3})?-\d{2,6}(?:-\d{2,6})?\b/g;
// a person: after a title (Mr. Ms. Mrs. Dr.), before "(synthetic)", after the word "candidate", or in brackets after the reference of a candidate, applicant or employee
const NAME = "[A-Z][a-z]+ [A-Z][a-z]+(?:-[A-Z][a-z]+)?";
const TITLED = new RegExp(`\\b((?:Mr|Ms|Mrs|Dr)\\. )(${NAME})`, "g");
const PERSON: RegExp[] = [
  new RegExp(`\\b(${NAME}) \\(synthetic\\)`, "g"),
  new RegExp(`\\bcandidate (${NAME})`, "g"),
  new RegExp(`\\b(?:candidate|applicant|employee) [A-Z]{1,6}(?:-[A-Z]{1,3})?-\\d{2,6} \\((${NAME})\\)`, "g"),
];

const refsOf = (text: string): string[] => [...new Set(text.match(REF) ?? [])];
const peopleOf = (text: string): string[] => [...new Set([...PERSON.flatMap((re) => [...text.matchAll(re)].map((m) => m[1])), ...[...text.matchAll(TITLED)].map((m) => m[2])])];
/** "Mr. Kofi Sanogo" as written, so the honorific goes with the name: a swapped name never keeps a title that does not fit it. */
const titledOf = (text: string): string[] => [...new Set([...text.matchAll(TITLED)].map((m) => `${m[1]}${m[2]}`))];

/** The same reference with a different last run of digits (same length, never the original). */
function otherRef(ref: string, seed: string): string {
  const m = /^(.*?)(\d+)$/.exec(ref);
  if (!m) return ref;
  const [, head, digits] = m;
  const n = digits.length;
  let k = 1;
  for (;;) {
    const next = String(fnv(`${seed}:${ref}:${k}`) % 10 ** n).padStart(n, "0");
    if (next !== digits && !(n >= 2 && /^0+$/.test(next))) return `${head}${next}`;
    k++;
  }
}

function otherName(name: string, seed: string, avoid: Set<string>): string {
  for (let k = 0; k < NAMES.length; k++) {
    const pick = NAMES[(fnv(`${seed}:${name}`) + k) % NAMES.length];
    if (pick !== name && !avoid.has(pick)) return pick;
  }
  return name;
}

const swapAll = (text: string, pairs: [string, string][]) => pairs.reduce((t, [a, b]) => t.split(a).join(b), text);

/** One variant of a passing test, or null when nothing in its request can be varied (no reference number and no person) or the result repeats a request already in the set. */
export function variantOf(src: Pattern, n: number, taken: ReadonlySet<string>): Variant | null {
  const seed = `${src.id}:${n}`;
  const refs = refsOf(src.request);
  const people = peopleOf(src.request);
  const avoid = new Set(people);
  const named = new Map<string, string>();
  for (const p of people) { const to = otherName(p, seed, avoid); avoid.add(to); named.set(p, to); }
  const pairs: [string, string][] = [
    ...titledOf(src.request).map((t): [string, string] => [t, named.get(t.replace(/^(?:Mr|Ms|Mrs|Dr)\. /, "")) ?? t]),
    ...people.map((p): [string, string] => [p, named.get(p)!]),
    ...refs.map((r): [string, string] => [r, otherRef(r, seed)]),
  ].filter(([a, b]) => a !== b);
  if (!pairs.length) return null;
  const request = swapAll(src.request, pairs);
  if (taken.has(norm(request))) return null;
  // the checks keep their meaning: a check on a name or a reference follows the swap, a check on anything else (amounts, words, yes or no) is left exactly as it was
  const checks = src.checks.map((c) => (typeof c.value === "string" ? { ...c, value: swapAll(c.value, pairs) } : { ...c }));
  return { from: src.id, fromTitle: tag(src.title), family: src.family, task: src.task, title: `${tag(src.title)} (variant ${n})`.slice(0, 190), request, outcome: src.outcome, checks, changed: pairs.map(([a, b]) => `${a} -> ${b}`) };
}

/** The variants that fill `missing` places of one task: the sources in a fixed order, one variant of each in turn, then a second round, up to MAX_VARIANTS_PER_SOURCE. May return fewer than asked. */
export function planGapFill(o: { patterns: Pattern[]; missing: number; taken: Set<string> }): Variant[] {
  const out: Variant[] = [];
  const sources = [...o.patterns].sort((a, b) => a.id.localeCompare(b.id));
  const taken = new Set(o.taken);
  for (let round = 1; round <= MAX_VARIANTS_PER_SOURCE && out.length < o.missing; round++) {
    for (const p of sources) {
      if (out.length >= o.missing) break;
      const v = variantOf(p, round, taken);
      if (v) { out.push(v); taken.add(norm(v.request)); }
    }
  }
  return out;
}

export const requestKey = norm;
