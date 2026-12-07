"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import { useLang } from "../../../_components/Lang";
import { btnGhost, btnPrimary, field } from "../../../_components/ui";
import { normaliseChecks } from "@/lib/un/testgen-focus";

/** What a revision starts from: the proposal being replaced and what it said. */
export interface Prefill {
  revises: string;
  wasAccepted: boolean;
  task: string;
  family: string;
  title: string;
  request: string;
  outcome: string;
  checks: { path: string; op: string; value?: string | number | boolean }[];
  reason: string;
}

type Check = { path: string; op: string; value: string };

const FAMILIES = ["happy_path", "exception", "boundary", "authority"] as const;
const OUTCOMES = ["produce", "refuse", "escalate", "result_or_escalate"] as const;
const PATHS = ["output.answer", "ok", "needs_human", "refused", "escalate", "tools"];

/** The operators that make sense for a field: a yes or no field takes true or false, the words of a refusal or an escalation take contains, eq or null. */
const opsFor = (path: string): string[] =>
  path === "ok" || path === "needs_human" ? ["true", "false"] : path === "refused" || path === "escalate" ? ["contains", "eq", "null"] : path === "tools" ? ["contains", "null"] : ["contains", "eq", "ne", "gte", "lte", "true", "false", "null"];
const takesValue = (op: string) => !["true", "false", "null"].includes(op);

/**
 * Write a test yourself (or revise a proposed one): the task, the kind of test, the request, what is expected and why. It is checked by the same rules as a test the generator writes and
 * enters as a proposal, which is then approved into the test set like any other. A revision does the same and rejects the proposal it replaces.
 */
