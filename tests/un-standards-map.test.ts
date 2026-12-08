import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { GAP_REGISTER, READINESS_DIMS, Y3172_NODES } from "../src/lib/un/standards-map.ts";

const ids = new Set<string>(Y3172_NODES.map((n) => n.id));

test("every listed repo path exists", () => {
  const paths = [...Y3172_NODES.flatMap((n) => n.files), ...READINESS_DIMS.map((d) => d.where).filter((w) => !w.startsWith("/")), "docs/standards-note.md"];
  assert.deepEqual(paths.filter((p) => !existsSync(p)), []);
});

test("dimensions 1..13 each appear exactly once", () => {
  assert.deepEqual(READINESS_DIMS.map((d) => d.n).sort((a, b) => a - b), Array.from({ length: 13 }, (_, i) => i + 1));
});

test("node readiness numbers are within 1..13, and evidence node ids exist", () => {
  for (const n of Y3172_NODES) for (const r of n.readiness) assert.ok(Number.isInteger(r) && r >= 1 && r <= 13, `${n.id}: ${r}`);
  for (const d of READINESS_DIMS) for (const id of d.nodes) assert.ok(ids.has(id), `${d.n}: ${id}`);
});

test("every screen route is a real federal page; only dimension 11 is partial", () => {
  const routes = [...Y3172_NODES.map((n) => n.screen), ...READINESS_DIMS.map((d) => d.where).filter((w) => w.startsWith("/")), GAP_REGISTER.href, GAP_REGISTER.kbHref];
  for (const r of routes) assert.ok(existsSync(`src/app${r}/page.tsx`), r);
  assert.deepEqual(READINESS_DIMS.filter((d) => d.status === "partial").map((d) => d.n), [11]);
});
