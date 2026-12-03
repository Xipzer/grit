/** Block type IDs. 0 is air; everything else is solid. */
export const Block = {
  Air: 0,
  Grass: 1,
  Dirt: 2,
  Stone: 3,
  Sand: 4,
  Log: 5,
  Leaves: 6,
  Planks: 7,
} as const;

export type BlockId = number;

type RGB = [number, number, number];

/** Base tint per block (used for faces without a special case). */
const BASE: Record<number, RGB> = {
  [Block.Grass]: [0.4, 0.64, 0.33],
  [Block.Dirt]: [0.55, 0.42, 0.3],
  [Block.Stone]: [0.53, 0.54, 0.57],
  [Block.Sand]: [0.87, 0.8, 0.58],
  [Block.Log]: [0.42, 0.3, 0.18],
  [Block.Leaves]: [0.25, 0.47, 0.21],
  [Block.Planks]: [0.72, 0.58, 0.38],
};

const GRASS_SIDE: RGB = [0.47, 0.47, 0.31];
const LOG_TOP: RGB = [0.62, 0.48, 0.3];

/**
 * Color of a specific face of a block.
 * Face index: 0:+x 1:-x 2:+y(top) 3:-y(bottom) 4:+z 5:-z
 */
export function blockFaceColor(id: number, face: number): RGB {
  switch (id) {
    case Block.Grass:
      if (face === 2) return BASE[id];
      if (face === 3) return BASE[Block.Dirt];
      return GRASS_SIDE;
    case Block.Log:
      if (face === 2 || face === 3) return LOG_TOP;
      return BASE[id];
    default:
      return BASE[id] ?? [1, 0, 1];
  }
}

/** Blocks the player can place, in hotbar order. */
export const PLACEABLE: { id: number; name: string; css: string }[] = [
  { id: Block.Grass, name: 'Grass', css: '#66a354' },
  { id: Block.Dirt, name: 'Dirt', css: '#8c6b4d' },
  { id: Block.Stone, name: 'Stone', css: '#878a92' },
  { id: Block.Sand, name: 'Sand', css: '#dec994' },
  { id: Block.Log, name: 'Wood', css: '#6b4d2e' },
  { id: Block.Planks, name: 'Planks', css: '#b8955f' },
  { id: Block.Leaves, name: 'Leaves', css: '#407836' },
];
