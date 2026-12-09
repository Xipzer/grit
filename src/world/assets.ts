import * as THREE from 'three';
import { meadowGeometry } from './meadow';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';

/**
 * Loads the CC0 asset set from public/assets:
 *  - repeating diffuse and normal texture arrays for terrain splatting;
 *  - a curated GLB model catalog (Quaternius nature, Kenney Survival Kit
 *    originals, skywolf props, realistic firearms), each merged into a
 *    single normalized geometry ready for InstancedMesh or direct use.
 */

/**
 * Curated GLB catalog (all CC0). Names are the file names under
 * public/assets/models/ unless mapped to a subfolder below.
 */
export const GLB_NAMES = [
  // Quaternius Ultimate Nature — real-world scale, flat-color PBR.
  'commontree_1', 'commontree_2', 'commontree_3', 'commontree_4', 'commontree_5',
  'pinetree_1', 'pinetree_2', 'pinetree_3', 'pinetree_4', 'pinetree_5',
  'birchtree_1', 'birchtree_2', 'birchtree_3', 'birchtree_4', 'birchtree_5',
  'willow_1', 'willow_2', 'willow_3', 'willow_4', 'willow_5',
  'rock_1', 'rock_2', 'rock_3', 'rock_4', 'rock_5', 'rock_6', 'rock_7',
  'rock_moss_1', 'rock_moss_2', 'rock_moss_3', 'rock_moss_4',
  'bushberries_1', 'bushberries_2',
  'grass', 'grass_2', 'grass_short',
  'treestump', 'treestump_moss',
  'plant_1', 'plant_2', 'plant_3', 'flowers',
  // Dead wood, fallen logs and extra shrubs for biome-lived-in decoration.
  'commontree_dead_1', 'commontree_dead_2', 'commontree_dead_3',
  'dead_pine_tree', 'sm_pine_tree', 'willow_dead_1', 'willow_dead_2',
  'bush_1', 'bush_2', 'woodlog', 'woodlog_moss',
  // Kenney Survival Kit originals — small units, shared colormap atlas.
  'barrel', 'box', 'box-large', 'tent', 'fence', 'campfire-pit', 'workbench',
  'tool-axe', 'tool-axe-upgraded', 'tool-pickaxe', 'tool-pickaxe-upgraded',
  'tool-hammer', 'tool-hammer-upgraded', 'tool-shovel', 'tool-shovel-upgraded',
  // skywolf CC0 props — wildly inconsistent source scale.
  'ammo_box_sk', 'combat_knife',
  // Realistic firearms (CC0 Guns & Explosives pack), real-world scale.
  'pistol', 'rifle', 'sniper', 'shotgun',
  'ak47', 'suomi', 'luger',
  // Melee weapons (CC0 Melee Weapons Pack), held grip-first like the guns.
  'knife', 'fireaxe', 'katana', 'sledge', 'battleaxe',
  // Realistic Poly Haven nature props (CC0, photoscanned), decimated at load.
  'ph_rock_07', 'ph_rock_09', 'ph_stone_01', 'ph_rock_moss_set_01', 'ph_namaqualand_boulder_02', 'ph_namaqualand_boulder_05', 'ph_tree_stump_01', 'ph_tree_stump_02', 'ph_dead_tree_trunk', 'ph_dry_branches_medium_01', 'ph_fern_02', 'ph_shrub_02', 'ph_shrub_03', 'ph_shrub_04', 'ph_nettle_plant', 'ph_dandelion_01', 'ph_shrub_sorrel_01', 'ph_quiver_tree_02', 'ph_dead_quiver_trunk', 'ph_crystalline_iceplant', 'ph_wild_rooibos_bush', 'ph_dead_quiver_branch_01',
  'ph_barrel_01', 'ph_wooden_crate_01', 'ph_old_military_crate', 'ph_ammo_box',
  // Vehicles (Naval Update): Quaternius raft, barge-scale source.
  'raft',
] as const;
type CatalogName = (typeof GLB_NAMES)[number];

// These full-resolution models are displayed on sandbox plinths or baked
// into icons. Equipped items use separate socketed FP models, even on load
// from a save. No terrain, interaction or collision code uses this group.
export const DISPLAY_MODELS = ['pistol','rifle','sniper','shotgun','ak47','suomi','luger',
  'knife','fireaxe','katana','sledge','battleaxe'] as const satisfies readonly CatalogName[];
type DisplayModel = typeof DISPLAY_MODELS[number];
export type GlbName = Exclude<CatalogName, DisplayModel>;
const isDisplay = (id: string): id is DisplayModel => DISPLAY_MODELS.some(name => name === id);
const WORLD_MODELS = GLB_NAMES.filter(name => !isDisplay(name));

/** File path relative to assets/models/. Kenney originals live in a
 *  subfolder so their `Textures/colormap.png` reference resolves. */
