/** Static map from ITU-T Y.3172 logical-architecture nodes and AI Readiness Report 2.0 dimensions to Prism's code and screens. */

export const REPO_BLOB = "https://github.com/devinwarp/prismai_UN_A4G/blob/main/";

export type NodeId = "SRC" | "C" | "PP" | "M" | "P" | "D" | "SINK" | "MLFO" | "SANDBOX" | "INTENT";

export interface Y3172Node {
  id: NodeId;
  /** short label drawn in the diagram */
  label: string;
  name: string;
  /** what it is in Prism, one sentence */
  what: string;
  files: string[];
  /** a real route under /admin/federal */
  screen: string;
  screenLabel: string;
  /** AI Readiness Report 2.0 dimension numbers */
  readiness: number[];
  /** the evidence on this node is simulated or sandbox data */
  simulated?: boolean;
}

const F = "/admin/federal";

export const Y3172_NODES: Y3172Node[] = [
  { id: "SRC", label: "SRC", name: "Source", what: "Use cases from a CSV, scenario events and Sijil records are where data enters.", files: ["data/un-use-cases.csv", "src/lib/un/scenarios.ts"], screen: `${F}/scenarios`, screenLabel: "Scenarios", readiness: [1, 4] },
  { id: "C", label: "C", name: "Collector", what: "CSV import and a pull from a Sijil node bring records into the app.", files: ["src/app/api/admin/un/import/", "src/lib/un/sijil-live.ts", "kb/build.py"], screen: `${F}/setup`, screenLabel: "Setup", readiness: [13] },
  { id: "PP", label: "PP", name: "Pre-processor", what: "CSV parsing and validation, grouping Sijil records into runs, and cleaning and chunking the knowledge base.", files: ["src/lib/un/model.ts", "kb/build.py"], screen: `${F}/kb`, screenLabel: "Policy sources", readiness: [3] },
  { id: "M", label: "M", name: "Model", what: "Role agents propose a recommendation: deterministic rules, or a language model that may only add to them.", files: ["src/lib/un/agents.ts", "src/lib/un/roles.ts"], screen: `${F}/evals`, screenLabel: "Agents", readiness: [2, 5, 6, 8] },
  { id: "P", label: "P", name: "Policy", what: "The deterministic policy engine applies hard gates, the client-facing cap and human-in-the-loop rules. It decides.", files: ["src/lib/un/policy.ts", "src/lib/un/hitl.ts", "src/lib/un/guard.ts"], screen: `${F}/gates`, screenLabel: "Rules", readiness: [7, 10] },
  { id: "D", label: "D", name: "Distributor", what: "The coordinator applies messages, asks the policy engine and records the verdict message; the federal dashboard, trace viewer and gap register show the result.", files: ["src/lib/un/protocol.ts", "src/lib/un/round.ts"], screen: F, screenLabel: "Dashboard", readiness: [7, 12] },
  { id: "SINK", label: "SINK", name: "Sink", what: "The dashboard shows a verdict that is written only from a signed run, with a hash-chained trace.", files: ["src/lib/un/trace.ts", "src/lib/un/signature.ts"], screen: `${F}/scenarios`, screenLabel: "Scenarios (signed runs)", readiness: [9, 10] },
  { id: "MLFO", label: "MLFO", name: "ML function orchestrator", what: "Releases a scenario step by step and saves state between steps.", files: ["src/lib/un/scenario.ts"], screen: `${F}/scenarios`, screenLabel: "Scenarios", readiness: [7], simulated: true },
  { id: "SANDBOX", label: "ML sandbox", name: "ML sandbox", what: "Staged scenarios S1 to S4 on synthetic data; S3 runs on a sandbox copy of the use cases.", files: ["src/lib/un/scenarios.ts"], screen: `${F}/scenarios`, screenLabel: "Scenarios", readiness: [9, 10, 11], simulated: true },
  { id: "INTENT", label: "ML intent", name: "ML intent", what: "The policy target, the counting rule and each use case's requested autonomy.", files: ["src/lib/un/model.ts"], screen: `${F}/setup`, screenLabel: "Setup", readiness: [7] },
];

export type Coverage = "covered" | "partial";

export interface ReadinessDim {
  n: number;
  name: string;
  status: Coverage;
  /** node ids that evidence it */
  nodes: NodeId[];
  evidence: string;
  /** a repo file or an app screen */
  where: string;
  simulated?: boolean;
}

