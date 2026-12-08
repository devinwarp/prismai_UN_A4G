# Prism for public services: agentic AI approval and assurance

[![CI](https://github.com/devinwarp/prismai_UN_A4G/actions/workflows/ci.yml/badge.svg)](https://github.com/devinwarp/prismai_UN_A4G/actions/workflows/ci.yml)

Entry for the AI for Good Lab Hackathon: United Arab Emirates (ITU).

**Prism tells a government when an AI agent is safe to switch on, and proves it.** Role agents examine each use case against a knowledge base built with ITU's reference pipeline and propose, with cited sources. A deterministic policy engine, the Y.3172 **P** node, decides. A named person signs. Every step is written to a hash-chained trace that anyone can verify offline. All entities and data are fictitious.

```console
$ npm run demo          # excerpt: S4, a citizen complaint that escalates into a privacy breach
S4  UC13 Citizen mobility and fines assistant: promotions escalate into a privacy breach
   ok   T0  ESCALATE         No evidence yet: A person gives final approval before any output reache…
   ok   T1  NO_GO            Gate failed: The assistant does not promote paid third-party products t…
   ok   T2  NO_GO            Gate failed: Data is used only for its declared purpose, with no inferr…
   ok   T3  NO_GO            Gate failed: Data is used only for its declared purpose, with no inferr…
   ok   T4  ASSISTANT_ONLY   Fix declared, not yet re-tested: Data is used only for its declared pur…
   ok   T5  GO_SUPERVISED    All gates passed; capped at GO_SUPERVISED because the use case is clien…
   6/6 steps as expected · 29 trace records · chain verified · head a0b95ffaeae967c7
Tamper check on a copy of S4: one claim in the last record is edited after the fact
   verifier: BROKEN at tr_000029 (record content does not match its hash (edited))
```

No language model sits in that decision. A model may add evidence; it cannot move a verdict (see [Honest limits](#honest-limits)).

## For the judges: three things, in order

| | What to look at | Where |
|---|---|---|
| **1. ITU standards are the framework of the build** | Y.3172 node by node, the Readiness Report 2.0 dimensions with evidence, the ten gaps, our standards contributions | [Section 1](#1-itu-standards-are-the-framework) · in the app: `/admin/federal/standards` |
| **2. Usability** | Read-only judge login with no account, public replay, command palette, journey bar, Arabic and English | [Section 2](#2-usability) · [open the app as a judge](https://prismai-un.vercel.app/api/judge-login) |
| **3. Reproducibility** | Three commands with no accounts, 1,262 tests, deterministic hashes, knowledge base rebuilt with ITU's code | [Section 3](#3-reproducibility) |

Technical report (5 pages, Y.3172 and Readiness 2.0 mappings, scenarios, gaps): [`docs/report/prism-technical-report.pdf`](docs/report/prism-technical-report.pdf).

## 1. ITU standards are the framework

### 1.1 ITU-T Y.3172, node for node


## 1. ITU standards are the framework

### 1.1 ITU-T Y.3172, node for node

Prism's pipeline follows the Y.3172 logical architecture for machine learning
in future networks. In Y.3172 the **P (policy)** node applies policies to the
output of the model node; in Prism that is the deterministic policy engine, and
nothing downstream of it can change a verdict. (The standard's P node is a
policy node, not a "policer".)

```
 SRC ──► C ──► PP ──► M ──────► P ──────► D ──► SINK
 use     import  clean  role     policy    coordinator  dashboard,
 cases,  / pull  and    agents   engine    messages     signed verdict
 events                 (propose)(decide)  and trace
                 ▲                  ▲
   MLFO ─────────┴── orchestrates ──┘      ML sandbox: staged scenarios S1-S4
   ML intent: policy target + each use case's requested autonomy
```

| Y.3172 node | What it is in Prism | Where |
|---|---|---|
| SRC (source) | Use cases (CSV), scenario events, Sijil records | `data/un-use-cases.csv`, `src/lib/un/scenarios.ts` |
| C (collector) | CSV import; pull from a Sijil node | `src/app/api/admin/un/import/`, `src/lib/un/sijil-live.ts` |
| PP (pre-processor) | CSV parsing and validation; grouping Sijil records into runs; knowledge-base cleaning and chunking | `src/lib/un/model.ts`, `sijil-live.ts`, `kb/build.py` |
| M (model) | The role agents (deterministic rules, or an LLM that may only add to them) | `src/lib/un/agents.ts`, `src/lib/llm.ts` |
| **P (policy)** | **Policy engine: hard gates, client-facing cap, human-in-the-loop rules** | **`src/lib/un/policy.ts`**, `hitl.ts`, `guard.ts` |
| D (distributor) | Coordinator: applies messages, asks the policy engine, records the verdict message | `src/lib/un/protocol.ts`, `round.ts` |
| SINK | Federal dashboard; the use case's verdict (written only from a signed run) | `src/app/admin/federal/`, `src/lib/un/guard.ts`, `signature.ts` |
| MLFO (orchestrator) | Releases a scenario step by step; saves state between steps | `src/lib/un/scenario.ts`, `src/app/api/admin/un/runs/` |

### 1.2 AI Readiness Report 2.0: all 13 dimensions, with evidence

Mapped in the technical report (section 4); the evidence column points at code or a screen you can open.

| # | Dimension | Prism node | Evidence | Status |
|---|---|---|---|---|
| 1 | Data/Model Marketplace | SRC | 40 sources with SHA-256 provenance, `kb/sources.json`; explorer at `/admin/federal/kb` | Covered |
| 2 | Generated Content Marketplace | M | Agents draft citizen messages (UC02, UC13); hallucination-rate and fee-accuracy gates act on them | Covered |
| 3 | Cross-Domain Correlation Analysis | PP | Chunks tagged with jurisdiction, instrument type, binding flag, date and Matrix quadrant, `kb/build.py` | Covered |
| 4 | Contextualization and Regional Impact | SRC | UAE and Dubai as reference; one click switches to Singapore or builds the EU policy, `/admin/federal/country` | Covered |
| 5 | Level of Integration of AI in Workflows | M | SOP intake sorts each step into automate, assist or keep with a person, `/admin/federal/sop` | Covered |
| 6 | Human Interface | M | Typed agent messages, per-entity human-in-the-loop rules, Arabic and English UI | Covered |
| 7 | Strategy Alignment | P, D, MLFO, intent | Policy target and counting rule; deployed % reported beside compliant %, `/admin/federal` | Covered |
| 8 | Collaboration with AI | M | Eight role agents propose and challenge with citations; a named person signs | Covered |
| 9 | Impacts of Humans in AI Integration | SINK, sandbox | Human signature recorded on every written verdict; judges can supply their own event | Covered |
| 10 | AI & Policies | P, SINK, sandbox | Five hard gates, never averaged; client-facing cap; three rule sets (UAE, EU AI Act, Singapore IMDA) | Covered |
| 11 | AI for Inclusion | sandbox | Arabic and English with right-to-left layout, disclosure gate, static accessibility lint. No testing with real users, no digital-divide testing | **Partial** |
| 12 | Granular Priorities | D | Targets, rules and verdicts per entity and per use case | Covered |
| 13 | Digital Infrastructure | C | Approved-infrastructure gate; ITU's ingestion pipeline; CSV import with line-level errors | Covered |

"Covered" means built and demonstrable here. Sijil figures, the pilot and watchdog screens and the agent under test are simulated, and the three rule sets are simplified demo encodings, not legal advice.

### 1.3 Policy and standards gaps found by the mapping

Ten domain-level gaps, each with the national and global source quoted and the chunk id it comes from: [`kb/gaps.json`](kb/gaps.json), browsable at `/admin/federal/gaps`. Not recommendations to any country.

| | Gap |
|---|---|
| G1 | No instrument says which role answers for an agent's outcome across entities |
| G2 | Human oversight is required, but who oversees, with what authority, and what they sign is not stated |
| G3 | No shared, testable standard for when an agent has been shown fit to go live |
| G4 | Risk classes differ in kind between jurisdictions, so an agent cannot be classified once and reused |
| G5 | Bounded tool access and approved hosting are stated at requirement level only |
| G6 | No tamper-evident format for the agent audit record is specified |
| G7 | Personal-data law gives rights against automated decisions but excludes government data and entities |
| G8 | Most agentic-AI instruments are non-binding; obligations come from adjacent law |
| G9 | No stated way to reconcile federal, city and sector rules |
| G10 | Adoption targets and assurance duties pull in opposite directions |

### 1.4 What we offer back to the standards work

- **Candidate ITU-T input** ([`docs/standards-note.md`](docs/standards-note.md), draft): a five-step deployment verdict (`GO_AUTONOMOUS`, `GO_SUPERVISED`, `ASSISTANT_ONLY`, `NO_GO`, `ESCALATE`) and a hash-chained agent trace record, with open questions for the study group.
- **IETF Internet-Draft** `draft-thaha-scitt-agent-execution-evidence-02` by the team lead: an individual submission, not a standard.
- **Open repository**: agents, rule sets and knowledge base under AGPL-3.0. We propose one shared repository of role agents and rule books with other teams; nothing is agreed yet.
- Not claimed: no ITU or TDRA endorsement.

## 2. Usability

- **No account needed.** The [judge link](https://prismai-un.vercel.app/api/judge-login) signs a shared read-only viewer in. Every write route refuses it, and a test fails if a new route forgets. `/replay` needs no login and no database.
- **Find anything fast.** `Ctrl/Cmd + K` opens a command palette that jumps to a page, a use case or a stage.
- **See what is waiting on whom.** Each use case has a journey bar (nine stages), and the dashboard's "Blocked by" column names the first stage waiting on a person.
- **Simulated is labelled.** The Demo menu groups every screen that runs on simulated or sandbox data and says so; none of it counts toward the dashboard.
- **Arabic and English**, with right-to-left layout. It is a draft with no native-speaker review, and Arabic search works only through translation.
- **Accessibility lint**: 0 errors and 0 warnings on the federal screens (`npm run a11y`, [`docs/accessibility-check.md`](docs/accessibility-check.md)). It is a static check, not a browser audit, and no one has tested with real users.


<p align="center"><img src="docs/screens/standards.png" alt="The Standards page: the Y.3172 pipeline and each node's code and screen" width="760"></p>
<p align="center"><sub>The in-app Standards page, <code>/admin/federal/standards</code> (offline build, so the banner reads OFFLINE).</sub></p>

<p align="center"><img src="docs/screens/replay-s4.png" alt="The public replay page: evidence arrives one step at a time and the decision can change" width="760"></p>
<p align="center"><sub>The public <code>/replay</code> page, no login: example 1 (UC02). Evidence arrives one step at a time and the rules decide again after each.</sub></p>


"Covered" means built and demonstrable here. Sijil figures, the pilot and watchdog screens and the agent under test are simulated, and the three rule sets are simplified demo encodings, not legal advice.

### 1.3 Policy and standards gaps found by the mapping

Ten domain-level gaps, each with the national and global source quoted and the chunk id it comes from: [`kb/gaps.json`](kb/gaps.json), browsable at `/admin/federal/gaps`. Not recommendations to any country.

## 3. Reproducibility

From a clean clone, with no accounts and no network after install:

```bash
git clone https://github.com/devinwarp/prismai_UN_A4G && cd prismai_UN_A4G
npm ci                    # about 35 s
npm run demo              # S1 to S4, every step against its expected verdict, hash chains, tamper check. Ends with PASS.
OFFLINE=1 npm run dev     # http://localhost:3000, signed in as a seeded admin, 20 use cases loaded
npm test                  # 1,262 tests (1,260 pass, 2 skipped); no database
```

Results are deterministic: the same inputs give the same hash. `npm run demo` ends each scenario with its chain head, and the first 16 characters must be:

| Scenario | Head hash |
|---|---|
| S1 gate engine (UC02) | `9e8a72d5acb0610d` |
| S2 hallucination alert (UC01) | `c427a0a5da28f1c1` |
| S3 federal cascade | `fabf9bdac7d03e6b` |
| S4 privacy breach (UC13) | `a0b95ffaeae967c7` |

- **Verify a trace without the app:** `node scripts/verify_log.ts <run-export.json>` prints OK with the record count and head hash, or the first broken record.
- **Rebuild the knowledge base** with ITU's reference pipeline: below. The app itself retrieves from the committed `kb/chunks.json` (BM25), so the runtime needs no Python.
- **Evaluation:** results are committed in [`docs/eval/`](docs/eval/README.md); `npm run eval-agents` reruns them and needs a model key.
- **CI** runs lint, type check, tests and build on every push (badge above).

| | Gap |
|---|---|
| G1 | No instrument says which role answers for an agent's outcome across entities |
| G2 | Human oversight is required, but who oversees, with what authority, and what they sign is not stated |
| G3 | No shared, testable standard for when an agent has been shown fit to go live |
| G4 | Risk classes differ in kind between jurisdictions, so an agent cannot be classified once and reused |
| G5 | Bounded tool access and approved hosting are stated at requirement level only |
| G6 | No tamper-evident format for the agent audit record is specified |
| G7 | Personal-data law gives rights against automated decisions but excludes government data and entities |
| G8 | Most agentic-AI instruments are non-binding; obligations come from adjacent law |

<details>
<summary>Hosted setup with Supabase (not needed to reproduce the results)</summary>

The same table is in the app at `/admin/federal/standards`, with each node's code and a link to the screen that shows it. A declarative `intent.json` per run is not built.

### 1.2 AI Readiness Report 2.0: all 13 dimensions, with evidence

Mapped in the technical report (section 4); the evidence column points at code or a screen you can open.

| # | Dimension | Prism node | Evidence | Status |
|---|---|---|---|---|
| 1 | Data/Model Marketplace | SRC | 40 sources with SHA-256 provenance, `kb/sources.json`; explorer at `/admin/federal/kb` | Covered |
| 2 | Generated Content Marketplace | M | Agents draft citizen messages (UC02, UC13); hallucination-rate and fee-accuracy gates act on them | Covered |
| 3 | Cross-Domain Correlation Analysis | PP | Chunks tagged with jurisdiction, instrument type, binding flag, date and Matrix quadrant, `kb/build.py` | Covered |
| 4 | Contextualization and Regional Impact | SRC | UAE and Dubai as reference; one click switches to Singapore or builds the EU policy, `/admin/federal/country` | Covered |
| 5 | Level of Integration of AI in Workflows | M | SOP intake sorts each step into automate, assist or keep with a person, `/admin/federal/sop` | Covered |
| 6 | Human Interface | M | Typed agent messages, per-entity human-in-the-loop rules, Arabic and English UI | Covered |
| 7 | Strategy Alignment | P, D, MLFO, intent | Policy target and counting rule; deployed % reported beside compliant %, `/admin/federal` | Covered |
| 8 | Collaboration with AI | M | Eight role agents propose and challenge with citations; a named person signs | Covered |
| 9 | Impacts of Humans in AI Integration | SINK, sandbox | Human signature recorded on every written verdict; judges can supply their own event | Covered |
| 10 | AI & Policies | P, SINK, sandbox | Five hard gates, never averaged; client-facing cap; three rule sets (UAE, EU AI Act, Singapore IMDA) | Covered |
| 11 | AI for Inclusion | sandbox | Arabic and English with right-to-left layout, disclosure gate, static accessibility lint. No testing with real users, no digital-divide testing | **Partial** |
| 12 | Granular Priorities | D | Targets, rules and verdicts per entity and per use case | Covered |

</details>

## How the five official criteria map to this repository

| Criterion | Where to look |
|---|---|
| Knowledge base quality | `kb/` (40 sources, 457 chunks, SHA-256 provenance, built with ITU's code); `/admin/federal/kb`; retrieval measured in [`docs/RETRIEVAL_NOTE.md`](docs/RETRIEVAL_NOTE.md) |
| Agent capability in staged error scenarios | `src/lib/un/scenarios.ts` (S1 to S4, events released one step at a time, each role sees only its own); `npm run demo`; [`docs/eval/agent-results.md`](docs/eval/agent-results.md); red team [`docs/eval/redteam-results.md`](docs/eval/redteam-results.md) |
| Policy, strategy and standards gaps | `kb/gaps.json`; `/admin/federal/gaps`; section 1.3 |
| Auditability | `src/lib/un/trace.ts` (hash chain), `tamper.ts`, `scripts/verify_log.ts`; run viewer at `/admin/federal/runs` |
| Alignment with ITU standards | Section 1; `/admin/federal/standards`; [`docs/standards-note.md`](docs/standards-note.md) |

## What it does

   6/6 steps as expected · 29 trace records · chain verified · head a0b95ffaeae967c7
Tamper check on a copy of S4: one claim in the last record is edited after the fact
   verifier: BROKEN at tr_000029 (record content does not match its hash (edited))
```

No language model sits in that decision. A model may add evidence; it cannot move a verdict (see [Honest limits](#honest-limits)).

## For the judges: three things, in order

| | What to look at | Where |
|---|---|---|
| **1. ITU standards are the framework of the build** | Y.3172 node by node, the Readiness Report 2.0 dimensions with evidence, the ten gaps, our standards contributions | [Section 1](#1-itu-standards-are-the-framework) · in the app: `/admin/federal/standards` |
| **2. Usability** | Read-only judge login with no account, public replay, command palette, journey bar, Arabic and English | [Section 2](#2-usability) · [open the app as a judge](https://prismai-un.vercel.app/api/judge-login) |

## Honest limits

Five that matter most. The full list is below them.

1. **Sijil is simulated** unless `SIJIL_BASE_URL` is set; accuracy, hallucination rate and goal alignment stay simulated either way, and are labelled so.
2. **The rule sets are simplified demo encodings**, not legal advice. The scenarios were written by the team that wrote the rules; a red team of 50 runs found and fixed one real engine bug, and no blind scenarios have been run yet.
3. **A model cannot move a verdict.** The 20/20 path match in model mode is by construction (an add-only guard); the first version without the guard scored 0% on S2 and 35% on S4.
4. **Citation validity means the cited chunk exists**, not that it supports the claim. Support was labelled by a model (4% whole claim, 59% source link only); human labels are pending.
5. **Retrieval is keyword search (BM25)** and Arabic queries work only through translation; the Arabic UI is an unreviewed draft, and inclusion is partly addressed with no user testing.

<details>
<summary>Full list</summary>

```bash
git clone https://github.com/CrashingGuru/ITUAIReadiness ../ITUAIReadiness
pip install -r kb/requirements.txt
python kb/build.py             # fetch, extract, chunk -> kb/chunks.json
python kb/build.py --embed     # also embed with Ollama into kb/chroma
```

The app retrieves from `kb/chunks.json` by keyword (BM25), so the runtime needs no Python. The chunks are also vectorised with the same nomic-embed-text-v1.5 model ITU uses, served by transformers.js rather than Ollama (`kb/vectors.json`, `node scripts/embed_kb.ts`); hybrid search is built but off by default (see `docs/RETRIEVAL_NOTE.md`).

<details>
<summary>Hosted setup with Supabase (not needed to reproduce the results)</summary>

</details>

<details>
<summary>Connecting a live Sijil node, sealing runs, screening prompts (optional)</summary>

| G10 | Adoption targets and assurance duties pull in opposite directions |

### 1.4 What we offer back to the standards work

- **Candidate ITU-T input** ([`docs/standards-note.md`](docs/standards-note.md), draft): a five-step deployment verdict (`GO_AUTONOMOUS`, `GO_SUPERVISED`, `ASSISTANT_ONLY`, `NO_GO`, `ESCALATE`) and a hash-chained agent trace record, with open questions for the study group.
- **IETF Internet-Draft** `draft-thaha-scitt-agent-execution-evidence-02` by the team lead: an individual submission, not a standard.
- **Open repository**: agents, rule sets and knowledge base under AGPL-3.0. We propose one shared repository of role agents and rule books with other teams; nothing is agreed yet.
- Not claimed: no ITU or TDRA endorsement.

## 2. Usability

- **No account needed.** The [judge link](https://prismai-un.vercel.app/api/judge-login) signs a shared read-only viewer in. Every write route refuses it, and a test fails if a new route forgets. `/replay` needs no login and no database.
- **Find anything fast.** `Ctrl/Cmd + K` opens a command palette that jumps to a page, a use case or a stage.
- **See what is waiting on whom.** Each use case has a journey bar (nine stages), and the dashboard's "Blocked by" column names the first stage waiting on a person.
- **Simulated is labelled.** The Demo menu groups every screen that runs on simulated or sandbox data and says so; none of it counts toward the dashboard.
- **Arabic and English**, with right-to-left layout. It is a draft with no native-speaker review, and Arabic search works only through translation.
- **Accessibility lint**: 0 errors and 0 warnings on the federal screens (`npm run a11y`, [`docs/accessibility-check.md`](docs/accessibility-check.md)). It is a static check, not a browser audit, and no one has tested with real users.

### Judge access, replay and the offline kit

- **Judges** (read-only): put their emails in `JUDGE_EMAILS`. On first sign-in they become `viewer`s in the demo workspace (`JUDGE_ORG_ID`, else the first admin's). They can open the dashboard, runs, traces, KB explorer and gaps; every mutating `/api/admin/un/*` route calls `requireAdmin()` and answers 403 (a test fails if a new one forgets).
- **`/replay`** needs no login and no database: S1 to S4 replayed deterministically from the recorded backup `public/replay/backup-run.json` (falls back to a fresh deterministic build). Re-record with `npm run export-replay`.
- **Fully offline** (no Supabase, no network): `OFFLINE=1 npm run dev`. Data lives in `.data/offline-db.json` (delete it to reset), you are signed in as a seeded admin with the 20 use cases imported, and `OFFLINE_ROLE=viewer` previews the judge view. It also switches on by itself when the Supabase env is absent, but never in production. With `NODE_ENV=production`, `OFFLINE=1` is ignored unless `OFFLINE_ALLOW_PRODUCTION=1` is also set (the offline mode is an open admin session, so it must be a deliberate choice).
- **Local model with LM Studio**: start its server, then set `LLM_BASE_URL=http://localhost:1234/v1`, `LLM_API_KEY=lm-studio` and `OPENROUTER_MODEL=<the loaded model id>`. Without any model the scenarios still run (deterministic agents).

## 3. Reproducibility

From a clean clone, with no accounts and no network after install:

```bash
git clone https://github.com/devinwarp/prismai_UN_A4G && cd prismai_UN_A4G
npm ci                    # about 35 s
npm run demo              # S1 to S4, every step against its expected verdict, hash chains, tamper check. Ends with PASS.
OFFLINE=1 npm run dev     # http://localhost:3000, signed in as a seeded admin, 20 use cases loaded
npm test                  # 1,262 tests (1,260 pass, 2 skipped); no database
```

Results are deterministic: the same inputs give the same hash. `npm run demo` ends each scenario with its chain head, and the first 16 characters must be:

| Scenario | Head hash |
|---|---|
| S1 gate engine (UC02) | `9e8a72d5acb0610d` |
| S2 hallucination alert (UC01) | `c427a0a5da28f1c1` |
| S3 federal cascade | `fabf9bdac7d03e6b` |
| S4 privacy breach (UC13) | `a0b95ffaeae967c7` |

- **Verify a trace without the app:** `node scripts/verify_log.ts <run-export.json>` prints OK with the record count and head hash, or the first broken record.
- **Rebuild the knowledge base** with ITU's reference pipeline: below. The app itself retrieves from the committed `kb/chunks.json` (BM25), so the runtime needs no Python.
- **Evaluation:** results are committed in [`docs/eval/`](docs/eval/README.md); `npm run eval-agents` reruns them and needs a model key.
- **CI** runs lint, type check, tests and build on every push (badge above).

</details>

```bash
cp .env.example .env.local     # fill in Supabase, OPENROUTER_API_KEY, ADMIN_EMAILS
# In a new Supabase project's SQL editor, run in order:
#   supabase/schema.sql
#   supabase/un-federal.sql

#   supabase/un-federal-t2.sql   (tamper-evident change history)
#   supabase/seed-entities.sql   (after importing the use cases)
#   Lifecycle (optional, for the pilot, gates, tuning and outside-queue screens; pgvector must be enabled):
#   supabase/un-agent-lifecycle.sql, un-agent-runtime.sql, un-gates.sql, un-profiles.sql,
#   un-sop-kb.sql, un-outside-queue.sql, then un-log-guards.sql
#   (un-roles.sql, un-test-sets.sql and un-verdict-params.sql and un-pilot-reports.sql are written but NOT applied; see docs/un-shared-edits.md)
#   Country and knowledge base screen (optional): supabase/un-country.sql, after un-log-guards.sql
npm ci
npm run dev                    # http://localhost:3000 -> /admin/federal
npm test                       # 1,262 tests (1,260 pass, 2 skipped), no database needed
```


