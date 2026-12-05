import * as THREE from 'three';
import {
  CHUNK, WATER_LEVEL, terrainHeight, terrainSlope, terrainNormal, biomeAt, onRoad,
  monumentSites, monumentSiteAt, Biome,
} from './terrain';
import { worldFor, landMaskAt } from './worldgen';
import { hash2 } from './noise';
import { buildTerrainGeometry, makeTerrainMaterial } from './meshing';
import { buildTreeInstances } from './vegetation';
import { MONUMENT_MODELS, MonumentProp, monumentLayout } from './monuments';
import { Assets, GlbName } from './assets';

/**
 * Chunked heightfield world.
 *
 * Everything generated is a pure function of (coords, seed):
 *  - terrain heights (terrain.ts)
 *  - vegetation/loot objects per chunk (hash rolls on a 4 m grid)
 *  - instanced grass on a 2 m grid
 * Placed buildings and grown saplings are dynamic state, saved to
 * localStorage.
 */

export type ObjType =
  | 'tree_oak' | 'tree_pine' | 'stump'
  | 'stone' | 'metal' | 'sulfur' | 'boulder'
  | 'hemp' | 'bush'
  | 'barrel' | 'crate' | 'milcrate' | 'ammo'
  | 'airdrop';

export interface WorldObject {
  id: string;
  type: ObjType;
  x: number;
  y: number;
  z: number;
  radius: number;
  hp: number;
  maxHp: number;
  scale: number;
  rot: number;
  /** Tree variant (catalog name), trees only. */
  variant?: string;
  /** Instance index in the chunk's instanced mesh (-1 if standalone). */
  inst: number;
  /** Instanced meshes that must be zeroed to hide this object. */
  hide?: THREE.InstancedMesh[];
}

export interface Placed {
  id: string;
  type: string;
  x: number; // grid cell (integers)
  y: number; // base world height of this level
  z: number;
  /** Storey (0 = ground). Missing on old saves = 0. */
  level?: number;
  /** Wall/door edge 0..3 (N, E, S, W). Missing = -1 (full cell). */
  edge?: number;
  extra?: {
    lit?: number;
    grow?: number;
    hp?: number;
    /** Fuel seconds left (generator/recycler). */
    fuel?: number;
    /** Stored energy in kJ (battery, roadmap 1.3). */
    charge?: number;
    /** Crop plot: planted crop and harvest count. */
    seed?: string;
    harvests?: number;
    /** Livestock pen: animals, feed seconds and stored produce. */
    animals?: number;
    fed?: number;
    produce?: number;
    /** Livestock pen: seconds toward the next birth. */
    breed?: number;
  };
}

/** Live creature reference, written by the CreatureManager each frame. */
export interface CreatureRef {
  id: string;
  /** Display name (species name). */
  name: string;
  x: number;
  y: number; // body center
  z: number;
  radius: number;
  /** World height in metres (the body centre sits at half this above the
   *  feet), so the head region is the top fraction of `y .. y + height/2`. */
  height: number;
  hp: number;
  maxHp: number;
  /** Unit facing in the x/z plane: the head points this way. */
  fwdX: number;
  fwdZ: number;
  /** Where the head reads for the headshot region: 'top' (humanoids/birds),
   *  'front' (quadrupeds/fish), 'none' (slime). */
  head: 'top' | 'front' | 'none';
}

export interface Hit {
  kind: 'terrain' | 'object' | 'placed' | 'creature';
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  dist: number;
  obj?: WorldObject;
  placed?: Placed;
  creature?: CreatureRef;
}

interface Chunk {
  cx: number;
  cz: number;
  mesh: THREE.Mesh | null;
  group: THREE.Group;
  objects: Map<string, WorldObject>;
  /** Cheap detail meshes (grass, decoration) hidden beyond the detail radius. */
  detail: THREE.InstancedMesh[];
  dirty: boolean;
}

const OBJ_HP: Record<ObjType, number> = {
  tree_oak: 3, tree_pine: 3, stump: 2,
  stone: 3, metal: 4, sulfur: 3, boulder: 5,
  hemp: 2, bush: 1,
  barrel: 1, crate: 1, milcrate: 1, ammo: 1, airdrop: 1,
};

/** Max HP of destructible placed structures (types without an entry are
 *  indestructible for now). */
export const PLACED_HP: Record<string, number> = {
  foundation: 15, wall: 15, roof: 15, door: 10,
  campfire: 10, workbench1: 30, workbench2: 40, workbench3: 50,
  furnace: 30, generator: 40, recycler: 30, battery: 25, sleeping_bag: 5,
};

export const OBJ_RADIUS: Record<ObjType, number> = {
  tree_oak: 1.3, tree_pine: 1.3, stump: 0.65,
  stone: 0.75, metal: 0.75, sulfur: 0.65, boulder: 1.15,
  hemp: 0.5, bush: 0.75,
  barrel: 0.55, crate: 0.65, milcrate: 0.65, ammo: 0.5, airdrop: 0.9,
};

const PROP_MODEL: Partial<Record<ObjType, GlbName>> = {
  stone: 'rock_1',
  metal: 'rock_2',
  sulfur: 'rock_3',
  boulder: 'rock_6',
  stump: 'treestump',
  hemp: 'plant_2',
  bush: 'bushberries_1',
  barrel: 'barrel',
  crate: 'box',
  milcrate: 'box-large',
  ammo: 'ammo_box_sk',
};

/** Non-interactive biome decoration (instanced, never targetable).
 *  Includes the grass/fern models — without these the instanced grass
 *  layer silently skipped every lookup. */
const DECOR_MODELS: GlbName[] = [
  'grass', 'grass_2', 'plant_1',
  'flowers', 'bushberries_2', 'treestump_moss', 'plant_3',
  'rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4',
  'rock_4', 'rock_5', 'rock_7',
  'willow_1', 'willow_2', 'willow_3', 'willow_4', 'willow_5',
  'commontree_dead_1', 'commontree_dead_2', 'commontree_dead_3',
  'dead_pine_tree', 'sm_pine_tree', 'willow_dead_1', 'willow_dead_2',
  'bush_1', 'bush_2', 'woodlog', 'woodlog_moss',
];

export class World {
  readonly seed: number;
  readonly terrainMat: THREE.MeshStandardMaterial;

  private chunks = new Map<string, Chunk>();
  private placed = new Map<string, Placed>();
  private placedGroup = new THREE.Group();
  /** Visible power cables (roadmap 1.3), rebuilt when links change. */
  private cableGroup = new THREE.Group();
  private cableMat = new THREE.LineBasicMaterial({ color: 0x9a6a2a });
  private extraObjects: WorldObject[] = [];
  private extraGroup = new THREE.Group();

  /** Live creatures (fauna layer) — filled by the CreatureManager. */
  creatures = new Map<string, CreatureRef>();

  /** Depleted/damaged object hp overrides (from save). */
  objHp: Record<string, number> = {};

  // shared materials
  private barkMat: THREE.MeshStandardMaterial;
  private leafMat: THREE.MeshStandardMaterial;
  private propMats = new Map<string, THREE.Material>();
  private propGeos = new Map<string, THREE.BufferGeometry>();

