"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { btnGhost, btnPrimary, card, field } from "../../../_components/ui";

// REFRESH THE TESTS AFTER THE SKILL CHANGED. Every approved test and every proposal still waiting was written against one skill; when the skill changes they are all out of date. This carries them over in
// steps a person takes one at a time (each is a button): make proposals for the current skill, accept them, retire the old tests. A markdown file of tests can be uploaded instead: each test in it is matched
// to the test the profile already has and updates it, and a test the profile did not have is entered as new. Nothing here approves the test set: that is still the governance approver's step.
// Every state is said in words (Carried over, Needs help, New...), never by colour alone.

type Row = { id: string; where: string; task: string; family: string; title: string; verdict: "current" | "carry" | "repair" | "drop"; changes: string[]; problem?: string };
type Plan = { counts: { current: number; carry: number; repair: number; drop: number }; staleApproved: number; waitingCurrent: number; skill: { version: number; reason: string; at: string; by: string } | null; rows: Row[] };
const REASON: Record<string, string> = { ticked: "the job profile was ticked", kb_rebuilt: "the knowledge base was rebuilt", reextracted: "the skill was re-extracted", contract_approved: "an output format or tool list was approved", contract_withdrawn: "an approval was withdrawn" };
type ImportRow = { index: number; verdict: "new" | "update" | "unchanged" | "invalid"; task: string; family: string; title: string; matched?: { id: string; where: string; title: string }; changes: string[]; problem?: string };
type ImportResult = { counts: { new: number; update: number; unchanged: number; invalid: number }; problems: string[]; rows: ImportRow[]; notInFile: { id: string; where: string; task: string; title: string }[]; applied: boolean; created?: number; replacedApproved?: string[] };

const VERDICT: Record<Row["verdict"], string> = { current: "Already current", carry: "Carry over", repair: "Needs the model's help", drop: "Not carried: a copy" };
const IMPORT_VERDICT: Record<ImportRow["verdict"], string> = { new: "New", update: "Updates a test", unchanged: "Unchanged", invalid: "Cannot be entered" };

