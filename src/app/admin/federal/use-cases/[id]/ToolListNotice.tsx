import Link from "next/link";
import { DEFAULT_TOOLS, manifestOfSkill } from "@/lib/un/skill-compile";

// Which tools may this job profile's agent ask for? A skill built by the structuring step carries a tool allow-list; a skill copied from an SOP that was never structured does not, and the
// pilot then checks the agent against the default list only. This says which of the two a job profile has, on the pages where it matters, before a test is written or a pilot is run.
// The words carry the meaning (✓ / ✕); colour only repeats it.

export function ToolListNotice({ useCaseId, profile, markdown }: { useCaseId: string; profile: string; markdown: string | null | undefined }) {
  if (!markdown) return null;
  const manifest = manifestOfSkill(markdown);
  const structure = `/admin/federal/use-cases/${useCaseId}/sop#sop-structure`;
  if (!manifest) {
    return (
      <div className="mt-4 max-w-[78ch] rounded-lg border border-ember px-4 py-3 text-sm" role="note" data-testid="tool-list-missing">
        <p className="font-medium text-ember">✕ No tool allow-list is assigned to {profile}</p>
        <p className="mt-1">
          Its skill was copied from the SOP text, not compiled from a structured SOP, so the agent is not told which tools it may ask for and no tool is justified by the SOP.
          The pilot still rejects a tool request outside the default list ({DEFAULT_TOOLS.map((t) => t.name).join(", ")}), and no tool is actually called.
        </p>
        <p className="mt-1">
          To assign a list, structure the SOP first: <Link className="underline" href={structure}>Structure the SOP</Link>. Do it before the tests are written and approved: it changes the skill, so tests and guidance approved against the current skill have to be approved again afterwards.
        </p>
      </div>
    );
  }
  const callable = manifest.tools.filter((t) => t.callable !== false);
  const waiting = manifest.tools.filter((t) => t.callable === false);
  return (
    <div className="mt-4 max-w-[78ch] text-sm" role="note" data-testid="tool-list-assigned">
      <p><span className="font-medium">✓ Tool allow-list assigned to {profile}:</span> {callable.map((t) => t.name).join(", ") || "none"}</p>
      {waiting.length > 0 && <p className="mt-1 text-ink-soft">! Needed but not callable yet (the entity has not registered an integration): {waiting.map((t) => `${t.name}${t.system ? ` (${t.system})` : ""}`).join(", ")}. The agent drafts the entry and a person makes it.</p>}
    </div>
  );
}