const GLB_PATH: Partial<Record<GlbName, string>> = {
  barrel: 'kenney/barrel.glb',
  box: 'kenney/box.glb',
  'box-large': 'kenney/box-large.glb',
  tent: 'kenney/tent.glb',
  fence: 'kenney/fence.glb',
  'campfire-pit': 'kenney/campfire-pit.glb',
  workbench: 'kenney/workbench.glb',
  'tool-axe': 'kenney/tool-axe.glb',
  'tool-axe-upgraded': 'kenney/tool-axe-upgraded.glb',
  'tool-pickaxe': 'kenney/tool-pickaxe.glb',
  'tool-pickaxe-upgraded': 'kenney/tool-pickaxe-upgraded.glb',
  'tool-hammer': 'kenney/tool-hammer.glb',
  'tool-hammer-upgraded': 'kenney/tool-hammer-upgraded.glb',
  'tool-shovel': 'kenney/tool-shovel.glb',
  'tool-shovel-upgraded': 'kenney/tool-shovel-upgraded.glb',
  ph_rock_07: 'ph/rock_07/rock_07_1k.gltf',
  ph_rock_09: 'ph/rock_09/rock_09_1k.gltf',
  ph_stone_01: 'ph/stone_01/stone_01_1k.gltf',
  ph_rock_moss_set_01: 'ph/rock_moss_set_01/rock_moss_set_01_1k.gltf',
  ph_namaqualand_boulder_02: 'ph/namaqualand_boulder_02/namaqualand_boulder_02_1k.gltf',
  ph_namaqualand_boulder_05: 'ph/namaqualand_boulder_05/namaqualand_boulder_05_1k.gltf',
  ph_tree_stump_01: 'ph/tree_stump_01/tree_stump_01_1k.gltf',
  ph_tree_stump_02: 'ph/tree_stump_02/tree_stump_02_1k.gltf',
  ph_dead_tree_trunk: 'ph/dead_tree_trunk/dead_tree_trunk_1k.gltf',
  ph_dry_branches_medium_01: 'ph/dry_branches_medium_01/dry_branches_medium_01_1k.gltf',
  ph_fern_02: 'ph/fern_02/fern_02_1k.gltf',
  ph_shrub_02: 'ph/shrub_02/shrub_02_1k.gltf',
  ph_shrub_03: 'ph/shrub_03/shrub_03_1k.gltf',
  ph_shrub_04: 'ph/shrub_04/shrub_04_1k.gltf',
  ph_nettle_plant: 'ph/nettle_plant/nettle_plant_1k.gltf',
  ph_dandelion_01: 'ph/dandelion_01/dandelion_01_1k.gltf',
  ph_shrub_sorrel_01: 'ph/shrub_sorrel_01/shrub_sorrel_01_1k.gltf',
  ph_quiver_tree_02: 'ph/quiver_tree_02/quiver_tree_02_1k.gltf',
  ph_dead_quiver_trunk: 'ph/dead_quiver_trunk/dead_quiver_trunk_1k.gltf',
  ph_crystalline_iceplant: 'ph/crystalline_iceplant/crystalline_iceplant_1k.gltf',
  ph_wild_rooibos_bush: 'ph/wild_rooibos_bush/wild_rooibos_bush_1k.gltf',
  ph_dead_quiver_branch_01: 'ph/dead_quiver_branch_01/dead_quiver_branch_01_1k.gltf',
  ph_barrel_01: 'ph/Barrel_01/Barrel_01_1k.gltf',
  ph_wooden_crate_01: 'ph/wooden_crate_01/wooden_crate_01_1k.gltf',
  ph_old_military_crate: 'ph/old_military_crate/old_military_crate_1k.gltf',
  ph_ammo_box: 'ph/ammo_box/ammo_box_1k.gltf',
};

/** Poly Haven props: triangle budget after decimation, and an optional
 *  target horizontal size in metres (photoscans come at real scale, but
 *  rocks are resized to the game's node sizes). */
const PH_BUDGET: Partial<Record<CatalogName, { tris: number; fit?: number; fitH?: number }>> = {
  // Rocks and wood: decimated photoscans, resized to the game's node sizes.
  ph_rock_07: { tris: 1800, fit: 1.6 },
  ph_rock_09: { tris: 1800, fit: 1.4 },
  ph_stone_01: { tris: 1500, fit: 1.3 },
  ph_rock_moss_set_01: { tris: 2400, fit: 2.6 },
  ph_namaqualand_boulder_02: { tris: 2400, fit: 2.4 },
  ph_namaqualand_boulder_05: { tris: 2200, fit: 2.0 },
  ph_tree_stump_01: { tris: 1600, fit: 1.2 },
  ph_tree_stump_02: { tris: 1600, fit: 1.3 },
  ph_dead_tree_trunk: { tris: 2400, fit: 5.5 },
  ph_dead_quiver_trunk: { tris: 2500, fitH: 2.4 },
  // Foliage is alpha-cut cards: decimation would delete whole leaves, so
  // these keep their source mesh (budget 0 = no decimation) and are only
  // drawn near the player (World detail radius).
  ph_dry_branches_medium_01: { tris: 0, fit: 1.8 },
  ph_fern_02: { tris: 0, fitH: 0.9 },
  ph_shrub_02: { tris: 0, fitH: 1.3 },
  ph_shrub_03: { tris: 0, fitH: 0.9 },
  ph_shrub_04: { tris: 0, fitH: 1.4 },
  ph_nettle_plant: { tris: 0, fitH: 1.1 },
  ph_dandelion_01: { tris: 1500, fitH: 0.35 },
  ph_shrub_sorrel_01: { tris: 0, fitH: 0.45 },
  ph_quiver_tree_02: { tris: 9000, fitH: 5.5 },
  ph_wild_rooibos_bush: { tris: 0, fitH: 1.4 },
  ph_crystalline_iceplant: { tris: 0, fitH: 0.35 },
  ph_dead_quiver_branch_01: { tris: 0, fit: 1.6 },
  // Loot containers, at the game's interaction sizes.
  ph_barrel_01: { tris: 1500, fitH: 1.0 },
  ph_wooden_crate_01: { tris: 1500, fit: 1.0 },
  ph_old_military_crate: { tris: 2000, fit: 1.2 },
  ph_ammo_box: { tris: 1500, fit: 0.7 },
};

