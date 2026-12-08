import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { DEMO_CASES, DEMO_PAGES, isDemoCase, withoutDemoCases } from "../src/lib/un/demo-cases.ts";
import { AR } from "../src/lib/un/i18n/dict.ts";
import { computeDashboard, DEFAULT_POLICY, type UnUseCaseState } from "../src/lib/un/model.ts";
import { demoEntries, goEntries, type T } from "../src/lib/un/palette.ts";

const t: T = (_k, en) => en;
const nav = readFileSync("src/app/admin/MainNav.tsx", "utf8");
// MainNav is a client component, so read MENU from its source: [href, label, tools?, also paths]
const menu = [...nav.matchAll(/\{ href: (F|`\$\{F\}([^`]*)`), k: "([^"]+)", en: "([^"]+)"([^\n]*)\},?\n/g)].map((m) => ({
  href: `/admin/federal${m[2] ?? ""}`, k: m[3], en: m[4], tools: /tools: true/.test(m[5]), badge: /badge:/.test(m[5]),
  also: [...(/also: \[([^\]]*)\]/.exec(m[5])?.[1] ?? "").matchAll(/\$\{F\}([^`]*)`/g)].map((x) => `/admin/federal${x[1]}`),
}));
const labels = (tools: boolean) => menu.filter((m) => tools || !m.tools).map((m) => m.en);

test("the main menu: Dashboard, Agents (Results in step 3), Sources, Rules, Setup, Inbox, then Demo at the far right", () => {
  assert.deepEqual(labels(true), ["Dashboard", "Agents", "Policy sources", "Rules", "Setup", "Inbox", "Standards", "Demo"]);
  assert.deepEqual(labels(false), ["Dashboard", "Agents", "Inbox", "Standards"]);
  assert.equal(menu.at(-1)!.en, "Demo");
});

test("Demo carries the Simulated badge and owns the simulated pages' paths; the main bar owns none of them", () => {
  const demo = menu.find((m) => m.en === "Demo")!;
  assert.ok(demo.badge);
  assert.equal(AR["nav.m.simulated"] !== undefined, true);
  for (const p of ["scenarios", "runs", "outside", "compare", "tuning"]) assert.ok(demo.also.includes(`/admin/federal/${p}`), p);
  for (const m of menu.filter((x) => x !== demo)) for (const p of ["scenarios", "runs", "outside", "compare", "tuning"]) assert.ok(!m.also.includes(`/admin/federal/${p}`), `${m.en} still owns ${p}`);
});

test("the demo use cases are UC01 and UC02, defined once", () => {
  assert.deepEqual(DEMO_CASES.map((d) => d.ext_id), ["UC01", "UC02"]);
  assert.ok(isDemoCase({ ext_id: "UC02" }) && !isDemoCase({ ext_id: "UC03" }));
});

const uc = (ext_id: string, stage: string | null) => ({
  id: ext_id, ext_id, entity: "E", entity_sector: null, title: ext_id, quadrant: "Internal Agents", matrix_examples: null, departments: null,
  stage, ...{},
}) as unknown as UnUseCaseState;
test("the dashboard keeps UC01 and UC02 in its rows and counts, so the process-targets count reads one list on both sides", () => {
  const all = ["UC01", "UC02", "UC03", "SOP-X"].map((id) => uc(id, null));
  assert.equal(computeDashboard(DEFAULT_POLICY, all).total, 4);
  const page = readFileSync("src/app/admin/federal/page.tsx", "utf8");
  assert.match(page, /const scoped = visible;/);
  assert.doesNotMatch(page, /withoutDemoCases/);
  // the helper stays for whoever needs the real-only list; the Demo hub still lists both cases
  assert.deepEqual(withoutDemoCases(all).map((u) => u.ext_id), ["UC03", "SOP-X"]);
});

test("palette: Demo is one menu entry, its pages are Go-to entries for tools users only", () => {
  assert.equal(goEntries(menu, true, t).filter((e) => e.label === "Demo").length, 1);
  assert.equal(goEntries(menu, false, t).some((e) => e.label === "Demo"), false);
  assert.deepEqual(demoEntries(false, t), []);
  const e = demoEntries(true, t);
  assert.deepEqual(e.map((x) => x.label), ["Decisions", "Outside questions", "Tuning board"]);
  assert.ok(e.every((x) => x.group === "go"));
});

test("every Demo hub link goes to a page that exists, and every hub string has Arabic", () => {
  for (const p of DEMO_PAGES) {
    assert.ok(existsSync(`src${p.href.replace("/admin/federal", "/app/admin/federal")}/page.tsx`), p.href);
    for (const k of [p.k, `${p.k}.h`]) assert.ok(AR[k], k);
  }
  assert.ok(existsSync("src/app/admin/federal/demo/page.tsx") && existsSync("src/app/admin/federal/use-cases/[id]/page.tsx") && existsSync("src/app/admin/federal/use-cases/[id]/improve/page.tsx"));
  for (const d of DEMO_CASES) assert.ok(AR[d.k], d.k);
});
