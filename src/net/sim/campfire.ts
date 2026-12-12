/**
 * Server-owned campfires: burn time, relighting and cooking.
 *
 * Same rules as solo: a placed fire starts lit and burns out over 10
 * minutes, 5 wood relights it, and a campfire meal needs a lit fire in reach.
 * The server pays the ingredients from its own counts and answers with a
 * private receipt; the client only renders the result.
 */
import { COOK_BY_ID } from '../../game/cooking.ts';
import { packBag, unpackBag } from './bag.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimPlaced, SimWorld } from './SimWorld.ts';

/** Seconds a fire burns from fully lit (solo: World.updatePlaced). */
export const CAMPFIRE_BURN_SECONDS = 600;
/** Wood per relight, as in solo. */
export const RELIGHT_WOOD = 5;
/** Cooking reach (solo `nearLitFire(…, 3)`). */
export const COOK_REACH = 3;
/** Relight reach: the same interaction reach as doors and containers. */
export const RELIGHT_REACH = 6;
/** Warmth reach for the survival model (solo `nearLitFire` default). */
export const WARMTH_REACH = 5;

export function isLit(s: SimPlaced): boolean {
  return s.type === 'campfire' && (s.extra?.lit ?? 0) > 0;
}

/** Burn every lit fire down by `dt` seconds; returns fires that went out. */
export function burnCampfires(world: SimWorld, dt: number): number[] {
  const out: number[] = [];
  for (const s of world.allPlaced()) {
    if (!isLit(s)) continue;
    const lit = Math.max(0, (s.extra!.lit ?? 0) - dt / CAMPFIRE_BURN_SECONDS);
    s.extra = { ...s.extra, lit };
    if (lit <= 0) out.push(s.id);
  }
  return out;
}

/** Lit fires as [x, z] cell centres (for warmth and cooking reach). */
export function litFires(world: SimWorld): [number, number][] {
  const fires: [number, number][] = [];
  for (const s of world.allPlaced()) if (isLit(s)) fires.push([s.x + 0.5, s.z + 0.5]);
  return fires;
}

export function nearLit(fires: [number, number][], x: number, z: number, r: number): boolean {
  return fires.some(([fx, fz]) => Math.hypot(fx - x, fz - z) <= r);
}

export interface CampfireResult {
  op: string;
  reason: string | null;
  placedId: number | null;
  recipeId: string;
  lit: number;
  produced: Record<string, number>;
}

/**
 * `relight {placedId}` pays 5 wood for a fire within cooking reach;
 * `cook {recipeId}` pays one campfire recipe next to any lit fire.
 */
export function campfireAction(p: SimPlayer, world: SimWorld, payload: Record<string, unknown>): CampfireResult {
  const op = String(payload.op ?? '');
  const base = (reason: string | null, extra: Partial<CampfireResult> = {}): CampfireResult => ({
    op, reason, placedId: null, recipeId: '', lit: 0, produced: {}, ...extra,
  });
  if (p.dead) return base('Cannot use a campfire while dead');

  if (op === 'relight') {
    const id = Number(payload.placedId);
    const fire = Number.isSafeInteger(id) ? world.placedById(id) : undefined;
    if (!fire || fire.type !== 'campfire') return base('No campfire here');
    const view = { placedId: fire.id, lit: fire.extra?.lit ?? 0 };
    if (Math.hypot(fire.x + 0.5 - p.ms.x, fire.z + 0.5 - p.ms.z) > RELIGHT_REACH) {
      return base('Stand next to the campfire', view);
    }
    if ((p.inventory.wood ?? 0) < RELIGHT_WOOD) return base(`Need ${RELIGHT_WOOD} Wood to relight`, view);
    p.inventory.wood -= RELIGHT_WOOD;
    if (p.inventory.wood <= 0) delete p.inventory.wood;
    p.inventoryRevision++;
    fire.extra = { ...fire.extra, lit: 1 };
    return base(null, { placedId: fire.id, lit: 1 });
  }

  if (op === 'cook') {
    const recipeId = typeof payload.recipeId === 'string' ? payload.recipeId.slice(0, 32) : '';
    const r = COOK_BY_ID.get(recipeId);
    if (!r) return base('Unknown meal', { recipeId });
    if (!nearLit(litFires(world), p.ms.x, p.ms.z, COOK_REACH)) return base('Stand near a lit campfire', { recipeId });
    // Detached trial: a full bag or a missing ingredient leaves nothing behind.
    const bag = packBag(p.inventory);
    if (!bag) return base('Inventory full', { recipeId });
    if (!bag.pay(r.cost)) return base('Not enough ingredients', { recipeId });
    if (bag.add(r.id, 1) !== 0) return base('Inventory full', { recipeId });
    p.inventory = unpackBag(bag.serialize());
    p.inventoryRevision++;
    return base(null, { recipeId, produced: { [r.id]: 1 } });
  }

  return base(`Unknown campfire op ${op.slice(0, 24)}`);
}
