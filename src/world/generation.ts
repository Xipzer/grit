/** One active playable world per browser page / dedicated server process. */
export type GenerationVersion = 1 | 2;
export const CURRENT_GENERATION: GenerationVersion = 2;
export let generationVersion: GenerationVersion = CURRENT_GENERATION;

export function selectGeneration(version: GenerationVersion): void {
  if (version !== 1 && version !== 2) throw new Error(`Unsupported world generation: ${version}`);
  generationVersion = version;
}

// All signed 32-bit seeds in each generation have a distinct, exact integer key.
export function generationKey(seed: number): number {
  return generationVersion * 0x100000000 + (seed >>> 0);
}

export function generationForSave(raw: string | null, seed: number): GenerationVersion {
  if (!raw) return CURRENT_GENERATION;
  let data;
  try { data = JSON.parse(raw); } catch { return CURRENT_GENERATION; }
  if (data?.seed !== seed) return CURRENT_GENERATION;
  if (data.generationVersion === undefined) return 1;
  if (data.generationVersion === 1 || data.generationVersion === 2) return data.generationVersion;
  throw new Error(`Unsupported saved world generation: ${data.generationVersion}`);
}
