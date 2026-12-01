import { randomBytes, randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { isOffline } from "@/lib/supabase/offline-flag";

// Logins for people the platform creates: one random temporary password each (never a shared one), kept nowhere by the app. Offline there is no password:
// the preview signs in through the "Sign in as" picker.

type AuthAdmin = { auth: { admin: {
  createUser: (a: Record<string, unknown>) => Promise<{ data: { user: { id: string } | null }; error: { message: string } | null }>;
  updateUserById: (id: string, a: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
} } };

export const newPassword = () => randomBytes(15).toString("base64url");

/** Makes the login and the profile of one person. Returns the temporary password (null offline) or the reason it failed. */
export async function createLogin(o: { orgId: string; email: string; name: string; job_title: string }): Promise<{ ok: true; id: string; password: string | null } | { ok: false; error: string }> {
  const db = createAdminClient();
  let id: string = randomUUID();
  let password: string | null = null;
  if (!isOffline()) {
    password = newPassword();
    const made = await (db as unknown as AuthAdmin).auth.admin.createUser({ email: o.email, password, email_confirm: true, user_metadata: { full_name: o.name } });
    if (made.error || !made.data.user) return { ok: false, error: made.error?.message ?? "The login could not be created" };
    id = made.data.user.id;
  }
  const { error } = await db.from("profiles").upsert({ id, email: o.email, full_name: o.name, job_title: o.job_title, role: "employee", org_id: o.orgId }, { onConflict: "id" });
  return error ? { ok: false, error: error.message } : { ok: true, id, password };
}

/** Issues a new random temporary password for an existing login; the old one stops working. Returns it (null offline) or the reason it failed. */
export async function reissuePassword(userId: string): Promise<{ ok: true; password: string | null } | { ok: false; error: string }> {
  if (isOffline()) return { ok: true, password: null };
  const password = newPassword();
  const r = await (createAdminClient() as unknown as AuthAdmin).auth.admin.updateUserById(userId, { password });
  return r.error ? { ok: false, error: r.error.message } : { ok: true, password };
}

/** Replaces the name and the login address of an existing person and issues a new temporary password. Roles, position and history stay with the person (same id);
 * the old address stops working. Returns the new password (null offline). */
export async function replaceLogin(o: { orgId: string; userId: string; email: string; name: string }): Promise<{ ok: true; password: string | null } | { ok: false; error: string }> {
  const db = createAdminClient();
  let password: string | null = null;
  if (!isOffline()) {
    password = newPassword();
    const r = await (db as unknown as AuthAdmin).auth.admin.updateUserById(o.userId, { email: o.email, password, email_confirm: true, user_metadata: { full_name: o.name } });
    if (r.error) return { ok: false, error: r.error.message };
  }
  const { error } = await db.from("profiles").update({ email: o.email, full_name: o.name }).eq("org_id", o.orgId).eq("id", o.userId);
  return error ? { ok: false, error: error.message } : { ok: true, password };
}
