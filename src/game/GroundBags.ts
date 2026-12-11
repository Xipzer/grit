/**
 * Ground bags for solo worlds: what the player drops (or a destroyed
 * storage box spills) lies on the ground in a small sack until picked up
 * or until it rots away, like the dedicated server's loot bags.
 *
 * Dropping next to an existing fresh bag of yours adds to it, so dumping
 * several stacks makes one bag. E within reach picks up whatever fits.
 */
import * as THREE from 'three';
import { ITEMS } from './items';
import type { Inventory } from './Inventory';

export const GROUND_BAG_LIFETIME = 300; // seconds, as on the server
export const GROUND_BAG_REACH = 2.5;
const MERGE_RADIUS = 1.5;

export interface GroundBag {
  id: number;
  x: number;
  y: number;
  z: number;
  items: Record<string, number>;
  /** Seconds left before it despawns. */
  ttl: number;
}

export type GroundBagSave = Omit<GroundBag, 'id'>[];

const BAG_GEO = new THREE.BoxGeometry(0.5, 0.35, 0.4);
const BAG_MAT = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 });
const TIE_MAT = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.8 });

export class GroundBags {
  readonly group = new THREE.Group();
  bags: GroundBag[] = [];
  private meshes = new Map<number, THREE.Object3D>();
  private nextId = 1;

  constructor(scene: THREE.Scene) {
    this.group.name = 'ground-bags';
    scene.add(this.group);
  }

  /** Put `n` of `id` on the ground at (x, y, z). Returns the bag used. */
  drop(id: string, n: number, x: number, y: number, z: number): GroundBag | null {
    if (!ITEMS[id] || n <= 0) return null;
    let bag = this.bags.find((b) => Math.hypot(b.x - x, b.z - z) < MERGE_RADIUS && Math.abs(b.y - y) < 2);
    if (bag) {
      bag.items[id] = (bag.items[id] ?? 0) + n;
      bag.ttl = GROUND_BAG_LIFETIME;
      return bag;
    }
    bag = { id: this.nextId++, x, y, z, items: { [id]: n }, ttl: GROUND_BAG_LIFETIME };
    this.bags.push(bag);
    this.addMesh(bag);
    return bag;
  }

  /** Drop several stacks into one bag. */
  dropAll(items: Record<string, number>, x: number, y: number, z: number): GroundBag | null {
    let bag: GroundBag | null = null;
    for (const [id, n] of Object.entries(items)) bag = this.drop(id, n, x, y, z) ?? bag;
    return bag;
  }

  /** The closest bag within reach of (x, y, z), or null. */
  nearest(x: number, y: number, z: number, reach = GROUND_BAG_REACH): GroundBag | null {
    let best: GroundBag | null = null;
    let bestD = reach;
    for (const b of this.bags) {
      const d = Math.hypot(b.x - x, b.y - y, b.z - z);
      if (d <= bestD) { best = b; bestD = d; }
    }
    return best;
  }

  /**
   * Move what fits from `bag` into `inv`; the bag disappears once empty.
   * Returns the stacks taken.
   */
  pickUp(bag: GroundBag, inv: Inventory): [string, number][] {
    const taken: [string, number][] = [];
    for (const [id, n] of Object.entries(bag.items)) {
      const left = inv.add(id, n, true);
      const got = n - left;
      if (got > 0) taken.push([id, got]);
      if (left > 0) bag.items[id] = left;
      else delete bag.items[id];
    }
    if (Object.keys(bag.items).length === 0) this.remove(bag.id);
    return taken;
  }

  update(dt: number): void {
    for (const b of [...this.bags]) {
      b.ttl -= dt;
      if (b.ttl <= 0) this.remove(b.id);
    }
  }

  remove(id: number): void {
    this.bags = this.bags.filter((b) => b.id !== id);
    const m = this.meshes.get(id);
    if (m) this.group.remove(m);
    this.meshes.delete(id);
  }

  serialize(): GroundBagSave {
    return this.bags.map(({ x, y, z, items, ttl }) => ({ x, y, z, items: { ...items }, ttl }));
  }

  load(save: unknown): void {
    for (const b of [...this.bags]) this.remove(b.id);
    if (!Array.isArray(save)) return;
    for (const s of save as Partial<GroundBag>[]) {
      if (!s || ![s.x, s.y, s.z, s.ttl].every((v) => Number.isFinite(v))) continue;
      const items: Record<string, number> = {};
      for (const [id, n] of Object.entries(s.items ?? {})) {
        if (ITEMS[id] && Number.isInteger(n) && n > 0) items[id] = n;
      }
      if (!Object.keys(items).length) continue;
      const bag: GroundBag = { id: this.nextId++, x: s.x!, y: s.y!, z: s.z!, items, ttl: Math.min(GROUND_BAG_LIFETIME, s.ttl!) };
      this.bags.push(bag);
      this.addMesh(bag);
    }
  }

  private addMesh(bag: GroundBag): void {
    const g = new THREE.Group();
    const sack = new THREE.Mesh(BAG_GEO, BAG_MAT);
    sack.position.y = 0.175;
    const tie = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.12, 8), TIE_MAT);
    tie.position.y = 0.4;
    g.add(sack, tie);
    g.position.set(bag.x, bag.y, bag.z);
    g.rotation.y = (bag.id * 1.7) % (Math.PI * 2);
    this.group.add(g);
    this.meshes.set(bag.id, g);
  }
}
