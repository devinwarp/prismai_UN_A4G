import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AR } from "../src/lib/un/i18n/dict.ts";
import { GROUP_OF, STAGE_IDS, type Journey, type StageId, type StageState } from "../src/lib/un/journey.ts";
import { goEntries, norm, rank, readableUseCases, results, stageEntries, caseEntries, type Entry, type T } from "../src/lib/un/palette.ts";

const t: T = (_k, en) => en;
const MENU = [
  { href: "/admin/federal", k: "a", en: "Dashboard" },
  { href: "/admin/federal/evals", k: "b", en: "Agents" },
  { href: "/admin/federal/kb", k: "c", en: "Policy sources", tools: true },
  { href: "/admin/federal/setup", k: "d", en: "Setup", tools: true },
];
const journey = (states: Partial<Record<StageId, StageState>>): Journey => ({
  stages: STAGE_IDS.map((id, i) => ({ id, n: i + 1, group: GROUP_OF[id], state: states[id] ?? "not_yet", reason: null })),
  done: 0, waiting: 0, next: null,
});
const stageOpts = { t, href: (id: StageId) => `/uc/${id}`, name: (id: StageId) => id.toUpperCase(), state: (s: StageState) => s };

test("a word that starts the label beats a word inside it; ties keep their order", () => {
  const e: Entry[] = [
    { id: "1", group: "go", label: "My agents", href: "/1" },
    { id: "2", group: "go", label: "Agents", href: "/2" },
    { id: "3", group: "go", label: "Reagents", href: "/3" },
    { id: "4", group: "go", label: "Agents two", href: "/4" },
  ];
  assert.deepEqual(rank(e, "agents").map((x) => x.id), ["2", "4", "1", "3"]);
});

test("every word of the query must match; keywords and hints count a little; case and Arabic marks are ignored", () => {
  const e: Entry[] = [{ id: "1", group: "go", label: "SG-01 Licensing", hint: "Use case", keywords: "sg-01", href: "/1" }];
  assert.equal(rank(e, "licensing use").length, 1);
  assert.equal(rank(e, "licensing zzz").length, 0);
  assert.equal(rank(e, "SG-01").length, 1);
  assert.equal(norm("  Ａ   مَرحَبًا "), norm("ａ مرحبا"));
});

test("an empty query lists the defaults, Do before Go to, and each group is capped", () => {
  const many: Entry[] = Array.from({ length: 12 }, (_, i) => ({ id: `g${i}`, group: "go" as const, label: `Page ${i}`, href: `/${i}` }));
  const out = rank([...many, { id: "d", group: "do", label: "Open tests", href: "/d" }], "");
  assert.equal(out[0].id, "d");
  assert.equal(out.filter((e) => e.group === "go").length, 8);
});

test("Ask appears only once something is typed, is honest, and only links to Outside requests", () => {
  assert.equal(results([], "", t).length, 0);
  const out = results([], "approve the tests", t);
  assert.equal(out.length, 1);
  assert.equal(out[0].group, "ask");
  assert.match(out[0].label, /coming/i);
  assert.equal(out[0].href, "/admin/federal/outside");
});

test("the menu pages marked for tools are hidden from someone who reads only some use cases", () => {
  assert.deepEqual(goEntries(MENU, false, t).map((e) => e.label), ["Dashboard", "Agents"]);
  assert.equal(goEntries(MENU, true, t).length, 4);
});

test("use cases: a caller who reads only some get only those; the entry links to the use case page", () => {
  const rows = [{ id: "a", ext_id: "UC1", title: "One" }, { id: "b", ext_id: "UC2", title: "Two" }];
  assert.deepEqual(readableUseCases(rows, { allCases: false, caseIds: new Set(["b"]) }).map((r) => r.id), ["b"]);
  assert.equal(readableUseCases(rows, { allCases: true, caseIds: new Set() }).length, 2);
  assert.equal(caseEntries(rows, t)[1].href, "/admin/federal/use-cases/b");
});

test("stages: a Do line for each stage waiting on someone or stopped, wording by state; a Go to line for all nine; all links", () => {
  const out = stageEntries(journey({ tests: "needs_you", pilot: "stopped", sop: "done" }), stageOpts);
  const dos = out.filter((e) => e.group === "do");
  assert.deepEqual(dos.map((e) => e.label), ["Open TESTS", "Open why PILOT stopped"]);
  assert.equal(out.filter((e) => e.group === "go").length, 9);
  assert.ok(out.every((e) => e.href.startsWith("/uc/")));
  assert.equal(stageEntries(journey({ sop: "done" }), stageOpts).filter((e) => e.group === "do").length, 0);
});

test("the palette's source only navigates: no model, no writes, one read, nothing node-only", () => {
  const files = ["src/lib/un/palette.ts", "src/lib/un/palette-state.ts", "src/app/admin/federal/_components/CommandPalette.tsx"];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /from\s+["']node:/, f);
    assert.doesNotMatch(src, /\bllm\b|chatCompletion/i, f);
    assert.doesNotMatch(src, /method:\s*["'](POST|PATCH|PUT|DELETE)/, f);
  }
  const ui = readFileSync(files[2], "utf8");
  assert.deepEqual([...ui.matchAll(/fetch\(\s*["']([^"']+)/g)].map((m) => m[1]), ["/api/admin/un/palette"]);
  const api = readFileSync("src/app/api/admin/un/palette/route.ts", "utf8");
  assert.match(api, /requirePermission\("view"\)/);
  assert.doesNotMatch(api, /export async function (POST|PATCH|PUT|DELETE)/);
});

test("every palette string has an Arabic one and the placeholders survive", () => {
  const keys = new Set<string>();
  for (const f of ["src/lib/un/palette.ts", "src/app/admin/federal/_components/CommandPalette.tsx"]) {
    for (const m of readFileSync(f, "utf8").matchAll(/"(pal\.[a-z.]+)"/g)) keys.add(m[1]);
  }
  assert.ok(keys.size >= 15, `found ${keys.size} keys`);
  assert.deepEqual([...keys].filter((k) => !AR[k]), []);
  assert.match(AR["pal.do.open"], /\{stage\}/);
  assert.match(AR["pal.do.stopped"], /\{stage\}/);
  assert.match(AR["pal.count"], /\{n\}/);
});
