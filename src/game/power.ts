import { Placed } from '../world/World';

/**
 * Power grid (roadmap 1.3, the "Power Trip" update).
 *
 * Placed structures with a power role are nodes. Wire items link two nodes
 * into one grid. Inside a grid:
 *  - generators produce kW while fuelled
 *  - consumers demand kW
 *  - batteries store the surplus and cover the deficit
 *  - when demand still exceeds supply the grid browns out: every consumer
 *    gets the same fraction of its draw (structures go offline below it)
 *
 * Links are saved with the world; battery charge lives in each battery's
 * `extra.charge`, so it persists with the placed structure.
 */

export interface PowerSpec {
  role: 'source' | 'storage' | 'consumer';
  /** source: kW produced while fuelled. consumer: kW demanded. */
  kw?: number;
}

/** Power role per placed structure type (other types are not nodes). */
export const POWER_NODES: Record<string, PowerSpec> = {
  generator: { role: 'source', kw: 10 },
  battery: { role: 'storage' },
  recycler: { role: 'consumer', kw: 5 },
  furnace: { role: 'consumer', kw: 4 },
  workbench1: { role: 'consumer', kw: 1 },
  workbench2: { role: 'consumer', kw: 2 },
  workbench3: { role: 'consumer', kw: 3 },
};

export const BATTERY_CAPACITY = 1000; // kJ per battery
export const WIRE_REACH = 12; // max link length in metres

export function isPowerNode(type: string): boolean {
  return POWER_NODES[type] !== undefined;
}

export interface GridState {
  supply: number; // kW produced this tick
  demand: number; // kW demanded this tick
  fraction: number; // 0..1 of demand satisfied
  stored: number; // kJ in the grid's batteries
  capacity: number; // kJ
}

export class Power {
  /** Undirected wire links between placed cell ids. */
  links: [string, string][] = [];
  /** Per-grid state from the last update, keyed by a representative id. */
  readonly grid = new Map<string, GridState>();
  /** First node of a pending wire (right-click flow), or null. */
  pending: string | null = null;
  /** placed id -> grid representative (filled by update). */
  private nodeGrid = new Map<string, string>();
  /** Bumped whenever the link set changes (drives the cable visuals). */
  version = 0;

  linked(a: string, b: string): boolean {
    return this.links.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  }

  /** Link two nodes. Rejects self-links and duplicates. */
  link(a: string, b: string): boolean {
    if (a === b || this.linked(a, b)) return false;
    this.links.push([a, b]);
    this.version++;
    return true;
  }

  unlink(a: string, b: string): boolean {
    const i = this.links.findIndex(([x, y]) => (x === a && y === b) || (x === b && y === a));
    if (i < 0) return false;
    this.links.splice(i, 1);
    this.version++;
    return true;
  }

  /** Drop links whose endpoints no longer exist. */
  prune(existing: Set<string>): void {
    const before = this.links.length;
    this.links = this.links.filter(([a, b]) => existing.has(a) && existing.has(b));
    if (this.links.length !== before) this.version++;
  }

  /**
   * Rebuild the grids and move energy for this tick. `dt` is seconds.
   * Generators only produce while fuelled; batteries charge from surplus
   * and cover a deficit before the grid browns out.
   */
  update(dt: number, placed: Placed[]): void {
    const nodes = new Map<string, Placed>();
    for (const p of placed) if (isPowerNode(p.type)) nodes.set(p.id, p);
    this.prune(new Set(nodes.keys()));

    // Union-find over linked nodes.
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      let c = x;
      while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n; }
      return r;
    };
    for (const id of nodes.keys()) parent.set(id, id);
    for (const [a, b] of this.links) {
      if (!parent.has(a) || !parent.has(b)) continue;
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    }

    // Gather per-grid: supply, demand, battery storage.
    interface Acc { supply: number; demand: number; stored: number; capacity: number; batteries: Placed[] }
    const acc = new Map<string, Acc>();
    const get = (id: string): Acc => {
      const r = find(id);
      let a = acc.get(r);
      if (!a) { a = { supply: 0, demand: 0, stored: 0, capacity: 0, batteries: [] }; acc.set(r, a); }
      return a;
    };
    this.nodeGrid.clear();
    for (const [id, p] of nodes) {
      const spec = POWER_NODES[p.type];
      const a = get(id);
      this.nodeGrid.set(id, find(id));
      if (spec.role === 'source') {
        if ((p.extra?.fuel ?? 0) > 0) a.supply += spec.kw ?? 0;
      } else if (spec.role === 'consumer') {
        a.demand += spec.kw ?? 0;
      } else {
        a.stored += p.extra?.charge ?? 0;
        a.capacity += BATTERY_CAPACITY;
        a.batteries.push(p);
      }
    }

    // Energy balance for this tick (kJ), then write the battery charge back.
    this.grid.clear();
    for (const [root, a] of acc) {
      const produced = a.supply * dt;
      const needed = a.demand * dt;
      let available = produced;
      let stored = a.stored;
      if (available < needed && stored > 0) {
        const take = Math.min(stored, needed - available);
        stored -= take;
        available += take;
      }
      const fraction = needed > 0 ? Math.min(1, available / needed) : 1;
      const surplus = Math.max(0, available - needed);
      if (surplus > 0 && a.batteries.length) {
        for (const b of a.batteries) {
          const room = BATTERY_CAPACITY - (b.extra?.charge ?? 0);
          if (room <= 0) continue;
          const add = Math.min(room, surplus / a.batteries.length);
          b.extra = { ...b.extra, charge: (b.extra?.charge ?? 0) + add };
        }
      } else if (stored !== a.stored && a.batteries.length) {
        // Spread the discharged amount across the batteries.
        let left = a.stored - stored;
        for (const b of a.batteries) {
          const have = b.extra?.charge ?? 0;
          const take = Math.min(have, left / a.batteries.length);
          b.extra = { ...b.extra, charge: have - take };
          left -= take;
        }
      }
      this.grid.set(root, {
        supply: a.supply, demand: a.demand, fraction,
        stored: a.batteries.reduce((s, b) => s + (b.extra?.charge ?? 0), 0),
        capacity: a.capacity,
      });
    }
  }

  /** Fraction of its power draw a node receives this tick (1 = full). */
  fractionOf(p: Placed): number {
    const root = this.nodeGrid.get(p.id);
    return root ? this.grid.get(root)?.fraction ?? 0 : 0;
  }

  /** True when the node is fully powered. */
  powered(p: Placed): boolean {
    return this.fractionOf(p) >= 0.999;
  }

  /** Grid state for a node (for HUD hints), or null when it is not a node. */
  stateOf(p: Placed): GridState | null {
    const root = this.nodeGrid.get(p.id);
    return root ? this.grid.get(root) ?? null : null;
  }

  serialize(): { links: [string, string][] } {
    return { links: this.links.map(([a, b]) => [a, b]) };
  }

  load(data: { links?: [string, string][] } | undefined): void {
    this.links = (data?.links ?? []).map(([a, b]) => [a, b]);
    this.pending = null;
    this.version++;
  }
}
