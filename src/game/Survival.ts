import type { Armour } from './Inventory';

/**
 * Rust-style survival stats: health, hunger, thirst, temperature, stamina.
 * Rates are per second.
 */
export interface Stats {
  health: number;
  hunger: number;
  thirst: number;
  temp: number;
  stamina: number;
  /** Wound severity: 0 clean, 1 bleeding, 2 heavily bleeding. Also the
   *  signal consumed by the existing HP readout; legacy saves store the
   *  boolean form and load as 1. */
  bleeding: number;
  /** Radiation dose: one point temporarily takes one point off max stamina. */
  radiation: number;
}

export interface SurvivalCtx {  inWater: boolean;
  nearFire: boolean;
  sprinting: boolean;
  moving: boolean;
  /** 0..1 day fraction; 0.25 = noon, 0.75 = midnight. */
  timeOfDay: number;
  /** Weather temperature offset (rain/storm chill). */
  tempMod?: number;
  /** Radiation dose rate at the player, points/s (0 outside a field). */
  radiation?: number;
  /** Legacy boolean form of `radiation`: true means 2 points/s. */
  irradiated?: boolean;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/**
 * One step of the survival model. Shared by the browser's `Survival` and the
 * dedicated server, so a stat can never follow two different rules.
 */
export function advanceStats(s: Stats, dt: number, ctx: SurvivalCtx): void {
  // Hunger: ~1 per 30 s; 2x while sprinting.
  s.hunger = clamp(s.hunger - dt * (ctx.sprinting ? 1 / 15 : 1 / 30), 0, 100);
  // Thirst: ~1 per 20 s.
  s.thirst = clamp(s.thirst - dt * (1 / 20), 0, 100);

  // Temperature: drift toward ambient (day 30 / night 10, weather-modified),
  // 40 near fire.
  const day = ctx.timeOfDay > 0.05 && ctx.timeOfDay < 0.45;
  const ambient = (day ? 30 : 10) + (ctx.tempMod ?? 0);
  const target = ctx.nearFire ? 40 : ctx.inWater ? 18 : ambient;
  const rate = ctx.nearFire ? 0.8 : 0.06;
  s.temp = clamp(s.temp + (target - s.temp) * Math.min(1, rate * dt), 0, 50);

  // Stamina.
  if (ctx.sprinting && ctx.moving) s.stamina = clamp(s.stamina - dt * 12, 0, 100);
  else s.stamina = clamp(s.stamina + dt * (ctx.moving ? 6 : 12), 0, 100);
  const dose = ctx.radiation ?? (ctx.irradiated ? 2 : 0);
  s.radiation = clamp((s.radiation ?? 0) + dt * (dose > 0 ? dose : -4), 0, 40);
  s.stamina = Math.min(s.stamina, 100 - s.radiation);

  // Damage. A heavy wound drains three times as fast as a light one.
  let dmg = s.bleeding >= 2 ? 1.5 : s.bleeding >= 1 ? 0.5 : 0;
  if (s.hunger <= 0) dmg += 1;
  if (s.thirst <= 0) dmg += 1.5;
  if (s.temp < 20) dmg += 0.5 * (1 - s.temp / 20);
  if (dmg > 0) {
    s.health = clamp(s.health - dmg * dt, 0, 100);
  } else if (s.hunger > 50 && s.thirst > 50 && s.health > 0) {
    // (A lethal hit earlier in the frame stays lethal: no regen from 0.)
    s.health = clamp(s.health + dt, 0, 100);
  }
}

/** A fresh stat block (join and respawn). */
export function freshStats(): Stats {
  return { health: 100, hunger: 100, thirst: 100, temp: 28, stamina: 100, bleeding: 0, radiation: 0 };
}

/** A hit this strong leaves a heavy wound that a bandage cannot close. */
export const HEAVY_WOUND = 20;

/** Damage divisor per armour set (4 = blocks 1 HP per 4). */
const ARMOUR_DIVISOR: Record<Exclude<Armour, null>, number> = {
  hide_vest: 4, bone_armour: 3, metal_armour: 2,
};

export class Survival {
  stats: Stats = { health: 100, hunger: 100, thirst: 100, temp: 28, stamina: 100, bleeding: 0, radiation: 0 };

  update(dt: number, ctx: SurvivalCtx): void {
    advanceStats(this.stats, dt, ctx);
  }

  get dead(): boolean {
    return this.stats.health <= 0;
  }

  /** Eat: restores per item (canned food 40/5, meat 15/0, cooked 60/10). */
  eat(hunger = 40, health = 5): boolean {
    const s = this.stats;
    if (s.hunger >= 99) return false;
    s.hunger = clamp(s.hunger + hunger, 0, 100);
    s.health = clamp(s.health + health, 0, 100);
    return true;
  }

  /** Take damage (creature attacks). Death is checked by the game loop. */
  damage(n: number, armour: Armour = null): number {
    // Distinct protection per set: hide 1/4, bone 1/3, metal 1/2.
    if (armour) n -= Math.floor(n / ARMOUR_DIVISOR[armour]);
    this.stats.health = clamp(this.stats.health - n, 0, 100);
    if (!this.dead) {
      // Big hits leave a heavy wound that a cloth bandage cannot close.
      if (n >= HEAVY_WOUND) this.stats.bleeding = 2;
      else if (n >= 10) this.stats.bleeding = Math.max(this.stats.bleeding, 1);
    }
    return n;
  }

  stopBleeding(): void {
    this.stats.bleeding = 0;
  }

  /** Drink (in water by default, or milk): restores thirst. */
  drink(amount = 60): boolean {
    const s = this.stats;
    if (s.thirst >= 99) return false;
    s.thirst = clamp(s.thirst + amount, 0, 100);
    return true;
  }

  respawn(): void {
    this.stats = { health: 100, hunger: 100, thirst: 100, temp: 28, stamina: 100, bleeding: 0, radiation: 0 };
  }

  serialize(): Stats {
    return { ...this.stats };
  }

  load(s: Partial<Stats>): void {
    if (s && typeof s.health === 'number') {
      const dose = s.radiation;
      const raw: unknown = s.bleeding;
      const bleed = raw === true ? 1
        : typeof raw === 'number' && Number.isFinite(raw) ? clamp(Math.round(raw), 0, 2) : 0;
      this.stats = { ...this.stats, ...s, bleeding: bleed,
        radiation: typeof dose === 'number' && Number.isFinite(dose) ? clamp(dose, 0, 40) : 0 };
    }
  }
}