  constructor(seed: number, assets: Assets, scene: THREE.Scene) {
    this.seed = seed;
    this.terrainAssets = assets;
    this.terrainMat = makeTerrainMaterial(assets);

    const bark = new THREE.TextureLoader().load('assets/textures/bark_diffuse.jpg');
    bark.colorSpace = THREE.SRGBColorSpace;
    bark.wrapS = bark.wrapT = THREE.RepeatWrapping;
    bark.repeat.set(2, 1.5);
    this.barkMat = new THREE.MeshStandardMaterial({ map: bark, roughness: 0.9 });

    // Canopies use the processed leaf texture (brightened + hue-shifted to
    // leafy green; the raw source reads as brown moss).
    const leaf = assets.leafTexture;
    this.leafMat = new THREE.MeshStandardMaterial({ map: leaf, color: 0xd8e8a8, roughness: 0.95, emissive: 0x2a4418, emissiveIntensity: 0.4 });

    // Prop geometry/materials from the GLB catalog (harvestable + decor
    // + monument structures).
    for (const name of new Set([...Object.values(PROP_MODEL), ...DECOR_MODELS, ...MONUMENT_MODELS])) {
      const gm = assets.glb(name);
      this.propGeos.set(name, gm.geo);
      this.propMats.set(name, gm.mat);
    }

    this.placedGroup.add(this.cableGroup);
    scene.add(this.placedGroup);
    scene.add(this.extraGroup);
  }

  // ---------------------------------------------------------------- terrain

  heightAt(x: number, z: number): number {
    return terrainHeight(x, z, this.seed);
  }

  slopeAt(x: number, z: number): number {
    return terrainSlope(x, z, this.seed);
  }

  biome(x: number, z: number): Biome {
    return biomeAt(x, z, this.seed);
  }

  normalAt(x: number, z: number, out: { x: number; y: number; z: number }): void {
    terrainNormal(x, z, this.seed, out);
  }

  // ---------------------------------------------------------------- chunks

  private key(cx: number, cz: number): string {
    return `${cx}:${cz}`;
  }

  getChunk(cx: number, cz: number): Chunk | undefined {
    return this.chunks.get(this.key(cx, cz));
  }

  /**
   * Toggle cheap detail (grass, biome decoration) by chunk distance from the
   * player. These layers are sub-pixel past a couple of chunks but dominate
   * the triangle count, so they only render near the camera.
   */
  updateDetailLOD(pcx: number, pcz: number, radius: number): void {
    const r2 = radius * radius;
    for (const c of this.chunks.values()) {
      const on = (c.cx - pcx) * (c.cx - pcx) + (c.cz - pcz) * (c.cz - pcz) <= r2;
      for (const m of c.detail) m.visible = on;
    }
  }

  entries(): IterableIterator<Chunk> {
    return this.chunks.values();
  }

