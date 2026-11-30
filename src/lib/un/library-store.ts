import { createAdminClient } from "@/lib/supabase/admin";
import { sharingOf, type LibraryEntry, type LibraryKind, type SharingRow } from "./library";

// Storage for the shared library (supabase/un-library.sql, a person applies it). Rows are only added; withdrawing sets the withdrawn
// columns and never deletes, so what a copy was adopted from stays traceable.

const missing = (m: string) => (/un_library/.test(m) && /does not exist|schema cache|not find/i.test(m) ? "The library tables do not exist. Apply supabase/un-library.sql to the database." : m);

export async function loadSharing(orgId: string): Promise<Record<string, boolean>> {
  const { data, error } = await createAdminClient().from("un_library_sharing").select("*").eq("org_id", orgId);
  if (error) throw new Error(missing(error.message));
  return sharingOf(((data ?? []) as Record<string, unknown>[]).map((r) => ({ country: String(r.country), allowed: r.allowed === true, set_by: String(r.set_by ?? ""), at: new Date(String(r.at)).toISOString() }) as SharingRow));
}

export async function setSharing(orgId: string, country: string, allowed: boolean, by: string): Promise<string | null> {
  const { error } = await createAdminClient().from("un_library_sharing").insert({ org_id: orgId, country, allowed, set_by: by, at: new Date().toISOString() });
  return error ? missing(error.message) : null;
}

const entry = (r: Record<string, unknown>): LibraryEntry => ({
  id: String(r.id), kind: r.kind as LibraryKind, title: String(r.title), source: r.source as LibraryEntry["source"], payload: r.payload as LibraryEntry["payload"],
  published_by: String(r.published_by ?? ""), published_at: new Date(String(r.published_at)).toISOString(),
  withdrawn_at: r.withdrawn_at ? new Date(String(r.withdrawn_at)).toISOString() : null, withdrawn_by: (r.withdrawn_by as string | null) ?? null, withdraw_reason: (r.withdraw_reason as string | null) ?? null,
});

export async function loadEntries(orgId: string, kind?: LibraryKind): Promise<LibraryEntry[]> {
  const q = createAdminClient().from("un_library_entry").select("*").eq("org_id", orgId);
  const { data, error } = await (kind ? q.eq("kind", kind) : q);
  if (error) throw new Error(missing(error.message));
  return ((data ?? []) as Record<string, unknown>[]).map(entry).sort((a, b) => (a.published_at < b.published_at ? 1 : -1));
}

export async function addEntry(orgId: string, e: Pick<LibraryEntry, "kind" | "title" | "source" | "payload">, by: string): Promise<{ id: string } | { error: string }> {
  const { data, error } = await createAdminClient().from("un_library_entry").insert({ org_id: orgId, kind: e.kind, title: e.title, source: e.source, payload: e.payload, published_by: by, published_at: new Date().toISOString() }).select("id").single();
  return error || !data ? { error: missing(error?.message ?? "not saved") } : { id: String((data as { id: unknown }).id) };
}

export async function withdrawEntry(orgId: string, id: string, by: string, reason: string): Promise<string | null> {
  const { error } = await createAdminClient().from("un_library_entry").update({ withdrawn_at: new Date().toISOString(), withdrawn_by: by, withdraw_reason: reason }).eq("org_id", orgId).eq("id", id);
  return error ? missing(error.message) : null;
}
