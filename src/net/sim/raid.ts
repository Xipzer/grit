/**
 * Server-owned raid loop: base decay and structure repair.
 *
 * The browser's Upkeep repairs and decays its own world, which a dedicated
 * client cannot do for server structures. These helpers run the same shared
 * rates and costs against the authoritative placed list instead.
 */
import { DECAY_TYPES, decayPerSecond, repairAmount, repairCost } from '../../game/upkeep.ts';
import { materialOf } from '../../world/structureMaterials.ts';
import { removeItem } from './SimPlayer.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

/** Same service reach as the browser's right-click repair.
 *  (Solo uses the crosshair; the server checks the cell distance.) */
export const REPAIR_REACH = 8;

export interface DecayedStructure {
  id: number;
  type: string;
  x: number;
  y: number;
  z: number;
}

/**
 * Decay every placed structure for `dt` seconds, mirroring Upkeep.update:
 * the rate scales with the number of decaying pieces and the material
 * resists the loss. Fuelled generators do not slow it here because fuel is
 * not server-owned yet.
 */
export function decayPlaced(world: SimWorld, dt: number): DecayedStructure[] {
  const list = [...world.allPlaced()];
  const n = list.reduce((count, p) => count + (DECAY_TYPES.has(p.type) ? 1 : 0), 0);
  if (n === 0) return [];
  const loss = decayPerSecond(n) * dt;
  const destroyed: DecayedStructure[] = [];
  for (const p of list) {
    if (!DECAY_TYPES.has(p.type)) continue;
    if (world.damagePlaced(p.id, loss, 'decay')) {
      destroyed.push({ id: p.id, type: p.type, x: p.x, y: p.y, z: p.z });
    }
  }
  return destroyed;
}

export interface RepairResult {
  op: 'repair';
  reason: string | null;
  placedId: number | null;
  hp: number;
  maxHp: number;
  cost: Record<string, number>;
}

/** Repair one structure with its material, all-or-nothing. */
export function repairPlaced(p: SimPlayer, world: SimWorld, placedId: unknown): RepairResult {
  const id = Number(placedId);
  const s = Number.isSafeInteger(id) ? world.placedById(id) : undefined;
  const base = (reason: string | null, cost: Record<string, number> = {}): RepairResult => ({
    op: 'repair', reason, placedId: s?.id ?? null, hp: s?.hp ?? 0, maxHp: s?.maxHp ?? 0, cost,
  });
  if (p.dead) return base('Cannot repair while dead');
  if (!s) return base('No structure here');
  if (Math.hypot(s.x + 0.5 - p.ms.x, s.z + 0.5 - p.ms.z) > REPAIR_REACH) return base('Stand next to the structure');
  if (s.hp >= s.maxHp) return base('Already at full health');
  const cost = repairCost(s.type, s.maxHp - s.hp, materialOf(s.extra));
  for (const [it, n] of Object.entries(cost)) {
    if ((p.inventory[it] ?? 0) < n) return base(`Need ${n} ${it}`, cost);
  }
  for (const [it, n] of Object.entries(cost)) removeItem(p, it, n);
  s.hp = Math.min(s.maxHp, s.hp + repairAmount(s.type, s.maxHp));
  return base(null, cost);
}
