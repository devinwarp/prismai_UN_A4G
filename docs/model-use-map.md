# Where Prism uses a model, mapped to the 8 role agents

One page. Every model call goes through `src/lib/llm.ts` (OpenAI-compatible: OpenRouter, Bedrock or a local server). The model for each job is set in the environment, so the agent, the judge and the test generator can be different model families.

**The rule behind every row: a model proposes, code checks, the rulebook decides, a person signs.** Every call has a rule-based fallback or a person after it.

The mapping is by mandate (`src/lib/un/roles.ts`): each function sits with the role whose job it does. The role agents in the approval round (`agents.ts`, `round.ts`) are one model turn per role, same model, different mandate; the functions below are the rest of the platform, placed where they belong.

| Role (gates owned) | Function (file) | What the model does | Why this role |
|---|---|---|---|
| **Innovator** (none) | Agent under test (`use/route.ts`, `pilot/sop/route.ts`) | Plans and runs the job-profile agent's task | The applicant's own AI system: it is what the innovator proposes |
| | SOP structuring (`sop-structure-agent.ts`) | Drafts the structure of a loose SOP, reviews the compiled skill | The entity brings its procedure; a person approves the draft |
| | Targets drafter (`targets-draft.ts`) | Rewords targets drafted from the entity's goals | The applicant states what it will deliver; ids, values and checks stay rule-made |
| | Failure review (`failure-review.ts`) | Says whether a failed test is the test, the agent or the SOP | First step of a fix: what the applicant must change |
| | Tuning proposer (`model-fix.ts`, `autotune-service.ts`) | Proposes small retrieval edits for misses | "Declares fixes": proposes, cannot apply a risky edit or pass a gate |
| **Policy & legal adviser** (none) | ReAct reasoner (`react-llm.ts`) | Chooses the next search over the SOP | Finds the rule in the source and cites it, or asks for outside information |
| | Query plan (`retrieval-plan.ts`) | Writes 2 to 4 focused queries per case | "Surfaces requirements others may miss": the rule passage behind a narrative request |
| | Hybrid retrieval (`vector.ts`, nomic-embed-text) | Embeds queries and passages | Reaches the obligations in the library |
| **Security** (approved infrastructure, audit log) | Sijil pre-inference screening (`agent-llm.ts`) | Not a model: a gateway every agent model call passes through | Screens and logs the exact prompt before inference: hosting and logging are its gates |
| **Privacy / legal** (data lawful, purpose limitation) | Document OCR (`doc-ocr.ts`, tesseract.js) | Not an LLM: reads uploaded documents | Personal documents; a low-confidence read goes to a person, nothing is guessed |
| | Consult drafter, input side (`consult-draft.ts`) | Is shown no names, emails or personal details | Data minimisation on what reaches a model |
| **Compliance** (human approval, AI disclosure, hallucination rate, fee accuracy, no promotion) | Reflector (`react-llm.ts`) | A second look: do the cited passages answer the question? | Grounding evidence for the hallucination gate |
| | Test generator (`testgen.ts`) | Writes tests, on a different model family from the agent | Independent attestation evidence |
| | Test review / test refresh (`test-review.ts`, `test-refresh.ts`) | Checks tests against the SOP; repairs checks after a skill change | The evidence stays correct and current |
| | Citation-support judge (`scripts/citation_support.ts`, offline) | Labels whether a citation backs the claim | Measures the hallucination gate |
| **Frontline** (none) | Fee notice drafter (`notice-draft.ts`) | Writes the applicant's message; code checks it, an officer releases it | What the officer sends; the checks are Compliance's gates |
| | Consult reply drafter (`consult-draft.ts`) | Drafts a reply the person edits and sends | Officer workload |
| | Arabic query translation (`query-translate.ts`) | Translates an Arabic question before search | Citizens ask in Arabic at the counter |
| | SOP step actor (`sop/llm.ts`) | Fills a missing actor or system on a step, from its own lines | Who does each step: workability |
| **Finance** (none) | Goal judge (`goal-judge.ts`) | Judges per goal whether an output serves the entity's measured goals; a person approves | Net value: is the output worth it |
| | Cost ledger (`cost.ts`) | Not a model: meters every call's tokens and cost | Cost to run |
| **Coordinator** (none) | Prism Guide (`guide.ts`) | Picks the next tool; a run or a hand-off needs a person's click | Routes and hands off, never decides |
| | The approval round itself (`round.ts`) | **No model**: code applies messages, the policy engine gives the verdict | The verdict must not come from a model (it scored 0% and 35% when it did) |

Not in the table: the per-role turn in the approval round covers all seven non-coordinator roles; a model message there only adds evidence and citations, and sets a gate status only where the rules already set the same one.
