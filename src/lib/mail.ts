// Sends a plain-text email through Resend's HTTP API (no package needed). Configured by the host: RESEND_API_KEY and MAIL_FROM. When either is missing,
// or the app runs offline, nothing is sent and the caller is told why, so a credentials email is never silently assumed to have gone out.

export interface MailResult { sent: boolean; reason?: string }

export function mailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return env.OFFLINE !== "1" && !!env.RESEND_API_KEY && !!env.MAIL_FROM;
}

export async function sendMail(m: { to: string[]; subject: string; text: string }, env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch): Promise<MailResult> {
  if (env.OFFLINE === "1") return { sent: false, reason: "Offline: no email is sent." };
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return { sent: false, reason: "Email is not configured on this host (RESEND_API_KEY and MAIL_FROM)." };
  const to = m.to.filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
  if (!to.length) return { sent: false, reason: "No valid recipient address." };
  try {
    const res = await fetcher("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM, to, subject: m.subject, text: m.text }), signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { sent: false, reason: `The mail service answered ${res.status}.` };
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: `The mail service could not be reached${e instanceof Error ? ` (${e.message.slice(0, 80)})` : ""}.` };
  }
}
