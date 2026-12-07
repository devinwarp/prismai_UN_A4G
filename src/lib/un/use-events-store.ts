import { createAdminClient } from "@/lib/supabase/admin";
import { WEEK_MS, type UseEntry } from "./use-events";

// Reads and writes the use log (supabase/un-use-events.sql). Named columns only, one use case, one time window: the log grows with every use, so it is never read whole.
// The offline store (src/lib/supabase/offline.ts) stands in for the table, so the demo works without a database. A table that is not there is "not enabled", not an error.

/** The shape of a "table is missing" error, from Postgres or from PostgREST's schema cache. */
const missing = (m: string) => /does not exist|schema cache|Could not find the table|undefined_table/i.test(m);
const COLUMNS = "seq, kind, at, actor, payload, prev_hash, hash";
const entry = (r: Record<string, unknown>) => ({ seq: Number(r.seq), kind: r.kind, at: new Date(String(r.at)).toISOString(), actor: String(r.actor), payload: r.payload, prev_hash: String(r.prev_hash), hash: String(r.hash) }) as UseEntry;

export type UseLoad = { enabled: true; entries: UseEntry[] } | { enabled: false };

/** The events of one use case in the 7 days up to `now`, oldest first. */
export async function loadUse(orgId: string, useCaseId: string, now = Date.now()): Promise<UseLoad> {
  const { data, error } = await createAdminClient().from("un_use_events").select(COLUMNS).eq("org_id", orgId).eq("use_case_id", useCaseId).gte("at", new Date(now - WEEK_MS).toISOString()).order("seq", { ascending: false }).limit(1000); // the newest 1000 (the server returns at most that many), not an arbitrary 1000
  if (error) { if (missing(error.message)) return { enabled: false }; throw new Error("The use log could not be read."); }
  return { enabled: true, entries: ((data ?? []) as Record<string, unknown>[]).map(entry).sort((a, b) => a.seq - b.seq) };
}

/** The last entry of the chain (the one the next entry links to), whatever its age. */
async function head(orgId: string, useCaseId: string): Promise<UseEntry | null | "missing"> {
  const { data, error } = await createAdminClient().from("un_use_events").select(COLUMNS).eq("org_id", orgId).eq("use_case_id", useCaseId).order("seq", { ascending: false }).limit(1);
  if (error) { if (missing(error.message)) return "missing"; throw new Error("The use log could not be read."); }
  const row = ((data ?? []) as Record<string, unknown>[])[0];
  return row ? entry(row) : null;
}

/** Append one entry, built from the chain head. A clash on (use case, seq) means another writer got in first: the head is read again and it is tried once more. Returns the entry, or an error message. */
export async function writeUse(orgId: string, useCaseId: string, make: (prev: UseEntry | null) => UseEntry): Promise<{ entry: UseEntry } | { error: string; enabled?: false }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const prev = await head(orgId, useCaseId);
    if (prev === "missing") return { error: "Usage tracking is not enabled.", enabled: false };
    const e = make(prev);
    const { error } = await createAdminClient().from("un_use_events").insert({ org_id: orgId, use_case_id: useCaseId, seq: e.seq, kind: e.kind, at: e.at, actor: e.actor, user_id: e.payload.user_id ?? null, synthetic: e.payload.synthetic === true, payload: e.payload, prev_hash: e.prev_hash, hash: e.hash });
    if (!error) return { entry: e };
    if (missing(error.message)) return { error: "Usage tracking is not enabled.", enabled: false };
    if (!/duplicate|unique|23505/i.test(error.message)) return { error: "The use could not be recorded." };
  }
  return { error: "Another use was recorded at the same moment. Try again." };
}
