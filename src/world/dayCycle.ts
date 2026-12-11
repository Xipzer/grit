/**
 * The shared day/night cycle.
 *
 * The clock is authoritative on the dedicated server (one value for every
 * player) and only drives presentation in the browser. Keeping the length
 * and the wrap in one module means both sides agree on the phase.
 */

/** Seconds for one full day/night cycle. */
export const DAY_LENGTH = 600;

/** Phase after `dtSeconds`, wrapped to 0..1 (0.25 = morning, 0.5 = dusk). */
export function advanceTimeOfDay(timeOfDay: number, dtSeconds: number): number {
  return (((timeOfDay + dtSeconds / DAY_LENGTH) % 1) + 1) % 1;
}

/** Night matches the browser's fauna rule (after dusk). */
export function isNight(timeOfDay: number): boolean {
  return timeOfDay > 0.5;
}
