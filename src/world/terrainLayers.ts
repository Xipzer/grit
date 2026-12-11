/** Terrain splat layer order: shared by the pure mesh builder (worker-safe)
 *  and the texture loader in assets.ts. */
export const TERRAIN_LAYERS = ['grass', 'forest', 'dirt', 'rock', 'gravel', 'sand', 'snow', 'dry'] as const;
export type TerrainLayer = (typeof TERRAIN_LAYERS)[number];
