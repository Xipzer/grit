/**
 * Horse breeds and upkeep (mount expansion).
 *
 * Breeds are a coat plus a ride character: the tint is blended onto a
 * tamed or wild horse's own materials, speed scales the ridden ground
 * speed and hpMul scales the tamed horse's health pool. A horse's breed is
 * a pure function of where it spawned, so the same horse always looks the
 * same, and it is carried on the instance (never re-rolled on taming).
 *
 * Upkeep: a tamed horse's fed meter drains over time. At zero it refuses
 * to be ridden until it is fed wheat again.
 */
import { hash2 } from '../world/noise';

export interface HorseBreed {
  id: string;
  name: string;
  /** Coat tint blended onto the horse materials (null = the base coat). */
  tint: number | null;
  /** Ground speed multiplier while ridden. */
  speed: number;
  /** Max HP multiplier for a tamed horse. */
  hpMul: number;
}

export const HORSE_BREEDS: HorseBreed[] = [
  { id: 'bay', name: 'Bay', tint: null, speed: 1, hpMul: 1 },
  { id: 'chestnut', name: 'Chestnut', tint: 0x9a4a26, speed: 1.15, hpMul: 0.9 },
  { id: 'grey', name: 'Grey', tint: 0xc8ccd2, speed: 0.9, hpMul: 1.25 },
  { id: 'black', name: 'Black', tint: 0x34343c, speed: 1.08, hpMul: 1 },
];

export const BREED_BY_ID: ReadonlyMap<string, HorseBreed> = new Map(HORSE_BREEDS.map((b) => [b.id, b]));

/**
 * A tameable mount species. `speed` is the flat-ground rider multiplier,
 * `slopeWall` replaces the player's steep-climb limit while ridden,
 * `gallopDrain`/`staminaRegen` are the mount's own gallop meter, and
 * `saddle` gates riding until one is fitted.
 */
export interface MountSpec {
  species: string;
  /** Item that tames a wild one and feeds a tamed one. */
  feed: string;
  saddle: boolean;
  speed: number;
  slopeWall: number;
  gallopDrain: number;
  staminaRegen: number;
  /** Rider height above the horse's feet (camera/seat read). */
  seat: number;
}

export const MOUNT_SPECS: Record<string, MountSpec> = {
  horse: { species: 'horse', feed: 'wheat', saddle: true, speed: 1.6, slopeWall: 1.3, gallopDrain: 22, staminaRegen: 14, seat: 1.3 },
  goat: { species: 'goat', feed: 'wheat', saddle: false, speed: 1.25, slopeWall: 2.0, gallopDrain: 12, staminaRegen: 18, seat: 0.9 },
};

/** The mount spec of a species, or null when it cannot be tamed. */
export function mountSpec(species: string): MountSpec | null {
  return MOUNT_SPECS[species] ?? null;
}

/** Gallop meter: 0..100 shared by every tamed mount. */
export const MOUNT_STAMINA_MAX = 100;
/** A blown mount can gallop again once its meter recovers this far. */
export const GALLOP_RESUME = 25;

/** A breed by id, falling back to the base bay. */
export function breedOf(id: string | null | undefined): HorseBreed {
  return (id ? BREED_BY_ID.get(id) : undefined) ?? HORSE_BREEDS[0];
}

/** Deterministic breed from a spawn position: the same horse keeps its coat. */
export function breedAt(x: number, z: number): HorseBreed {
  return HORSE_BREEDS[Math.floor(hash2(Math.floor(x), Math.floor(z), 0x4a1) * HORSE_BREEDS.length)];
}

/** Wheat feeds that tame a wild horse. */
export const HORSE_TAME_FEEDS = 3;

/** Fed meter: 0..MAX. */
export const HORSE_FED_MAX = 100;
/** Fed points drained per second (~20 minutes from full). */
export const HORSE_FED_DRAIN = 0.08;
/** Fed points restored by one wheat feed. */
export const HORSE_FEED = 35;
/** Health restored by one wheat feed. */
export const HORSE_FEED_HP = 8;
