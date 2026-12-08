// One-command demo: npm run demo
// Replays the four staged scenarios (S1 to S4) on the bundled synthetic data with the
// deterministic rule engine (no database, no network, no model call), checks every
// step against its expected verdict, verifies the hash chain, and then edits one
// record of a copy of S4 to show the verifier name the broken record.
// Exit code 0 = every step matched, every chain verified, tamper detected.
import { pathToFileURL } from "node:url";
import { loadChunks } from "../src/lib/un/kb.ts";
import { buildReplays, REPLAY_AT } from "../src/lib/un/replay.ts";
import { nextStep, startRun, type RunEnv } from "../src/lib/un/scenario.ts";
import { SCENARIOS } from "../src/lib/un/scenarios.ts";
import { tamperLast } from "../src/lib/un/tamper.ts";

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export async function runDemo(): Promise<{ ok: boolean; text: string }> {
  const out: string[] = [];
  const kit = await buildReplays();
  let ok = true;
  out.push("Prism: staged scenarios on synthetic data (deterministic rules, no model call)\n");
  for (const r of kit.runs) {
    const matched = r.steps.filter((s) => s.match).length;
    ok &&= r.chain_ok && matched === r.steps.length;
    out.push(`${r.scenario_id}  ${r.title}`);
    for (const s of r.steps) out.push(`   ${s.match ? "ok " : "MISMATCH"}  ${s.step.padEnd(3)} ${s.outcome.slice(0, 40).padEnd(16)} ${clip(s.reasons[s.reasons.length - 1] ?? "", 72)}`);
    out.push(`   ${matched}/${r.steps.length} steps as expected · ${r.records} trace records · chain ${r.chain_ok ? "verified" : "BROKEN"} · head ${r.head_hash.slice(0, 16)}\n`);
  }

  const sc = SCENARIOS.S4;
  const env: RunEnv = { now: () => REPLAY_AT, chunks: loadChunks() };
  let run = startRun(sc, "S4-demo", {});
  while (!run.done) run = await nextStep(sc, run, env);
  const t = tamperLast(run.log);
  ok &&= !t.verification.ok && t.named !== null;
  out.push("Tamper check on a copy of S4: one claim in the last record is edited after the fact");
  out.push(`   verifier: ${t.verification.ok ? "NOT DETECTED" : `BROKEN at ${t.named} (${t.verification.reason})`}`);
  out.push(`\n${ok ? "PASS" : "FAIL"}: ${kit.runs.length} scenarios, tamper ${t.verification.ok ? "missed" : "caught"}`);
  return { ok, text: out.join("\n") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ok, text } = await runDemo();
  console.log(text);
  process.exit(ok ? 0 : 1);
}