/** World scale baked into each model's geometry (source units vary). */
const GLB_SCALE: Partial<Record<CatalogName, number>> = {
  barrel: 2.6, box: 2.0, 'box-large': 2.0, tent: 3.9, fence: 3.5,
  'campfire-pit': 2.5, workbench: 3.1,
  'tool-axe': 2.2, 'tool-axe-upgraded': 2.2,
  'tool-pickaxe': 2.2, 'tool-pickaxe-upgraded': 2.2,
  'tool-hammer': 2.2, 'tool-hammer-upgraded': 2.2,
  'tool-shovel': 2.2, 'tool-shovel-upgraded': 2.2,
  ammo_box_sk: 2.0,
  combat_knife: 0.0214,
  grass: 0.5, grass_2: 0.5, grass_short: 1.0,
  bushberries_1: 0.75, bushberries_2: 0.75,
  treestump: 0.8, treestump_moss: 0.8,
  bush_1: 0.75, bush_2: 0.75, woodlog: 1.0, woodlog_moss: 1.0,
  dead_pine_tree: 1.0, sm_pine_tree: 0.8,
  // The Quaternius raft ships barge-scale (~23.6 m long); 0.2 brings it to
  // a ~4.7 m paddleable raft.
  raft: 0.2,
};

/** Per-model part fixes: source GLBs with parts misplaced. The offset is
 *  applied in world space after the node matrix is baked (all part nodes
 *  in these packs are identity, so local == world). */
const GLB_PART_FIX: Partial<Record<CatalogName, Record<string, [number, number, number]>>> = {
  // The Makarov GLB parks the magazine 8.5 cm behind the grip instead of
  // slotted into the magazine well.
  pistol: { Magazine: [0, 0, -0.085] },
};

/** Whole-model yaw (radians) applied before normalization. The Luger ships
 *  barrel-toward +z, so it is turned to face -z like every other holdable. */
const GLB_ROT: Partial<Record<CatalogName, number>> = { luger: Math.PI };

/** Extra z shift after grip normalization: moves the origin from the rear
 *  extreme (stock butt) forward to the actual pistol grip. Unused today;
 *  kept for models whose stock swallows the view. */
const GLB_GRIP: Partial<Record<CatalogName, number>> = {};

const GUNS: ReadonlySet<string> = new Set([
  'pistol', 'rifle', 'sniper', 'shotgun', 'ak47', 'suomi', 'luger',
]);

/** Held melee weapons share the gun grip origin (handle at 0, blade -z). */
export const HELD_MELEE: ReadonlySet<string> = new Set([
  'knife', 'fireaxe', 'katana', 'sledge', 'battleaxe',
]);

/** Models normalized with the grip at the origin and the business end -z. */
const GRIP: ReadonlySet<string> = new Set([...GUNS, ...HELD_MELEE]);
const KENNEY: ReadonlySet<string> = new Set(Object.keys(GLB_PATH));
const isTree = (n: string): boolean =>
  /^(commontree|pinetree|birchtree|willow|dead_pine|sm_pine)_/.test(n);

/** Wind-sway models: grass, plants, flowers and all trees. */
const SWAY: ReadonlySet<string> = new Set(
  GLB_NAMES.filter((n) => /^(grass|plant_|flowers|willow_|commontree|pinetree|birchtree)/.test(n)),
);

/** Shared wind-sway uniforms (written by Game every frame). */
export interface SwayUniforms {
  uTime: { value: number };
  uSway: { value: number };
}

export interface GlbModel {
  /** Merged, normalized geometry: base at y=0, centered on x/z.
   *  Guns are the exception — origin at the rear-bottom of the grip,
   *  barrel pointing -z. */
  geo: THREE.BufferGeometry;
  mat: THREE.Material | THREE.Material[];
  /** True when the material carries a texture (material color is ignored). */
  textured: boolean;
  /** World size after normalization. */
  size: { x: number; y: number; z: number };
  /** Far-LOD index sharing this geometry's attributes (alpha-cut vegetation
   *  only), drawn by the solid layer past the near ring. */
  farGeo?: THREE.BufferGeometry;
}

/**
 * Detail-LOD fade, shared by the grass material and by foliage drawn in the
 * detail ring. The ring is selected by nearest-point distance, so a chunk
 * only enters or leaves at the fade end; fading by view distance there turns
 * the boundary into a smooth transition. `uLodDither` is the screen-door
 * toggle; alpha-to-coverage is the material flag (the two are separate).
 */
export const lodUniforms = {
  uLodDither: { value: 1 },
  uLodFadeStart: { value: 104 },
  uLodFadeEnd: { value: 128 },
};

