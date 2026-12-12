import * as THREE from 'three';
import { panelHit, radTown } from './radTown';
import type { DiveSite } from './diveSite';
import { markerMesh } from './diveMarker';
import { CHUNK, WATER_LEVEL, terrainHeight, terrainSlope, terrainNormal, biomeAt, shoreSandAt, Biome } from './terrain';
import { worldFor, landMaskAt } from './worldgen';
import { hash2, valueNoise2 } from './noise';
import { vehicleObstacleRadius } from '../game/vehicles';
import { placedFootprint } from '../game/movement';
import { buildTerrainGeometry, makeTerrainMaterial } from './meshing';
import {
  DamageKind, StructureMaterial,
  materialOf, resistedDamage, scaledHp,
} from './structureMaterials';
import { buildTreeInstances } from './vegetation';
import { ChunkBatcher, instanceVisible, type InstanceCull } from './batching';
import { TerrainPrefetch } from './TerrainPrefetch';
import { MONUMENT_MODELS } from './monuments';
import { Assets, GlbName, addLodFade, lodUniforms } from './assets';
import {
  ObjType, OBJ_HP, OBJ_RADIUS, generateChunkObjects, monumentPropsInChunk, findSpawn,
} from './gen';

export type { ObjType };
export { OBJ_RADIUS };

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

/** Layer seen only by the sun's shadow camera (shadow-only casters). */
export const SHADOW_ONLY_LAYER = 2;

/** Chunks of overlap before a far chunk returns to the near ring. */
const FAR_LOD_HYSTERESIS = 0.15;
/** Angular margin (tangent, ~10 degrees) kept around the frustum when culling
 *  individual instances. The detail batch rebuilds on a quantised view token
 *  (~6 degrees), so the margin guarantees nothing culled can enter the view
 *  before the next rebuild. */
const INSTANCE_CULL_TAN = 0.18;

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
    /** Structure material (stone/metal); missing = wood. */
    material?: StructureMaterial;
    lit?: number;
    grow?: number;
    hp?: number;
    /** Fuel seconds left (generator/recycler). */
    fuel?: number;
    /** Stored energy in kJ (battery, roadmap 1.3). */
    charge?: number;
    /** Snare trap: 1 while armed, the caught species and its rolled loot. */
    armed?: number;
    catch?: string;
    loot?: [string, number][];
    /** Crop plot: planted crop and harvest count. */
    seed?: string;
    harvests?: number;
    /** Livestock pen: animals, feed seconds and stored produce. */
    animals?: number;
    fed?: number;
    produce?: number;
    /** Livestock pen: seconds toward the next birth. */
    breed?: number;
    /** Door: swung open (collision and projectiles pass, the panel shows). */
    open?: boolean;
    /** Storage box: its 18 slots (solo; the server keeps counts). */
    box?: { slots: (string | null)[]; counts: number[] };
    /** Storage box: the player's name for it (sanitised, may be absent). */
    label?: string;
  };
}

