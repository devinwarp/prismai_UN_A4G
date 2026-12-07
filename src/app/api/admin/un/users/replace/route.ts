import { NextResponse } from "next/server";
import { bad, notFound, requirePermission } from "@/lib/api-auth";
import { sendMail } from "@/lib/mail";
import { isOffline } from "@/lib/supabase/offline-flag";
import { replaceLogin } from "@/lib/un/account-login";
import { emailInEntityDomain, isTemporaryEmail } from "@/lib/un/country-roster";
import { loadOpenItems, updateItem } from "@/lib/un/inbox-store";
import { entityMayReplace } from "@/lib/un/role-admin";
import { loadAssignmentRows, loadPeople, loadUseCaseChoices } from "@/lib/un/roles-store";
import { sweepPeople } from "@/lib/un/inbox-service";

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST { user_id, email, name, entity? } → replaces a temporary person's name and login address and issues a new temporary password. The person keeps their id,
 * roles, position and history; the temporary address stops working. Needs user.create for the person's entity (its entity admin, or the super user). Only a
 * person still on a fictitious address (.example) can be replaced this way. The new password goes to the new address and to the host's copy address.
 */
export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const userId = text(b.user_id, 80);
  const email = text(b.email, 200).toLowerCase();
  const name = text(b.name, 120);
  if (!userId) return bad("Choose the person to replace");
  if (!EMAIL.test(email)) return bad("Enter a valid email address");
  if (isTemporaryEmail(email)) return bad("Enter the real address: .example addresses are the temporary ones");
  if (name.length < 2) return bad("Enter the person's name");
  // like creating a user: an entity's person is replaced by its entity admin (or the super user); a country-level person only by the super user
  const entity = text(b.entity, 120);
  const who = entity ? await requirePermission("user.create", { entity }) : await requirePermission("users.manage");
  if (who instanceof NextResponse) return who;
  const orgId = who.org_id!;
  const people = await loadPeople(orgId);
  const person = people.find((p) => p.id === userId);
  if (!person) return notFound();
  // an entity admin reaches only the people of their own entity, never an administrator, a platform account or someone in another entity
  if (entity && !who.decide("users.manage").ok) {
    const refused = entityMayReplace({ ...person, inEntityDomain: emailInEntityDomain(person.email, entity) }, entity, { rows: await loadAssignmentRows(orgId), useCases: await loadUseCaseChoices(orgId) });
    if (refused) return NextResponse.json({ error: refused }, { status: 403 });
  }
  if (!isTemporaryEmail(person.email)) return bad("This person already has a real login. Only a temporary one is replaced here");
  if (people.some((p) => p.id !== userId && (p.email ?? "").toLowerCase() === email)) return NextResponse.json({ error: "Someone with that email already exists" }, { status: 409 });

  const out = await replaceLogin({ orgId, userId, email, name });
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: 500 });

  let mail: { sent: boolean; reason?: string } = { sent: false, reason: isOffline() ? "Offline: there is no password." : "Email is not configured." };
  if (!isOffline() && out.password) {
    const copy = process.env.CREDENTIALS_COPY_TO?.trim();
    const body = `Your login for the AI process platform has been set up.\n\nlogin: ${email}\ntemporary password: ${out.password}\n\nSign in and change the password. The temporary login that was there before no longer works.`;
    mail = await sendMail({ to: [email, ...(copy ? [copy] : [])], subject: "Your login", text: body });
  }
  for (const i of await loadOpenItems(orgId)) {
    if (i.kind === "people.replace_login" && i.payload.replace_user_id === userId) await updateItem(orgId, i.id, { status: "done", resolved_at: new Date().toISOString(), resolved_by: who.id });
  }
  await sweepPeople(orgId).catch(() => null);
  return NextResponse.json({ ok: true, email, name, mail, ...(!mail.sent && out.password ? { password: out.password } : {}) });
}