export const READINESS_DIMS: ReadinessDim[] = [
  { n: 1, name: "Data/Model Marketplace", status: "covered", nodes: ["SRC"], evidence: "Use cases enter from a CSV and Sijil records; the models that act on them are the role agents.", where: "data/un-use-cases.csv" },
  { n: 2, name: "Generated Content Marketplace", status: "covered", nodes: ["M"], evidence: "Agents draft customer messages and answer citizens, so the hallucination-rate and fee-accuracy gates act as the generated-content control.", where: "src/lib/un/agents.ts" },
  { n: 3, name: "Cross-Domain Correlation Analysis", status: "covered", nodes: ["PP"], evidence: "Chunks are tagged with jurisdiction, instrument type, binding flag, date and Matrix quadrant, so sources can be correlated across domains.", where: `${F}/kb` },
  { n: 4, name: "Contextualization and Regional Impact", status: "covered", nodes: ["SRC"], evidence: "Sources are pinned to the UAE Cabinet decisions and the Dubai AI texts; each use case is judged under its own country's rule set. The three rule sets (UAE, EU AI Act, Singapore IMDA) are simplified demo encodings, not legal advice.", where: `${F}/country`, simulated: true },
  { n: 5, name: "Level of Integration of AI in Workflows", status: "covered", nodes: ["M"], evidence: "Eight role agents work inside a defined workflow, each use case with a requested autonomy level.", where: "src/lib/un/roles.ts" },
  { n: 6, name: "Human Interface", status: "covered", nodes: ["M"], evidence: "A bilingual dashboard in Arabic and English, an inbox for people who must decide, and a read-only view.", where: `${F}/inbox` },
  { n: 7, name: "Strategy Alignment", status: "covered", nodes: ["P", "D", "MLFO", "INTENT"], evidence: "The policy target, the counting rule and each use case's requested autonomy are the intent; the coordinator and dashboard measure against them.", where: `${F}/setup` },
  { n: 8, name: "Collaboration with AI", status: "covered", nodes: ["M"], evidence: "Agents propose and a person approves client-facing output; who is responsible for what is written down.", where: `${F}/raci` },
  { n: 9, name: "Impacts of Humans in AI Integration", status: "covered", nodes: ["SINK", "SANDBOX"], evidence: "A human signature on the verdict is recorded in the hash-chained trace; the sandbox is the simulated part.", where: "src/lib/un/signature.ts", simulated: true },
  { n: 10, name: "AI & Policies", status: "covered", nodes: ["P", "SINK", "SANDBOX"], evidence: "Five hard gates, per-entity human-in-the-loop rules, a client-facing cap and a signed verdict. Nothing downstream of the P node can change a verdict.", where: `${F}/gates` },
  { n: 11, name: "AI for Inclusion", status: "partial", nodes: ["SANDBOX"], evidence: "Arabic and English with right-to-left layout, a disclosure gate and a static accessibility lint. There has been no user testing with real people and no digital-divide testing.", where: "docs/accessibility-check.md" },
  { n: 12, name: "Granular Priorities", status: "covered", nodes: ["D"], evidence: "The dashboard reports per use case and per entity against the Cabinet target, rather than one global score.", where: F },
  { n: 13, name: "Digital Infrastructure", status: "covered", nodes: ["C"], evidence: "CSV import with line-level errors, ITU reference ingestion code and an optional live Sijil adapter. Sijil attestation figures here are simulated.", where: "src/lib/un/sijil-live.ts", simulated: true },
];

export const GAP_REGISTER = { href: `${F}/gaps`, count: 10, first: "G1", last: "G10", kbHref: `${F}/kb` };

export const STANDARDS_DOCS = [
  { id: "itu", title: "Candidate ITU-T input (draft)", note: "A five-step verdict scale, a trace record and a human signature record, proposed to the Study Group. A draft, not adopted.", path: "docs/standards-note.md" },
  { id: "ietf", title: "IETF Internet-Draft: draft-thaha-scitt-agent-execution-evidence-02", note: "An individual submission. It is not a standard and has not been adopted by the working group.", href: "https://datatracker.ietf.org/doc/draft-thaha-scitt-agent-execution-evidence/" },
] as const;
