/**
 * Structure materials and their damage profile (Rust-style durability).
 *
 * Every placed structure may carry a material in its `extra` (absent means
 * wood, so old saves keep working). Materials change what a piece costs, its
 * hit points and how much of each damage kind it takes. There is no
 * structural stability: anchors and support rules decide what can be built
 * where, and only durability decides how long it stands.
 */

export type StructureMaterial = 'wood' | 'stone' | 'metal';
export type DamageKind = 'melee' | 'bullet' | 'explosive' | 'decay';

export interface StructureMaterialDef {
  id: StructureMaterial;
  name: string;
  /** Resource paid in place of the piece recipe's wood. */
  resource: string;
  /** Hit point multiplier over the base PLACED_HP. */
  hpMul: number;
  /** Incoming-damage multiplier per damage kind. */
  resist: Record<DamageKind, number>;
}

/**
 * Wood is the baseline. Stone shrugs off melee and bullets but is cracked
 * by explosives; metal is nearly immune to hand tools while bullets still
 * scuff it, so a rock cannot take down a metal wall but a gun can.
 */
export const STRUCTURE_MATERIALS: Record<StructureMaterial, StructureMaterialDef> = {
  wood: {
    id: 'wood', name: 'Wood', resource: 'wood', hpMul: 1,
    resist: { melee: 0.6, bullet: 1, explosive: 1.25, decay: 1 },
  },
  stone: {
    id: 'stone', name: 'Stone', resource: 'stone', hpMul: 3,
    resist: { melee: 0.2, bullet: 0.45, explosive: 1.5, decay: 0.8 },
  },
  metal: {
    id: 'metal', name: 'Metal', resource: 'metal_fragment', hpMul: 5,
    resist: { melee: 0.02, bullet: 0.7, explosive: 1.75, decay: 0.6 },
  },
};

/** Materials in build-bar order (digits 5-7 while build mode is on). */
export const STRUCTURE_MATERIAL_LIST: readonly StructureMaterial[] = ['wood', 'stone', 'metal'];

/** Coerce saved or network input to a known material (default wood). */
export function normalizeMaterial(v: unknown): StructureMaterial {
  return v === 'stone' || v === 'metal' ? v : 'wood';
}

/** Material of a placed structure (old saves carry none). */
export function materialOf(extra: unknown): StructureMaterial {
  if (extra && typeof extra === 'object' && 'material' in extra) {
    return normalizeMaterial((extra as { material?: unknown }).material);
  }
  return 'wood';
}

/** Max HP of a piece in a material: base HP times the material multiplier. */
export function scaledHp(base: number, material: StructureMaterial): number {
  return Math.max(1, Math.round(base * STRUCTURE_MATERIALS[material].hpMul));
}

/** Effective damage after the material's resistance to that damage kind. */
export function resistedDamage(dmg: number, material: StructureMaterial, kind: DamageKind): number {
  return dmg * STRUCTURE_MATERIALS[material].resist[kind];
}

/**
 * Cost of a piece in a material: the recipe's total becomes the material's
 * resource (wood 100 -> stone 100 or metal fragments 100).
 */
export function materialCost(base: Record<string, number>, material: StructureMaterial): Record<string, number> {
  if (material === 'wood') return { ...base };
  const total = Object.values(base).reduce((a, n) => a + n, 0);
  return { [STRUCTURE_MATERIALS[material].resource]: total };
}

/** Damage kind of a weapon: melee swing or projectile. */
export function weaponDamageKind(def: { weapon?: { kind?: string } } | undefined): DamageKind {
  return def?.weapon?.kind === 'melee' ? 'melee' : 'bullet';
}
