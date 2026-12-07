import { createAdminClient } from "@/lib/supabase/admin";
import { chainHash } from "./inbox-store";
import { callsToday, capFromEnv } from "./guide";

// Prism Guide's daily cap and its log. Both live in un_agent_log (hash-chained per user, supabase/un-agent-inbox.sql). Every orchestrator row carries
// `calls_today`, so the cap reads only the LAST orchestrator row, and an append reads only the last row of the chain (appendAgentLog reads the whole log).
// If the table cannot be read or written (it is not applied in some databases) the Guide refuses to call the model: it fails closed.

type Last = { seq: number; at: string; hash: string; detail: Record<string, unknown> };
const cols = "seq, at, hash, detail";
const asLast = (r: Record<string, unknown> | null): Last | null => (r ? { seq: Number(r.seq), at: String(r.at), hash: String(r.hash), detail: (r.detail as Record<string, unknown>) ?? {} } : null);

/** The newest log row of one user (or the newest orchestrator row). Reads one row. */
export async function lastLogRow(orgId: string, userId: string, orchestratorOnly = false): Promise<{ row: Last | null; error: string | null }> {
  let q = createAdminClient().from("un_agent_log").select(cols).eq("org_id", orgId).eq("user_id", userId);
  if (orchestratorOnly) q = q.like("action", "orchestrator.%");
  const { data, error } = await q.order("seq", { ascending: false }).limit(1).maybeSingle();
  return { row: asLast(data as Record<string, unknown> | null), error: error?.message ?? null };
}

export interface GuideLog { cap: number; used: () => number; reserve: () => Promise<boolean>; log: (action: string, outcome: "done" | "blocked", detail: Record<string, unknown>) => Promise<void> }

export async function openGuideLog(orgId: string, userId: string, now = new Date()): Promise<GuideLog | { error: string }> {
  const [any, mine] = await Promise.all([lastLogRow(orgId, userId), lastLogRow(orgId, userId, true)]);
  if (any.error || mine.error) return { error: "The Guide's log could not be read, so it is switched off for now." };
  let tail = any.row;
  let calls = callsToday(mine.row ? { at: mine.row.at, calls_today: mine.row.detail.calls_today } : null, now);
  const cap = capFromEnv();
  const append = async (action: string, outcome: "done" | "blocked", detail: Record<string, unknown>, retried = false): Promise<boolean> => {
    const entry = { seq: (tail?.seq ?? 0) + 1, at: new Date().toISOString(), item_id: null, action, outcome, detail: { ...detail, calls_today: calls } };
    const hash = chainHash(tail?.hash ?? null, entry);
    const { error } = await createAdminClient().from("un_agent_log").insert({ org_id: orgId, user_id: userId, ...entry, prev_hash: tail?.hash ?? null, hash });
    if (error) {
      // a clash on (user, seq): a second request from the same person (a double click, two tabs) wrote first. Read the tail again and try once more, so a double submit is not reported as "limit reached".
      if (retried) return false;
      const fresh = await lastLogRow(orgId, userId);
      if (fresh.error || !fresh.row) return false;
      tail = fresh.row;
      return append(action, outcome, detail, true);
    }
    tail = { seq: entry.seq, at: entry.at, hash, detail: entry.detail };
    return true;
  };
  return {
    cap,
    used: () => calls,
    // ponytail: two tabs at once can overshoot the cap by one call; the unique (user, seq) chain makes the second append fail, which counts as "no".
    reserve: async () => {
      if (calls >= cap) return false;
      calls++;
      if (await append("orchestrator.model_call", "done", {})) return true;
      calls--;
      return false;
    },
    log: async (action, outcome, detail) => { await append(action, outcome, detail); },
  };
}
