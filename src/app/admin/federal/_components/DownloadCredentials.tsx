"use client";

import { tr } from "@/lib/un/i18n/dict";
import { credentialsCsv, credentialsFileName, withPasswords, type CredentialRow } from "@/lib/un/credentials-csv";
import { useLang } from "./Lang";
import { btnGhost } from "./ui";

/** The temporary logins just created, as a CSV file. Shown only when there are passwords to put in it. */
export default function DownloadCredentials({ rows, scope }: { rows: CredentialRow[]; scope: string }) {
  const lang = useLang();
  const have = withPasswords(rows);
  if (!have.length) return null;
  const save = () => {
    const url = URL.createObjectURL(new Blob([credentialsCsv(have)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = credentialsFileName(scope); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="mt-2">
      <button type="button" className={btnGhost} onClick={save}>{tr(lang, "pp.csv.go", "Download the temporary logins (CSV)")}</button>
      <p className="mt-1 text-xs text-ink-soft">{tr(lang, "pp.csv.note", "The passwords are shown once and kept nowhere else. Keep the file safe and delete it once each login has been replaced.")}</p>
    </div>
  );
}