  /** Generate + build a chunk (terrain mesh, objects, instances). */
  ensureChunk(cx: number, cz: number, scene: THREE.Scene): Chunk {
    const k = this.key(cx, cz);
    let c = this.chunks.get(k);
    if (c) return c;

    c = { cx, cz, mesh: null, group: new THREE.Group(), objects: new Map(), detail: [], dirty: false };

    const geo = buildTerrainGeometry(cx, cz, this.seed, this.terrainAssets!);
    c.mesh = new THREE.Mesh(geo, this.terrainMat);
    c.mesh.receiveShadow = true;
    scene.add(c.mesh);

    const objects = this.generateObjects(cx, cz);
    for (const o of objects) c.objects.set(o.id, o);

    // Trees: instanced GLB variants (one InstancedMesh per variant).
    const treeObjs = objects.filter((o) => o.type === 'tree_oak' || o.type === 'tree_pine');
    const trees = treeObjs.map((o) => ({
      x: o.x, y: o.y, z: o.z,
      variant: o.variant ?? 'commontree_1',
      scale: o.scale, rot: o.rot,
    }));
    const treeData = buildTreeInstances(trees, this.terrainAssets!.glbs);
    for (const m of treeData.meshes) c.group.add(m);
    treeObjs.forEach((o, i) => {
      o.hide = treeData.hide(i);
    });

    // Props: one InstancedMesh per type present.
    const byType = new Map<ObjType, WorldObject[]>();
    for (const o of objects) {
      if (o.type === 'tree_oak' || o.type === 'tree_pine') continue;
      const arr = byType.get(o.type) ?? [];
      arr.push(o);
      byType.set(o.type, arr);
    }
    for (const [type, list] of byType) {
      const model = PROP_MODEL[type];
      if (!model) continue;
      const geo = this.propGeos.get(model);
      const mat = this.propMats.get(model);
      if (!geo || !mat) continue;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      im.userData.kind = 'prop';
      im.userData.model = model;
      im.castShadow = true;
      im.receiveShadow = true;
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      list.forEach((o, i) => {
        q.setFromAxisAngle(up, o.rot);
        m4.compose(
          new THREE.Vector3(o.x, o.y, o.z),
          q,
          new THREE.Vector3(o.scale, o.scale, o.scale),
        );
        im.setMatrixAt(i, m4);
        o.inst = i;
        o.hide = [im];
        if (type === 'metal') im.setColorAt(i, new THREE.Color(0x7d8aa0));
        if (type === 'sulfur') im.setColorAt(i, new THREE.Color(0xc9b25a));
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      c.group.add(im);
    }

    // Grass + ferns: dense 2 m grid, instanced.
    const grass = this.generateGrass(cx, cz);
    for (const [model, list] of grass) {
      const geo = this.propGeos.get(model);
      const mat = this.propMats.get(model);
      if (!geo || !mat) continue;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      im.userData.kind = 'grass';
      im.userData.model = model;
      im.receiveShadow = true; // grass receives tree shadows but doesn't cast (perf)
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      list.forEach((g, i) => {
        q.setFromAxisAngle(up, g.rot);
        m4.compose(
          new THREE.Vector3(g.x, g.y, g.z),
          q,
          new THREE.Vector3(g.scale, g.scale, g.scale),
        );
        im.setMatrixAt(i, m4);
      });
      im.instanceMatrix.needsUpdate = true;
      c.group.add(im);
      c.detail.push(im);
    }

    // Biome decoration: flowers, shrubs, mossy rock, water's-edge willows.
    const decor = this.generateDecoration(cx, cz);
    for (const [model, list] of decor) {
      const geo = this.propGeos.get(model);
      const mat = this.propMats.get(model);
      if (!geo || !mat) continue;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      im.userData.kind = 'decor';
      im.userData.model = model;
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      list.forEach((g, i) => {
        q.setFromAxisAngle(up, g.rot);
        m4.compose(
          new THREE.Vector3(g.x, g.y, g.z),
          q,
          new THREE.Vector3(g.scale, g.scale, g.scale),
        );
        im.setMatrixAt(i, m4);
      });
      im.instanceMatrix.needsUpdate = true;
      c.group.add(im);
      c.detail.push(im);
    }

    scene.add(c.group);
    this.chunks.set(k, c);
    return c;
  }

  /** Remove a chunk and dispose its GPU resources. */
  removeChunk(cx: number, cz: number, scene: THREE.Scene): void {
    const c = this.chunks.get(this.key(cx, cz));
    if (!c) return;
    if (c.mesh) {
      scene.remove(c.mesh);
      c.mesh.geometry.dispose();
    }
    scene.remove(c.group);
    c.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
    this.chunks.delete(this.key(cx, cz));
  }

  /** Hide a depleted instanced object (zero-scale its instances). */
  hideObject(o: WorldObject): void {
    if (!o.hide || o.inst < 0) return;
    const m = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const im of o.hide) {
      if (o.inst >= im.count) continue;
      im.setMatrixAt(o.inst, m);
      im.instanceMatrix.needsUpdate = true;
    }
  }

  /** Remove a standalone object (grown sapling) from the world. */
  removeObject(id: string): void {
    const i = this.extraObjects.findIndex((o) => o.id === id);
    if (i < 0) return;
    this.extraObjects.splice(i, 1);
    for (const child of [...this.extraGroup.children]) {
      if (child.userData.objId !== id) continue;
      this.extraGroup.remove(child);
      child.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
        else if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
  }

  /** Mark an object depleted: hide its instances, or remove it if standalone. */
  deplete(o: WorldObject): void {
    if (o.inst >= 0) this.hideObject(o);
    else this.removeObject(o.id);
  }

  // ---------------------------------------------------------------- objects

  /** True when a chunk is entirely open ocean (no land touches it). Ocean
   *  chunks render the flat sea floor only: no objects, grass or decor. */
  private chunkIsOcean(cx: number, cz: number): boolean {
    const def = worldFor(this.seed);
    const x0 = cx * CHUNK, z0 = cz * CHUNK;
    for (let i = 0; i <= 2; i++) {
      for (let j = 0; j <= 2; j++) {
        if (landMaskAt(x0 + (i * CHUNK) / 2, z0 + (j * CHUNK) / 2, def) > 0.02) return false;
      }
    }
    return true;
  }

  private generateObjects(cx: number, cz: number): WorldObject[] {
    const objs: WorldObject[] = [];
    if (this.chunkIsOcean(cx, cz)) return objs;
    const seed = this.seed;

    const push = (type: ObjType, x: number, y: number, z: number, scale: number, rot: number, variant?: string): void => {
      const id = `${cx}:${cz}:${type}:${Math.round(x)}:${Math.round(z)}`;
      const hp = this.objHp[id];
      if (hp !== undefined && hp <= 0) return; // depleted (saved)
      objs.push({
        id, type, x, y, z,
        radius: OBJ_RADIUS[type],
        hp: hp !== undefined ? hp : OBJ_HP[type],
        maxHp: OBJ_HP[type],
        scale, rot, inst: -1,
        variant,
      });
    };

    for (let i = 0; i < 16; i++) {
      for (let j = 0; j < 16; j++) {
        const wx = cx * CHUNK + i * 4 + 2;
        const wz = cz * CHUNK + j * 4 + 2;
        // Monument plazas stay clear of vegetation and roadside loot; the
        // monument stamps its own props at the end of this method.
        const site = monumentSiteAt(wx, wz, seed);
        if (site && Math.hypot(wx - site.x, wz - site.z) <= site.radius + 2) continue;
        const h = terrainHeight(wx, wz, seed);
        if (h < WATER_LEVEL + 0.5) continue;
        const biome = biomeAt(wx, wz, seed);
        const slope = terrainSlope(wx, wz, seed);

        // Trees.
        let treeP = 0.05;
        if (biome === 'forest') treeP = 0.14;
        else if (biome === 'jungle') treeP = 0.2;
        else if (biome === 'snow') treeP = 0.07;
        else if (biome === 'rock') treeP = 0.01;
        else if (biome === 'desert') treeP = 0; // dead wood, not living trees
        const r = hash2(wx, wz, seed);
        if (r < treeP && slope < 0.8) {
          const pineP = biome === 'snow' ? 0.85 : biome === 'jungle' ? 0.05 : 0.35;
          const type: ObjType = hash2(wx, wz, seed ^ 0x77) < pineP ? 'tree_pine' : 'tree_oak';
          const vr = hash2(wx, wz, seed ^ 0x44);
          let variant: string;
          if (type === 'tree_pine') variant = `pinetree_${1 + Math.floor(vr * 5)}`;
          else if (biome === 'jungle') {
            // Dense broadleaf canopy: willows and birches dominate.
            variant = vr < 0.55
              ? `willow_${1 + Math.floor(hash2(wx, wz, seed ^ 0x46) * 5)}`
              : vr < 0.8
                ? `birchtree_${1 + Math.floor(hash2(wx, wz, seed ^ 0x45) * 5)}`
                : `commontree_${1 + Math.floor(vr * 5)}`;
          }
          else if ((biome === 'grass' || biome === 'forest') && vr > 0.8) variant = `birchtree_${1 + Math.floor(hash2(wx, wz, seed ^ 0x45) * 5)}`;
          else variant = `commontree_${1 + Math.floor(vr * 5)}`;
          // Size variation: 8% saplings (0.5–0.75×), 7% giants (1.9–3.2×,
          // well above the player), the rest 0.7–1.7×.
          const sr = hash2(wx, wz, seed ^ 0x31);
          const size = sr < 0.08
            ? 0.5 + 0.25 * hash2(wx, wz, seed ^ 0x9d)
            : sr < 0.15
              ? 1.9 + 1.3 * hash2(wx, wz, seed ^ 0x9f)
              : 0.7 + 1.0 * hash2(wx, wz, seed ^ 0x9c);
          push(type, wx, h, wz, size, hash2(wx, wz, seed ^ 0x5d) * Math.PI * 2, variant);
          continue;
        }

        // Stone / metal / sulfur nodes.
        const stoneP = biome === 'rock' ? 0.05 : biome === 'desert' ? 0.012 : biome === 'jungle' ? 0.015 : 0.02;
        if (r >= treeP && r < treeP + stoneP) {
          push('stone', wx, h, wz, 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
          continue;
        }
        if (r >= treeP + stoneP && r < treeP + stoneP + 0.008) {
          push('metal', wx, h, wz, 0.9 + 0.4 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
          continue;
        }
        if (r >= treeP + stoneP + 0.008 && r < treeP + stoneP + 0.014) {
          push('sulfur', wx, h, wz, 0.8 + 0.4 * hash2(wx, wz, seed ^ 0x99), hash2(wx, wz, seed ^ 0x2a) * Math.PI * 2);
          continue;
        }

        // Boulders.
        if (hash2(wx, wz, seed ^ 0xb0) < (biome === 'rock' ? 0.03 : 0.004)) {
          push('boulder', wx, h, wz, 0.9 + 0.6 * hash2(wx, wz, seed ^ 0xb1), hash2(wx, wz, seed ^ 0xb2) * Math.PI * 2);
          continue;
        }

        // Stumps.
        if (hash2(wx, wz, seed ^ 0x57) < 0.008) {
          push('stump', wx, h, wz, 0.9 + 0.3 * hash2(wx, wz, seed ^ 0x58), hash2(wx, wz, seed ^ 0x59) * Math.PI * 2);
          continue;
        }

        // Hemp + bushes (green biomes; the jungle is the lushest).
        if (biome === 'grass' || biome === 'forest' || biome === 'jungle') {
          const lush = biome === 'jungle' ? 1.8 : 1;
          if (hash2(wx, wz, seed ^ 0x1e) < 0.012 * lush) {
            push('hemp', wx, h, wz, 0.9 + 0.3 * hash2(wx, wz, seed ^ 0x1f), hash2(wx, wz, seed ^ 0x1a) * Math.PI * 2);
            continue;
          }
          if (hash2(wx, wz, seed ^ 0x2b) < 0.015 * lush) {
            push('bush', wx, h, wz, 0.9 + 0.4 * hash2(wx, wz, seed ^ 0x2c), hash2(wx, wz, seed ^ 0x2d) * Math.PI * 2);
            continue;
          }
        }

        // Loot along roads.
        if (onRoad(wx, wz, seed) && hash2(wx, wz, seed ^ 0xbeef) < 0.09) {
          const lr = hash2(wx, wz, seed ^ 0xcafe);
          const type: ObjType = lr < 0.4 ? 'barrel' : lr < 0.7 ? 'crate' : lr < 0.9 ? 'milcrate' : 'ammo';
          push(type, wx, h, wz, 0.9 + 0.2 * hash2(wx, wz, seed ^ 0xc0), hash2(wx, wz, seed ^ 0xc1) * Math.PI * 2);
        }
      }
    }

    // Monuments (roadmap 1.5): stamp this chunk's share of every
    // overlapping monument's loot containers.
    for (const p of this.monumentPropsInChunk(cx, cz)) {
      if (p.kind !== 'loot') continue;
      push(p.type!, p.x, p.y, p.z, p.scale, p.rot);
    }
    return objs;
  }

  /** Every monument prop (structure + loot) inside this chunk's bounds.
   *  Monuments are deterministic, so each prop belongs to exactly one
   *  chunk no matter which chunk asks. */
  private monumentPropsInChunk(cx: number, cz: number): MonumentProp[] {
    const seed = this.seed;
    const x0 = cx * CHUNK, z0 = cz * CHUNK;
    const out: MonumentProp[] = [];
    for (const site of monumentSites(seed)) {
      for (const p of monumentLayout(site, seed)) {
        if (p.x < x0 || p.x >= x0 + CHUNK || p.z < z0 || p.z >= z0 + CHUNK) continue;
        out.push(p);
      }
    }
    return out;
  }

  private generateGrass(cx: number, cz: number): [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] {
    const out: [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] = [];
    if (this.chunkIsOcean(cx, cz)) return out;
    const seed = this.seed;
    const g1: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
    const g2: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
    const fern: { x: number; y: number; z: number; scale: number; rot: number }[] = [];

    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 32; j++) {
        const wx = cx * CHUNK + i * 2 + 1;
        const wz = cz * CHUNK + j * 2 + 1;
        const h = terrainHeight(wx, wz, seed);
        if (h < WATER_LEVEL + 0.3) continue;
        const biome = biomeAt(wx, wz, seed);
        let p = 0.45;
        if (biome === 'forest') p = 0.3;
        else if (biome === 'jungle') p = 0.62;
        else if (biome === 'desert') p = 0.06;
        else if (biome === 'snow') p = 0.12;
        else if (biome === 'rock') p = 0.05;
        const r = hash2(wx, wz, seed ^ 0x6a5);
        if (r < p) {
          const g = {
            x: wx, y: h, z: wz,
            scale: 0.7 + 0.7 * hash2(wx, wz, seed ^ 0x6b5),
            rot: hash2(wx, wz, seed ^ 0x6c5) * Math.PI * 2,
          };
          if (hash2(wx, wz, seed ^ 0x6d5) < 0.5) g1.push(g);
          else g2.push(g);
        }
        if (biome === 'forest' && hash2(wx, wz, seed ^ 0x6e5) < 0.05) {
          fern.push({
            x: wx, y: h, z: wz,
            scale: 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x6f5),
            rot: hash2(wx, wz, seed ^ 0x605) * Math.PI * 2,
          });
        }
        if (biome === 'jungle' && hash2(wx, wz, seed ^ 0x6e5) < 0.18) {
          fern.push({
            x: wx, y: h, z: wz,
            scale: 0.9 + 0.7 * hash2(wx, wz, seed ^ 0x6f5),
            rot: hash2(wx, wz, seed ^ 0x605) * Math.PI * 2,
          });
        }
      }
    }
    if (g1.length) out.push(['grass', g1]);
    if (g2.length) out.push(['grass_2', g2]);
    if (fern.length) out.push(['plant_1', fern]);
    return out;
  }

  /**
   * Non-interactive biome decoration on the 2 m grid (same cadence as
   * grass, hash-driven): flowers and shrubs in grass/forest, scattered
   * rock in desert/snow/rock, willows at the water's edge.
   */
  private generateDecoration(cx: number, cz: number): [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] {
    const lists = new Map<GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]>();
    if (this.chunkIsOcean(cx, cz)) return [];
    const seed = this.seed;
    const push = (model: GlbName, x: number, y: number, z: number, scale: number, rot: number): void => {
      let l = lists.get(model);
      if (!l) { l = []; lists.set(model, l); }
      l.push({ x, y, z, scale, rot });
    };

    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 32; j++) {
        const wx = cx * CHUNK + i * 2 + 1;
        const wz = cz * CHUNK + j * 2 + 1;
        const h = terrainHeight(wx, wz, seed);
        if (h < WATER_LEVEL + 0.3) continue;
        const biome = biomeAt(wx, wz, seed);
        const nearWater = Math.abs(h - WATER_LEVEL) < 2.5;
        const s = 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x7b5);
        const rot = hash2(wx, wz, seed ^ 0x7c5) * Math.PI * 2;
        const r = hash2(wx, wz, seed ^ 0x7a5);
        /** Hash-pick a model variant: `rock_1`..`rock_7`, etc. */
        const pick = (prefix: string, n: number, salt: number): GlbName =>
          `${prefix}${1 + Math.floor(hash2(wx, wz, seed ^ salt) * n)}` as GlbName;

