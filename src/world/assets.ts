import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Loads the CC0 asset set from public/assets:
 *  - 11 terrain texture pairs (diffuse) packed into one runtime atlas,
 *    with per-cell average tints (used to hide atlas seams);
 *  - a curated GLB model catalog (Quaternius nature, Kenney Survival Kit
 *    originals, skywolf props, realistic firearms), each merged into a
 *    single normalized geometry ready for InstancedMesh or direct use.
 */

export type TerrainTex =
  | 'grass' | 'forest_floor' | 'dirt' | 'rock' | 'rock_terrain'
  | 'sand' | 'snow' | 'bark' | 'leaves' | 'planks' | 'raw_wood';

export const TERRAIN_TEX: TerrainTex[] = [
  'grass', 'forest_floor', 'dirt', 'rock',
  'rock_terrain', 'sand', 'snow', 'bark',
  'leaves', 'planks', 'raw_wood',
];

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
] as const;
export type GlbName = (typeof GLB_NAMES)[number];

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
};

/** World scale baked into each model's geometry (source units vary). */
const GLB_SCALE: Partial<Record<GlbName, number>> = {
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
};

/** Per-model part fixes: source GLBs with parts misplaced. The offset is
 *  applied in world space after the node matrix is baked (all part nodes
 *  in these packs are identity, so local == world). */
const GLB_PART_FIX: Partial<Record<GlbName, Record<string, [number, number, number]>>> = {
  // The Makarov GLB parks the magazine 8.5 cm behind the grip instead of
  // slotted into the magazine well.
  pistol: { Magazine: [0, 0, -0.085] },
};

/** Whole-model yaw (radians) applied before normalization. The Luger ships
 *  barrel-toward +z, so it is turned to face -z like every other holdable. */
const GLB_ROT: Partial<Record<GlbName, number>> = { luger: Math.PI };

/** Extra z shift after grip normalization: moves the origin from the rear
 *  extreme (stock butt) forward to the actual pistol grip. Unused today;
 *  kept for models whose stock swallows the view. */
const GLB_GRIP: Partial<Record<GlbName, number>> = {};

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
  mat: THREE.Material;
  /** True when the material carries a texture (material color is ignored). */
  textured: boolean;
  /** World size after normalization. */
  size: { x: number; y: number; z: number };
}

export interface Assets {
  atlas: THREE.CanvasTexture;
  /** Matching normal-map atlas for the terrain material. */
  normalAtlas: THREE.CanvasTexture;
  /**
   * Processed leaf texture for tree canopies: the mossy source is
   * brightened and hue-shifted to a leafy green (the raw texture reads
   * as brown moss on a canopy).
   */
  leafTexture: THREE.CanvasTexture;
  /** Atlas cell rect for a terrain texture (in UV space). */
  cell(t: TerrainTex): { u: number; v: number; w: number; h: number };
  /** Average color of a texture cell (for vertex tinting). */
  tint(t: TerrainTex): number;
  /** The loaded GLB catalog. */
  glbs: Record<GlbName, GlbModel>;
  glb(name: GlbName): GlbModel;
  /** Wind-sway uniforms shared by all swaying vegetation materials. */
  swayUniforms: SwayUniforms;
  /**
   * Animated first-person arms (Godot FPS template, MIT). Loaded separately
   * from the catalog so the skeleton + animation clips survive (the catalog
   * path merges geometry and would kill them). `scene` carries the 33-bone
   * rig with `HolderR`/`HolderL` weapon sockets; `clips` are the 27 weapon
   * clips (pistol/rifle/sniper/shotgun fire + reload, ...).
   */
  arms: { scene: THREE.Object3D; clips: THREE.AnimationClip[] };
}

