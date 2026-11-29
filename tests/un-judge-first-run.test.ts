import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { homeCountryFor } from "../src/lib/un/judge-home-rule.ts";

const read = (p: string) => readFileSync(p, "utf8");

test("only the shared judge account has its own starting country", () => {
  assert.equal(homeCountryFor("Judge@Demo.example", " judge@demo.example ", "UAE"), "UAE");
  assert.equal(homeCountryFor("someone@demo.example", "judge@demo.example", "UAE"), undefined);
  assert.equal(homeCountryFor("someone@demo.example", undefined, "UAE"), undefined);
  assert.equal(homeCountryFor(undefined, undefined, "UAE"), undefined);
});

test("a run with no scripted steps never counts against zero", () => {
  for (const f of ["src/app/admin/federal/runs/[id]/RunParts.tsx", "src/app/admin/federal/runs/[id]/RunView.tsx"]) assert.match(read(f), /pipe\.check\.n/, f);
});

test("the server runs in the database's region", () => {
  assert.deepEqual(JSON.parse(read("vercel.json")).regions, ["bom1"]);
});

test("on-screen text names no environment setting", () => {
  for (const f of ["src/app/admin/federal/use-cases/[id]/SijilPanel.tsx", "src/app/admin/federal/tuning/SijilDemo.tsx"])
    assert.doesNotMatch(read(f), /"[^"\n]*[A-Z]+_BASE_URL[^"\n]*"/, f);
});

test("every signed-in page marks one place in the main menu, and every page under /admin/federal belongs to one", () => {
  const src = read("src/app/admin/MainNav.tsx");
  const entries = [...src.matchAll(/href: (?:F|`\$\{F\}([^`]*)`)/g)].map((m) => m[1] ?? "");
  const also = [...src.matchAll(/also: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/\$\{F\}([^`]*)`/g)].map((x) => x[1]));
  const covered = [...entries, ...also].filter(Boolean).map((p) => p.slice(1));
  // compare is reached from the dashboard's tool list, and people from the header's people button
  const elsewhere = ["compare", "people", "tuning", "_components"];
  for (const d of readdirSync("src/app/admin/federal", { withFileTypes: true }).filter((e) => e.isDirectory()))
    assert.ok(covered.includes(d.name) || elsewhere.includes(d.name), `${d.name} has no place in the menu`);
});

test("a read-only visitor is offered views, not fixes, and cannot press the inbox settings", () => {
  assert.match(read("src/app/admin/federal/use-cases/[id]/NextStepCard.tsx"), /readOnly \? sub\(tr\(lang, "ns\.view"/);
  assert.equal(read("src/app/admin/federal/inbox/InboxView.tsx").match(/disabled=\{readOnly\}/g)?.length, 3);
});

test("the dashboard treats a country as a preview against where this person starts, so the header switch shows what is on screen", () => {
  assert.match(read("src/app/admin/federal/page.tsx"), /const preview = cs && active\.id !== \(home \?\? cs\.active\.country\)/);
});

test("a country switch says it is switching until the new page is on screen", () => {
  const src = read("src/app/admin/HeaderTools.tsx");
  // every navigation the switch makes is inside the transition, so its pending flag lasts until the page has arrived
  assert.doesNotMatch(src.slice(src.indexOf("async function change")), /(?<!go\()\brouter\.push\(/);
  assert.match(src, /useTransition\(\)/);
  assert.match(src, /hdr\.switching/);
});

test("the centred switching sign is drawn outside the header, whose blur would otherwise keep it inside the bar", () => {
  const src = read("src/app/admin/HeaderTools.tsx");
  assert.match(src, /createPortal\(/);
  assert.match(src, /document\.body/);
  assert.equal(src.match(/role="status"[^>]*>\s*\n[^\n]*\n\s*\{tr\(lang, "hdr\.switching"/g), null, "only the centred sign announces the switch");
});