        if (biome === 'grass') {
          if (r < 0.05) push('flowers', wx, h, wz, s, rot);
          else if (r < 0.08) push('bushberries_2', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.1) push('plant_3', wx, h, wz, s, rot);
          else if (r < 0.108) push('treestump_moss', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.116) push('bush_1', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.121) push('woodlog', wx, h, wz, 0.8 + 0.4 * s, rot);
        } else if (biome === 'forest') {
          if (r < 0.05) push('plant_2', wx, h, wz, s, rot);
          else if (r < 0.08) push('plant_3', wx, h, wz, s, rot);
          else if (r < 0.1) push('flowers', wx, h, wz, s, rot);
          else if (r < 0.11) push('rock_moss_1', wx, h, wz, 0.7 + 0.6 * s, rot);
          else if (r < 0.118) push('treestump_moss', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.126) push('bush_2', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.13) push('woodlog_moss', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.134) push(pick('commontree_dead_', 3, 0x7f1), wx, h, wz, 0.8 + 0.4 * s, rot);
        } else if (biome === 'jungle') {
          // Dense undergrowth: big leaves, berries, the odd flower.
          if (r < 0.1) push('plant_1', wx, h, wz, 1 + 0.6 * s, rot);
          else if (r < 0.18) push('plant_2', wx, h, wz, 1 + 0.5 * s, rot);
          else if (r < 0.24) push('plant_3', wx, h, wz, 0.9 + 0.5 * s, rot);
          else if (r < 0.28) push('bushberries_2', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.3) push('flowers', wx, h, wz, s, rot);
          else if (r < 0.31) push('treestump_moss', wx, h, wz, 0.7 + 0.5 * s, rot);
        } else if (biome === 'desert') {
          if (r < 0.015) push(pick('rock_', 7, 0x7b6), wx, h, wz, 0.6 + 0.7 * s, rot);
          else if (r < 0.024) push(pick('commontree_dead_', 3, 0x7f2), wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.032) push('woodlog', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.038) push('bush_1', wx, h, wz, 0.5 + 0.3 * s, rot);
        } else if (biome === 'snow') {
          if (r < 0.012) push(pick('rock_', 7, 0x7b6), wx, h, wz, 0.6 + 0.7 * s, rot);
          else if (r < 0.02) push('treestump', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.03) push('dead_pine_tree', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.036) push('sm_pine_tree', wx, h, wz, 0.6 + 0.4 * s, rot);
        } else if (biome === 'rock') {
          if (r < 0.03) push(pick('rock_moss_', 4, 0x7b6), wx, h, wz, 0.7 + 0.6 * s, rot);
          else if (r < 0.05) push(pick('rock_', 7, 0x7c6), wx, h, wz, 0.6 + 0.7 * s, rot);
          else if (r < 0.056) push('dead_pine_tree', wx, h, wz, 0.6 + 0.4 * s, rot);
        }

