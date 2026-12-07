// Seeds about 60 SYNTHETIC use events (6 invented officers, replies and Accept/Reject answers over the last 6 days) for one use case, so the usability panel has something to show.
// Every row carries synthetic:true and the panel keeps them out of its figures unless "Show synthetic demo data" is chosen. Run by hand, never from the app or a build:
//
//   node scripts/seed-use-events.ts <use case ext id, e.g. UC03>                     OFFLINE demo store (OFFLINE_DB or .data/offline-db.json): writes it.
//   node scripts/seed-use-events.ts <ext id> --hosted [--org <uuid>]                 HOSTED Supabase (.env.local): DRY RUN, prints what it would write.
//   node scripts/seed-use-events.ts <ext id> --hosted --apply                        HOSTED: writes. Needs supabase/un-use-events.sql applied (it is NOT applied by anything here).
//
// A use case that already has synthetic events is left alone. No case text is stored, only references like SYN-001.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendUse, type UseEntry } from "../src/lib/un/use-events.ts";

const ext = process.argv[2];
const hosted = process.argv.includes("--hosted");
const apply = process.argv.includes("--apply");
if (!ext || ext.startsWith("--")) { console.error("Usage: node scripts/seed-use-events.ts <use case ext id> [--hosted [--apply] [--org <uuid>]]"); process.exit(1); }

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// the same six invented officers every time (ids derived from their names, so a second run does not make more people)
const officers = ["Officer A", "Officer B", "Officer C", "Officer D", "Officer E", "Officer F"].map((n) => ({ name: n, id: `${sha(`synthetic:${n}`).slice(0, 8)}-0000-4000-8000-${sha(n).slice(0, 12)}` }));
const reasons = ["fee looks wrong", "a required document was missed", "answer is in the wrong language", "cites the wrong rule"];

/** 32 replies, 24 accepted, 4 rejected, 4 not yet answered: 60 events in all. Deterministic. */
function synthetic(prev: UseEntry | null, now: number, snapshot: string): UseEntry[] {
  const out: UseEntry[] = [];
  let last = prev;
  const add = (kind: "reply" | "accept" | "reject", t: number, o: (typeof officers)[number], data: Record<string, unknown>) => {
    last = appendUse(last, kind, `${o.name} (synthetic)`, new Date(t).toISOString(), { user_id: o.id, synthetic: true, ...data });
    out.push(last);
  };
  for (let i = 0; i < 32; i++) {
    const o = officers[i % 6];
    const t = now - (6 * 24 * 3600 * 1000) + Math.floor((i / 32) * 6 * 24 * 3600 * 1000) + 600_000;
    const ref = `SYN-${String(i + 1).padStart(3, "0")}`;
    add("reply", t, o, { case_ref: ref, snapshot, reply_hash: sha(ref) });
    const seq = (last as UseEntry).seq;
    if (i % 8 === 7) continue;                     // 4 replies not answered yet
    if (i % 6 === 5) add("reject", t + 120_000, o, { reply_seq: seq, reason: reasons[i % reasons.length] });
    else add("accept", t + 90_000, o, { reply_seq: seq });
  }
  return out;
}

const row = (org: string, uc: string, e: UseEntry) => ({ org_id: org, use_case_id: uc, seq: e.seq, kind: e.kind, at: e.at, actor: e.actor, user_id: e.payload.user_id, synthetic: true, payload: e.payload, prev_hash: e.prev_hash, hash: e.hash });
const snapshotOf = "synthetic-snapshot";

if (!hosted) {
  const file = path.resolve(process.cwd(), process.env.OFFLINE_DB ?? ".data/offline-db.json");
  if (!existsSync(file)) { console.error(`No offline database at ${file}. Start the app once with OFFLINE=1, then run this again.`); process.exit(1); }
  const db = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>[]>;
  const uc = (db.un_use_cases ?? []).find((u) => u.ext_id === ext);
  if (!uc) { console.error(`No use case ${ext} in the offline store.`); process.exit(1); }
  const rows = (db.un_use_events ??= []).filter((r) => r.use_case_id === uc.id).sort((a, b) => Number(a.seq) - Number(b.seq));
  if (rows.some((r) => r.synthetic === true)) { console.log(`${ext} already has synthetic use events; nothing written.`); process.exit(0); }
  const prev = rows.length ? (rows[rows.length - 1] as unknown as UseEntry) : null;
  const made = synthetic(prev, Date.now(), snapshotOf);
  const now = new Date().toISOString();
  for (const e of made) db.un_use_events.push({ id: randomUUID(), created_at: now, updated_at: now, ...row(String(uc.org_id), String(uc.id), e) });
  writeFileSync(file, JSON.stringify(db));
  console.log(`offline store ${file}: ${made.length} synthetic use events written for ${ext}.`);
  process.exit(0);
}

const env: Record<string, string> = {};
for (const l of readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(?:\s#.*)?$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const url = env.NEXT_PUBLIC_SUPABASE_URL, key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed in .env.local"); process.exit(1); }
const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`${url}${p}`, { method, headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
};
const orgArg = process.argv.includes("--org") ? process.argv[process.argv.indexOf("--org") + 1] : null;
const org = orgArg ?? ((await api("GET", "/rest/v1/organizations?select=id&limit=1")) as { id: string }[])[0]?.id;
const uc = ((await api("GET", `/rest/v1/un_use_cases?select=id&org_id=eq.${org}&ext_id=eq.${encodeURIComponent(ext)}`)) as { id: string }[])[0];
if (!uc) { console.error(`No use case ${ext} found.`); process.exit(1); }
const have = (await api("GET", `/rest/v1/un_use_events?select=seq,kind,at,actor,payload,prev_hash,hash,synthetic&use_case_id=eq.${uc.id}&order=seq.desc&limit=200`)) as (UseEntry & { synthetic: boolean })[];
if (have.some((r) => r.synthetic)) { console.log(`${ext} already has synthetic use events; nothing written.`); process.exit(0); }
const made = synthetic(have[0] ?? null, Date.now(), snapshotOf);
console.log(`${apply ? "APPLYING" : "DRY RUN"} against ${new URL(url).host}: ${made.length} synthetic use events for ${ext}.`);
if (apply) { await api("POST", "/rest/v1/un_use_events", made.map((e) => row(org, uc.id, e))); console.log("done."); } else console.log("Nothing was written. Run again with --apply.");