export const addLodFade = (mat: THREE.MeshStandardMaterial): void => {
  // Materials can arrive from several lists (grass is also a decor model),
  // and wrapping twice would redeclare the uniforms.
  if (mat.userData.lodFade) return;
  mat.userData.lodFade = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(mat, shader, renderer);
    shader.uniforms.uLodDither = lodUniforms.uLodDither;
    shader.uniforms.uLodFadeStart = lodUniforms.uLodFadeStart;
    shader.uniforms.uLodFadeEnd = lodUniforms.uLodFadeEnd;
    // detailMask is 1 on detail-ring geometry and absent everywhere else
    // (WebGL then feeds 0), so shared materials fade only for detail
    // instances without clones or draw-order changes.
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float detailMask;\nvarying float vGritDetail;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGritDetail = detailMask;');
    // After the alpha test, so an alpha-cut card keeps its own coverage and
    // the fade only scales what survives it (dither) or feeds the coverage
    // mask (A2C) instead of eroding the leaf edge.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uLodDither;
uniform float uLodFadeStart;
uniform float uLodFadeEnd;
varying float vGritDetail;`)
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
  float gritLod = mix(1.0, 1.0 - smoothstep(uLodFadeStart, uLodFadeEnd, length(vViewPosition)), vGritDetail);
  if (gritLod < 1.0) {
    // Dissolve toward the horizon colour, not toward opaque black: a dark
    // canopy at the cutoff should read as air, not as floating black quads.
  #ifdef USE_FOG
    diffuseColor.rgb = mix(fogColor, diffuseColor.rgb, gritLod);
  #endif
  #ifdef ALPHA_TO_COVERAGE
    diffuseColor.a *= gritLod;
  #else
    if (uLodDither > 0.5) {
      float gritThreshold = fract(52.9829189 * fract(0.06711056 * gl_FragCoord.x + 0.00583715 * gl_FragCoord.y));
      if (gritLod < gritThreshold) discard;
    }
  #endif
  }`);
  };
};

export interface Assets {
  /** Terrain splat layers (diffuse + normal) as 2D array textures. */
  terrain: TerrainLayers;
  /**
   * Processed leaf texture for tree canopies: the mossy source is
   * brightened and hue-shifted to a leafy green (the raw texture reads
   * as brown moss on a canopy).
   */
  leafTexture: THREE.CanvasTexture;
  /** The loaded GLB catalog. */
  glbs: Record<GlbName, GlbModel>;
  glb(name: GlbName): GlbModel;
  displayProtos: Record<string, THREE.Object3D>;
  loadDisplay(id: string): Promise<void>;
  /** Wind-sway uniforms shared by all swaying vegetation materials. */
  swayUniforms: SwayUniforms;
  /** Foliage-shading prototype switches: 0 = shipped look, 1 = enabled. */
  foliageUniforms: { uBacklight: { value: number }; uContactAO: { value: number } };
  /** Detail-LOD fade: screen-door dither switch and fade band (m). */
  lodUniforms: typeof lodUniforms;
  /**
   * First-person viewmodel set (docs/ASSETS.md), loaded as raw scenes so the
   * skeleton, named moving parts (mag / slide / pump / bolt / head / string)
   * and socket empties (muzzle / sight / grip_l / tip / nock ...) survive:
   *  - `body`: the rigged first-person body (Quaternius UAL mannequin, CC0),
   *  - `models`: one scene per viewmodel (see FP_MODELS).
   */
  fp: { body: THREE.Object3D; models: Record<string, THREE.Object3D> };
}

/** First-person viewmodel GLBs under assets/models/fp/ (tools/build-fp-*.py). */
export const FP_MODELS = [
  'pistol', 'luger', 'uzi', 'rifle', 'm16', 'ak47', 'suomi', 'shotgun', 'sniper',
  'hatchet', 'fireaxe', 'knife', 'torch', 'pickaxe', 'machete', 'katana',
  'sledge', 'battleaxe', 'spear', 'bow', 'arrow',
] as const;

const LEAF_SIZE = 512;

/** Terrain splat layers, in array-texture order (see meshing.ts). */
export const TERRAIN_LAYERS = ['grass', 'forest', 'dirt', 'rock', 'gravel', 'sand', 'snow', 'dry'] as const;
export type TerrainLayer = (typeof TERRAIN_LAYERS)[number];

export interface TerrainLayers {
  diffuse: THREE.DataArrayTexture;
  normal: THREE.DataArrayTexture;
  count: number;
}

const LAYER_SIZE = 1024;

