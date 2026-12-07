import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The Pilot screen polls the run every couple of seconds, and a stored job holds every test result (up to a megabyte or more).
// Two reads behind each poll once pulled all of them: a 90 s timeout under load. They must stay light.
const src = readFileSync("src/lib/un/sop-pilot-store.ts", "utf8");
const fn = (name: string) => src.slice(src.indexOf(`function ${name}`), src.indexOf("\n}\n", src.indexOf(`function ${name}`)));

test("the day's budget reads two fields of today's runs, not whole jobs", () => {
  const body = fn("jobsToday");
  assert.match(body, /job->calls/);
  assert.match(body, /job->limits/);
  assert.match(body, /\.gte\("started_at"/);
  assert.doesNotMatch(body, /select\("started_at,job"\)/);
});

test("the recent runs of a profile are cut in the query, newest first", () => {
  const body = fn("listSopPilots");
  assert.match(body, /\.order\("started_at", \{ ascending: false \}\)\.limit\(limit\)/);
});

test("the Pilot page polls no faster than every 5 s while a run is going", () => {
  const src = readFileSync("src/app/admin/federal/use-cases/[id]/pilot/SopPilotControls.tsx", "utf8");
  const ms = Number(/const POLL_MS = ([\d_]+);/.exec(src)?.[1].replace(/_/g, ""));
  const stale = Number(/const STALE_MS = ([\d_]+);/.exec(src)?.[1].replace(/_/g, ""));
  assert.ok(ms >= 5000, `POLL_MS is ${ms}`);
  assert.ok(stale >= 3 * ms, "a stalled run must still be noticed within a few polls");
});
