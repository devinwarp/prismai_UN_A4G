import { randomUUID } from "node:crypto";
import { recordChange } from "./country-actions";
import { appCountryDeps } from "./country-app";
import type { Timing } from "./country";
import { attachSop, loadAttachedSop } from "./profiles-store";
import { assessSop } from "./sop-assess";
import { buildSopKb } from "./sop-kb-app";
import { saveVersion } from "./sop-version-store";
import { customSopFromText } from "./sop/custom";
import { loadBaseline } from "./sop/data";
import { loadUnUseCases } from "./store";
import { embedDocuments } from "./vector";

/** Attaches the onboarded company's SOP to its use case and builds its knowledge base, the same steps as "Use your own SOP" on the use case's SOP page.
 * It never replaces an SOP already attached, and an SOP that needs structuring is left for a person to do on that page. A failure here does not undo
 * the onboarding: the stage line says what is left to do. */
export async function attachOnboardedSop(i: { orgId: string; userId: string; actor: string; extId: string; title: string; text: string; cachedVectors?: Map<string, number[]> | null }): Promise<Timing> {
  const t0 = performance.now();
  const stage = (detail: string): Timing => ({ stage: "attach the SOP to the use case", ms: Math.round(performance.now() - t0), detail });
  const later = "Attach it on the use case's SOP page.";
  try {
    const uc = (await loadUnUseCases(i.orgId)).find((u) => u.ext_id === i.extId);
    if (!uc) return stage(`not attached: the use case was not found. ${later}`);
    if (await loadAttachedSop(i.orgId, uc.id)) return stage("kept the SOP already attached");
    if (assessSop({ title: i.title, text: i.text, entity: uc.entity, baseline: loadBaseline() }).needsStructuring) return stage(`not attached: this SOP needs structuring first. ${later}`);
    const made = customSopFromText({ title: i.title, text: i.text, entity: uc.entity, baseline: loadBaseline(), takenIds: [], idBase: randomUUID() });
    if (!made.ok) return stage(`not attached: ${made.error} ${later}`);
    const err = (await saveVersion(i.orgId, { sop_id: made.sop_id, version: 1, title: made.title, body: made.body, profiles: made.profiles, changes: null }, i.userId))
      ?? (await attachSop(i.orgId, uc.id, made.sop_id, i.userId, 1, true));
    if (err) return stage(`not attached: ${err} ${later}`);
    await recordChange(appCountryDeps(i.orgId), i.actor, "sop_changed", { use_case: uc.ext_id, from: null, to: made.sop_id, version: 1, custom: true, profiles: made.profiles.map((p) => p.name) });
    const embed = process.env.COUNTRY_VECTORS === "off"
      ? () => Promise.resolve(null)
      : i.cachedVectors?.size
        ? async (texts: string[]) => {
            const missingIdx: number[] = [];
            const missingTexts: string[] = [];
            const out: (number[] | null)[] = texts.map((t, idx) => {
              const hit = i.cachedVectors!.get(t);
              if (hit) return hit;
              missingIdx.push(idx);
              missingTexts.push(t);
              return null;
            });
            if (missingTexts.length) {
              const fresh = await embedDocuments(missingTexts, 120_000);
              if (!fresh || fresh.length !== missingTexts.length) return null;
              missingIdx.forEach((idx, k) => { out[idx] = fresh[k]; });
            }
            return out as number[][];
          }
        : undefined;
    const kb = await buildSopKb(i.orgId, { sopId: made.sop_id, title: made.title, version: 1, body: made.body, useCaseExt: uc.ext_id, entity: uc.entity }, embed);
    return stage(`${made.profiles.length} job profiles; knowledge base: ${kb.reason}`);
  } catch (e) {
    return stage(`not attached: ${(e as Error).message} ${later}`);
  }
}