/** Pack same-size images into a mipmapped, repeating 2D array texture. */
function packArray(imgs: HTMLImageElement[], srgb: boolean): THREE.DataArrayTexture {
  const S = LAYER_SIZE;
  const data = new Uint8Array(S * S * 4 * imgs.length);
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  imgs.forEach((img, i) => {
    ctx.clearRect(0, 0, S, S);
    ctx.drawImage(img, 0, 0, S, S);
    data.set(ctx.getImageData(0, 0, S, S).data, i * S * S * 4);
  });
  const tex = new THREE.DataArrayTexture(data, S, S, imgs.length);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${url}`));
    img.src = url;
  });
}

export async function loadAssets(onProgress: (done: number, total: number) => void): Promise<Assets> {
  const total = 1 + TERRAIN_LAYERS.length * 2 + WORLD_MODELS.length + 1 + FP_MODELS.length;
  let done = 0;
  const tick = () => onProgress(++done, total);

  // Terrain splat layers: realistic Poly Haven ground textures packed into
  // two 2D array textures (diffuse sRGB + OpenGL normal), mipmapped.
  const layerUrl = (l: TerrainLayer, normal: boolean): string => {
    const meadow = l === 'grass' ? 'grass_ground' : l === 'forest' ? 'grass_mix' : null;
    return meadow ? `assets/meadow/${meadow}_${normal ? 'n' : 'd'}.jpg` : `assets/terrain/${l}_${normal ? 'nor' : 'diff'}.jpg`;
  };
  const layerDiff = await Promise.all(TERRAIN_LAYERS.map(async (l) => {
    const img = await loadImage(layerUrl(l,false));
    tick();
    return img;
  }));
  const layerNor = await Promise.all(TERRAIN_LAYERS.map(async (l) => {
    const img = await loadImage(layerUrl(l,true));
    tick();
    return img;
  }));
  const terrain: TerrainLayers = {
    diffuse: packArray(layerDiff, true),
    normal: packArray(layerNor, false),
    count: TERRAIN_LAYERS.length,
  };

  // Grown saplings still use this repeating leaf texture. Terrain itself
  // uses the splat arrays above, not samples of the old colour atlas.
  const leafCanvas = document.createElement('canvas');
  leafCanvas.width = leafCanvas.height = LEAF_SIZE;
  const lctx = leafCanvas.getContext('2d')!;
  const leafImg = await loadImage('assets/textures/leaves_diffuse.jpg');
  tick();
  lctx.drawImage(leafImg, 0, 0, LEAF_SIZE, LEAF_SIZE);
  const lv = Math.round(255 * 0.5);
  lctx.globalCompositeOperation = 'screen';
  lctx.fillStyle = `rgb(${lv},${lv},${lv})`;
  lctx.fillRect(0, 0, LEAF_SIZE, LEAF_SIZE);
  lctx.globalCompositeOperation = 'color';
  lctx.fillStyle = '#4f9a2e';
  lctx.fillRect(0, 0, LEAF_SIZE, LEAF_SIZE);
  lctx.globalCompositeOperation = 'source-over';
  const leafTexture = new THREE.CanvasTexture(leafCanvas);
  leafTexture.colorSpace = THREE.SRGBColorSpace;
  leafTexture.wrapS = leafTexture.wrapT = THREE.RepeatWrapping;
  leafTexture.repeat.set(3, 3);
  leafTexture.anisotropy = 4;

  // ---- GLB model catalog ----
  const loader = new GLTFLoader();
  const flatMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, metalness: 0,
  });
  const kenneyTex = new THREE.TextureLoader().load('assets/models/kenney/Textures/colormap.png');
  kenneyTex.colorSpace = THREE.SRGBColorSpace;
  const kenneyMat = new THREE.MeshStandardMaterial({ map: kenneyTex, roughness: 0.9 });

  // Wind sway: a second flat material whose vertex shader offsets
  // transformed.x/z by a phase (instance world x/z) and height weight,
  // so grass tips and tall canopy tops bend while trunks stay planted.
  const swayUniforms: SwayUniforms = { uTime: { value: 0 }, uSway: { value: 0.25 } };
  const swayMat = flatMat.clone();
  swayMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = swayUniforms.uTime;
    shader.uniforms.uSway = swayUniforms.uSway;
    shader.vertexShader = shader.vertexShader
      .replace(
        'void main() {',
        `uniform float uTime;
uniform float uSway;
void main() {`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 swayPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  float swayPhase = swayPos.x * 0.35 + swayPos.z * 0.35;
  float swayWeight = smoothstep(0.05, 0.5, position.y) * 0.25
                   + smoothstep(2.0, 7.0, position.y) * 0.75;
  float swayAmp = uSway * 0.4 * swayWeight;
  transformed.x += sin(uTime * 1.4 + swayPhase) * swayAmp;
  transformed.z += cos(uTime * 1.1 + swayPhase * 1.3) * swayAmp * 0.6;
#endif`,
      );
  };

  // Procedural surface detail for the flat-shaded catalog: a stable
  // world-space grain that breaks up the plastic look of trees, rocks and
  // props without any extra textures.
  const addSurfaceDetail = (mat: THREE.MeshStandardMaterial): void => {
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      if (prev) prev.call(mat, shader, renderer);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGritW;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
#ifdef USE_INSTANCING
  vGritW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vGritW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGritW;')
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
  float gritN = fract(sin(dot(floor(vGritW.xz * 1.7) + floor(vGritW.y * 1.3), vec2(12.9898, 78.233))) * 43758.5453);
  diffuseColor.rgb *= 0.86 + 0.28 * gritN;`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\n  roughnessFactor *= 0.85 + 0.3 * gritN;',
        );
    };
  };
  addSurfaceDetail(flatMat);
  const grassSway = swayMat.onBeforeCompile;
  addSurfaceDetail(swayMat);

  const glbs = {} as Assets['glbs'];
  // Prototype levers for foliage shading, toggled at runtime for matched
  // before/after frames: cheap sun backlight through thin leaves and contact
  // ambient occlusion toward the trunk base. Alpha-to-coverage is a material
  // flag (see tools/foliage-shots.cjs), not a uniform.
  const foliageUniforms = { uBacklight: { value: 0 }, uContactAO: { value: 0 } };
  let liveTreeMaterial: THREE.MeshStandardMaterial | undefined;
  await MeshoptSimplifier.ready;
  await Promise.all(
    WORLD_MODELS.map(async (name) => {
      if (name === 'grass' || name === 'grass_2' || name === 'grass_short') {
        const geo = meadowGeometry(name === 'grass_2' ? 'rosette' : name === 'grass_short' ? 'short' : 'tall');
        geo.setAttribute('detailMask', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(1), 1));
        const mat = new THREE.MeshStandardMaterial({ vertexColors:true, side:THREE.DoubleSide,
          roughness:1, emissive:0x263017, emissiveIntensity:0.32 });
        mat.onBeforeCompile = grassSway;
        addLodFade(mat);
        const size = geo.boundingBox!.getSize(new THREE.Vector3());
        glbs[name] = { geo, mat, textured:false, size };
        tick();
        return;
      }
      const path = GLB_PATH[name] ?? `${name}.glb`;
      const scene = (await loader.loadAsync(`assets/models/${path}`)).scene;
      glbs[name] = processGlb(name, scene, flatMat, kenneyMat, swayMat);
      // Authored live-tree GLBs share one bark/leaf atlas. Keep the source
      // alpha mask in the shadow pass as well as the colour pass.
      if (/^(commontree|pinetree|birchtree|willow)_[1-5]$/.test(name)) {
        const source = glbs[name].mat as THREE.MeshStandardMaterial;
        if (!liveTreeMaterial) {
          liveTreeMaterial = source;
          liveTreeMaterial.onBeforeCompile = (shader, renderer) => {
            grassSway.call(source, shader, renderer);
            shader.uniforms.uBacklight = foliageUniforms.uBacklight;
            shader.uniforms.uContactAO = foliageUniforms.uContactAO;
            shader.vertexShader = shader.vertexShader
              .replace('#include <common>', '#include <common>\nvarying float vFoliageY;')
              .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFoliageY = position.y;');
            // Sprays use canopy-facing normals on both sides. A leaf seen
            // from below still transmits skylight; reversing its normal
            // makes every other spray almost black. Leave the bark alone.
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <common>',
                '#include <common>\nvarying float vFoliageY;\nuniform float uBacklight;\nuniform float uContactAO;')
              .replace('#include <normal_fragment_begin>',
                '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\nif (vMapUv.x > 0.12) normal *= faceDirection;\n#endif')
              .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  {
    vec3 sunDir = directionalLights[0].direction;
    vec3 viewDir = normalize(vViewPosition);
    float toward = pow(clamp(dot(-viewDir, sunDir), 0.0, 1.0), 2.0);
    float thin = 1.0 - abs(dot(normal, sunDir));
    reflectedLight.directDiffuse += directionalLights[0].color
      * vec3(0.45, 0.55, 0.18) * (uBacklight * 0.5 * toward * (0.35 + 0.65 * thin));
  }
#endif
  float foliageAO = mix(0.55, 1.0, smoothstep(0.0, 0.7, vFoliageY));
  reflectedLight.indirectDiffuse *= mix(1.0, foliageAO, uContactAO);`);
          };
        }
        glbs[name].mat = liveTreeMaterial;
      }
      tick();
    }),
  );

  // Far-LOD variants for alpha-cut vegetation (trees, ferns, shrubs). The
  // solid layer past the near ring swaps to these, so the near ring keeps
  // drawing the source mesh untouched. See World.updateBatches.
  for (const name of WORLD_MODELS) {
    const gm = glbs[name];
    if (!gm) continue;
    const mats = Array.isArray(gm.mat) ? gm.mat : [gm.mat];
    if (!mats.some((m) => (m as THREE.MeshStandardMaterial).map && m.alphaTest > 0)) continue;
    const far = buildFarGeometry(gm.geo);
    if (far) gm.farGeo = far;
  }

  // Alpha-cut foliage casts its shadow from front faces only. Leaf cards are
  // double sided, so the default shadow pass renders both faces: the far side
  // of every card lands in the depth map and the card shadows itself, which
  // reads as black canopies and floating black quads (a pine was 34% pure
  // black at noon). Front faces keep the cast shadow on the ground.
  for (const name of WORLD_MODELS) {
    const gm = glbs[name];
    if (!gm) continue;
    for (const m of Array.isArray(gm.mat) ? gm.mat : [gm.mat]) {
      if (m instanceof THREE.MeshStandardMaterial && m.map && m.alphaTest > 0) m.shadowSide = THREE.FrontSide;
    }
  }

  // ---- first-person viewmodel set (raw scenes: skeleton, parts, sockets) ----
  const fpBody = (await loader.loadAsync('assets/models/fp/fp_body.glb')).scene;
  tick();
  const fpModels: Record<string, THREE.Object3D> = {};
  await Promise.all(
    FP_MODELS.map(async (n) => {
      fpModels[n] = (await loader.loadAsync(`assets/models/fp/${n}.glb`)).scene;
      tick();
    }),
  );
  const fp = { body: fpBody, models: fpModels };
  const displayProtos: Record<string, THREE.Object3D> = {};
  const pending = new Map<DisplayModel, Promise<void>>();
  async function loadDisplay(id: string): Promise<void> {
    if (!isDisplay(id) || displayProtos[id]) return;
    let job = pending.get(id);
    if (!job) {
      job = loader.loadAsync(`assets/models/${id}.glb`).then(({scene}) => {
        const gm = processGlb(id, scene, flatMat, kenneyMat, swayMat);
        const mesh = new THREE.Mesh(gm.geo, gm.mat);
        mesh.castShadow = true;
        displayProtos[id] = mesh;
      }).finally(() => pending.delete(id));
      pending.set(id, job);
    }
    await job;
  }

  return {
    terrain,
    leafTexture,
    glbs,
    glb: (name) => glbs[name],
    loadDisplay, displayProtos,
    swayUniforms,
    foliageUniforms,
    lodUniforms,
    fp,
  };
}