export function RefreshPanel({ useCaseId, profile, mayPropose, mayEdit }: { useCaseId: string; profile: string; mayPropose: boolean; mayEdit: boolean }) {
  const router = useRouter();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [reason, setReason] = useState("Carried over to the current skill");
  const [fileText, setFileText] = useState("");
  const [imp, setImp] = useState<ImportResult | null>(null);
  // the approved tests an applied file replaced: they are retired in the last step, once their replacements are in the set
  const [replaced, setReplaced] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  // the explanation of the panel sits behind an information icon beside the title
  const [info, setInfo] = useState(false);

  const call = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, ...body }) });
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, d };
  }, [useCaseId, profile]);

  const load = useCallback(async () => {
    const r = await call({ action: "refresh_plan" });
    if (!r.ok) { setError(String(r.d.error ?? "The tests could not be read.")); return; }
    setError(null); setPlan(r.d as unknown as Plan);
  }, [call]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  async function step(name: string, body: Record<string, unknown>, say: (d: Record<string, unknown>) => string[]) {
    setBusy(name); setNotes([]);
    const r = await call(body);
    setBusy(null);
    if (!r.ok) { setNotes([`✕ ${String(r.d.error ?? "The request failed.")}`]); return null; }
    setNotes(say(r.d));
    router.refresh(); await load();
    return r.d;
  }

  const list = (xs: unknown, label: string): string[] => (Array.isArray(xs) && xs.length ? [`${label} (${xs.length}):`, ...xs.slice(0, 12).map((x) => `  · ${typeof x === "string" ? x : `${(x as { task?: string }).task ?? ""} ${(x as { title?: string }).title ?? ""}${(x as { problem?: string }).problem ? `: ${(x as { problem?: string }).problem}` : ""}`}`)] : []);

  /**
   * The test review agent over the tests of the current skill: it reads each against the SOP, rewrites one that is wrong as a new proposal, and holds one where the SOP conflicts with itself. Then the
   * rewritten tests are accepted and the tests they replace are retired, as in Refresh all. A held test is not accepted: a person decides it. Forty tests a click; press again for the rest.
   */
  async function reviewAll(force: boolean) {
    if (!window.confirm("Have the review agent read the tests against the SOP? A test that is wrong is rewritten as a new proposal, accepted into the test set, and the test it replaces is retired. A test where the SOP conflicts with itself is held for a person. The set then needs approving again.")) return;
    setBusy("review"); setNotes([]);
    const said: string[] = [];
    const a = await call({ action: "review_apply", force });
    if (!a.ok) { setBusy(null); setNotes([`✕ The review failed: ${String(a.d.error ?? "the request failed")}`]); return; }
    const s = (a.d.review ?? null) as { ok: number; corrected: number; conflict: number; attention: number; unreviewed: number } | null;
    said.push(a.d.reviewed ? `✓ ${a.d.reviewed} tests read against the SOP: ${s?.ok ?? 0} sound, ${s?.corrected ?? 0} corrected, ${s?.conflict ?? 0} held for an SOP conflict, ${s?.attention ?? 0} held for attention${s?.unreviewed ? `, ${s.unreviewed} not reviewed (try again)` : ""}.` : "✓ Every test has been reviewed.");
    const created = (a.d.created_ids as string[]) ?? [], replaced = (a.d.replaced_approved as string[]) ?? [];
    if (created.length) {
      const b = await call({ action: "accept_many", case_ids: created });
      if (!b.ok) { setBusy(null); setNotes([...said, `✕ Accepting the corrected tests failed: ${String(b.d.error ?? "the request failed")}. They wait on the list below.`]); router.refresh(); await load(); return; }
      said.push(`✓ ${b.d.accepted} corrected tests accepted into the test set.`, ...list(b.d.skipped, "Not accepted"));
    }
    if (replaced.length) {
      const c = await call({ action: "retire_stale", reason: "Replaced by the test review: it was corrected against the SOP", ids: replaced, only: true });
      if (!c.ok) { setBusy(null); setNotes([...said, `✕ Retiring the replaced tests failed: ${String(c.d.error ?? "the request failed")}`]); router.refresh(); await load(); return; }
      said.push(`✓ ${c.d.retired} replaced tests retired.`, ...list(c.d.skipped, "Not retired"));
    }
    const held = (a.d.held as { task: string; title: string; reason: string; question: string | null }[]) ?? [];
    if (held.length) said.push(`Held for a person (${held.length}):`, ...held.slice(0, 12).map((h) => `  · ${h.task} ${h.title}: ${h.reason}${h.question ? ` Question for a person: ${h.question}` : ""}`));
    if (Number(a.d.remaining) > 0) said.push(`${a.d.remaining} more tests are still to be reviewed: press the button again.`);
    if (created.length || replaced.length) said.push("The test set needs approving again by the governance approver.");
    setBusy(null); setNotes(said); router.refresh(); await load();
  }

  /** All three steps in one go: carry over, accept what was carried, retire only the tests that now have a replacement. It stops at the first failure and says what was done. */
  async function refreshAll() {
    if (!window.confirm(`Carry over the out-of-date tests, accept the new ones into the test set and retire the old ones that are replaced? The set then needs approving again. ${stale} tests will be carried over.`)) return;
    setBusy("all"); setNotes([]);
    const said: string[] = [];
    const a = await call({ action: "refresh_apply" });
    if (!a.ok) { setBusy(null); setNotes([`✕ Step 1 (carry over) failed: ${String(a.d.error ?? "the request failed")}`]); return; }
    said.push(`✓ 1. ${a.d.created} proposals created for the current skill (${a.d.repaired} had their checks repaired by the model). ${a.d.turned_down} old waiting proposals turned down.`);
    const created = (a.d.created_ids as string[]) ?? [], replaced = (a.d.replaced_approved as string[]) ?? [];
    if (created.length) {
      const b = await call({ action: "accept_many", case_ids: created });
      if (!b.ok) { setBusy(null); setNotes([...said, `✕ Step 2 (accept) failed: ${String(b.d.error ?? "the request failed")}. The proposals wait on the list below.`]); router.refresh(); await load(); return; }
      said.push(`✓ 2. ${b.d.accepted} proposals accepted into the test set.`, ...list(b.d.skipped, "Not accepted"));
    }
    if (replaced.length) {
      const c = await call({ action: "retire_stale", reason, ids: replaced, only: true });
      if (!c.ok) { setBusy(null); setNotes([...said, `✕ Step 3 (retire) failed: ${String(c.d.error ?? "the request failed")}`]); router.refresh(); await load(); return; }
      said.push(`✓ 3. ${c.d.retired} old tests retired.`, ...list(c.d.skipped, "Not retired"));
    }
    said.push(...list(a.d.needs_a_person, "Need a person: the model could not repair these, and they stay as they are"), ...list(a.d.dropped, "Not carried, a copy of another test"), "The test set needs approving again by the governance approver.");
    setBusy(null); setNotes(said); router.refresh(); await load();
  }
  const carryOver = () => step("carry", { action: "refresh_apply" }, (d) => [
    `✓ ${d.created} proposals created for the current skill (${d.repaired} had their checks repaired by the model). ${d.turned_down} old waiting proposals turned down.`,
    ...list(d.needs_a_person, "Need a person: the model could not repair these"), ...list(d.dropped, "Not carried, a copy of another test"),
  ]);
  const acceptAll = () => step("accept", { action: "accept_many" }, (d) => [`✓ ${d.accepted} proposals accepted into the test set. The set needs approving again.`, ...list(d.skipped, "Not accepted")]);
  const retire = () => step("retire", { action: "retire_stale", reason, ids: replaced }, (d) => { setReplaced([]); return [`✓ ${d.retired} tests retired.`, ...list(d.skipped, "Not retired")]; });

  async function pick(file: File | undefined) {
    setImp(null); setNotes([]);
    if (!file) { setFileText(""); return; }
    const text = await file.text();
    setFileText(text);
    setBusy("preview");
    const r = await call({ action: "import_md", text });
    setBusy(null);
    if (!r.ok) { setNotes([`✕ ${String(r.d.error ?? "The file could not be read.")}`]); return; }
    setImp(r.d as unknown as ImportResult);
  }
  /** Apply the file and finish: create the proposals, accept them, retire the approved tests they replace. Stops at the first failure and says what was done. */
  async function applyFile() {
    if (!window.confirm(`Enter the tests of the file, accept them into the test set and retire the approved tests they replace? The set then needs approving again. ${imp ? imp.counts.new + imp.counts.update : 0} tests will be entered.`)) return;
    setBusy("import"); setNotes([]);
    const said: string[] = [];
    const a = await call({ action: "import_md", text: fileText, apply: true });
    if (!a.ok) { setBusy(null); setNotes([`✕ ${String(a.d.error ?? "the request failed")}`]); return; }
    said.push(`✓ ${a.d.created} proposals created from the file.`, ...list((a.d.problems as string[]) ?? [], "Not read from the file"));
    const created = (a.d.created_ids as string[]) ?? [], replacedIds = (a.d.replacedApproved as string[]) ?? [];
    if (created.length) {
      const b = await call({ action: "accept_many", case_ids: created });
      if (!b.ok) { setBusy(null); setNotes([...said, `✕ Accepting them failed: ${String(b.d.error ?? "the request failed")}. They wait on the list below.`]); router.refresh(); await load(); return; }
      said.push(`✓ ${b.d.accepted} proposals accepted into the test set.`, ...list(b.d.skipped, "Not accepted"));
    }
    if (replacedIds.length) {
      const c = await call({ action: "retire_stale", reason: "Replaced by an uploaded test file", ids: replacedIds, only: true });
      if (!c.ok) { setBusy(null); setNotes([...said, `✕ Retiring the replaced tests failed: ${String(c.d.error ?? "the request failed")}`]); router.refresh(); await load(); return; }
      said.push(`✓ ${c.d.retired} replaced tests retired.`, ...list(c.d.skipped, "Not retired"));
    }
    said.push("The test set needs approving again by the governance approver.");
    setBusy(null); setNotes(said); setImp(a.d as unknown as ImportResult); setReplaced([]); router.refresh(); await load();
  }

  const stale = plan ? plan.counts.carry + plan.counts.repair + plan.counts.drop : 0;
  const outOfDate = plan ? plan.staleApproved + plan.rows.filter((r) => r.where === "waiting" && r.verdict !== "current").length : 0;
  return (
    <section className={`${card} mt-4`} aria-labelledby="rf-h" data-testid="refresh-panel">
      <div className="flex items-center gap-2">
        <h2 id="rf-h" className="font-display text-xl font-medium">Refresh the tests for the current skill</h2>
        <button type="button" onClick={() => setInfo((v) => !v)} aria-expanded={info} aria-controls="rf-explain" aria-label="What this panel does and why tests go out of date" title="What this panel does and why tests go out of date" data-testid="refresh-info"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-line text-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-lit">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><line x1="12" y1="11" x2="12" y2="17" /><circle cx="12" cy="7.5" r="0.6" fill="currentColor" /></svg>
        </button>
      </div>
      {info && <div id="rf-explain" className="mt-3 max-w-[80ch] rounded-lg border border-line px-4 py-3 text-sm" data-testid="refresh-explain">
        <p className="font-medium">Why a test goes out of date</p>
        <p className="mt-1">Every test is tied to the exact skill it was written against: the SOP version, the output format and the tool list. When any of them changes (a tool list is approved, an output format is corrected, the skill is re-extracted) the skill gets a new version, and every test written before it no longer matches. The pilot will not run until those tests are retired and the set is approved again. Most of them are still right: they only need writing against the new skill.</p>
        <p className="mt-3 font-medium">What the button does, step by step</p>
        <p className="mt-1">The button <span className="font-medium">Refresh all</span> does the three steps below one after another and asks you to confirm once. The steps are also available one at a time, if you want to read the proposals before accepting them.</p>
        <ol className="mt-1 list-decimal space-y-1 ps-5">
          <li><span className="font-medium">Carry the tests over</span> makes a new proposal from each out-of-date test, with the same request, title and reason. It applies the corrections that are always safe and checks each one with the same rules a test you type yourself goes through. A test whose checks the new skill refuses, for example a decision value that no longer exists, goes to the model once to repair the checks only; it never changes the request. Near-copies are not carried. Nothing enters the test set yet.</li>
          <li><span className="font-medium">Accept the new proposals</span> puts the proposals written against the current skill into the test set. Read them first.</li>
          <li><span className="font-medium">Retire the old tests</span> retires every approved test written against an older skill (and any test an uploaded file replaced). Governance then approves the set again; nothing here approves it or runs the pilot.</li>
        </ol>
        <p className="mt-3"><span className="font-medium">Or upload a file of tests:</span> each test in it is matched to the one the profile already has and updates it; a test the profile did not have is entered as new.</p>
      </div>}
      {error && <p role="alert" className="mt-2 text-sm text-ember">✕ {error}</p>}
      {!plan && !error && <p className="mt-2 text-sm text-ink-soft">Reading the tests…</p>}

      {plan && (
        <>
          {plan.skill && <p className="mt-3 text-sm" data-testid="refresh-skill">The current skill is <span className="font-medium">version {plan.skill.version}</span>: {REASON[plan.skill.reason] ?? plan.skill.reason}, on {new Date(plan.skill.at).toLocaleString("en-GB", { timeZone: "Asia/Dubai" })} by {plan.skill.by}.</p>}
          <p className="mt-3 text-sm font-medium" role="status" data-testid="refresh-summary">
            {outOfDate === 0
              ? "✓ Every test was written against the current skill."
              : `${plan.staleApproved} approved tests${outOfDate - plan.staleApproved > 0 ? ` and ${outOfDate - plan.staleApproved} waiting proposals` : ""} were written against an older skill: ${plan.counts.carry} can be carried over as they are, ${plan.counts.repair} need the model's help, ${plan.counts.drop} are copies of another test.`}
          </p>
          {plan.rows.some((r) => r.verdict !== "current") && (
            <details className="mt-2">
              <summary className="cursor-pointer text-sm underline underline-offset-4">What each test would become ({plan.rows.filter((r) => r.verdict !== "current").length})</summary>
              <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[40rem] text-sm">
                <thead><tr className="text-xs text-ink-soft"><th className="text-start font-normal">Test</th><th className="text-start font-normal">What happens</th><th className="text-start font-normal">What changes</th></tr></thead>
                <tbody>{plan.rows.filter((r) => r.verdict !== "current").map((r) => (
                  <tr key={`${r.where}:${r.id}`} className="border-t border-line align-top">
                    <td className="py-1 pe-3"><span className="font-mono text-xs">{r.task}</span> {r.title}{r.where === "waiting" ? " (waiting proposal)" : ""}</td>
                    <td className="py-1 pe-3">{VERDICT[r.verdict]}</td>
                    <td className="py-1 text-xs text-ink-soft">{[...r.changes, ...(r.problem ? [r.problem] : [])].join("; ") || "nothing"}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </details>
          )}

          <p className="mt-4">
            <button type="button" className={btnPrimary} disabled={!mayPropose || !mayEdit || !!busy || stale === 0} onClick={() => void refreshAll()} data-testid="refresh-all">
              {busy === "all" ? "Refreshing: carrying over, accepting, retiring…" : `Refresh all: carry over, accept and retire (${stale})`}
            </button>
            <span className="ms-2 text-xs text-ink-soft">Does steps 1, 2 and 3 below in one go, for the tests carried over only. You are asked to confirm once. The test set then needs governance approval.</span>
          </p>
          <details className="mt-3">
            <summary className="cursor-pointer text-sm underline underline-offset-4">Or step by step, to read the proposals before accepting them</summary>
          <ol className="mt-3 space-y-3 text-sm">
            <li>
              <button type="button" className={btnPrimary} disabled={!mayPropose || !!busy || stale === 0} onClick={() => void carryOver()} data-testid="refresh-carry">
                {busy === "carry" ? "Carrying the tests over (the model repairs what it must)…" : `1. Carry the tests over (${stale})`}
              </button>
              <span className="ms-2 text-xs text-ink-soft">Makes a proposal for the current skill from each out-of-date test, with the corrections that are always safe. The few the skill refuses are repaired by the model, checks only.</span>
            </li>
            <li>
              <button type="button" className={btnGhost} disabled={!mayEdit || !!busy || plan.waitingCurrent === 0} onClick={() => void acceptAll()} data-testid="refresh-accept">
                {busy === "accept" ? "Accepting…" : `2. Accept the new proposals (${plan.waitingCurrent})`}
              </button>
              <span className="ms-2 text-xs text-ink-soft">Adds every proposal written against the current skill to the test set. Read them first on the list below.</span>
            </li>
            <li>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={btnGhost} disabled={!mayEdit || !!busy || reason.trim().length < 3 || (plan.staleApproved === 0 && replaced.length === 0)} onClick={() => void retire()} data-testid="refresh-retire">
                  {busy === "retire" ? "Retiring…" : `3. Retire the old tests (${plan.staleApproved + replaced.length})`}
                </button>
                <label className="text-xs text-ink-soft" htmlFor="rf-reason">Reason (logged)</label>
                <input id="rf-reason" className={`${field} max-w-[28rem]`} value={reason} maxLength={400} onChange={(e) => setReason(e.target.value)} />
              </div>
              <span className="text-xs text-ink-soft">Retires every approved test written against an older skill and any test an uploaded file replaced. A test that is the only cover of a required slot stays until its replacement is accepted.</span>
            </li>
          </ol>
          </details>
        </>
      )}

      <div className="mt-5 border-t border-line pt-4" data-testid="review-section">
        <h3 className="text-base font-medium">Review the tests against the SOP</h3>
        <p className="mt-1 max-w-[74ch] text-xs text-ink-soft">A review agent reads each test against the SOP, the skill and the approved output format. It finds a request whose figures the SOP contradicts, an expected outcome the SOP does not give, and wording checks that are too literal, and rewrites the test. Where two SOP passages disagree it does not choose: the test is held and the question is put to a person. Every new test is reviewed the same way when it is generated, carried over or uploaded. A test that expects a refusal or an escalation is never reviewed or changed: which of those the SOP calls for is a person&apos;s decision. The review also never changes what a test expects.</p>
        <p className="mt-2">
          <button type="button" className={btnPrimary} disabled={!mayPropose || !mayEdit || !!busy} onClick={() => void reviewAll(false)} data-testid="review-all">{busy === "review" ? "Reviewing the tests…" : "Review all tests"}</button>
          <span className="ms-2 text-xs text-ink-soft">Tests already reviewed are skipped.</span>
        </p>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <h3 className="text-base font-medium">Upload a file of tests</h3>
        <p className="mt-1 max-w-[74ch] text-xs text-ink-soft">A markdown file in the layout of the test docs: for each test a Task, Kind, Title, Request, Expected outcome, Checks and Reason. Each test is matched to the test the profile already has (the same task and nearly the same request or title) and replaces it where it differs; a test the profile did not have is entered as new; a test that is the same is left alone.</p>
        <p className="mt-2 flex flex-wrap items-center gap-3">
          {/* the browser's own file control cannot be styled reliably: the input is hidden and a real button label opens it */}
          <input id="rf-file" type="file" accept=".md,text/markdown,text/plain" disabled={!mayPropose || !!busy} onChange={(e) => { setFileName(e.target.files?.[0]?.name ?? ""); void pick(e.target.files?.[0]); e.target.value = ""; }} data-testid="refresh-file" className="peer sr-only" />
          <label htmlFor="rf-file" data-testid="refresh-file-button" className={`${btnPrimary} cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-lit peer-disabled:cursor-not-allowed peer-disabled:opacity-50`}>Choose a file (.md)</label>
          <span className="text-sm text-ink-soft" data-testid="refresh-file-name">{fileName || "No file chosen"}</span>
        </p>
        <p className="mt-1 text-xs text-ink-soft">Choosing a file only shows what it would do. Nothing is entered until you press <span className="font-medium">Apply the file</span> under the table.</p>
        {busy === "preview" && <p className="mt-2 text-sm text-ink-soft">Reading the file…</p>}
        {imp && (
          <div className="mt-3" data-testid="refresh-import">
            <p className="text-sm font-medium" role="status">
              {imp.applied ? `✓ Applied: ${imp.created} proposals created. ` : "Nothing is entered yet. "}
              {imp.counts.new} new, {imp.counts.update} update a test, {imp.counts.unchanged} unchanged, {imp.counts.invalid} cannot be entered.
              {imp.notInFile.length ? ` ${imp.notInFile.length} tests of the profile are not in the file and stay as they are.` : ""}
            </p>
            {imp.problems.length > 0 && <ul className="mt-1 list-disc ps-5 text-xs">{imp.problems.slice(0, 8).map((p, i) => <li key={i}>✕ {p}</li>)}</ul>}
            <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[40rem] text-sm">
              <thead><tr className="text-xs text-ink-soft"><th className="text-start font-normal">Test in the file</th><th className="text-start font-normal">What happens</th><th className="text-start font-normal">Detail</th></tr></thead>
              <tbody>{imp.rows.map((r) => (
                <tr key={r.index} className="border-t border-line align-top">
                  <td className="py-1 pe-3"><span className="font-mono text-xs">{r.task}</span> {r.title}</td>
                  <td className="py-1 pe-3">{IMPORT_VERDICT[r.verdict]}</td>
                  <td className="py-1 text-xs text-ink-soft">{r.verdict === "invalid" ? `✕ ${r.problem ?? ""}` : [...(r.matched ? [`matches "${r.matched.title.slice(0, 60)}"`] : []), ...r.changes].join("; ")}</td>
                </tr>
              ))}</tbody>
            </table></div>
            {!imp.applied && (
              <p className="mt-3"><button type="button" className={btnPrimary} disabled={!mayPropose || !!busy || imp.counts.new + imp.counts.update === 0} onClick={() => void applyFile()} data-testid="refresh-apply-file">
                {busy === "import" ? "Entering the tests…" : `Apply the file (${imp.counts.new + imp.counts.update})`}
              </button><span className="ms-2 text-xs text-ink-soft">Enters the tests, accepts them into the test set and retires the approved tests they replace, in one go.</span></p>
            )}
          </div>
        )}
      </div>
      {notes.length > 0 && <div className="mt-4 rounded-lg border border-line px-3 py-2 text-sm" role="status" data-testid="refresh-notes">{notes.map((n, i) => <p key={i} className="whitespace-pre-wrap">{n}</p>)}</div>}
    </section>
  );
}