/** Live creature reference, written by the CreatureManager each frame. */
export interface CreatureRef {
  id: string;
  /** Species id (e.g. 'horse'). */
  species: string;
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

/** Live vehicle reference, written by the Vehicles manager each frame
 *  (Naval Update) — the serializable shape the multiplayer lane ships. */
export interface VehicleRef {
  id: string;
  name: string;
  x: number;
  y: number; // waterline
  z: number;
  radius: number;
  /** Yaw in radians; forward = (-sin, -cos). */
  heading: number;
}

export interface Hit {
  kind: 'terrain' | 'object' | 'placed' | 'creature' | 'obstacle';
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
  /** Bounds of the detail layer, for chunk-level frustum culling of the batch. */
  detailSphere: THREE.Sphere | null;
  /** Terrain-following grass shell meshes (drawn only inside the detail ring). */
  shells: THREE.Mesh[];
  shellSphere: THREE.Sphere | null;
  /** Solid instanced layer (trees, props): drawn through the solid batches. */
  casters: THREE.InstancedMesh[];
  /** Bounds of the solid layer. */
  solidSphere: THREE.Sphere | null;
  /** True once the chunk left the near ring; it returns only after the
   *  hysteresis band, so the far-LOD swap cannot flicker at the boundary. */
  lodFar: boolean;
  dirty: boolean;
}

/** Max HP of destructible placed structures (types without an entry are
 *  indestructible for now). */
export const PLACED_HP: Record<string, number> = {
  foundation: 15, wall: 15, roof: 15, door: 10,
  campfire: 10, snare_trap: 8, workbench1: 30, workbench2: 40, workbench3: 50,
  furnace: 30, generator: 40, recycler: 30, battery: 25, sleeping_bag: 5, storage_box: 20,
};

const PROP_MODEL: Partial<Record<ObjType, GlbName>> = {
  stone: 'ph_rock_09',
  metal: 'ph_namaqualand_boulder_05',
  sulfur: 'ph_stone_01',
  boulder: 'ph_namaqualand_boulder_02',
  stump: 'ph_tree_stump_01',
  hemp: 'ph_nettle_plant',
  bush: 'bushberries_1',
  barrel: 'ph_barrel_01',
  crate: 'ph_wooden_crate_01',
  milcrate: 'ph_old_military_crate',
  ammo: 'ph_ammo_box',
};

/** Non-interactive biome decoration (instanced, never targetable).
 *  Includes the grass/fern models — without these the instanced grass
 *  layer silently skipped every lookup. */
const DECOR_MODELS: GlbName[] = [
  'grass', 'grass_2', 'grass_short', 'plant_1',
  'flowers', 'bushberries_2', 'treestump_moss', 'plant_3',
  'rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4',
  'rock_4', 'rock_5', 'rock_7',
  'willow_1', 'willow_2', 'willow_3', 'willow_4', 'willow_5',
  'commontree_dead_1', 'commontree_dead_2', 'commontree_dead_3',
  'dead_pine_tree', 'sm_pine_tree', 'willow_dead_1', 'willow_dead_2',
  'bush_1', 'bush_2', 'woodlog', 'woodlog_moss',
  // Realistic Poly Haven ground cover, rocks and dead wood.
  'ph_namaqualand_boulder_05', 'ph_stone_01', 'ph_rock_moss_set_01',
  'ph_namaqualand_boulder_02', 'ph_tree_stump_02', 'ph_dead_tree_trunk',
  'ph_dry_branches_medium_01', 'ph_fern_02', 'ph_shrub_02', 'ph_shrub_03',
  'ph_shrub_04', 'ph_dandelion_01', 'ph_shrub_sorrel_01',
  'ph_quiver_tree_02', 'ph_dead_quiver_trunk', 'ph_crystalline_iceplant',
  'ph_wild_rooibos_bush', 'ph_dead_quiver_branch_01',
];

/**
 * Palette family for a repeated solid prop, expressed as a multiplier of the
 * GLB material. Three families per prop kind (bleached / cool / mossy for
 * rock, fresh / deep / dry for greenery, fresh / weathered / rust for wood)
 * plus a brightness jitter, all deterministic in world space. The batcher
 * copies instance colours, so a chunk still draws one call per model with a
 * mixed palette. Ids, collision and loot are untouched.
 */
function propTint(type: ObjType, x: number, z: number, seed: number): THREE.Color | null {
  const family = Math.floor(hash2(x, z, seed ^ 0x9e1) * 3);
  const k = 0.9 + 0.25 * hash2(x, z, seed ^ 0x9e2);
  const mul = (r: number, g: number, b: number): THREE.Color => new THREE.Color(r * k, g * k, b * k);
  switch (type) {
    case 'stone': case 'boulder':
      return family === 0 ? mul(1.12, 1.03, 0.88) : family === 1 ? mul(0.84, 0.92, 1.12) : mul(0.88, 1.05, 0.88);
    case 'bush': case 'hemp':
      return family === 0 ? mul(1.12, 1.06, 0.72) : family === 1 ? mul(0.8, 1.06, 0.82) : mul(1.02, 0.88, 0.82);
    case 'barrel': case 'crate': case 'stump':
      return family === 0 ? mul(1.1, 0.95, 0.74) : family === 1 ? mul(0.82, 0.88, 0.94) : mul(1.06, 0.82, 0.68);
    case 'milcrate': case 'ammo':
      return family === 0 ? mul(0.95, 1.06, 0.8) : family === 1 ? mul(0.85, 0.86, 0.8) : mul(1.05, 0.95, 0.78);
    case 'metal':
      return new THREE.Color(0x7d8aa0).multiplyScalar(k);
    case 'sulfur':
      return new THREE.Color(0xc9b25a).multiplyScalar(k);
    default:
      return null;
  }
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class World {
  /** How far an opened door swings (95 degrees, so it never clips the wall). */
  private static readonly DOOR_SWING = Math.PI * 0.475;
  private annexGeo = new THREE.BoxGeometry(1, 1, 1);
  private annexMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  readonly seed: number;
  diveSite: DiveSite | null = null;
  readonly terrainMat: THREE.MeshStandardMaterial;

  private chunks = new Map<string, Chunk>();
  private placed = new Map<string, Placed>();
  private placedGroup = new THREE.Group();
  /** Door hinges, animated toward the open/closed state in updatePlaced. */
  private doorHinges = new Map<string, { hinge: THREE.Group; angle: number }>();
  /** Visible power cables (roadmap 1.3), rebuilt when links change. */
  private cableGroup = new THREE.Group();
  private cableMat = new THREE.LineBasicMaterial({ color: 0x9a6a2a });
  private extraObjects: WorldObject[] = [];
  private extraGroup = new THREE.Group();

  /** Cross-chunk instance batches (see batching.ts). */
  private batchRoot = new THREE.Group();
  private detailBatch = new ChunkBatcher(this.batchRoot, { castShadow: false, receiveShadow: true });
  /** Solid layer near the player and on screen: drawn, casts shadows. */
  private nearBatch = new ChunkBatcher(this.batchRoot, { castShadow: true, receiveShadow: true });
  /** Solid layer near the player but off screen: shadow pass only (layer
   *  SHADOW_ONLY_LAYER), so trees behind the camera still shade the view
   *  without being drawn in the main pass. */
  private shadowOnlyBatch = new ChunkBatcher(this.batchRoot, {
    castShadow: true, receiveShadow: false, layer: SHADOW_ONLY_LAYER,
  });
  /** Solid layer past the shadow radius: frustum-culled, no shadows. Alpha-cut
   *  vegetation draws its far-LOD index here (see farGeometryFor). */
  private farBatch = new ChunkBatcher(this.batchRoot, {
    castShadow: false, receiveShadow: true, geometry: (src) => this.farGeometryFor(src),
  });
  /** Bumped when chunks load/unload or an instance is hidden. */
  private chunkVersion = 0;
  /** The cull contexts the batches were last rebuilt with, cloned so they do
   *  not follow the live frustums. Read by tools/batch-test.cjs. */
  detailCull: InstanceCull | null = null;
  nearCull: InstanceCull | null = null;
  shadowCull: InstanceCull | null = null;
  /** Off-thread terrain builds for chunks about to stream in (Game turns it
   *  on; the menu backdrop and headless harnesses build in place). */
  terrainPrefetch: TerrainPrefetch | null = null;

  /** Per-instance culling switches (frame-breakdown A/B, tests). */
  detailCullEnabled = true;
  solidCullEnabled = true;

  /** Live creatures (fauna layer) — filled by the CreatureManager. */
  creatures = new Map<string, CreatureRef>();

  /** Live vehicles (Naval Update) — filled by the Vehicles manager. */
  vehicles = new Map<string, VehicleRef>();

  /** Object id raycasts skip: the hull the local player is riding (the eye
   *  sits inside its hit sphere, so it would swallow every shot). */
  raycastIgnore: string | null = null;

  /** Depleted/damaged object hp overrides (from save). */
  objHp: Record<string, number> = {};
  /** Rolled but unclaimed stacks in fixed containers, keyed by the same
   * deterministic ID as objHp so chunk unloads do not discard the contents. */
  containerRemainders: Record<string, [string, number][]> = {};

  // shared materials
  private barkMat: THREE.MeshStandardMaterial;
  private leafMat: THREE.MeshStandardMaterial;
  private propMats = new Map<string, THREE.Material | THREE.Material[]>();
  private propGeos = new Map<string, THREE.BufferGeometry>();
  /** Dithered grass-shell material, shared by every chunk. */
  private shellMat: THREE.MeshLambertMaterial;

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
    // Grass shells: front-facing only, so from below they never ceiling the
    // view. The screen-door dither thins each higher ring without blending.
    this.shellMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.FrontSide, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.shellMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float shellAlpha; varying float vShellAlpha; varying vec3 vShellPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n vShellAlpha = shellAlpha; vShellPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vShellAlpha; varying vec3 vShellPos;')
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        float shellDist = distance(vShellPos, cameraPosition);
        float shellFade = smoothstep(8.0, 24.0, shellDist) * (1.0 - smoothstep(105.0, 132.0, shellDist));
        float shellGrain = 0.6 + 0.4 * fract(sin(dot(floor(vShellPos.xz * 3.0), vec2(127.1, 311.7))) * 43758.5453);
        gl_FragColor.a *= vShellAlpha * shellGrain * shellFade;`);
    };

    // Prop geometry/materials from the GLB catalog (harvestable + decor
    // + monument structures).
    for (const name of new Set([...Object.values(PROP_MODEL), ...DECOR_MODELS, ...MONUMENT_MODELS])) {
      const gm = assets.glb(name);
      this.propGeos.set(name, gm.geo);
      this.propMats.set(name, gm.mat);
    }
    // Detail-ring foliage fades at the ring boundary exactly like grass. The
    // materials stay the shared originals: a per-vertex detailMask marks the
    // geometry that belongs to the detail layer, so solid trees and props
    // (same materials) keep their opacity and draw order.
    const solidModels = new Set(Object.values(PROP_MODEL));
    for (const name of DECOR_MODELS) {
      if (solidModels.has(name)) continue;   // geometry is also drawn as a solid prop
      const gm = assets.glb(name);
      if (!gm.geo.getAttribute('detailMask')) {
        gm.geo.setAttribute('detailMask', new THREE.BufferAttribute(new Float32Array(gm.geo.attributes.position.count).fill(1), 1));
      }
      for (const m of Array.isArray(gm.mat) ? gm.mat : [gm.mat]) {
        if (m instanceof THREE.MeshStandardMaterial) addLodFade(m);
      }
    }

    this.placedGroup.add(this.cableGroup);
    scene.add(this.placedGroup);
    scene.add(this.extraGroup);
    this.batchRoot.name = 'chunk-batches';
    scene.add(this.batchRoot);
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
   * Rebuild the cross-chunk batches for this frame's view. Draw calls drop
   * from one per model per chunk to one per model per batch.
   *
   *  - detail (grass, decoration): chunks within `detailR` and in the frustum
   *  - near solid (trees, props): chunks within `shadowR` in the frustum
   *  - shadow-only solid: chunks within `shadowR` outside the frustum; on
   *    SHADOW_ONLY_LAYER so they cast shadows into view but are not drawn
   *  - far solid: chunks past `shadowR`, in the frustum, no shadows, drawn
   *    with the far-LOD index for alpha-cut vegetation. A chunk returns to
   *    the near ring only `FAR_LOD_HYSTERESIS` chunks inside the boundary.
   *
   * Each batch only re-copies when its chunk set (or a hidden instance)
   * changes, so a still camera costs a signature string per frame.
   */
  /**
   * True when chunk (cx,cz) is inside the detail ring for a view at (px,pz).
   * Distance is measured to the nearest point of the chunk square, so a chunk
   * enters and leaves exactly at `detailR` instead of at a jagged chunk-centre
   * edge (which used to pop detail as close as ~64 m). Shared with
   * tools/batch-test.cjs so the parity check follows the same selection.
   */
  detailInRing(cx: number, cz: number, px: number, pz: number, detailR: number): boolean {
    const rx = Math.max(0, Math.abs(px / CHUNK - (cx + 0.5)) - 0.5);
    const rz = Math.max(0, Math.abs(pz / CHUNK - (cz + 0.5)) - 0.5);
    return rx * rx + rz * rz <= detailR * detailR;
  }

  /**
   * Far-LOD geometry for a solid source: alpha-cut vegetation past the near
   * ring draws a decimated index (assets.buildFarGeometry), everything else
   * keeps the source mesh. Shared with tools/batch-test.cjs so parity is
   * checked against what production actually draws.
   */
  farGeometryFor(src: THREE.InstancedMesh): THREE.BufferGeometry | undefined {
    const model = src.userData.model;
    return model ? this.terrainAssets?.glb(model)?.farGeo : undefined;
  }

  updateBatches(pcx: number, pcz: number, detailR: number, shadowR: number, frustum: THREE.Frustum,
    px = pcx * CHUNK + CHUNK / 2, pz = pcz * CHUNK + CHUNK / 2,
    view?: { eye: THREE.Vector3; token: string; shadowFrustum?: THREE.Frustum }): void {
    const detail: THREE.InstancedMesh[] = [];
    const near: THREE.InstancedMesh[] = [];
    const hidden: THREE.InstancedMesh[] = [];
    const far: THREE.InstancedMesh[] = [];
    const v = `${this.chunkVersion}|`;
    let sigD = v, sigN = v, sigH = v, sigF = v;
    // Per-instance culling for the detail layer (grass, decoration): it never
    // casts shadows, so an off-screen instance can be dropped outright. The
    // solid layers keep every instance: a culled caster would lose its shadow.
    // Past the detail fade end an instance contributes no fragment at all
    // (the shader discards it), so the same pass cuts it by distance.
    const fadeEnd = lodUniforms.uLodFadeEnd.value;
    const cull = view && this.detailCullEnabled
      ? { frustum, eye: view.eye, tanMargin: INSTANCE_CULL_TAN,
        maxDist: lodUniforms.uLodDither.value > 0.5 ? fadeEnd : undefined }
      : undefined;
    // Solid layers draw in the view and cast into the shadow camera: an
    // instance outside EITHER can be dropped, inside either must stay.
    const solidCull = view?.shadowFrustum && this.solidCullEnabled
      ? { frustum, eye: view.eye, tanMargin: INSTANCE_CULL_TAN, also: view.shadowFrustum }
      : undefined;
    const sR2 = shadowR * shadowR;
    // A chunk returns to the near ring only this far inside the boundary, so
    // a view hovering on the edge cannot swap the LOD every frame.
    const exitR2 = Math.max(0, shadowR - FAR_LOD_HYSTERESIS) ** 2;
    for (const c of this.chunks.values()) {
      const d2 = (c.cx - pcx) * (c.cx - pcx) + (c.cz - pcz) * (c.cz - pcz);
      if (!c.lodFar && d2 > sR2) c.lodFar = true;
      else if (c.lodFar && d2 < exitR2) c.lodFar = false;
      const inDetailRing = this.detailInRing(c.cx, c.cz, px, pz, detailR);
      const key = `${c.cx},${c.cz};`;
      if (c.detailSphere && inDetailRing && frustum.intersectsSphere(c.detailSphere)) {
        detail.push(...c.detail); sigD += key;
      }
      const shellsOn = inDetailRing && !!c.shellSphere && frustum.intersectsSphere(c.shellSphere);
      for (const m of c.shells) m.visible = shellsOn;
      if (!c.solidSphere) continue;
      const inView = frustum.intersectsSphere(c.solidSphere);
      if (c.lodFar) {
        if (inView) { far.push(...c.casters); sigF += key; }
      } else if (inView) { near.push(...c.casters); sigN += key; }
      else { hidden.push(...c.casters); sigH += key; }
    }
    const rebuilt = this.detailBatch.update(
      view ? `${sigD}|${view.token}|${this.detailCullEnabled ? 1 : 0}|${fadeEnd}|${lodUniforms.uLodDither.value}` : sigD,
      detail, cull);
    if (rebuilt) {
      this.detailCull = cull
        ? { ...cull, frustum: frustum.clone(), eye: view!.eye }
        : null;
    }
    const nearRebuilt = this.nearBatch.update(
      solidCull ? `${sigN}|${view!.token}|${this.solidCullEnabled ? 1 : 0}` : sigN, near, solidCull);
    const hiddenRebuilt = this.shadowOnlyBatch.update(
      solidCull ? `${sigH}|${view!.token}|${this.solidCullEnabled ? 1 : 0}` : sigH, hidden, solidCull);
    const solidSnapshot = solidCull
      ? () => ({ ...solidCull, frustum: frustum.clone(), also: view!.shadowFrustum!.clone(), eye: view!.eye })
      : () => null;
    if (nearRebuilt) this.nearCull = solidSnapshot();
    if (hiddenRebuilt) this.shadowCull = solidSnapshot();
    this.farBatch.update(sigF, far);
  }

  /** Test hook: the same per-instance cull production applied to a batch at
   *  its last rebuild, so tools/batch-test.cjs checks the real rule. */
  instanceCulled(m: THREE.InstancedMesh, i: number, layer: 'detail' | 'near' | 'shadow' = 'detail'): boolean {
    const cull = layer === 'detail' ? this.detailCull : layer === 'near' ? this.nearCull : this.shadowCull;
    return !!cull && !instanceVisible(m, i, cull);
  }

  entries(): IterableIterator<Chunk> {
    return this.chunks.values();
  }

  /** Generate + build a chunk (terrain mesh, objects, instances). */
  ensureChunk(cx: number, cz: number, scene: THREE.Scene): Chunk {
    const k = this.key(cx, cz);
    let c = this.chunks.get(k);
    if (c) return c;

    c = { cx, cz, mesh: null, group: new THREE.Group(), objects: new Map(), detail: [], detailSphere: null, shells: [], shellSphere: null, casters: [], solidSphere: null, lodFar: false, dirty: false };

    const geo = buildTerrainGeometry(cx, cz, this.seed, this.terrainAssets!, this.terrainPrefetch?.take(cx, cz));
    c.mesh = new THREE.Mesh(geo, this.terrainMat);
    c.mesh.receiveShadow = true;
    scene.add(c.mesh);

    const objects = this.generateObjects(cx, cz);
    const dive = this.diveSite;
    if (dive && dive.cx === cx && dive.cz === cz) {
      c.group.add(markerMesh(dive));
      if (this.objHp[dive.id] !== 0) objects.push({ id: dive.id, type: 'milcrate', x: dive.x, y: dive.y, z: dive.z,
        radius: OBJ_RADIUS.milcrate, hp: 1, maxHp: 1, scale: 1.2, rot: 0, inst: -1 });
    }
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
    c.casters.push(...treeData.meshes);
    treeObjs.forEach((o, i) => {
      o.hide = treeData.hide(i);
      // Without the index, deplete() fell through to removeObject() and a
      // felled tree stayed visible until its chunk reloaded.
      o.inst = treeData.index(i);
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
        const tint = propTint(type, o.x, o.z, this.seed);
        if (tint) im.setColorAt(i, tint);
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      c.group.add(im);
      c.casters.push(im);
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
        // Shore trees (the palm stand-in: no palm model is in the catalog)
        // get the same three-family palette as the solid props.
        if (model.startsWith('willow')) {
          const f = Math.floor(hash2(g.x, g.z, this.seed ^ 0x9e5) * 3);
          const k = 0.82 + 0.32 * hash2(g.x, g.z, this.seed ^ 0x9e6);
          const t: [number, number, number] = f === 0 ? [1.08, 1.0, 0.78] : f === 1 ? [0.85, 1.08, 0.85] : [0.88, 0.95, 1.12];
          im.setColorAt(i, new THREE.Color(t[0] * k, t[1] * k, t[2] * k));
        }
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      c.group.add(im);
      c.detail.push(im);
    }

    // Per-chunk meshes are sources only; the batches draw them.
    const panels = radTown(this.seed)?.panels.filter(p => Math.floor(p.x / CHUNK) === cx && Math.floor(p.z / CHUNK) === cz);
    if (panels?.length) {
      const im = new THREE.InstancedMesh(this.annexGeo, this.annexMat, panels.length);
      im.userData = { kind: 'structure', model: 'annex-panel' };
      im.receiveShadow = true;
      panels.forEach((p, i) => {
        im.setMatrixAt(i, new THREE.Matrix4().makeScale(p.w, p.h, p.d).setPosition(p.x, p.y + p.h / 2, p.z));
        im.setColorAt(i, new THREE.Color(p.color));
      });
      c.group.add(im);
      c.casters.push(im);
    }
    const bounds = (list: THREE.InstancedMesh[]): THREE.Sphere | null => {
      let out: THREE.Sphere | null = null;
      for (const m of list) {
        m.visible = false;
        if (m.count === 0) continue;
        m.computeBoundingSphere();
        const bs = m.boundingSphere!;
        if (!out) out = bs.clone();
        else out.union(bs);
      }
      return out;
    };
    c.detailSphere = bounds(c.detail);
    c.solidSphere = bounds(c.casters);
    const shell = this.buildShells(cx, cz);
    if (shell) {
      c.group.add(shell);
      c.shells.push(shell);
      c.shellSphere = shell.geometry.boundingSphere;
    }

    scene.add(c.group);
    this.chunks.set(k, c);
    this.chunkVersion++;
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
    for (const m of c.shells) m.geometry.dispose();
    scene.remove(c.group);
    c.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
    this.chunks.delete(this.key(cx, cz));
    this.chunkVersion++;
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
    this.chunkVersion++; // re-copy the batches without this instance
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
        // Catalog geometries are shared (userData.shared): disposing them
        // here would free the GPU buffers every other user still renders.
        else if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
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
    return generateChunkObjects(this.seed, cx, cz, this.objHp).map((o) => ({
      ...o,
      inst: -1,
    }));
  }


  /** Shared cover density for the near blades and the shell rings. */
  private grassDensity(x: number, z: number, biome: Biome): number {
    const patch = valueNoise2(x * 0.105, z * 0.105, this.seed ^ 0x765);
    let p = 0.6 + 0.38 * patch;
    if (biome === 'forest') p = 0.3;
    else if (biome === 'jungle') p = 0.62;
    else if (biome === 'desert') p = 0.06;
    else if (biome === 'snow') p = 0.12;
    else if (biome === 'rock') p = 0.05;
    return p;
  }

  /** Three terrain-following shell rings with the same patch density and
   *  colour as the near blades. Front faces only; the material dithers. */
  private buildShells(cx: number, cz: number): THREE.Mesh | null {
    if (this.chunkIsOcean(cx, cz)) return null;
    const step = 8, n = CHUNK / step + 1;
    const x0 = cx * CHUNK, z0 = cz * CHUNK;
    const seed = this.seed;
    const heights = new Float32Array(n * n);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      heights[iz * n + ix] = terrainHeight(x0 + ix * step, z0 + iz * step, seed);
    }
    const pos: number[] = [], col: number[] = [], alpha: number[] = [], idx: number[] = [];
    const color = new THREE.Color();
    const layers = [0.10, 0.22, 0.36];
    layers.forEach((lift, layer) => {
      const start = pos.length / 3;
      for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
        const x = x0 + ix * step, z = z0 + iz * step, h = heights[iz * n + ix];
        let a = 0;
        if (h >= WATER_LEVEL + 0.3 && shoreSandAt(x, z, seed) <= 0.5) {
          const cover = this.grassDensity(x, z, biomeAt(x, z, seed));
          a = smoothstep(0.25, 0.75, cover) * (1 - layer * 0.2) * 0.3
            * (0.55 + 0.45 * valueNoise2(x * 0.31, z * 0.31, seed ^ 0x7e3));
          if (h < WATER_LEVEL + 0.8) a *= 0.35;
        }
        pos.push(x, h + lift, z);
        alpha.push(a);
        const tint = valueNoise2(x * 0.02, z * 0.02, seed ^ 0x7e0);
        const v = hash2(x, z, seed ^ 0x7e1);
        color.setHex(0xa6c05c).multiplyScalar(0.8 + 0.25 * v);
        color.r *= 0.82 + 0.3 * tint + 0.1 * v;
        color.g *= 1 + 0.06 * (1 - tint);
        color.b *= 0.74 + 0.22 * (1 - tint) + 0.08 * (1 - v);
        col.push(color.r, color.g, color.b);
      }
      for (let iz = 0; iz < n - 1; iz++) for (let ix = 0; ix < n - 1; ix++) {
        const a = start + iz * n + ix, b = a + 1, c = a + n, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    });
    if (!alpha.some((a) => a > 0.02)) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('shellAlpha', new THREE.Float32BufferAttribute(alpha, 1));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.shellMat);
    mesh.receiveShadow = true;
    mesh.visible = false;
    mesh.userData.kind = 'shell';
    return mesh;
  }

  private generateGrass(cx: number, cz: number): [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] {
    const out: [GlbName, { x: number; y: number; z: number; scale: number; rot: number }[]][] = [];
    if (this.chunkIsOcean(cx, cz)) return out;
    const seed = this.seed;
    const g1: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
    const g2: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
    const gs: { x: number; y: number; z: number; scale: number; rot: number }[] = [];
    const fern: { x: number; y: number; z: number; scale: number; rot: number }[] = [];

    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 32; j++) {
        const gx = cx * CHUNK + i * 2 + 1, gz = cz * CHUNK + j * 2 + 1;
        const wx = gx + (hash2(gx,gz,seed ^ 0x48) - 0.5) * 1.6;
        const wz = gz + (hash2(gx,gz,seed ^ 0x49) - 0.5) * 1.6;
        const h = terrainHeight(wx, wz, seed);
        if (h < WATER_LEVEL + 0.3) continue;
        if (shoreSandAt(wx, wz, seed) > 0.5) continue;
        const biome = biomeAt(wx, wz, seed);
        // Coherent pockets of dense cover separated by walkable-looking gaps.
        const p = this.grassDensity(wx, wz, biome);
        const r = hash2(wx, wz, seed ^ 0x6a5);
        if (r < p) {
          const kind = hash2(wx, wz, seed ^ 0x6d5);
          const g = {
            x: wx, y: h, z: wz,
            scale: kind < 0.5
              ? 1.1 + 0.55 * hash2(wx, wz, seed ^ 0x6b5)
              : 1.0 + 0.5 * hash2(wx, wz, seed ^ 0x6b5),
            rot: hash2(wx, wz, seed ^ 0x6c5) * Math.PI * 2,
          };
          if (kind < 0.55) {
            gs.push(g);
            // A second, smaller tuft layers the sward instead of leaving
            // one silhouette to carry the whole cell.
            if (hash2(wx, wz, seed ^ 0x6f6) < 0.5) {
              gs.push({ ...g,
                x: wx + (hash2(wx, wz, seed ^ 0x6f7) - 0.5) * 1.2,
                z: wz + (hash2(wx, wz, seed ^ 0x6f8) - 0.5) * 1.2,
                scale: g.scale * (0.55 + 0.25 * hash2(wx, wz, seed ^ 0x6f9)),
                rot: g.rot + 1.9 });
            }
          }
          else if (kind < 0.85) g1.push(g);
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
    if (gs.length) out.push(['grass_short', gs]);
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
        const beach = shoreSandAt(wx, wz, seed) > 0.5;
        const s = 0.8 + 0.5 * hash2(wx, wz, seed ^ 0x7b5);
        const rot = hash2(wx, wz, seed ^ 0x7c5) * Math.PI * 2;
        const r = hash2(wx, wz, seed ^ 0x7a5);
        // 8 m patch mask: flowers and ferns cluster instead of dotting evenly.
        const patch = hash2(Math.floor(wx / 8), Math.floor(wz / 8), seed ^ 0x91a);
        /** Hash-pick a model variant: `rock_1`..`rock_7`, etc. */
        const pick = (prefix: string, n: number, salt: number): GlbName =>
          `${prefix}${1 + Math.floor(hash2(wx, wz, seed ^ salt) * n)}` as GlbName;

        if (beach) {
          // Bare sand gets its own quiet band: pebbles, wrack and dune grass.
          if (r < 0.014) push('ph_stone_01', wx, h - 0.02, wz, 0.12 + 0.12 * s, rot);
          else if (r < 0.024) push('ph_dead_tree_trunk', wx, h, wz, 0.45 + 0.25 * s, rot);
          else if (r < 0.032) push('ph_dry_branches_medium_01', wx, h, wz, 0.4 + 0.2 * s, rot);
          else if (r < 0.095) push('grass_short', wx, h, wz, 0.5 + 0.4 * s, rot);
        } else if (biome === 'grass') {
          if (r < 0.035) push('ph_dandelion_01', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.05) push('flowers', wx, h, wz, s, rot);
          else if (r < 0.07) push('bushberries_2', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.09) push('ph_shrub_sorrel_01', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.105) push('plant_3', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.115) push('ph_shrub_03', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.119) push('ph_tree_stump_02', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.122) push('ph_dead_tree_trunk', wx, h, wz, 0.8 + 0.3 * s, rot);
          else if (r < 0.125) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.5 * s, rot);
          else if (r < 0.15) push('ph_stone_01', wx, h-0.025, wz, 0.19 + s*0.12, rot);
          else if (r < 0.167) push('ph_dry_branches_medium_01', wx, h, wz, 0.48 + s*0.2, rot);
          else if (r < 0.18) push('bush_1', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.189) push('woodlog', wx, h, wz, 0.5 + 0.3 * s, rot);
          else if (r < 0.197) push('ph_shrub_02', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.205 && patch > 0.45) push('flowers', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.21) push(pick('rock_moss_', 4, 0x7b6), wx, h, wz, 0.55 + 0.4 * s, rot);
        } else if (biome === 'forest') {
          if (r < 0.035) push('ph_fern_02', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.08) push('ph_shrub_04', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.095) push('ph_shrub_02', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.105) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.6 * s, rot);
          else if (r < 0.113) push('ph_tree_stump_02', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.121) push('ph_dead_tree_trunk', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.131) push('ph_dry_branches_medium_01', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.134) push(pick('commontree_dead_', 3, 0x7f1), wx, h, wz, 2.1 + 1.2 * s, rot);
          else if (r < 0.148) push('woodlog_moss', wx, h, wz, 0.55 + 0.3 * s, rot);
          else if (r < 0.16) push('bush_2', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.17) push('ph_shrub_03', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.176 && patch > 0.55) push('flowers', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.181) push(pick('rock_moss_', 4, 0x7f2), wx, h, wz, 0.55 + 0.4 * s, rot);
        } else if (biome === 'jungle') {
          // Dense undergrowth: big leaves, berries, ferns and rotting logs.
          if (r < 0.1) push('plant_1', wx, h, wz, 1 + 0.6 * s, rot);
          else if (r < 0.18) push('plant_2', wx, h, wz, 1 + 0.5 * s, rot);
          else if (r < 0.24) push('plant_3', wx, h, wz, 0.9 + 0.5 * s, rot);
          else if (r < 0.28) push('bushberries_2', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.3) push('flowers', wx, h, wz, s, rot);
          else if (r < 0.31) push('treestump_moss', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.345) push('ph_fern_02', wx, h, wz, 1 + 0.6 * s, rot);
          else if (r < 0.365) push('bush_1', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.38) push('woodlog_moss', wx, h, wz, 0.6 + 0.35 * s, rot);
          else if (r < 0.394) push('ph_shrub_04', wx, h, wz, 0.8 + 0.5 * s, rot);
          else if (r < 0.402) push(pick('rock_moss_', 4, 0x7f3), wx, h, wz, 0.55 + 0.45 * s, rot);
          else if (r < 0.407 && patch > 0.5) push('ph_crystalline_iceplant', wx, h, wz, 0.7 + 0.4 * s, rot);
        } else if (biome === 'desert') {
          // Succulent dune garden: quiver trees, dry brush, bright glasswort.
          if (r < 0.015) push('ph_namaqualand_boulder_02', wx, h, wz, 0.5 + 0.8 * s, rot);
          else if (r < 0.03) push('ph_wild_rooibos_bush', wx, h, wz, 0.6 + 0.5 * s, rot);
          else if (r < 0.042) push('ph_crystalline_iceplant', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.052) push('ph_dead_quiver_branch_01', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.06) push('ph_dry_branches_medium_01', wx, h, wz, 0.6 + 0.3 * s, rot);
          else if (r < 0.066) push('ph_quiver_tree_02', wx, h, wz, 0.7 + 0.5 * s, rot);
          else if (r < 0.071) push('ph_dead_quiver_trunk', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (r < 0.074) push('ph_stone_01', wx, h - 0.02, wz, 0.16 + 0.12 * s, rot);
        } else if (biome === 'snow') {
          // Boreal tundra: clustered small pines, frost succulents, grey stone.
          if (r < 0.02) push('sm_pine_tree', wx, h, wz, 1.8 + 0.8 * s, rot);
          else if (r < 0.03) push('dead_pine_tree', wx, h, wz, 2.1 + 1.0 * s, rot);
          else if (r < 0.038) push('ph_namaqualand_boulder_05', wx, h, wz, 0.6 + 0.8 * s, rot);
          else if (r < 0.045) push('ph_stone_01', wx, h - 0.02, wz, 0.18 + 0.12 * s, rot);
          else if (r < 0.05) push('ph_crystalline_iceplant', wx, h, wz, 0.6 + 0.4 * s, rot);
          else if (r < 0.054) push('ph_tree_stump_02', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (r < 0.06 && patch > 0.55) push('grass_short', wx, h, wz, 0.4 + 0.3 * s, rot);
        } else if (biome === 'rock') {
          // Lichen-crusted crags: moss mats, boulders, a few wind-bent pines.
          if (r < 0.03) push('ph_namaqualand_boulder_02', wx, h, wz, 0.5 + 0.7 * s, rot);
          else if (r < 0.06) push('ph_namaqualand_boulder_05', wx, h, wz, 0.6 + 0.8 * s, rot);
          else if (r < 0.085) push('ph_rock_moss_set_01', wx, h, wz, 0.6 + 0.6 * s, rot);
          else if (r < 0.1) push(pick('rock_moss_', 4, 0x7b6), wx, h, wz, 0.55 + 0.4 * s, rot);
          else if (r < 0.108) push('dead_pine_tree', wx, h, wz, 2.1 + 1.0 * s, rot);
          else if (r < 0.112) push('sm_pine_tree', wx, h, wz, 1.8 + 0.8 * s, rot);
          else if (r < 0.116) push('ph_stone_01', wx, h - 0.02, wz, 0.2 + 0.14 * s, rot);
        }

        // Willows line the water's edge in grass and forest.
        if (!beach && h > WATER_LEVEL + 1 && (biome === 'grass' || biome === 'forest' || biome === 'jungle') && nearWater && hash2(wx, wz, seed ^ 0x7d5) < 0.06) {
          push(pick('willow_', 5, 0x7e5), wx, h, wz, 0.8 + 0.5 * s, rot);
        } else if (nearWater && hash2(wx, wz, seed ^ 0x7d6) < 0.028) {
          // Driftwood, wrack and pebbles line every shore.
          const dr = hash2(wx, wz, seed ^ 0x7d7);
          if (dr < 0.3) push('ph_dead_tree_trunk', wx, h, wz, 0.7 + 0.4 * s, rot);
          else if (dr < 0.5) push('ph_dry_branches_medium_01', wx, h, wz, 0.8 + 0.4 * s, rot);
          else if (dr < 0.66) push('woodlog_moss', wx, h, wz, 0.5 + 0.3 * s, rot);
          else if (dr < 0.82) push('ph_stone_01', wx, h - 0.02, wz, 0.15 + 0.15 * s, rot);
          else push(pick('willow_dead_', 2, 0x7d8), wx, h, wz, 2.1 + 1.2 * s, rot);
        }
      }
    }
    // Monument structures (tents, fences, fires, benches).
    for (const p of monumentPropsInChunk(this.seed, cx, cz)) {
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
    // Standalone objects (grown saplings, airdrop crates, vehicle hulls)
    // honour the radius too: the world rafts are always present, and an
    // unfiltered list leaked them into every proximity query.
    for (const o of this.extraObjects) {
      if (Math.hypot(o.x - x, o.z - z) <= r) out.push(o);
    }
    return out;
  }

  /**
   * Obstacles for a land vehicle centred at (x, z): placed structures, tree
   * trunks, props and other hulls. The hull being driven is skipped so it
   * never collides with itself.
   */
  vehicleBlocked(x: number, z: number, radius: number, ignoreId?: string): boolean {
    return this.vehicleContact(x, z, radius, ignoreId) !== null;
  }

  /**
   * Push-out normal from the deepest obstacle overlapping a land vehicle at
   * (x, z), or null when it is clear. Round objects push radially; placed
   * cells push along the face with the smallest overlap, so a long wall
   * gives a consistent normal to slide along.
   */
  vehicleContact(x: number, z: number, radius: number, ignoreId?: string): { x: number; z: number } | null {
    const y = this.heightAt(x, z);
    let best: { x: number; z: number } | null = null;
    let bestDepth = 0;
    for (const p of this.placed.values()) {
      const h = this.placedHeight(p.type);
      if (y + 1.2 < p.y || y > p.y + h) continue;
      const dx = x - (p.x + 0.5), dz = z - (p.z + 0.5);
      const ox = 0.5 + radius - Math.abs(dx);
      const oz = 0.5 + radius - Math.abs(dz);
      if (ox <= 0 || oz <= 0) continue;
      const depth = Math.min(ox, oz);
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      best = ox < oz ? { x: Math.sign(dx) || 1, z: 0 } : { x: 0, z: Math.sign(dz) || 1 };
    }
    for (const o of this.objectsNear(x, z, radius + 4)) {
      if (o.id === ignoreId || o.hp <= 0) continue;
      const r = vehicleObstacleRadius(o);
      if (r === null) continue;
      const dx = x - o.x, dz = z - o.z;
      const d = Math.hypot(dx, dz);
      const depth = r + radius - d;
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      best = d > 1e-6 ? { x: dx / d, z: dz / d } : { x: 1, z: 0 };
    }
    return best;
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

  /** Key for a ground-cell deployable mounted on a foundation floor. It
   *  shares the cell with the foundation, so it needs its own namespace;
   *  the type is part of it so a fire and a bench can share one floor. */
  mountKey(x: number, z: number, level = 0, type = ''): string {
    return `${x}:${z}:mount:${level}:${type}`;
  }

  placedList(): Placed[] {
    return [...this.placed.values()];
  }

  placedAt(x: number, z: number, level = 0, edge = -1): Placed | undefined {
    return this.placed.get(this.placedKey(x, z, level, edge));
  }

  /** Base Y of the placed foundation at a cell/level (floor snapping). */
  foundationY(x: number, z: number, level: number): number | null {
    const p = this.placedAt(x, z, level);
    return p && p.type === 'foundation' ? p.y : null;
  }

  /** A deployable mounted on the foundation floor at (x, z, level). */
  mountAt(x: number, z: number, level = 0, type = ''): Placed | undefined {
    return this.placed.get(this.mountKey(x, z, level, type));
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
    if (p.type === 'door') {
      const hinge = mesh.getObjectByName('hinge') as THREE.Group | undefined;
      if (hinge) this.doorHinges.set(p.id, { hinge, angle: p.extra?.open ? 1 : 0 });
    }
  }

  /** Swing a door open or shut. Returns the new open state. */
  toggleDoor(p: Placed): boolean {
    const open = !p.extra?.open;
    p.extra = { ...p.extra, open };
    return open;
  }

  /** Is this door swung open? */
  doorOpen(p: Placed): boolean {
    return !!p.extra?.open;
  }

  /** Called before a placed structure is removed (a box spills its items). */
  onPlacedRemoved: ((p: Placed) => void) | null = null;

  removePlaced(id: string): void {
    const p = this.placed.get(id);
    if (!p) return;
    this.onPlacedRemoved?.(p);
    this.placed.delete(id);
    this.doorHinges.delete(id);
    // A foundation takes whatever is mounted on its floor with it, so no
    // campfire keeps hanging in the air.
    if (p.type === 'foundation') {
      const prefix = `${p.x}:${p.z}:mount:${p.level ?? 0}:`;
      for (const mountId of [...this.placed.keys()]) {
        if (mountId.startsWith(prefix)) this.removePlaced(mountId);
      }
    }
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
   * The material in `extra` scales both the HP pool and the damage taken.
   */
  damagePlaced(p: Placed, dmg: number, kind: DamageKind = 'bullet'): boolean {
    const base = PLACED_HP[p.type];
    if (base === undefined) return false;
    const material = materialOf(p.extra);
    const max = scaledHp(base, material);
    const hp = (p.extra?.hp ?? max) - resistedDamage(dmg, material, kind);
    if (hp <= 0) {
      this.removePlaced(p.id);
      return true;
    }
    p.extra = { ...p.extra, hp };
    return false;
  }

  /** Max HP of a placed structure for its type and material. */
  placedMaxHp(p: Placed): number {
    const base = PLACED_HP[p.type];
    return base === undefined ? 0 : scaledHp(base, materialOf(p.extra));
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
    // Material variants: stone reads as rock, metal as a dark steel shell.
    const material = materialOf(p.extra);
    const shell = material === 'stone' ? rock : material === 'metal' ? this.placedMat('metal') : planks;
    const doorMat = material === 'stone' ? rock : material === 'metal' ? this.placedMat('metal') : wood;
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
        box(1, 0.15, 1, shell, 0.075);
        break;
      case 'wall':
        box(1, 1.8, 0.18, shell, 0.9);
        break;
      case 'roof':
        box(1.04, 0.12, 1.04, shell, 0.06);
        break;
      case 'door': {
        // A real hinge on one side, so opening swings the panel instead of
        // making it vanish. The swing points into the cell (sign per edge).
        const hinge = new THREE.Group();
        hinge.name = 'hinge';
        hinge.position.x = -0.45;
        const panel = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.8, 0.12), doorMat);
        panel.position.set(0.45, 0.9, 0);
        hinge.add(panel);
        const edge = p.edge ?? -1;
        const swing = edge === 1 || edge === 2 ? 1 : -1;
        hinge.userData.swing = swing;
        hinge.rotation.y = swing * (p.extra?.open ? 1 : 0) * World.DOOR_SWING;
        g.add(hinge);
        break;
      }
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
      case 'sleeping_bag': {
        // A padded bag with a rolled pillow end.
        const cloth = new THREE.MeshStandardMaterial({ color: 0x4f6a3a, roughness: 0.95 });
        box(0.62, 0.08, 0.95, cloth, 0.04);
        const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.6, 8), cloth);
        roll.rotation.z = Math.PI / 2;
        roll.position.set(0, 0.1, -0.38);
        g.add(roll);
        break;
      }
      case 'snare_trap': {
        // A low ring of bent stakes with a cord noose.
        const wood = this.placedMat('wood');
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, 0.24, 5), wood);
          stake.position.set(Math.cos(a) * 0.28, 0.12, Math.sin(a) * 0.28);
          stake.rotation.z = Math.cos(a) * 0.4;
          stake.rotation.x = -Math.sin(a) * 0.4;
          g.add(stake);
        }
        const noose = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.01, 4, 14), wood);
        noose.rotation.x = Math.PI / 2;
        noose.position.y = 0.11;
        g.add(noose);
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
      case 'storage_box': {
        // Rust's wood storage box: a plank chest with a darker lid band
        // and an iron latch, so it reads apart from a workbench at a glance.
        box(0.9, 0.5, 0.6, planks, 0.25);
        box(0.92, 0.08, 0.62, this.placedMat('rock'), 0.52);
        const latch = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.03), new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.6, roughness: 0.5 }));
        latch.position.set(0, 0.42, 0.315);
        g.add(latch);
        break;
      }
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
      // Metal has no texture of its own: rock grain tinted to steel.
      const tex = new THREE.TextureLoader().load(`assets/textures/${name === 'metal' ? 'rock' : name}_diffuse.jpg`);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
      if (name === 'metal') {
        m.color.setHex(0x8d99a6);
        m.roughness = 0.35;
        m.metalness = 0.65;
      }
      this.placedMatCache.set(name, m);
    }
    return m;
  }

  /** Campfire burn-down, sapling growth and door swing. */
  updatePlaced(dt: number): void {
    for (const p of this.placed.values()) {
      if (p.type === 'door') {
        const d = this.doorHinges.get(p.id);
        if (d) {
          const target = p.extra?.open ? 1 : 0;
          if (d.angle !== target) {
            const step = Math.min(Math.abs(target - d.angle), dt * 4);
            d.angle += Math.sign(target - d.angle) * step;
            d.hinge.rotation.y = (d.hinge.userData.swing ?? -1) * d.angle * World.DOOR_SWING;
          }
        }
      }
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
    opts: { ignoreOpenDoors?: boolean; ignoreCreatures?: boolean; fromOrigin?: boolean } = {},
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
      if (o.id === this.raycastIgnore) continue; // the hull we are riding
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
      // Outside the sphere and pointing away from it: it is behind the
      // origin. Clamping its negative root to 0.3 used to report a tree at
      // your back as the nearest hit.
      if (c > 0 && b > 0) continue;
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
    // Sight lines between creatures and the player skip them.
    for (const c of opts.ignoreCreatures ? [] : this.creatures.values()) {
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
      if (cc > 0 && b > 0) continue; // behind the origin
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

    const annex = radTown(this.seed);
    if (annex && Math.abs(ox - annex.x) < maxDist + 35 && Math.abs(oz - annex.z) < maxDist + 35) {
      for (const panel of annex.panels) {
        const h = panelHit(panel, ox, oy, oz, dx, dy, dz, best?.dist ?? maxDist);
        if (h) best = { kind: 'obstacle', ...h, x: ox + dx * h.dist, y: oy + dy * h.dist, z: oz + dz * h.dist };
      }
    }

    // Placed: ray vs AABB.
    for (const p of this.placed.values()) {
      // Bullets and arrows fly through an open doorway; the aim ray keeps
      // the door so it can be closed.
      if (opts.ignoreOpenDoors && p.type === 'door' && p.extra?.open) continue;
      const h = this.placedHeight(p.type);
      // Walls/doors are a thin slab on one cell edge, the same box movement uses.
      const f = placedFootprint(p);
      const minx = f.minX, maxx = f.maxX, minz = f.minZ, maxz = f.maxZ;
      const miny = p.y, maxy = p.y + h;
      // The 0.3 m reach floor is for the eye; a projectile step starts at
      // the bullet, and a thin wall just ahead must not be skipped.
      let tmin = opts.fromOrigin ? 0 : 0.3;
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

  placedHeight(type: string, id?: number | string): number {
    // An opened door stops blocking movement, support and projectiles. The
    // aim ray calls this without an id, so an open door stays targetable
    // (otherwise E could never close it again).
    if (type === 'door' && id !== undefined && this.placed.get(String(id))?.extra?.open) return 0;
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
      case 'snare_trap':
      case 'sleeping_bag':
        return 0.15;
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
      case 'storage_box':
        return 0.6;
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
    // Only grown saplings persist here (loadExtra rebuilds them as oaks).
    // Airdrop crates and vehicle hulls are extra objects too, but they are
    // transient or re-derived from the seed: saving them would reload them
    // as phantom trees.
    return this.extraObjects
      .filter((o) => o.type === 'tree_oak')
      .map((o) => ({ x: o.x, y: o.y, z: o.z, scale: o.scale, rot: o.rot }));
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
    return findSpawn(this.seed);
  }

  // The assets reference is set after construction (avoids circular init).
  private terrainAssets: Assets | null = null;
  setAssets(a: Assets): void {
    this.terrainAssets = a;
  }
}