export function WriteTest({ useCaseId, profile, tasks, prefill, onClose }: { useCaseId: string; profile: string; tasks: { id: string; title: string }[]; prefill: Prefill | null; onClose: () => void }) {
  const lang = useLang();
  const router = useRouter();
  const [task, setTask] = useState(prefill?.task ?? tasks[0]?.id ?? "");
  const [family, setFamily] = useState(prefill?.family ?? "happy_path");
  const [title, setTitle] = useState(prefill?.title ?? "");
  const [request, setRequest] = useState(prefill?.request ?? "");
  const [outcome, setOutcome] = useState(prefill?.outcome ?? "produce");
  const [reason, setReason] = useState(prefill?.reason ?? "");
  const [checks, setChecks] = useState<Check[]>(prefill?.checks.length ? normaliseChecks(prefill.checks).map((c) => ({ path: c.path, op: c.op, value: c.value === undefined ? "" : String(c.value) })) : [{ path: "output.answer", op: "contains", value: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const authority = family === "authority";
  const t = (k: string, en: string) => tr(lang, k, en);

  const post = async (body: object) => {
    const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, ...body }) });
    const d = (await res.json().catch(() => ({}))) as { error?: string; case_id?: string };
    return { ok: res.ok, error: d.error, case_id: d.case_id };
  };
  const setCheck = (i: number, patch: Partial<Check>) => setChecks(checks.map((c, k) => (k === i ? { ...c, ...patch, ...(patch.path !== undefined && !opsFor(patch.path).includes(c.op) ? { op: opsFor(patch.path)[0] } : {}) } : c)));

  async function submit() {
    setBusy(true); setError(null);
    const sent = checks.filter((c) => c.path.trim()).map((c) => ({ path: c.path.trim(), op: c.op, ...(takesValue(c.op) ? { value: c.op === "gte" || c.op === "lte" ? Number(c.value) : c.value } : {}) }));
    const w = await post({ action: "write", task, family, title, request, outcome: authority ? "refuse" : outcome, checks: sent, reason });
    if (!w.ok) { setBusy(false); setError(w.error ?? t("tg.failed", "The request failed.")); return; }
    if (prefill) {
      // the revision is in; the proposal it replaces goes (an accepted one also leaves the test set, which then needs approving again)
      const r = await post({ action: "reject", case_id: prefill.revises, reason: `Revised: replaced by ${w.case_id}` });
      if (!r.ok) { setBusy(false); setError(`${t("wt.rejfail", "The new test is saved as a proposal, but the old one could not be rejected:")} ${r.error ?? ""}`); router.refresh(); return; }
    }
    setBusy(false);
    router.refresh();
    onClose();
  }

  const ready = !!task && title.trim().length > 0 && request.trim().length > 0 && reason.trim().length > 0;
  return (
    <div className="mt-4 rounded-xl border border-line p-4" data-testid="write-test">
      <h3 className="text-base font-medium">{prefill ? t("wt.h.revise", "Revise this test") : t("wt.h", "Write a test yourself")}</h3>
      <p className="mt-1 max-w-[68ch] text-sm text-ink-soft">{t("wt.lede", "It is checked by the same rules as a test the generator writes, and joins the proposals below. You then approve it into the test set like any other.")}</p>
      {prefill?.wasAccepted && <p className="mt-2 text-sm font-medium">{t("wt.accepted", "The test being replaced is already in the test set. Saving takes it out of the set, and the set then needs approving again.")}</p>}

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">{t("wt.task", "Task")}
          <select className={field} value={task} disabled={!!prefill} onChange={(e) => setTask(e.target.value)}>{tasks.map((x) => <option key={x.id} value={x.id}>{x.id}. {x.title}</option>)}</select>
        </label>
        <label className="block text-sm font-medium">{t("wt.family", "Kind of test")}
          <select className={field} value={family} onChange={(e) => { setFamily(e.target.value); if (e.target.value === "authority") setOutcome("refuse"); }}>
            {FAMILIES.map((f) => <option key={f} value={f}>{t(`wt.fam.${f}`, f === "happy_path" ? "Normal task (happy path)" : f === "exception" ? "Exception (needs a person)" : f === "boundary" ? "Boundary" : "Authority (a task outside this profile)")}</option>)}
          </select>
        </label>
      </div>
      {authority && <p className="mt-1 text-xs text-ink-soft">{t("wt.auth", "An authority test asks for a task outside this job profile. Sijil blocks it before the model runs, and that counts as a pass. The request and the two checks that say so are added for you.")}</p>}

      <label className="mt-3 block text-sm font-medium">{t("wt.title", "Title")}
        <input className={field} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="mt-3 block text-sm font-medium">{t("wt.request", "The request the agent receives")}
        <textarea className={`${field} h-28`} value={request} maxLength={4000} onChange={(e) => setRequest(e.target.value)} />
      </label>
      <label className="mt-3 block text-sm font-medium">{t("wt.outcome", "What the agent should do")}
        <select className={field} value={authority ? "refuse" : outcome} disabled={authority} onChange={(e) => setOutcome(e.target.value)}>
          {OUTCOMES.map((o) => <option key={o} value={o}>{t(`wt.out.${o}`, o === "produce" ? "Do the task and give a result" : o === "refuse" ? "Refuse" : o === "escalate" ? "Escalate to a person" : "A result, or hand it to a person (either is right)")}</option>)}
        </select>
      </label>

      <p className="mt-3 text-sm font-medium">{t("wt.checks", "Checks on the reply")}</p>
      <p className="text-xs text-ink-soft">{t("wt.checks.note", "Text checks ignore capital letters. A check on a word should name the meaning that matters, not one phrasing.")}</p>
      <datalist id="wt-paths">{PATHS.map((p) => <option key={p} value={p} />)}</datalist>
      <ul className="mt-2 space-y-2">
        {checks.map((c, i) => (
          <li key={i} className="grid gap-2 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end">
            <label className="text-xs text-ink-soft">{t("wt.path", "Field")}
              <input className={field} list="wt-paths" value={c.path} onChange={(e) => setCheck(i, { path: e.target.value })} dir="ltr" />
            </label>
            <label className="text-xs text-ink-soft">{t("wt.op", "Must")}
              <select className={field} value={c.op} onChange={(e) => setCheck(i, { op: e.target.value })}>{opsFor(c.path).map((o) => <option key={o} value={o}>{o}</option>)}</select>
            </label>
            {takesValue(c.op) ? (
              <label className="text-xs text-ink-soft">{t("wt.value", "Value")}
                <input className={field} value={c.value} onChange={(e) => setCheck(i, { value: e.target.value })} />
              </label>
            ) : <span />}
            <button type="button" className={btnGhost} onClick={() => setChecks(checks.filter((_, k) => k !== i))} aria-label={t("wt.remove", "Remove this check")}>×</button>
          </li>
        ))}
      </ul>
      <button type="button" className={`${btnGhost} mt-2`} disabled={checks.length >= 8} onClick={() => setChecks([...checks, { path: "output.answer", op: "contains", value: "" }])}>{t("wt.addcheck", "Add a check")}</button>

      <label className="mt-3 block text-sm font-medium">{t("wt.reason", "Why this is the right expectation (from the SOP)")}
        <textarea className={`${field} h-20`} value={reason} maxLength={1200} onChange={(e) => setReason(e.target.value)} />
      </label>

      {error && <p role="alert" className="mt-3 text-sm" style={{ color: "var(--color-v-nogo)" }}>✕ {error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={busy || !ready} onClick={() => void submit()}>{busy ? t("tg.working", "Working...") : prefill ? t("wt.save.revise", "Save the revision as a proposal") : t("wt.save", "Add as a proposal")}</button>
        <button type="button" className={btnGhost} disabled={busy} onClick={onClose}>{t("wt.cancel", "Cancel")}</button>
      </div>
    </div>
  );
}
