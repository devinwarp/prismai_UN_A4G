// The temporary logins of the people just created, as a file to download. Pure: no I/O. The passwords are shown once and kept nowhere by the app, so this file is
// the one place a person can keep them until each login is replaced.

export interface CredentialRow { label: string; name: string; job_title: string; email: string; password: string | null }

const HEADER = ["Position", "Name", "Job position", "Login (email)", "Temporary password"];
/** A field in quotes. A text that a spreadsheet would run as a formula starts with an apostrophe; a password is left exactly as it is. */
const cell = (v: string, literal = false) => `"${(!literal && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

export function credentialsCsv(rows: CredentialRow[]): string {
  const lines = [HEADER.map((h) => cell(h, true)).join(","), ...rows.map((r) => [cell(r.label), cell(r.name), cell(r.job_title), cell(r.email), cell(r.password ?? "", true)].join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}

export const credentialsFileName = (scope: string, now = new Date()): string =>
  `prism-temporary-logins-${scope.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "people"}-${now.toISOString().slice(0, 10)}.csv`;

/** Only the people who have a password: offline there is none, and a file of empty passwords would only mislead. */
export const withPasswords = <T extends { password?: string | null }>(rows: T[]): T[] => rows.filter((r) => !!r.password);
