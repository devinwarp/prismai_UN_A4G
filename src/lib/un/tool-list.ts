// THE TOOL ALLOW-LIST OF A JOB PROFILE, as something a person approves with the profile's output format. Pure, and free of Node imports so the SOP page (a client component) can use it too.
//
// A tool is something the agent may ASK for. Nothing is executed by the platform today: a request is checked against the list and a request for a tool that is not on it fails the test. Two tools
// are the base of every list: looking up the SOP (read) and asking a person about what the SOP does not cover (released by a person). A tool a person adds is a tool the SOP's tasks
// call for; one that writes or sends outside must be released by a person, and one whose system the entity has not registered stays "not yet available": it is listed, and a request for it is denied.

export interface ToolSpec {
  name: string; purpose: string; input: string; output: string;
  /** read: looks something up. write: records something. send: sends something outside. */
  permission: "read" | "write" | "send";
  /** person: a person must release what the tool produces before it takes effect. */
  release: "none" | "person";
  /** The SOP line that justifies the tool, or why the platform provides it. */
  justified_by: string;
  /** false: the tool is needed but the entity has not registered an integration, so the agent cannot call it yet. Absent means callable. */
  callable?: boolean;
  /** The system a needs-integration tool stands for. */
  system?: string;
}
export interface ToolManifest { version: 1; tools: ToolSpec[] }

/** The tools every agent has. The reply step ("finish") is not one of them: the agent returns its answer in the reply itself. */
export const BASE_TOOLS: ToolSpec[] = [
  { name: "search_sop", purpose: "Look up passages of this SOP's knowledge base", input: "a search query in the SOP's own words", output: "passages with their ids", permission: "read", release: "none", justified_by: "Platform: every agent retrieves and cites before it acts" },
  { name: "request_outside_information", purpose: "Ask a person about something the SOP does not cover", input: "the question and what was tried", output: "a request in the people queue", permission: "write", release: "person", justified_by: "Platform: the agent never answers outside the SOP from memory" },
];
export const BASE_TOOL_NAMES: readonly string[] = BASE_TOOLS.map((t) => t.name);

export const TOOL_LIMITS = { tools: 12, name: 40, text: 200 } as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * The tools a person ADDS to the two base tools. Each needs a plain lower-case name that is not a base tool (or the reply step), a purpose, what it takes and gives, a permission, and the reason the SOP's work needs it.
 * A tool that writes or sends outside is always released by a person (the rule of the allow-list), so that is set here, not asked. A tool marked "needs an integration" names its system and is not callable.
 */
export function validateTools(raw: unknown): { ok: true; tools: ToolSpec[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "tools must be a list" };
  if (raw.length > TOOL_LIMITS.tools) return { ok: false, error: `at most ${TOOL_LIMITS.tools} tools can be added` };
  const out: ToolSpec[] = [];
  const seen = new Set<string>(BASE_TOOL_NAMES);
  for (const item of raw) {
    if (!isObj(item)) return { ok: false, error: "each tool must be an object" };
    const name = str(item.name);
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(name)) return { ok: false, error: `The tool name "${name}" must be plain lower-case words joined by underscores, 2 to ${TOOL_LIMITS.name} characters` };
    if (name === "finish") return { ok: false, error: `"finish" is the end of the reply, not a tool: it is not listed` };
    if (seen.has(name)) return { ok: false, error: BASE_TOOL_NAMES.includes(name) ? `"${name}" is already on every list` : `The tool "${name}" is listed twice` };
    seen.add(name);
    const purpose = str(item.purpose), input = str(item.input), output = str(item.output), why = str(item.justified_by);
    for (const [label, v] of [["purpose", purpose], ["what it takes", input], ["what it gives", output], ["why it is allowed", why]] as const) {
      if (!v) return { ok: false, error: `The tool "${name}" needs ${label}` };
      if (v.length > TOOL_LIMITS.text) return { ok: false, error: `The tool "${name}": ${label} is at most ${TOOL_LIMITS.text} characters` };
    }
    const permission = item.permission;
    if (permission !== "read" && permission !== "write" && permission !== "send") return { ok: false, error: `The tool "${name}" needs a permission: read, write or send` };
    const needsIntegration = item.callable === false;
    const system = str(item.system);
    if (needsIntegration && !system) return { ok: false, error: `The tool "${name}" is marked as needing an integration: name the system` };
    out.push({
      name, purpose, input, output, permission, release: permission === "read" ? "none" : "person", justified_by: why,
      ...(needsIntegration ? { callable: false as const, system } : {}),
    });
  }
  return { ok: true, tools: out };
}

/**
 * A tool with its fields in ONE fixed order. The skill carries the list as JSON text and its fingerprint is a hash of that text, so the order of the fields is part of what the hash sees.
 * The contract log is stored in the database as jsonb, which hands the fields back in a different order than they were saved in: the same list then built a different skill, and a profile
 * whose list was just approved read as "stored skill is out of date". Every list is written in this order, wherever it came from.
 */
export const canonicalTool = (t: ToolSpec): ToolSpec => ({
  name: t.name, purpose: t.purpose, input: t.input, output: t.output, permission: t.permission, release: t.release, justified_by: t.justified_by,
  ...(t.callable === false ? { callable: false as const } : {}),
  ...(t.system !== undefined ? { system: t.system } : {}),
});

/** The full allow-list: the two base tools and the ones a person added. */
export const manifestWith = (extra: ToolSpec[]): ToolManifest => ({ version: 1, tools: [...BASE_TOOLS.map(canonicalTool), ...extra.map(canonicalTool)] });

/** The tools of a list that cannot be called yet because no integration is registered. */
export const notYetAvailable = (m: ToolManifest): ToolSpec[] => m.tools.filter((t) => t.callable === false);

/** What the SOP page tells a person about the list: which tools can actually run, and what a tool on the list does and does not mean. */
export const TOOL_LIST_NOTE =
  "A tool on this list is something the agent may ASK for. The platform checks every request against the list and fails the test when the agent asks for a tool that is not on it. " +
  "In the pilot nothing is executed: no tool sends an email, places a call or writes to a system. " +
  "A tool marked \"needs an integration\" is listed but cannot be called until the entity registers the system, and a tool that writes or sends outside is always released by a person.";
