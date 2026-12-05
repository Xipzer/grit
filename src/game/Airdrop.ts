import * as THREE from 'three';
import { World, WorldObject, OBJ_RADIUS } from '../world/World';
import { Assets } from '../world/assets';
import { terrainHeight, WATER_LEVEL } from '../world/terrain';

/** Seconds between drops. */
export const AIRDROP_PERIOD = 360;
/** Seconds a drop stays before it despawns. */
export const AIRDROP_LIFETIME = 300;
/** First drop of a session, so the world is not empty at the start. */
const FIRST_DROP = 90;

/**
 * Airdrops (roadmap 1.5): periodic supply drops with a beacon.
 *
 * A crate spawns 60-100 m from the player (on dry ground), marked by a
 * pulsing red light beam visible from afar. It holds military-grade loot
 * (LOOT/RARE in Interact.ts, type 'airdrop'). Opening it removes the
 * crate; the beacon clears on the next tick. Unlooted drops expire.
 */
export class Airdrop {
  private timer = FIRST_DROP;
  private crate: WorldObject | null = null;
  private beacon: THREE.Group | null = null;
  private beamMat: THREE.MeshBasicMaterial | null = null;
  private age = 0;
  private t = 0;

  /** A drop appeared at (x, z). */
  onSpawn: ((x: number, z: number) => void) | null = null;
  /** An unlooted drop despawned. */
  onExpire: (() => void) | null = null;
  /** A drop was looted (the crate is gone). */
  onLooted: (() => void) | null = null;

  constructor(
    private world: World,
    private scene: THREE.Scene,
    private assets: Assets,
  ) {}

  /** The live crate, if any. */
  get active(): WorldObject | null {
    return this.crate;
  }

  update(dt: number, px: number, pz: number): void {
    this.t += dt;
    if (this.beamMat) this.beamMat.opacity = 0.22 + 0.12 * Math.sin(this.t * 2.4);
    if (this.crate) {
      this.age += dt;
      // openContainer depletes the crate, so a missing object means looted.
      if (this.world.objectById(this.crate.id) === undefined) {
        this.clear();
        this.onLooted?.();
      } else if (this.age > AIRDROP_LIFETIME) {
        this.world.deplete(this.crate);
        this.clear();
        this.onExpire?.();
      }
      return;
    }
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = AIRDROP_PERIOD;
      this.spawn(px, pz);
    }
  }

  /** Drop a crate near (px, pz). Returns false when no dry spot was found
   *  or a drop is already active. */
  spawn(px: number, pz: number): boolean {
    if (this.crate) return false;
    let x = 0, z = 0, h = 0;
    let ok = false;
    for (let i = 0; i < 16 && !ok; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = 60 + Math.random() * 40;
      x = px + Math.cos(a) * d;
      z = pz + Math.sin(a) * d;
      h = terrainHeight(x, z, this.world.seed);
      ok = h > WATER_LEVEL + 1;
    }
    if (!ok) return false;

    const gm = this.assets.glb('box-large');
    const mat = (gm.mat as THREE.MeshStandardMaterial).clone();
    mat.emissive = new THREE.Color(0x442200);
    const mesh = new THREE.Mesh(gm.geo, mat);
    mesh.position.set(x, h, z);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    mesh.scale.setScalar(1.1);
    mesh.castShadow = true;
    const id = `airdrop:${Math.round(x)}:${Math.round(z)}`;
    this.crate = {
      id, type: 'airdrop', x, y: h, z,
      radius: OBJ_RADIUS.airdrop, hp: 1, maxHp: 1,
      scale: 1.1, rot: mesh.rotation.y, inst: -1,
    };
    this.world.addExtraObject(this.crate, mesh);
    this.age = 0;
    this.buildBeacon(x, h, z);
    this.onSpawn?.(x, z);
    return true;
  }

  private buildBeacon(x: number, y: number, z: number): void {
    const g = new THREE.Group();
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xff5030, transparent: true, opacity: 0.3,
      depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.0, 44, 10, 1, true), this.beamMat);
    beam.position.y = 22;
    g.add(beam);
    const light = new THREE.PointLight(0xff5030, 14, 30, 1.3);
    light.position.y = 1.5;
    g.add(light);
    g.position.set(x, y, z);
    this.scene.add(g);
    this.beacon = g;
  }

  private clear(): void {
    if (this.beacon) {
      this.scene.remove(this.beacon);
      this.beacon.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      this.beamMat?.dispose();
      this.beamMat = null;
      this.beacon = null;
    }
    this.crate = null;
    this.age = 0;
  }
}
