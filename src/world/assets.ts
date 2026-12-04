import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Loads the CC0 asset set from public/assets:
 *  - 11 terrain texture pairs (diffuse) packed into one runtime atlas,
 *    with per-cell average tints (used to hide atlas seams);
 *  - 13 glTF prop models, normalized so their base sits at y=0.
 */

export type TerrainTex =
  | 'grass' | 'forest_floor' | 'dirt' | 'rock' | 'rock_terrain'
  | 'sand' | 'snow' | 'bark' | 'leaves' | 'planks' | 'raw_wood';

export const TERRAIN_TEX: TerrainTex[] = [
  'grass', 'forest_floor', 'dirt', 'rock',
  'rock_terrain', 'sand', 'snow', 'bark',
  'leaves', 'planks', 'raw_wood',
];

export const MODEL_NAMES = [
  'rock_09', 'stone_01', 'boulder_01', 'Barrel_01', 'wooden_crate_01',
  'old_military_crate', 'ammo_box', 'grass_medium_01', 'grass_bermuda_01',
  'shrub_02', 'nettle_plant', 'fern_02', 'tree_stump_01',
] as const;
export type ModelName = (typeof MODEL_NAMES)[number];

export interface Assets {
  atlas: THREE.CanvasTexture;
  /** Atlas cell rect for a terrain texture (in UV space). */
  cell(t: TerrainTex): { u: number; v: number; w: number; h: number };
  /** Average color of a texture cell (for vertex tinting). */
  tint(t: TerrainTex): number;
  /** A loaded prop model (a fresh clone-safe prototype Group). */
  model(name: ModelName): THREE.Group;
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
  const total = TERRAIN_TEX.length + MODEL_NAMES.length;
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

  const canvas = document.createElement('canvas');
  canvas.width = COLS * CELL;
  canvas.height = ROWS * CELL;
  const ctx = canvas.getContext('2d')!;
  const tints: Partial<Record<TerrainTex, number>> = {};
  TERRAIN_TEX.forEach((t, i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    ctx.drawImage(imgs[i], col * CELL, row * CELL, CELL, CELL);
    tints[t] = averageColor(imgs[i]);
  });
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  atlas.wrapS = THREE.ClampToEdgeWrapping;
  atlas.wrapT = THREE.ClampToEdgeWrapping;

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

  // ---- prop models ----
  const loader = new GLTFLoader();
  const models: Partial<Record<ModelName, THREE.Group>> = {};
  await Promise.all(
    MODEL_NAMES.map(async (name) => {
      const gltf = await new Promise<THREE.Group>((resolve, reject) => {
        loader.load(`assets/models/${name}/${name}_1k.gltf`, (g) => resolve(g.scene), undefined, (e) => reject(e as Error));
      });
      // Normalize: base of the model at y=0, centered on x/z.
      const box = new THREE.Box3().setFromObject(gltf);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      gltf.position.set(-center.x, -box.min.y, -center.z);
      const group = new THREE.Group();
      group.add(gltf);
      group.userData.size = { x: size.x, y: size.y, z: size.z };
      models[name] = group;
      tick();
    }),
  );

  return {
    atlas,
    cell,
    tint: (t) => tints[t] ?? 0xffffff,
    model: (name) => models[name]!,
  };
}