const COLS = 4;
const ROWS = 3;
const CELL = 512;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${url}`));
    img.src = url;
  });
}

function averageColor(img: HTMLImageElement): number {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, 8, 8);
  const d = ctx.getImageData(0, 0, 8, 8).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
  }
  const n = d.length / 4;
  return (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n);
}

export async function loadAssets(onProgress: (done: number, total: number) => void): Promise<Assets> {
  const total = TERRAIN_TEX.length * 2 + GLB_NAMES.length;
  let done = 0;
  const tick = () => onProgress(++done, total);

  // ---- terrain texture atlas ----
  const imgs = await Promise.all(
    TERRAIN_TEX.map(async (t) => {
      const img = await loadImage(`assets/textures/${t}_diffuse.jpg`);
      tick();
      return img;
    }),
  );

  // Matching normal maps (same atlas layout) for real surface relief.
  const normalImgs = await Promise.all(
    TERRAIN_TEX.map(async (t) => {
      const img = await loadImage(`assets/textures/${t}_normal.jpg`);
      tick();
      return img;
    }),
  );

  const canvas = document.createElement('canvas');
  canvas.width = COLS * CELL;
  canvas.height = ROWS * CELL;
  const ctx = canvas.getContext('2d')!;
  const tints: Partial<Record<TerrainTex, number>> = {};
  // Some Poly Haven cells read as bright patches when blended onto the
  // terrain; pull them down with a multiply fill so they sit in the
  // scene instead of glowing.
  const CELL_DARKEN: Partial<Record<TerrainTex, number>> = {
    rock_terrain: 0.5,
    rock: 0.5,
  };
  // The leaf texture is a mossy forest floor (brown leaves on moss), not
  // a leafy canopy. Lift its luminance (screen fill) then shift its
  // hue/saturation to a leafy green while preserving that luminance
  // via the 'color' composite.
  const CELL_BRIGHTEN: Partial<Record<TerrainTex, number>> = {
    leaves: 0.5,
  };
  const CELL_TINT: Partial<Record<TerrainTex, string>> = {
    leaves: '#4f9a2e',
    grass: '#5f9a3a',
    sand: '#e2c68c',
    forest_floor: '#4a3a24',
  };
  TERRAIN_TEX.forEach((t, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    ctx.drawImage(imgs[i], col * CELL, row * CELL, CELL, CELL);
    const d = CELL_DARKEN[t];
    if (d) {
      const v = Math.round(255 * (1 - d));
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(col * CELL, row * CELL, CELL, CELL);
      ctx.restore();
    }
    const b = CELL_BRIGHTEN[t];
    if (b) {
      const v = Math.round(255 * b);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(col * CELL, row * CELL, CELL, CELL);
      ctx.restore();
    }
    const tint = CELL_TINT[t];
    if (tint) {
      ctx.save();
      ctx.globalCompositeOperation = 'color';
      ctx.fillStyle = tint;
      ctx.fillRect(col * CELL, row * CELL, CELL, CELL);
      ctx.restore();
    }
    tints[t] = averageColor(imgs[i]);
  });
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  atlas.wrapS = THREE.ClampToEdgeWrapping;
  atlas.wrapT = THREE.ClampToEdgeWrapping;

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = COLS * CELL;
  normalCanvas.height = ROWS * CELL;
  const nctx = normalCanvas.getContext('2d')!;
  TERRAIN_TEX.forEach((_, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    nctx.drawImage(normalImgs[i], col * CELL, row * CELL, CELL, CELL);
  });
  const normalAtlas = new THREE.CanvasTexture(normalCanvas);
  normalAtlas.wrapS = THREE.ClampToEdgeWrapping;
  normalAtlas.wrapT = THREE.ClampToEdgeWrapping;
  normalAtlas.anisotropy = 4;

  // Dedicated processed leaf texture for canopies (same processing as the
  // atlas cell, but standalone so it can repeat freely on tree geometry).
  const leafCanvas = document.createElement('canvas');
  leafCanvas.width = CELL;
  leafCanvas.height = CELL;
  const lctx = leafCanvas.getContext('2d')!;
  const leafImg = imgs[TERRAIN_TEX.indexOf('leaves')];
  lctx.drawImage(leafImg, 0, 0, CELL, CELL);
  const lv = Math.round(255 * 0.5);
  lctx.globalCompositeOperation = 'screen';
  lctx.fillStyle = `rgb(${lv},${lv},${lv})`;
  lctx.fillRect(0, 0, CELL, CELL);
  lctx.globalCompositeOperation = 'color';
  lctx.fillStyle = '#4f9a2e';
  lctx.fillRect(0, 0, CELL, CELL);
  lctx.globalCompositeOperation = 'source-over';
  const leafTexture = new THREE.CanvasTexture(leafCanvas);
  leafTexture.colorSpace = THREE.SRGBColorSpace;
  leafTexture.wrapS = leafTexture.wrapT = THREE.RepeatWrapping;
  leafTexture.repeat.set(3, 3);
  leafTexture.anisotropy = 4;

  const cell = (t: TerrainTex): { u: number; v: number; w: number; h: number } => {
    const i = TERRAIN_TEX.indexOf(t);
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    return {
      u: col / COLS,
      v: 1 - (row + 1) / ROWS,
      w: 1 / COLS,
      h: 1 / ROWS,
    };
  };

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
  addSurfaceDetail(swayMat);

  const glbs = {} as Record<GlbName, GlbModel>;
  await Promise.all(
    GLB_NAMES.map(async (name) => {
      const path = GLB_PATH[name] ?? `${name}.glb`;
      const scene = (await loader.loadAsync(`assets/models/${path}`)).scene;
      glbs[name] = processGlb(name, scene, flatMat, kenneyMat, swayMat);
      tick();
    }),
  );

  // ---- animated first-person arms (Godot FPS template, MIT) ----
  // Loaded as its own scene so the 33-bone skeleton and the 27 weapon
  // clips survive (processGlb would merge them into one static mesh).
  const armsGltf = await loader.loadAsync('assets/models/arms.glb');
  const arms = { scene: armsGltf.scene, clips: armsGltf.animations };

  return {
    atlas,
    normalAtlas,
    leafTexture,
    cell,
    tint: (t) => tints[t] ?? 0xffffff,
    glbs,
    glb: (name) => glbs[name],
    swayUniforms,
    arms,
  };
}

/**
 * Merge a loaded GLB scene into one normalized, instancing-ready model.
 * Untextured sources get their material colors baked into vertex colors
 * (one shared material for the whole catalog); textured sources keep
 * their UVs and a texture material.
 */
function processGlb(
  name: GlbName,
  scene: THREE.Group,
  flatMat: THREE.Material,
  kenneyMat: THREE.Material,
  swayMat: THREE.Material,
): GlbModel {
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
    const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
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
  if (isTree(name)) {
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