/**
 * Merge a loaded GLB scene into one normalized, instancing-ready model.
 * Untextured sources get their material colors baked into vertex colors
 * (one shared material for the whole catalog); textured sources keep
 * their UVs and a texture material.
 */
function processGlb(
  name: CatalogName,
  scene: THREE.Group,
  flatMat: THREE.Material,
  kenneyMat: THREE.Material,
  swayMat: THREE.Material,
): GlbModel {
  const ph = PH_BUDGET[name];
  if (ph) return processPh(name, scene, ph);
  scene.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) meshes.push(o);
  });

  const matOf = (m: THREE.Mesh): THREE.MeshStandardMaterial =>
    (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
  const textured = meshes.some((m) => matOf(m).map != null);

  const parts: THREE.BufferGeometry[] = [];
  for (const m of meshes) {
    // Authored trees are a single indexed primitive. Keep shared vertices
    // across its bark rings and leaf strips rather than expanding triangles.
    const indexedTree = meshes.length === 1 && textured && isTree(name);
    const geo = m.geometry.index && !indexedTree ? m.geometry.toNonIndexed() : m.geometry.clone();
    geo.applyMatrix4(m.matrixWorld);
    const fix = GLB_PART_FIX[name]?.[m.name];
    if (fix) geo.translate(fix[0], fix[1], fix[2]);
    const count = geo.getAttribute('position').count;
    if (!geo.hasAttribute('uv')) {
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (!geo.hasAttribute('color')) {
      const c = new THREE.Color();
      if (!textured) c.copy(matOf(m).color);
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        arr[i * 3] = c.r;
        arr[i * 3 + 1] = c.g;
        arr[i * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    parts.push(geo);
  }

  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();

  const yaw = GLB_ROT[name];
  if (yaw) merged.rotateY(yaw);

  const s = GLB_SCALE[name] ?? 1;
  if (s !== 1) merged.scale(s, s, s);
  merged.computeBoundingBox();
  const bb = merged.boundingBox!;
  if (GRIP.has(name)) {
    // Rear-bottom of the grip at the origin, barrel/blade along -z.
    merged.translate(0, -bb.min.y, -bb.max.z + (GLB_GRIP[name] ?? 0));
  } else {
    merged.translate(
      -(bb.min.x + bb.max.x) / 2,
      -bb.min.y,
      -(bb.min.z + bb.max.z) / 2,
    );
  }

  // Tree canopies: lift the muted baked leaf colors toward the world's
  // leaf green so crowns read bright and cohesive.
  if (!textured && isTree(name)) {
    const p = merged.getAttribute('color') as THREE.BufferAttribute;
    const target = new THREE.Color(0x4f9a2e);
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      c.setRGB(p.getX(i), p.getY(i), p.getZ(i));
      if (c.g > c.r * 0.85 && c.g > c.b * 1.05) {
        c.lerp(target, 0.55).multiplyScalar(1.15);
        p.setXYZ(i, c.r, c.g, c.b);
      }
    }
  }

  let mat: THREE.Material;
  if (textured) mat = KENNEY.has(name) ? kenneyMat : matOf(meshes[0]);
  else if (SWAY.has(name)) mat = swayMat;
  else mat = flatMat;

  const size = bb.getSize(new THREE.Vector3());
  merged.userData.shared = true;
  return {
    geo: merged,
    mat,
    textured,
    size: { x: size.x, y: size.y, z: size.z },
  };
}

/** Decimation stats per Poly Haven model (debug/verification). */
export const PH_STATS: Record<string, { src: number; out: number }> = {};

/**
 * Poly Haven photoscan prop: keeps its PBR materials (one group per
 * source material), decimates every mesh to the model's triangle budget
 * with meshoptimizer, and resizes/centres it like the rest of the catalog.
 */
function processPh(
  name: CatalogName,
  scene: THREE.Group,
  budget: { tris: number; fit?: number; fitH?: number },
): GlbModel {
  scene.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) meshes.push(o);
  });

  let srcTris = 0;
  for (const m of meshes) {
    const g = m.geometry;
    srcTris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  }
  const ratio = budget.tris > 0 ? Math.min(1, budget.tris / Math.max(1, srcTris)) : 1;

  const parts: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  let outTris = 0;
  for (const m of meshes) {
    const src = m.geometry;
    const geo = new THREE.BufferGeometry();
    for (const key of ['position', 'normal', 'uv'] as const) {
      const a = src.getAttribute(key);
      if (!a) continue;
      const arr = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) {
        for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a.getComponent(i, k);
      }
      geo.setAttribute(key, new THREE.BufferAttribute(arr, a.itemSize));
    }
    if (!geo.hasAttribute('uv')) {
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 2), 2));
    }
    let idx: Uint32Array;
    if (src.index) idx = new Uint32Array(src.index.array as ArrayLike<number>);
    else {
      idx = new Uint32Array(geo.getAttribute('position').count);
      for (let i = 0; i < idx.length; i++) idx[i] = i;
    }
    if (ratio < 1 && idx.length > 300) {
      const pos = geo.getAttribute('position').array as Float32Array;
      const target = Math.max(3, Math.floor((idx.length * ratio) / 3) * 3);
      let [out] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.02, ['LockBorder']);
      // Scans with many UV islands stall under LockBorder; relax it.
      if (out.length > target * 1.6) {
        [out] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.05, []);
      }
      if (out.length > target * 1.6) {
        [out] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.5, []);
      }
      idx = out;
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.applyMatrix4(m.matrixWorld);
    if (!src.getAttribute('normal')) geo.computeVertexNormals();
    outTris += idx.length / 3;
    parts.push(geo);
    const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
    // Foliage cards are single planes: render both sides.
    const foliage = budget.tris === 0 || name === 'ph_dandelion_01';
    if (foliage || mat.alphaTest > 0 || mat.transparent) {
      mat.side = THREE.DoubleSide;
      mat.transparent = false;
      if (mat.alphaTest > 0 || mat.alphaMap || mat.map) mat.alphaTest = Math.max(mat.alphaTest, 0.45);
      // Leaves are lit from their (sky-bent) vertex normal on both faces:
      // no back-face flip and no tangent normal map, which turned the
      // undersides black.
      mat.normalMap = null;
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n  normal = normalize( vNormal );',
        );
      };
      mat.needsUpdate = true;
    }
    mats.push(mat);
  }

  const merged = mergeGeometries(parts, true)!;
  for (const p of parts) p.dispose();
  // Foliage cards: bend normals toward the sky so leaves are lit like a
  // canopy instead of going black on their back faces.
  if (budget.tris === 0 || mats.some((m) => m.alphaTest > 0)) {
    const nAttr = merged.getAttribute('normal') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < nAttr.count; i++) {
      v.set(nAttr.getX(i), Math.abs(nAttr.getY(i)), nAttr.getZ(i)).multiplyScalar(0.4);
      v.y += 1;
      v.normalize();
      nAttr.setXYZ(i, v.x, v.y, v.z);
    }
    nAttr.needsUpdate = true;
  }
  merged.computeBoundingBox();
  let bb = merged.boundingBox!;
  if (budget.fit || budget.fitH) {
    const size = bb.getSize(new THREE.Vector3());
    const sc = budget.fitH
      ? budget.fitH / Math.max(size.y, 1e-3)
      : budget.fit! / Math.max(size.x, size.z, 1e-3);
    merged.scale(sc, sc, sc);
    merged.computeBoundingBox();
    bb = merged.boundingBox!;
  }
  merged.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  merged.userData.shared = true;
  PH_STATS[name] = { src: Math.round(srcTris), out: Math.round(outTris) };

  const size = merged.boundingBox!.getSize(new THREE.Vector3());
  return {
    geo: merged,
    mat: mats.length === 1 ? mats[0] : mats,
    textured: true,
    size: { x: size.x, y: size.y, z: size.z },
  };
}

