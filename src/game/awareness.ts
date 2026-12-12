/**
 * Creature awareness of the player, as the HUD consumes it.
 *
 * The creature AI owns the states; this module only names the levels the
 * HUD draws and turns per-frame observations into edges. Contract agreed
 * with the creature AI lane: `CreatureManager.onAwareness` fires one
 * `AwarenessEvent` per level change of a creature, including `calm` when
 * it loses interest, dies or despawns.
 */
export type AwarenessLevel = 'calm' | 'suspicious' | 'alerted' | 'hunting';

export interface AwarenessEvent {
  id: string;
  /** Species display name. */
  name: string;
  x: number;
  y: number;
  z: number;
  level: AwarenessLevel;
}

/** One creature currently aware of the player (or just calmed down). */
export interface AwareCreature extends AwarenessEvent {
  /** Seconds at the current level. */
  age: number;
}

export const AWARE_LEVELS: readonly AwarenessLevel[] = ['calm', 'suspicious', 'alerted', 'hunting'];

/**
 * Today's creature states mapped to levels. Hostile species only: a deer
 * fleeing is not a threat cue. The creature AI lane replaces this with its
 * own states as they land; the HUD only ever sees the level.
 */
export function levelFromState(state: string, passive: boolean): AwarenessLevel {
  if (passive) return 'calm';
  switch (state) {
    case 'suspicious':
    case 'investigate':
      return 'suspicious';
    case 'alert':
    case 'alerted':
      return 'alerted';
    case 'stalk':
    case 'stalking':
    case 'pursue':
    case 'chase':
    case 'attack':
      return 'hunting';
    default:
      return 'calm';
  }
}

/**
 * Edge detector: feed it every creature's level each frame (or snapshot)
 * and it calls `emit` only when a level changes. `forget` reports a calm
 * edge for a creature that vanished while aware.
 */
export class AwarenessTracker {
  private levels = new Map<string, AwarenessLevel>();
  private live = new Map<string, AwareCreature>();

  constructor(private emit: (e: AwarenessEvent) => void) {}

  observe(id: string, name: string, level: AwarenessLevel, x: number, y: number, z: number, dt = 0): void {
    const prev = this.levels.get(id) ?? 'calm';
    let entry = this.live.get(id);
    if (level === 'calm') {
      this.levels.delete(id);
      this.live.delete(id);
    } else {
      this.levels.set(id, level);
      if (!entry || entry.level !== level) {
        entry = { id, name, x, y, z, level, age: 0 };
        this.live.set(id, entry);
      } else {
        entry.x = x; entry.y = y; entry.z = z;
        entry.age += dt;
      }
    }
    if (prev !== level) this.emit({ id, name, x, y, z, level });
  }

  forget(id: string): void {
    const e = this.live.get(id);
    this.levels.delete(id);
    this.live.delete(id);
    if (e) this.emit({ id, name: e.name, x: e.x, y: e.y, z: e.z, level: 'calm' });
  }

  /** Creatures aware of the player right now, with live positions. */
  aware(): AwareCreature[] {
    return [...this.live.values()];
  }

  clear(): void {
    for (const id of [...this.live.keys()]) this.forget(id);
  }
}
