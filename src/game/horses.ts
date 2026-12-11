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
