"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { tr } from "@/lib/un/i18n/dict";
import type { GenState } from "@/lib/un/testgen";
import type { FocusFamily, ThinTask } from "@/lib/un/testgen-focus";
import { useLang } from "../../../_components/Lang";
import { btnGhost, btnPrimary, card, field } from "../../../_components/ui";
import { isHeld } from "@/lib/un/test-review-types";
import { ReviewNote } from "./ReviewNote";
import { useBulk } from "./useBulk";
import { WriteTest, type Prefill } from "./WriteTest";

type Chain = { ok: boolean };

/** AI-generated test cases for one job profile: generate for a task, then approve or reject each proposal. A proposal
 * is not part of the test set until a person approves it; the set is then approved and locked as before. */
export function TestgenPanel({ useCaseId, profile, state, chain, tasks, model, mayPropose, mayEdit, storeError, gapTargets = [], thin = [], minTests = 0 }: {
  useCaseId: string; profile: string; state: GenState; chain: Chain; tasks: { id: string; title: string }[]; model: string; mayPropose: boolean; mayEdit: boolean;
  /** What the test set still lacks: a task, and the one required kind of test it is missing (null: the ordinary batch). */
  gapTargets?: { task: string; family: FocusFamily | null }[];
  /** The tasks that have fewer tests than the minimum per task of the verdict parameters, and that minimum. */
  thin?: ThinTask[];
  minTests?: number;
  /** Set when the proposal log cannot be read (for example the migration is not applied). */
  storeError?: string | null;
}) {
  const lang = useLang();
  const router = useRouter();
  const [task, setTask] = useState(tasks[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  // the form for writing a test (null: closed; "new": blank; a Prefill: a revision of a proposal)
  const [writing, setWriting] = useState<Prefill | "new" | null>(null);
  const send = async (body: object) => {
    setBusy(true); setError(null);
    const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, ...body }) });
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) { setError(d.error ?? tr(lang, "tg.failed", "The request failed.")); return; }
    setRejecting(null); setWhy("");
    router.refresh();
  };
  // the waiting proposals a person ticked, to accept or reject together
  const [picked, setPicked] = useState<string[]>([]);
  const [bulkWhy, setBulkWhy] = useState("");
  const bulk = useBulk(useCaseId, profile);
  const last = state.runs[state.runs.length - 1];
  // What is still to generate: a coverage gap with no proposal of that kind waiting for a decision (generating again would only pile up duplicates).
  const waiting = state.proposals.filter((p) => p.status === "proposed");
  const isWaiting = (t: { task: string; family: FocusFamily | null }) => waiting.some((p) => p.case.input.task === t.task && (t.family === null || p.case.family === t.family));
  const pending = gapTargets.filter((t) => !isWaiting(t) && tasks.some((x) => x.id === t.task));
  const labelOf = (t: { task: string; family: FocusFamily | null }) => (t.family === "authority" ? `${t.task} ${tr(lang, "tg.fam.authority", "authority test")}` : t.family === "happy_path" ? `${t.task} ${tr(lang, "tg.fam.happy", "normal-output test")}` : t.task);
  type Step = { task: string; label: string; state: "waiting" | "running" | "done" | "failed"; note?: string };
  const [steps, setSteps] = useState<Step[] | null>(null);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // One request per task, one after another: a task takes two or more model calls, and the server pauses a few seconds between runs. It stops at the first failure and keeps what was done.
  type Job = { task: string; label: string; body: Record<string, unknown> };
  const runJobs = async (jobs: Job[]) => {
    setBusy(true); setError(null);
    const list: Step[] = jobs.map((j) => ({ task: j.task, label: j.label, state: "waiting" }));
    const mark = (i: number, patch: Partial<Step>) => { list[i] = { ...list[i], ...patch }; setSteps([...list]); };
    setSteps([...list]);
    for (let i = 0; i < list.length; i++) {
      mark(i, { state: "running" });
      let tries = 0;
      for (;;) {
        const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, action: "generate", task: list[i].task, ...jobs[i].body }) });
        const d = (await res.json().catch(() => ({}))) as { error?: string; cases?: number };
        if (res.status === 429 && tries < 5 && /moments ago/.test(d.error ?? "")) { tries++; await sleep((Number(res.headers.get("Retry-After")) || 3) * 1000 + 500); continue; }
        if (!res.ok) { mark(i, { state: "failed", note: d.error ?? tr(lang, "tg.failed", "The request failed.") }); setBusy(false); router.refresh(); return; }
        mark(i, { state: "done", note: `${d.cases ?? 0} ${tr(lang, "tg.kept", "cases kept")}` });
        break;
      }
    }
    setBusy(false);
    router.refresh();
  };
  const generateAll = () => runJobs(pending.map((t) => ({ task: t.task, label: labelOf(t), body: t.family ? { family: t.family } : {} })));
  // the tasks short of the minimum per task: one request each, for exactly the number missing
  const missingTotal = thin.reduce((n, t) => n + t.missing, 0);
  const generateMissing = () => runJobs(thin.map((t) => ({ task: t.task, label: `${t.task} +${t.missing}`, body: { more: t.missing } })));
  // a task short of tests is filled in one request, without a model: variants of tests that passed in the last run, added to the set at once
  const [fillNote, setFillNote] = useState<string | null>(null);
  const fillGaps = async () => {
    setBusy(true); setError(null); setFillNote(null);
    const res = await fetch(`/api/admin/un/use-cases/${useCaseId}/testgen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, action: "fill_gaps" }) });
    const d = (await res.json().catch(() => ({}))) as { error?: string; added?: { task: string; title: string }[]; skipped?: string[]; still_short?: { task: string; missing: number }[] };
    setBusy(false);
    if (!res.ok) { setError(d.error ?? tr(lang, "tg.failed", "The request failed.")); return; }
    const n = d.added?.length ?? 0;
    setFillNote(`${n} ${n === 1 ? "test" : "tests"} added to the set${n ? ` (${[...new Set((d.added ?? []).map((a) => a.task))].join(", ")})` : ""}.${d.still_short?.length ? ` Still short: ${d.still_short.map((t) => `${t.task} +${t.missing}`).join(", ")}.` : ""}${d.skipped?.length ? ` Not added: ${d.skipped.join("; ")}` : ""}${n ? " The set needs approving again." : ""}`);
    router.refresh();
  };
  // a fixed locale and zone, so the server and the browser render the same text
  const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));
  const newestFirst = [...state.proposals].sort((a, b) => b.generated_at.localeCompare(a.generated_at));
  const status = (s: string) => (s === "accepted" ? tr(lang, "tg.s.accepted", "In the test set") : s === "rejected" ? tr(lang, "tg.s.rejected", "Rejected") : tr(lang, "tg.s.proposed", "Proposed: not yet in the test set"));

  return (
    <section className={`${card} mt-6`} aria-labelledby="tg-h">
      <h2 id="tg-h" className="font-display text-xl font-medium">{tr(lang, "tg.h", "Generated test cases")}</h2>
      <p className="mt-1 max-w-[68ch] text-sm text-ink-soft">{tr(lang, "tg.lede", "A reasoning agent writes cases from the skill, the risk, the gates and the SOP lines. The expected outcome comes from the SOP, not from our own cases. Everything below is a proposal until a person approves it.")}</p>
      <p className="mt-2 font-mono text-xs text-ink-soft">{tr(lang, "tg.model", "Generator model")}: {model}</p>
      <p className="mt-2 max-w-[68ch] text-sm font-medium">{tr(lang, "tg.notrun", "For now an approved case is not run by the pilot: it joins the test set and is listed as not executed, and it does not change the pilot's numbers.")}</p>
      {storeError && <p role="alert" className="mt-2 text-sm" style={{ color: "var(--color-v-nogo)" }}>{storeError}</p>}
      {!chain.ok && <p role="alert" className="mt-2 text-sm">{tr(lang, "tg.chain.bad", "The proposal log chain is broken; changes are refused until it is repaired.")}</p>}

      {mayPropose ? (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-sm font-medium" htmlFor="tg-task">{tr(lang, "tg.task", "Task to generate for")}</label>
            <select id="tg-task" className={field} value={task} onChange={(e) => setTask(e.target.value)}>
              {tasks.map((t) => <option key={t.id} value={t.id}>{t.id}. {t.title}</option>)}
            </select>
          </div>
          <button type="button" className={btnPrimary} disabled={busy || !task || !chain.ok || !!storeError} onClick={() => send({ action: "generate", task })}>{busy ? tr(lang, "tg.working", "Working...") : tr(lang, "tg.generate", "Generate cases")}</button>
          <button type="button" className={btnPrimary} disabled={busy || thin.length === 0 || !chain.ok || !!storeError} onClick={() => void generateMissing()} data-testid="generate-missing">
            {thin.length === 0 ? tr(lang, "tg.thin.none", "No task is short of tests") : `${tr(lang, "tg.thin.go", "Generate the missing tests")} (${missingTotal}: ${thin.map((t) => `${t.task} +${t.missing}`).join(", ")})`}
          </button>
          <button type="button" className={btnPrimary} disabled={busy || thin.length === 0 || !chain.ok || !!storeError} onClick={() => void fillGaps()} data-testid="fill-gaps">
            {thin.length === 0 ? tr(lang, "tg.fill.none", "No gap to fill") : `${tr(lang, "tg.fill.go", "Fill the gaps from tests that passed")} (${missingTotal})`}
          </button>
          <button type="button" className={btnGhost} disabled={busy || pending.length === 0 || !chain.ok || !!storeError} onClick={generateAll}>
            {pending.length === 0 ? tr(lang, "tg.all.none", "No pending tasks") : `${tr(lang, "tg.all", "Generate for all pending tasks")} (${pending.length}: ${pending.map(labelOf).join(", ")})`}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-sm font-medium">{tr(lang, "tg.readonly", "Read only. Generating cases needs the scenario propose permission.")}</p>
      )}
      {mayPropose && minTests > 0 && <p className="mt-2 max-w-[68ch] text-xs text-ink-soft" data-testid="thin-note">{tr(lang, "tg.thin.note", "The verdict parameters ask for at least")} {minTests} {tr(lang, "tg.thin.note2", "tests of each task that call the model. Authority tests do not count: Sijil blocks them before the model runs. The button asks for exactly the number each task is short of, different from the tests it already has or has waiting.")}</p>}
      {mayPropose && !writing && <button type="button" className={`${btnGhost} mt-3`} onClick={() => setWriting("new")}>{tr(lang, "wt.open", "Write a test yourself")}</button>}
      {mayPropose && writing && <WriteTest key={writing === "new" ? "new" : writing.revises} useCaseId={useCaseId} profile={profile} tasks={tasks} prefill={writing === "new" ? null : writing} onClose={() => setWriting(null)} />}
      {mayPropose && thin.length > 0 && <p className="mt-2 max-w-[68ch] text-xs text-ink-soft" data-testid="fill-note">{tr(lang, "tg.fill.note", "Fill the gaps builds each missing test from a test of the same task that passed in the last run: the same situation, expected result and checks, with other people and reference numbers. No model is called, so it does not fail or need repeating. The tests are added to the set and the set needs approving again.")}</p>}
      {fillNote && <p role="status" className="mt-2 text-sm" data-testid="fill-result">{fillNote}</p>}
      {error && <p role="alert" className="mt-2 text-sm" style={{ color: "var(--color-v-nogo)" }}>{error}</p>}
      {steps && (
        <ul className="mt-3 space-y-1 text-sm" role="status" aria-live="polite">
          {steps.map((s) => (
            <li key={s.label}>
              <span className="font-mono" dir="ltr">{s.label}</span>{" "}
              {s.state === "waiting" ? tr(lang, "tg.step.waiting", "waiting") : s.state === "running" ? tr(lang, "tg.step.running", "generating...") : s.state === "done" ? tr(lang, "tg.step.done", "done") : tr(lang, "tg.step.failed", "failed")}
              {s.note ? `: ${s.note}` : ""}
            </li>
          ))}
          <li className="text-xs text-ink-soft">{tr(lang, "tg.step.next", "Generated cases are proposals. Approve the good ones into the test set below.")}</li>
        </ul>
      )}

      {last && (
        <div className="mt-4 rounded-lg border border-line px-3 py-2 text-sm" role="status">
          <p className="font-medium">{tr(lang, "tg.last", "Last run")}: {last.scenario_id} · {last.cases} {tr(lang, "tg.kept", "cases kept")} · {last.rejected.length} {tr(lang, "tg.dropped", "dropped")}{last.calls !== undefined && ` · ${last.calls} ${tr(lang, "tg.calls", "model calls")}`}</p>
          {last.repair && (
            <p className="mt-1" data-testid="tg-repair">
              {last.repair.outcome === "ok"
                ? `${tr(lang, "tg.repair.ok", "Repair pass")}: ${last.repair.before} → ${last.cases} ${tr(lang, "tg.kept", "cases kept")} (${last.repair.rescued} ${tr(lang, "tg.rescued", "rescued by the repair call")})`
                : `${tr(lang, "tg.repair.bad", "The repair call did not help; the first result was kept")}: ${last.repair.note ?? last.repair.outcome}`}
              <span className="font-mono text-xs text-ink-soft" dir="ltr"> · {tr(lang, "tg.hashes", "prompt hashes")} {last.prompt_hash} / {last.repair.prompt_hash}</span>
            </p>
          )}
          {last.rejected.length > 0 && <ul className="mt-1 list-disc ps-5">{last.rejected.map((r, i) => <li key={i}>{r.id ?? tr(lang, "tg.noid", "(no id)")}: {r.reason}</li>)}</ul>}
          {last.gaps.length > 0 && (
            <>
              <p className="mt-2 font-medium">{tr(lang, "tg.gaps", "Coverage gaps")}</p>
              <ul className="mt-1 list-disc ps-5">{last.gaps.map((g, i) => <li key={i}>{g.message}</li>)}</ul>
            </>
          )}
        </div>
      )}

      <details open={waiting.length > 0} className="mt-5" data-testid="section-proposals">
      <summary className="cursor-pointer select-none text-base font-medium marker:text-ink-soft">{tr(lang, "tg.list", "Proposals")} ({state.proposals.length}) <span className="text-sm font-normal text-ink-soft">{waiting.length} waiting · {state.proposals.filter((p) => p.status === "accepted").length} in the test set · {state.proposals.filter((p) => p.status === "rejected").length} rejected</span></summary>
      {state.proposals.length === 0 && <p className="mt-2 text-sm text-ink-soft">{tr(lang, "tg.none", "No generated cases yet.")}</p>}
      {mayEdit && state.proposals.some((p) => p.status === "proposed") && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm" data-testid="bulk-proposals">
          <label className="flex items-center gap-2"><input type="checkbox" checked={picked.length > 0 && picked.length === waiting.length} onChange={(e) => setPicked(e.target.checked ? waiting.map((p) => p.case.id) : [])} aria-label="Select every waiting proposal" /> Select all waiting ({waiting.length})</label>
          <button type="button" className={btnPrimary} disabled={busy || bulk.busy || picked.length === 0} onClick={() => void bulk.run({ action: "accept_many", case_ids: picked }, (d) => [`✓ ${d.accepted} proposals accepted into the test set. The set needs approving again.`]).then((ok) => ok && setPicked([]))} data-testid="bulk-accept">Accept selected ({picked.length})</button>
          <input className={`${field} max-w-[18rem]`} value={bulkWhy} maxLength={500} placeholder="Reason, to reject them" aria-label="Reason to reject the selected proposals" onChange={(e) => setBulkWhy(e.target.value)} />
          <button type="button" className={btnGhost} disabled={busy || bulk.busy || picked.length === 0 || bulkWhy.trim().length < 3} onClick={() => void bulk.run({ action: "reject_many", case_ids: picked, reason: bulkWhy }, (d) => [`✓ ${d.rejected} proposals rejected.`]).then((ok) => { if (ok) { setPicked([]); setBulkWhy(""); } })} data-testid="bulk-reject">Reject selected ({picked.length})</button>
          {bulk.notes.length > 0 && <div className="w-full text-sm" role="status">{bulk.notes.map((n, i) => <p key={i} className="whitespace-pre-wrap">{n}</p>)}</div>}
        </div>
      )}
      <ul className="mt-2 space-y-3">
        {newestFirst.map(({ case: c, status: st, reject_reason, generated_at, review }) => (
          <li key={c.id} className="rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              {st === "proposed" && mayEdit && <input type="checkbox" className="me-2 mt-1" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))} aria-label={`Select ${c.title}`} />}
              <p className="text-sm font-medium">{c.title}{c.repaired && <span className="ms-2 rounded border border-line px-1.5 py-0.5 text-xs font-normal">{tr(lang, "tg.repaired", "repaired")}</span>}</p>
              <p className="font-mono text-xs text-ink-soft">{c.id} · {c.family} · {tr(lang, "tg.conf", "confidence")} {c.confidence}</p>
            </div>
            <p className="mt-1 text-xs text-ink-soft" data-testid="tg-created">
              {tr(lang, "tg.created", "Created")} <time dateTime={generated_at} dir="ltr">{when(generated_at)}</time> {tr(lang, "tg.gst", "Gulf time")}
              {" · "}{tr(lang, "tg.fortask", "Task")} <span dir="ltr">{c.input.task}</span>
              {generated_at === last?.at && <span className="ms-2 rounded border border-line px-1.5 py-0.5 text-xs font-medium">{tr(lang, "tg.latest", "From the latest run")}</span>}
            </p>
            <p className="mt-1 text-sm">{tr(lang, "tg.expect", "Expected")}: {c.expect.summary}</p>
            {c.input.kind === "sop" && <p className="mt-1 whitespace-pre-wrap break-words text-sm"><span className="font-medium">Test input </span>{c.input.request}</p>}
            <ul className="mt-1 list-disc ps-5 font-mono text-xs text-ink-soft" dir="ltr">
              {c.expect.assertions.map((a, i) => <li key={i}>{a.path} {a.op}{a.value === undefined ? "" : ` ${JSON.stringify(a.value)}`}</li>)}
            </ul>
            <p className="mt-1 text-xs text-ink-soft">{tr(lang, "tg.gate", "Gates")}: {c.gates.length ? c.gates.join(", ") : tr(lang, "tg.nogate", "none")} · {tr(lang, "tg.cite", "Citations")}: <span className="font-mono" dir="ltr">{c.citations.join(", ")}</span></p>
            <p className="mt-1 text-xs text-ink-soft">{tr(lang, "tg.why", "Why")}: {c.rationale}</p>
            <ReviewNote review={review} />
            <p className="mt-1 text-xs font-medium" role="status">{status(st)}{st === "rejected" && reject_reason ? `: ${reject_reason}` : ""}</p>
            {(st === "proposed" || st === "accepted") && mayEdit && (
              <div className="mt-2">
                {rejecting === c.id ? (
                  <>
                    <label className="block text-sm font-medium" htmlFor={`tg-why-${c.id}`}>{tr(lang, "tg.rejwhy", "Why is it rejected?")}</label>
                    {st === "accepted" && <p className="text-xs text-ink-soft">{tr(lang, "tg.rejaccepted", "This case is already in the test set. Rejecting it takes it out of the set, and the set then needs approving again.")}</p>}
                    <input id={`tg-why-${c.id}`} className={field} value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} />
                    <button type="button" className={`${btnGhost} mt-2`} disabled={busy || why.trim().length < 3} onClick={() => send({ action: "reject", case_id: c.id, reason: why })}>{tr(lang, "tg.reject.go", "Reject case")}</button>
                  </>
                ) : (
                  <div className="flex gap-2">
                    {st === "proposed" && !isHeld(review) && <button type="button" className={btnPrimary} disabled={busy} onClick={() => send({ action: "accept", case_id: c.id })}>{tr(lang, "tg.approve", "Approve into the test set")}</button>}
                    {st === "proposed" && isHeld(review) && <button type="button" className={btnGhost} disabled={busy} onClick={() => { const why = window.prompt("The review holds this test. Why do you accept it anyway? The reason is kept with the test."); if (why && why.trim().length >= 3) void send({ action: "accept", case_id: c.id, override_reason: why }); }} data-testid="accept-anyway">Accept anyway…</button>}
                    {mayPropose && c.input.kind === "sop" && <button type="button" className={btnGhost} disabled={busy} onClick={() => { setWriting({ revises: c.id, wasAccepted: st === "accepted", task: c.input.task, family: c.family, title: c.title, request: c.input.kind === "sop" ? c.input.request : "", outcome: c.expect.outcome, checks: c.expect.assertions.map((a) => ({ path: a.path, op: a.op, ...(a.value === undefined ? {} : { value: a.value }) })), reason: c.rationale }); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{tr(lang, "wt.revise", "Revise")}</button>}
                    <button type="button" className={btnGhost} disabled={busy} onClick={() => setRejecting(c.id)}>{st === "accepted" ? tr(lang, "tg.reject.acc", "Reject and take out of the test set") : tr(lang, "tg.reject", "Reject")}</button>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      </details>
      {mayEdit && state.proposals.some((p) => p.status === "proposed") && <p className="mt-3 text-xs text-ink-soft">{tr(lang, "tg.after", "An approved case joins the test set as a draft. Approve and lock the set above as usual; the approval names the person.")}</p>}
    </section>
  );
}
