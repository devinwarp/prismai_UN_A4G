import type { Journey } from "./journey.ts";

// The use case on screen, for the command palette. The use-case layout already loads its journey, so the
// palette reads it from here instead of fetching it again. Held in memory only; nothing is stored.
export interface PaletteJourney { base: string; journey: Journey }

let current: PaletteJourney | null = null;
const subs = new Set<() => void>();

export function setPaletteJourney(v: PaletteJourney | null): void {
  current = v;
  subs.forEach((f) => f());
}
export const getPaletteJourney = (): PaletteJourney | null => current;
export function subscribePalette(f: () => void): () => void {
  subs.add(f);
  return () => { subs.delete(f); };
}
