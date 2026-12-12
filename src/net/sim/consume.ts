/**
 * Server-owned survival effects and consumable use.
 *
 * Hunger, thirst, temperature, wounds and radiation follow the browser's
 * `advanceStats` model; eating, drinking and medical items are validated
 * against the server's own bag and stats and answer with a private receipt.
 * The client only displays the numbers.
 */
import { advanceStats, freshStats } from '../../game/Survival.ts';
import type { Stats, SurvivalCtx } from '../../game/Survival.ts';
import { MEDICAL, MEDICAL_ITEMS, consumeEffect } from '../../game/consumables.ts';
import type { ConsumeEffect } from '../../game/consumables.ts';
import { removeItem } from './SimPlayer.ts';
import type { SimPlayer } from './SimPlayer.ts';

export interface ConsumeResult {
  item: string;
  reason: string | null;
  /** What this use actually applied (clamped to what was missing). */
  effect: ConsumeEffect;
  stats: Stats;
}

/** Water restores this much thirst per R press. */
export const WATER_THIRST = 60;

/**
 * One survival step for a live player: run the shared model over the server's
 * stats and fold health back into the authoritative health field. Returns
 * true when the player died of exposure.
 */
export function stepStats(p: SimPlayer, dt: number, ctx: SurvivalCtx): boolean {
  p.stats.health = p.health;
  advanceStats(p.stats, dt, ctx);
  p.health = Math.max(0, Math.min(100, p.stats.health));
  return p.health <= 0;
}

/** Reset a player's stats on join or respawn. */
export function resetStats(p: SimPlayer): void {
  p.stats = freshStats();
}

/**
 * Use one consumable (or drink water) for `p`. The item is charged from the
 * server's counts only after every check passes, mirroring the browser rules:
 * a bandage cannot close a heavy wound, a medical kit can, food needs hunger.
 */
export function consume(p: SimPlayer, raw: unknown): ConsumeResult {
  const item = typeof raw === 'string' ? raw.slice(0, 32) : '';
  const fail = (reason: string): ConsumeResult => ({ item, reason, effect: {}, stats: p.stats });
  if (p.dead) return fail('Cannot use items while dead');
  if (!item) return fail('Choose an item');
  const s = p.stats;

  if (item === 'water') {
    if (!p.ms.inWater) return fail('Stand in water to drink');
    if (s.thirst >= 99) return fail('Not thirsty');
    const gain = Math.min(WATER_THIRST, 100 - s.thirst);
    s.thirst += gain;
    return { item, reason: null, effect: { thirst: gain }, stats: s };
  }

  if ((p.inventory[item] ?? 0) < 1) return fail(`No ${item}`);
  if (MEDICAL_ITEMS.has(item)) {
    const med = MEDICAL[item];
    if (!s.bleeding && (!med.heal || p.health >= 100)) return fail('Not bleeding');
    if (!med.heavy && s.bleeding >= 2) return fail('Heavy bleeding: use a Medical Kit');
    removeItem(p, item, 1);
    const healed = Math.min(med.heal, 100 - p.health);
    s.bleeding = 0;
    p.health = Math.min(100, p.health + healed);
    s.health = p.health;
    return { item, reason: null, effect: { health: healed }, stats: s };
  }

  const eff = consumeEffect(item);
  if (!eff) return fail('Cannot consume that');
  if (s.hunger >= 99) return fail('Not hungry');
  removeItem(p, item, 1);
  s.hunger = Math.min(100, s.hunger + (eff.hunger ?? 0));
  s.thirst = Math.min(100, s.thirst + (eff.thirst ?? 0));
  const healed = Math.min(eff.health ?? 0, 100 - p.health);
  p.health = Math.min(100, p.health + (eff.health ?? 0));
  s.health = p.health;
  return { item, reason: null, effect: { ...eff, health: healed }, stats: s };
}
