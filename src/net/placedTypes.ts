/** Placed-structure type registry, shared by the server sim and the client. */

export const PLACED_TYPE_LIST = [
  'foundation', 'wall', 'roof', 'door', 'campfire',
  'workbench1', 'workbench2', 'workbench3', 'furnace', 'sapling',
  'trade_post',
  // Appended, never inserted: snapshot aux carries the index.
  'storage_box',
];

/** Approximate render height per placed type (metres). */
export const PLACED_RENDER_HEIGHT: Record<string, number> = {
  foundation: 0.15, wall: 1.8, roof: 0.12, door: 1.8,
  campfire: 0.5, workbench1: 1, workbench2: 1, workbench3: 1,
  furnace: 1, sapling: 0.7, trade_post: 1.2, storage_box: 0.6,
};

export function placedTypeIndex(type: string): number {
  const i = PLACED_TYPE_LIST.indexOf(type);
  return i < 0 ? 0 : i;
}

export function placedTypeAt(i: number): string {
  return PLACED_TYPE_LIST[i] ?? 'foundation';
}