        // Willows line the water's edge in grass and forest.
        if ((biome === 'grass' || biome === 'forest' || biome === 'jungle') && nearWater && hash2(wx, wz, seed ^ 0x7d5) < 0.06) {
          push(pick('willow_', 5, 0x7e5), wx, h, wz, 0.8 + 0.5 * s, rot);
        } else if (nearWater && hash2(wx, wz, seed ^ 0x7d6) < 0.012) {
          // Driftwood and dead willows line every shore.
          if (hash2(wx, wz, seed ^ 0x7d7) < 0.5) push('woodlog', wx, h, wz, 0.8 + 0.5 * s, rot);
          else push(pick('willow_dead_', 2, 0x7d8), wx, h, wz, 0.8 + 0.4 * s, rot);
        }
      }
    }
    // Monument structures (tents, fences, fires, benches).
    for (const p of this.monumentPropsInChunk(cx, cz)) {
      if (p.kind !== 'struct' || !p.model) continue;
      push(p.model, p.x, p.y, p.z, p.scale, p.rot);
    }

    const out: [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] = [];
    for (const [model, list] of lists) if (list.length) out.push([model, list]);
    return out;
  }

  /** All harvestable objects within radius of (x, z). */
  objectsNear(x: number, z: number, r: number): WorldObject[] {
    const out: WorldObject[] = [];
    const ccx = Math.floor(x / CHUNK);
    const ccz = Math.floor(z / CHUNK);
    const span = Math.ceil(r / CHUNK) + 1;
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const c = this.chunks.get(this.key(ccx + dx, ccz + dz));
        if (!c) continue;
        for (const o of c.objects.values()) {
          if (Math.hypot(o.x - x, o.z - z) <= r) out.push(o);
        }
      }
    }
    out.push(...this.extraObjects);
    return out;
  }

  objectById(id: string): WorldObject | undefined {
    const [cx, cz] = id.split(':').map(Number);
    const c = this.chunks.get(this.key(cx, cz));
    if (c) {
      const o = c.objects.get(id);
      if (o) return o;
    }
    return this.extraObjects.find((o) => o.id === id);
  }

  /** Add a standalone (non-instanced) object, e.g. a grown sapling. */
  addExtraObject(o: WorldObject, mesh: THREE.Object3D): void {
    this.extraObjects.push(o);
    mesh.userData.objId = o.id;
    this.extraGroup.add(mesh);
  }

  // ---------------------------------------------------------------- placed

  placedKey(x: number, z: number, level = 0, edge = -1): string {
    // Level 0 full-cell pieces keep the legacy key so old saves load.
    return level === 0 && edge < 0 ? `${x}:${z}` : `${x}:${z}:${level}:${edge}`;
  }

  placedList(): Placed[] {
    return [...this.placed.values()];
  }

  placedAt(x: number, z: number, level = 0, edge = -1): Placed | undefined {
    return this.placed.get(this.placedKey(x, z, level, edge));
  }

  /** Every placed structure in a cell (any level/edge), or one level. */
  placedInCell(x: number, z: number, level?: number): Placed[] {
    const out: Placed[] = [];
    for (const p of this.placed.values()) {
      if (p.x !== x || p.z !== z) continue;
      if (level !== undefined && (p.level ?? 0) !== level) continue;
      out.push(p);
    }
    return out;
  }

  // BuildGrid: anchor-model queries (src/world/building.ts).
  hasFoundation(x: number, z: number, level: number): boolean {
    return this.placedInCell(x, z, level).some((p) => p.type === 'foundation');
  }

  hasWall(x: number, z: number, level: number, edge?: number): boolean {
    return this.placedInCell(x, z, level).some(
      (p) => (p.type === 'wall' || p.type === 'door') && (edge === undefined || (p.edge ?? -1) === edge),
    );
  }

  hasRoof(x: number, z: number, level: number): boolean {
    return this.placedInCell(x, z, level).some((p) => p.type === 'roof');
  }

  hasAny(x: number, z: number, level: number): boolean {
    return this.placedInCell(x, z, level).length > 0;
  }

  setPlaced(p: Placed): void {
    this.placed.set(p.id, p);
    const mesh = this.buildPlacedMesh(p);
    mesh.userData.placedId = p.id;
    this.placedGroup.add(mesh);
  }

  removePlaced(id: string): void {
    const p = this.placed.get(id);
    if (!p) return;
    this.placed.delete(id);
    for (const child of [...this.placedGroup.children]) {
      if (child.userData.placedId === id) {
        this.placedGroup.remove(child);
        child.traverse((o) => {
          if (o instanceof THREE.Mesh && !o.geometry.userData.shared) {
            o.geometry.dispose();
          }
        });
      }
    }
  }

  /**
   * Damage a placed structure. Returns true when this hit destroyed it
   * (the mesh is removed). Types without HP in PLACED_HP return false.
   */
  damagePlaced(p: Placed, dmg: number): boolean {
    const max = PLACED_HP[p.type];
    if (max === undefined) return false;
    const hp = (p.extra?.hp ?? max) - dmg;
    if (hp <= 0) {
      this.removePlaced(p.id);
      return true;
    }
    p.extra = { ...p.extra, hp };
    return false;
  }

  /** Rebuild the visible power cables: a sagging line per wire link,
   *  from node top to node top. Cheap to call on every link change. */
  setPowerCables(links: [string, string][]): void {
    for (const child of [...this.cableGroup.children]) {
      this.cableGroup.remove(child);
      if (child instanceof THREE.Line) child.geometry.dispose();
    }
    for (const [a, b] of links) {
      const pa = this.placed.get(a), pb = this.placed.get(b);
      if (!pa || !pb) continue;
      const pts: THREE.Vector3[] = [];
      const N = 12;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        pts.push(new THREE.Vector3(
          pa.x + 0.5 + (pb.x - pa.x) * t,
          pa.y + 1.0 + (pb.y - pa.y) * t - Math.sin(t * Math.PI) * 0.45,
          pa.z + 0.5 + (pb.z - pa.z) * t,
        ));
      }
      this.cableGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.cableMat));
    }
  }

  /** Refresh power visuals from placed state (throttle externally):
   *  battery cells fill with charge, the generator lamp shows fuel. */
  refreshPowerVisuals(batteryCapacity: number): void {
    for (const child of this.placedGroup.children) {
      const p = this.placed.get(child.userData.placedId as string);
      if (!p) continue;
      if (p.type === 'battery') {
        const charge = p.extra?.charge ?? 0;
        for (let i = 0; i < 4; i++) {
          const cell = child.getObjectByName('cell' + i);
          if (cell instanceof THREE.Mesh) {
            (cell.material as THREE.MeshBasicMaterial).color.setHex(
              charge >= (i + 1) * (batteryCapacity / 4) ? 0x6ee03a : 0x333a20,
            );
          }
        }
      } else if (p.type === 'generator') {
        const lamp = child.getObjectByName('lamp');
        if (lamp instanceof THREE.Mesh) {
          (lamp.material as THREE.MeshBasicMaterial).color.setHex(
            (p.extra?.fuel ?? 0) > 0 ? 0x40ff60 : 0x552222,
          );
        }
      }
    }
  }

  private buildPlacedMesh(p: Placed): THREE.Object3D {
    const g = new THREE.Group();
    const planks = this.placedMat('planks');
    const wood = this.placedMat('raw_wood');
    const rock = this.placedMat('rock');
    const x = p.x + 0.5;
    const z = p.z + 0.5;

    const box = (w: number, h: number, d: number, mat: THREE.Material, y: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.y = y;
      g.add(m);
      return m;
    };

    switch (p.type) {
      case 'foundation':
        box(1, 0.15, 1, planks, 0.075);
        break;
      case 'wall':
        box(1, 1.8, 0.18, planks, 0.9);
        break;
      case 'roof':
        box(1.04, 0.12, 1.04, planks, 0.06);
        break;
      case 'door':
        box(0.9, 1.8, 0.12, wood, 0.9);
        break;
      case 'campfire': {
        const pit = this.terrainAssets!.glb('campfire-pit');
        g.add(new THREE.Mesh(pit.geo, pit.mat));
        const flame = new THREE.Mesh(
          new THREE.ConeGeometry(0.12, 0.3, 6),
          new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9 }),
        );
        flame.position.y = 0.35;
        flame.name = 'flame';
        flame.visible = (p.extra?.lit ?? 0) > 0;
        g.add(flame);
        const light = new THREE.PointLight(0xff9030, (p.extra?.lit ?? 0) > 0 ? 6 : 0, 14, 1.6);
        light.position.y = 0.55;
        light.name = 'light';
        g.add(light);
        break;
      }
      case 'workbench1':
      case 'workbench2':
      case 'workbench3': {
        const wb = this.terrainAssets!.glb('workbench');
        g.add(new THREE.Mesh(wb.geo, wb.mat));
        const lvl = parseInt(p.type.slice(-1), 10);
        const tag = new THREE.Mesh(
          new THREE.BoxGeometry(0.3, 0.2, 0.05),
          new THREE.MeshStandardMaterial({ color: lvl === 1 ? 0x8899aa : lvl === 2 ? 0xaa8844 : 0x994444 }),
        );
        tag.position.set(0, 1.05, 0.42);
        g.add(tag);
        break;
      }
      case 'furnace':
        box(0.9, 1.0, 0.9, rock, 0.5);
        box(0.5, 0.3, 0.05, new THREE.MeshStandardMaterial({ color: 0x1a1a1a }), 0.35);
        break;
      case 'generator': {
        box(0.8, 0.55, 0.6, planks, 0.275);
        const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.5, 10), this.placedMat('rock'));
        coil.rotation.z = Math.PI / 2;
        coil.position.set(0, 0.7, 0);
        g.add(coil);
        const lamp = new THREE.Mesh(
          new THREE.SphereGeometry(0.07, 8, 8),
          new THREE.MeshBasicMaterial({ color: (p.extra?.fuel ?? 0) > 0 ? 0x40ff60 : 0x552222 }),
        );
        lamp.position.set(0.3, 0.62, 0.28);
        lamp.name = 'lamp';
        g.add(lamp);
        break;
      }
      case 'recycler': {
        box(0.9, 0.9, 0.9, rock, 0.45);
        box(0.45, 0.25, 0.05, new THREE.MeshStandardMaterial({ color: 0x101010 }), 0.6);
        const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.55, 10), this.placedMat('planks'));
        drum.position.set(-0.25, 0.55, -0.1);
        g.add(drum);
        break;
      }
      case 'battery': {
        // Metal cell bank: a housing with four charge cells that glow with
        // the stored charge (updated by the power tick).
        box(0.7, 0.5, 0.45, this.placedMat('planks'), 0.25);
        for (let i = 0; i < 4; i++) {
          const cell = new THREE.Mesh(
            new THREE.BoxGeometry(0.11, 0.3, 0.03),
            new THREE.MeshBasicMaterial({ color: 0x333a20 }),
          );
          cell.position.set(-0.24 + i * 0.16, 0.3, 0.24);
          cell.name = 'cell' + i;
          g.add(cell);
        }
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25, 6), this.placedMat('rock'));
        post.position.set(0.25, 0.6, -0.1);
        g.add(post);
        break;
      }
      case 'sapling': {
        const trunk = new THREE.Mesh(
          new THREE.CylinderGeometry(0.03, 0.05, 0.5, 5),
          this.barkMat,
        );
        trunk.position.y = 0.25;
        g.add(trunk);
        const top = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.22, 0),
          this.leafMat,
        );
        top.position.y = 0.55;
        g.add(top);
        break;
      }
      case 'crop_plot': {
        // Tilled soil with a small crop whose size follows growth.
        box(1, 0.12, 1, this.placedMat('dirt'), 0.06);
        const grow = p.extra?.grow ?? 0;
        const cropMat = new THREE.MeshStandardMaterial({ color: 0x6fae3a, roughness: 0.95 });
        const rows = 3;
        for (let i = 0; i < rows; i++) {
          const h = 0.12 + grow * 0.5;
          const stalk = new THREE.Mesh(new THREE.ConeGeometry(0.05, h, 5), cropMat);
          stalk.position.set(-0.26 + i * 0.26, 0.12 + h / 2, 0);
          g.add(stalk);
        }
        break;
      }
      case 'cow_pen':
      case 'sheep_pen': {
        const fence = this.terrainAssets!.glb('fence');
        for (let i = 0; i < 4; i++) {
          const f = new THREE.Mesh(fence.geo, fence.mat);
          f.scale.setScalar(0.28);
          const a = (i / 4) * Math.PI * 2;
          f.position.set(Math.cos(a) * 0.36, 0, Math.sin(a) * 0.36);
          f.rotation.y = a + Math.PI / 2;
          g.add(f);
        }
        const trough = box(0.5, 0.16, 0.18, planks, 0.08);
        trough.position.z = -0.3;
        const post = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.5, 0.12),
          new THREE.MeshStandardMaterial({ color: p.type === 'cow_pen' ? 0xd8c8b0 : 0xf0f0e8 }),
        );
        post.position.set(0.3, 0.25, 0.3);
        g.add(post);
        break;
      }
    }

    // Walls and doors sit on a cell EDGE; foundations/roofs fill the cell.
    const edge = p.edge ?? -1;
    let ox = 0;
    let oz = 0;
    if ((p.type === 'wall' || p.type === 'door') && edge >= 0) {
      if (edge === 0) oz = -0.41;
      else if (edge === 2) oz = 0.41;
      else if (edge === 1) { ox = 0.41; g.rotation.y = Math.PI / 2; }
      else { ox = -0.41; g.rotation.y = Math.PI / 2; }
    }
    g.position.set(x + ox, p.y, z + oz);
    g.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name !== 'flame') {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    return g;
  }

  /** A structure's real shape at the cell origin, for the placement ghost. */
  buildPreview(type: string, edge = -1): THREE.Object3D {
    return this.buildPlacedMesh({ id: 'preview', type, x: 0, y: 0, z: 0, level: 0, edge });
  }

  private placedMatCache = new Map<string, THREE.MeshStandardMaterial>();
  private placedMat(name: string): THREE.MeshStandardMaterial {
    let m = this.placedMatCache.get(name);
    if (!m) {
      const tex = new THREE.TextureLoader().load(`assets/textures/${name}_diffuse.jpg`);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
      this.placedMatCache.set(name, m);
    }
    return m;
  }

  /** Campfire burn-down + sapling growth. */
  updatePlaced(dt: number): void {
    for (const p of this.placed.values()) {
      if (p.type === 'campfire' && p.extra && (p.extra.lit ?? 0) > 0) {
        const newLit = Math.max(0, (p.extra.lit ?? 0) - dt / 600); // 10 min
        p.extra.lit = newLit;
        const mesh = this.placedGroup.children.find((c) => c.userData.placedId === p.id);
        if (mesh) {
          const flame = mesh.getObjectByName('flame');
          const light = mesh.getObjectByName('light') as THREE.PointLight | undefined;
          if (flame) flame.visible = newLit > 0;
          if (light) light.intensity = newLit > 0 ? 6 * (0.7 + 0.3 * Math.random()) : 0;
        }
      }
      if (p.type === 'sapling') {
        p.extra = p.extra ?? {};
        p.extra.grow = (p.extra.grow ?? 0) + dt / 180; // 3 min
        if (p.extra.grow >= 1) {
          this.growSapling(p);
        }
      }
    }
  }

  private growSapling(p: Placed): void {
    const x = p.x + 0.5;
    const z = p.z + 0.5;
    const y = this.heightAt(x, z);
    this.removePlaced(p.id);
    const id = `extra:${p.id}`;
    const obj: WorldObject = {
      id, type: 'tree_oak', x, y, z,
      radius: OBJ_RADIUS.tree_oak,
      hp: OBJ_HP.tree_oak, maxHp: OBJ_HP.tree_oak,
      scale: 1, rot: 0, inst: -1,
    };
    // Standalone tree mesh (GLB variant, instanced for the hide contract).
    const group = new THREE.Group();
    const geos = buildTreeInstances(
      [{ x, y, z, variant: 'commontree_1', scale: 1, rot: 0 }],
      this.terrainAssets!.glbs,
    );
    for (const m of geos.meshes) group.add(m);
    this.addExtraObject(obj, group);
  }

  /** True when a lit campfire is within reach of (x, z). */
  nearLitFire(x: number, z: number, r = 5): boolean {
    for (const p of this.placed.values()) {
      if (p.type === 'campfire' && (p.extra?.lit ?? 0) > 0 && Math.hypot(p.x - x, p.z - z) <= r) return true;
    }
    return false;
  }

  /** Relight a campfire (consumes wood at the call site). */
  relightCampfire(id: string): void {
    const p = this.placed.get(id);
    if (p && p.type === 'campfire') p.extra = { ...p.extra, lit: 1 };
  }

  // ---------------------------------------------------------------- raycast

  /**
   * Raycast against terrain (marched heightfield), objects (spheres)
   * and placed buildings (AABBs). Returns the nearest hit within maxDist.
   */
  raycast(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): Hit | null {
    let best: Hit | null = null;

    // Terrain: march, then bisect. The first sample sits behind the origin
    // and the last lands exactly on maxDist, so short substep raycasts
    // (arrow impact, <= 0.4 m) always bracket a crossing — a fixed march
    // step left a gap where an arrow could slip underground undetected.
    const step = 0.3;
    let prevD = -0.15;
    // Sample the ray at its true height behind the origin. A fixed oy - 0.01
    // bias misread steeply descending rays (arrows) as already below the
    // terrain, so the crossing was never seen as a transition and the arrow
    // slipped through.
    let prevBelow = oy - dy * 0.15 < this.heightAt(ox - dx * 0.15, oz - dz * 0.15);
    for (let d = Math.min(0.15, maxDist); ; d = Math.min(d + step, maxDist)) {
      const x = ox + dx * d;
      const y = oy + dy * d;
      const z = oz + dz * d;
      const below = y < this.heightAt(x, z);
      if (below && !prevBelow) {
        let lo = prevD;
        let hi = d;
        for (let i = 0; i < 6; i++) {
          const mid = (lo + hi) / 2;
          const my = oy + dy * mid;
          if (my < this.heightAt(ox + dx * mid, oz + dz * mid)) hi = mid;
          else lo = mid;
        }
        const hd = (lo + hi) / 2;
        const hx = ox + dx * hd;
        const hz = oz + dz * hd;
        const nrm = { x: 0, y: 1, z: 0 };
        this.normalAt(hx, hz, nrm);
        best = {
          kind: 'terrain',
          x: hx, y: this.heightAt(hx, hz), z: hz,
          nx: nrm.x, ny: nrm.y, nz: nrm.z,
          dist: hd,
        };
        break;
      }
      if (d >= maxDist) break;
      prevBelow = below;
      prevD = d;
    }

    // Objects: ray vs sphere.
    for (const o of this.objectsNear(ox, oz, maxDist + 4)) {
      if (o.hp <= 0) continue; // depleted: mesh hidden, not targetable
      const cx = o.x;
      const cy = o.y + o.radius * 0.8 * o.scale;
      const cz = o.z;
      // Scale-aware: giants are bigger to hit, saplings smaller.
      const r = o.radius * Math.min(1.6, Math.max(0.6, o.scale));
      const fx = ox - cx;
      const fy = oy - cy;
      const fz = oz - cz;
      const b = fx * dx + fy * dy + fz * dz;
      const c = fx * fx + fy * fy + fz * fz - r * r;
      const disc = b * b - c;
      if (disc < 0) continue;
      // c < 0: the eye is inside the sphere (standing right up against the
      // trunk) — the near root is negative, so clamp t to the minimum reach.
      const t = c < 0 ? 0.3 : Math.max(0.3, -b - Math.sqrt(disc));
      if (t > maxDist) continue;
      if (best && t > best.dist) continue;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      const nl = Math.hypot(px - cx, py - cy, pz - cz) || 1;
      best = {
        kind: 'object',
        x: px, y: py, z: pz,
        nx: (px - cx) / nl, ny: (py - cy) / nl, nz: (pz - cz) / nl,
        dist: t, obj: o,
      };
    }

    // Creatures: ray vs sphere (same scale-aware quadratic as objects).
    for (const c of this.creatures.values()) {
      if (c.hp <= 0) continue;
      const cx = c.x;
      const cy = c.y;
      const cz = c.z;
      const r = c.radius;
      const fx = ox - cx;
      const fy = oy - cy;
      const fz = oz - cz;
      const b = fx * dx + fy * dy + fz * dz;
      const cc = fx * fx + fy * fy + fz * fz - r * r;
      const disc = b * b - cc;
      if (disc < 0) continue;
      const t = cc < 0 ? 0.3 : Math.max(0.3, -b - Math.sqrt(disc));
      if (t > maxDist) continue;
      if (best && t > best.dist) continue;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      const nl = Math.hypot(px - cx, py - cy, pz - cz) || 1;
      best = {
        kind: 'creature',
        x: px, y: py, z: pz,
        nx: (px - cx) / nl, ny: (py - cy) / nl, nz: (pz - cz) / nl,
        dist: t, creature: c,
      };
    }

    // Placed: ray vs AABB.
    for (const p of this.placed.values()) {
      const h = this.placedHeight(p.type);
      let minx = p.x, maxx = p.x + 1;
      let minz = p.z, maxz = p.z + 1;
      const edge = p.edge ?? -1;
      // Walls/doors are a thin slab on one cell edge.
      if ((p.type === 'wall' || p.type === 'door') && edge >= 0) {
        if (edge === 0) maxz = p.z + 0.18;
        else if (edge === 2) minz = p.z + 0.82;
        else if (edge === 1) maxx = p.x + 0.18;
        else minx = p.x + 0.82;
      }
      const miny = p.y, maxy = p.y + h;
      let tmin = 0.3;
      let tmax = maxDist;
      let hitAxis = -1;
      let entry = -Infinity;
      const o = [ox, oy, oz];
      const d = [dx, dy, dz];
      const mn = [minx, miny, minz];
      const mx = [maxx, maxy, maxz];
      for (let i = 0; i < 3; i++) {
        if (Math.abs(d[i]) < 1e-8) {
          if (o[i] < mn[i] || o[i] > mx[i]) { tmin = Infinity; break; }
        } else {
          let t1 = (mn[i] - o[i]) / d[i];
          let t2 = (mx[i] - o[i]) / d[i];
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > entry) { entry = t1; hitAxis = i; } // true entry face
          tmin = Math.max(tmin, t1);
          tmax = Math.min(tmax, t2);
          if (tmin > tmax) { tmin = Infinity; break; }
        }
      }
      if (tmin === Infinity || tmin > maxDist) continue;
      if (best && tmin > best.dist) continue;
      const px = ox + dx * tmin;
      const py = oy + dy * tmin;
      const pz = oz + dz * tmin;
      const n = [0, 0, 0];
      n[hitAxis] = d[hitAxis] > 0 ? -1 : 1;
      best = {
        kind: 'placed',
        x: px, y: py, z: pz,
        nx: n[0], ny: n[1], nz: n[2],
        dist: tmin, placed: p,
      };
    }

    return best;
  }

  placedHeight(type: string): number {
    switch (type) {
      case 'wall':
      case 'door':
        return 1.8;
      case 'foundation':
        return 0.15;
      case 'roof':
        return 0.12;
      case 'campfire':
        return 0.5;
      case 'workbench1':
      case 'workbench2':
      case 'workbench3':
      case 'furnace':
      case 'recycler':
        return 1.0;
      case 'generator':
        return 0.8;
      case 'crop_plot':
        return 0.3;
      case 'cow_pen':
      case 'sheep_pen':
        return 1.0;
      case 'sapling':
        return 0.7;
      default:
        return 1;
    }
  }

  // ---------------------------------------------------------------- save

  savePlaced(): Placed[] {
    return [...this.placed.values()];
  }

  loadPlaced(list: Placed[]): void {
    for (const p of list) this.setPlaced(p);
  }

  saveExtra(): { x: number; y: number; z: number; scale: number; rot: number }[] {
    return this.extraObjects.map((o) => ({ x: o.x, y: o.y, z: o.z, scale: o.scale, rot: o.rot }));
  }

  loadExtra(
    list: { x: number; y: number; z: number; scale: number; rot: number }[],
  ): void {
    for (const e of list) {
      const id = `extra:load:${Math.round(e.x)}:${Math.round(e.z)}`;
      const obj: WorldObject = {
        id, type: 'tree_oak', x: e.x, y: e.y, z: e.z,
        radius: OBJ_RADIUS.tree_oak,
        hp: OBJ_HP.tree_oak, maxHp: OBJ_HP.tree_oak,
        scale: e.scale, rot: e.rot, inst: -1,
      };
      const group = new THREE.Group();
      const geos = buildTreeInstances(
        [{ x: e.x, y: e.y, z: e.z, variant: 'commontree_1', scale: e.scale, rot: e.rot }],
        this.terrainAssets!.glbs,
      );
      for (const m of geos.meshes) group.add(m);
      this.addExtraObject(obj, group);
    }
  }

  // ---------------------------------------------------------------- spawn

  /** Resolve the WorldDef spawn: dry land, gentle slope, not a desert. */
  findSpawn(): { x: number; y: number; z: number } {
    const def = worldFor(this.seed);
    const sx = Math.round(def.spawn.x);
    const sz = Math.round(def.spawn.z);
    const sh = this.heightAt(sx + 0.5, sz + 0.5);
    if (sh >= WATER_LEVEL + 1.5 && sh <= 30 && this.slopeAt(sx + 0.5, sz + 0.5) <= 0.5) {
      return { x: sx + 0.5, y: sh + 0.01, z: sz + 0.5 };
    }
    let fallback: { x: number; y: number; z: number } | null = null;
    for (let r = 0; r < 96; r += 4) {
      for (let dx = -r; dx <= r; dx += 4) {
        for (let dz = -r; dz <= r; dz += 4) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = sx + dx;
          const z = sz + dz;
          const h = this.heightAt(x, z);
          if (h < WATER_LEVEL + 1.5 || h > 30) continue;
          if (this.slopeAt(x, z) > 0.5) continue;
          const biome = biomeAt(x, z, this.seed);
          const spot = { x: x + 0.5, y: h + 0.01, z: z + 0.5 };
          if (biome === 'grass' || biome === 'forest') return spot;
          if (!fallback) fallback = spot;
        }
      }
    }
    return fallback ?? { x: sx + 0.5, y: this.heightAt(sx + 0.5, sz + 0.5), z: sz + 0.5 };
  }

  // The assets reference is set after construction (avoids circular init).
  private terrainAssets: Assets | null = null;
  setAssets(a: Assets): void {
    this.terrainAssets = a;
  }
}
