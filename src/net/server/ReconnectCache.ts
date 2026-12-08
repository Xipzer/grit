import type { SimPlayer } from '../sim/SimPlayer.ts';

// One short, in-memory reconnect window, not an account or a disk save.
// Seats, clans, admin authority, old entity IDs and pending inputs never transfer.
type SavedPlayer = Pick<SimPlayer, 'inventory' | 'lastSmelt' | 'lastContainer' | 'ackedAction' | 'ms' | 'yaw' | 'pitch' |
  'health' | 'stamina' | 'dead' | 'respawnTick' | 'fireCooldown' | 'kills' | 'deaths'>;
interface Entry { state: SavedPlayer; expires: number; wipe: number }
export class ReconnectCache {
  private entries = new Map<string, Entry>();

  park(key: string, p: SimPlayer, wipe: number, now = Date.now()): void {
    // The disconnected player is no longer simulated. Map is insertion-ordered.
    for (const [k, e] of this.entries) {
      if (e.expires > now && e.wipe === wipe && this.entries.size < 256) break;
      this.entries.delete(k);
    }
    const { inventory, lastSmelt, lastContainer, ackedAction, ms, yaw, pitch, health, stamina,
      dead, respawnTick, fireCooldown, kills, deaths } = p;
    this.entries.set(key,{ wipe, expires: now + 300_000, state: { inventory, lastSmelt, lastContainer, ackedAction, ms,
      yaw, pitch, health, stamina, dead, respawnTick, fireCooldown, kills, deaths } });
  }

  take(key: string, wipe: number, now = Date.now()): SavedPlayer | null {
    const e = this.entries.get(key);
    this.entries.delete(key); // a claim is single-use, a successful join rotates it
    return e && e.wipe === wipe && now < e.expires ? e.state : null;
  }
}
