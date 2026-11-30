import { createAdminClient } from "@/lib/supabase/admin";
import { isOffline } from "@/lib/supabase/offline-flag";
import { sendMail, type MailResult } from "@/lib/mail";
import { createLogin } from "./account-login";
import { planCountryPeople, type PlannedPerson } from "./country-roster";
import { sweepPeople } from "./inbox-service";
import { addItems } from "./inbox-store";
import { insertAssignment, loadAssignmentRows, loadPeople, loadUseCaseChoices } from "./roles-store";
import { countryOfEntity, scopeIndex } from "./scope-context";

// Creates the people a country still needs, when a super user asks: only the positions nobody holds, each with a fictitious name that fits the country, a
// fictitious address and a random temporary password. The passwords go in one email to the copy address the host names (CREDENTIALS_COPY_TO); they are kept
// nowhere else. Each person gets an item for the one responsible to replace the name and login. Nothing here approves anything.

export interface ProvisionedPerson { name: string; email: string; job_title: string; label: string; password?: string | null }
export interface ProvisionResult {
  ok: boolean; blocked?: string;
  created: ProvisionedPerson[]; failed: { label: string; error: string }[];
  mail: MailResult & { to?: string };
  /** only when the email did not go out: the one chance to see the passwords */
  credentials?: ProvisionedPerson[];
  closed: number;
}

async function entitiesOf(orgId: string, country: string): Promise<string[]> {
  const db = createAdminClient();
  const [ucs, ents] = await Promise.all([db.from("un_use_cases").select("entity").eq("org_id", orgId), db.from("un_entities").select("name").eq("org_id", orgId)]);
  const all = [...new Set([...((ucs.data ?? []) as { entity: string }[]).map((r) => r.entity), ...((ents.data ?? []) as { name: string }[]).map((r) => r.name)].filter(Boolean))];
  const out: string[] = [];
  for (const e of all) if ((await countryOfEntity(orgId, e)) === country) out.push(e);
  return out.sort();
}

async function ticked(orgId: string): Promise<Record<string, string[]>> {
  const { data } = await createAdminClient().from("un_job_profiles").select("*").eq("org_id", orgId).eq("automate", true);
  const out: Record<string, string[]> = {};
  for (const r of (data ?? []) as { use_case_id: string; profile: string }[]) (out[r.use_case_id] ??= []).push(String(r.profile));
  return out;
}

export async function provisionCountry(orgId: string, country: { id: string; name: string }, by: { id: string }, now = new Date()): Promise<ProvisionResult> {
  const [people, rows, choices, profileTitles, entities, index] = await Promise.all([loadPeople(orgId), loadAssignmentRows(orgId), loadUseCaseChoices(orgId), ticked(orgId), entitiesOf(orgId, country.id), scopeIndex(orgId)]);
  const inCountry = new Set(entities);
  const useCases = choices.filter((u) => inCountry.has(u.entity) && index.entity(u.entity).country === country.id).map((u) => ({ id: u.id, ext_id: u.ext_id, entity: u.entity, title: u.title }));
  const plan = planCountryPeople({ country, entities, useCases, assignments: rows, people: people.map((p) => ({ id: p.id, job_title: p.job_title, name: p.full_name ?? null, email: p.email })), profileTitles });
  const empty: ProvisionResult = { ok: false, created: [], failed: [], mail: { sent: false }, closed: 0 };
  if (plan.blocked) return { ...empty, blocked: plan.blocked };
  if (!plan.people.length) return { ...empty, ok: true, mail: { sent: false, reason: "Nobody is missing: every position already has a person." } };

  const created: (ProvisionedPerson & { id: string; planned: PlannedPerson })[] = [];
  const failed: { label: string; error: string }[] = [];
  for (const p of plan.people) {
    const made = await createLogin({ orgId, email: p.email, name: p.name, job_title: p.job_title });
    if (!made.ok) { failed.push({ label: p.label, error: made.error }); continue; }
    if (p.role) {
      const err = await insertAssignment(orgId, { user_id: made.id, role: p.role, use_case_id: p.use_case_id, granted_by: by.id, ...(p.scope.country && !p.use_case_id ? { scope_country: p.scope.country } : {}), ...(p.scope.entity && !p.use_case_id ? { scope_entity: p.scope.entity } : {}) });
      if (err) { failed.push({ label: p.label, error: `the login was made, but the role was refused: ${err}` }); }
    }
    created.push({ id: made.id, name: p.name, email: p.email, job_title: p.job_title, label: p.label, password: made.password, planned: p });
  }

  // an item for the one responsible, to replace the fictitious name and login
  const after = await loadAssignmentRows(orgId);
  const holders = (role: string, entity: string | null) => [...new Set(after.filter((a) => !a.revoked_at && a.role === role && (role === "platform_admin" ? !a.scope_entity && !a.scope_country && !a.use_case_id : a.scope_entity === entity)).map((a) => a.user_id))];
  for (const c of created) {
    const p = c.planned;
    const to = p.responsible === "entity_admin" ? holders("entity_admin", p.entity) : holders("platform_admin", null);
    const recipients = to.length ? to : holders("platform_admin", null);
    await addItems(orgId, recipients.filter((u) => u !== c.id).map((user_id) => ({
      kind: "people.replace_login", user_id, letter: "R" as const, subject: `Replace the temporary login: ${c.label}`,
      body: `${c.name} (${c.email}) was created for ${c.label} with a fictitious name and a temporary login so the process could start. Replace them with the person who holds the position: their login then works and the temporary one stops.`,
      dedupe_key: `replace:${c.id}`, entity: p.entity, country: country.id, use_case_id: p.use_case_id, link: "/admin/federal/people",
      payload: { replace_user_id: c.id, name: c.name, email: c.email, job_title: c.job_title, label: c.label },
    })), now);
  }

  // one email with every password, to the copy address the host names
  const copy = process.env.CREDENTIALS_COPY_TO?.trim();
  let mail: ProvisionResult["mail"] = { sent: false, reason: isOffline() ? "Offline: there are no passwords; use the Sign in as picker." : "No copy address is set on this host (CREDENTIALS_COPY_TO)." };
  if (!isOffline() && copy) {
    const text = [
      `Temporary logins created for ${country.name}.`, "",
      "Each person replaces their name and login on the People page; the temporary login then stops working.", "",
      ...created.map((c) => `${c.label}\n  name: ${c.name}\n  job position: ${c.job_title}\n  login: ${c.email}\n  temporary password: ${c.password}\n`),
    ].join("\n");
    mail = { ...(await sendMail({ to: [copy], subject: `Temporary logins for ${country.name} (${created.length})`, text })), to: copy };
  }
  const swept = await sweepPeople(orgId, now).catch(() => ({ raised: 0, closed: 0 }));
  const shown: ProvisionedPerson[] = created.map((c) => ({ name: c.name, email: c.email, job_title: c.job_title, label: c.label, password: c.password }));
  return {
    ok: failed.length === 0, created: shown.map((c) => ({ ...c, password: undefined })), failed, mail, closed: swept.closed,
    ...(!mail.sent && !isOffline() ? { credentials: shown } : {}),
  };
}