/** Share of the source triangles a far vegetation variant keeps. */
const FAR_LOD_RATIO = 0.3;
/** Ceiling so huge alpha-card clusters (30k+ tris) stay cheap far away. */
const FAR_LOD_MAX_TRIS = 1500;

/**
 * Decimated index for the far vegetation layer. Only the index is new: every
 * attribute is shared with the source geometry, so the memory cost is the
 * smaller index buffer and the source mesh keeps rendering unchanged.
 * Each material group is simplified on its own range so the merged groups
 * still point at the right material.
 */
function buildFarGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const index = geo.index;
  const pos = geo.getAttribute('position');
  if (!index || !pos) return null;
  const total = index.count / 3;
  const target = Math.max(48, Math.min(FAR_LOD_MAX_TRIS, Math.round(total * FAR_LOD_RATIO)));
  if (target >= total * 0.9) return null;
  const src = index.array as ArrayLike<number>;
  const ranges = geo.groups.length
    ? geo.groups
    : [{ start: 0, count: index.count, materialIndex: 0 }];
  const far = new THREE.BufferGeometry();
  for (const key of Object.keys(geo.attributes)) far.setAttribute(key, geo.getAttribute(key));
  const out: number[] = [];
  for (const g of ranges) {
    const tris = g.count / 3;
    const goal = Math.max(3, Math.floor((tris * target) / total / 3) * 3);
    const start = out.length;
    if (tris <= 8) {
      for (let i = 0; i < g.count; i++) out.push(src[g.start + i]);
    } else {
      const sub = new Uint32Array(g.count);
      for (let i = 0; i < g.count; i++) sub[i] = src[g.start + i];
      const [simplified] = MeshoptSimplifier.simplify(sub, pos.array as Float32Array, 3, goal, 0.05, []);
      for (let i = 0; i < simplified.length; i++) out.push(simplified[i]);
    }
    far.addGroup(start, out.length - start, g.materialIndex);
  }
  far.setIndex(new THREE.BufferAttribute(new Uint32Array(out), 1));
  far.boundingBox = geo.boundingBox;
  far.boundingSphere = geo.boundingSphere;
  return far;
}
