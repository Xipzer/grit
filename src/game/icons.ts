import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildItemMesh } from './Tools';
import { Assets } from '../world/assets';
import { ITEMS } from './items';

/**
 * Item icons: every item is rendered from its real 3D model (or a clean
 * representative prop) at a fixed 3/4 "product" angle with studio lighting,
 * onto a transparent square. The result is a consistent, premium icon set —
 * the same approach Rust/ARK use (an isolated render of the item, not an
 * arbitrary glyph).
 *
 * `buildIconMesh` returns a mesh for every item id. `renderItemIcon` renders
 * it offscreen and returns a PNG data URL. `tools/gen-icons.cjs` drives this
 * headlessly to write public/assets/icons/<id>.png; the HUD/menus then just
 * reference those static files (emoji fallback if one is missing).
 */

/** Static icon path for an item (referenced by the HUD and menus). */
export const iconUrl = (id: string): string => `assets/icons/${id}.png`;

/**
 * HTML for an item icon: the 3D-rendered PNG, falling back to the item's
 * emoji if the file is missing (onerror swaps the img for the glyph).
 */
export function iconHtml(id: string): string {
  return `<img class="item-icon" data-item="${id}" src="${iconUrl(id)}" alt="" draggable="false" onerror="if(this.parentNode)this.outerHTML='${ITEMS[id].icon}'">`;
}

// ---- studio materials (match the world's look) --------------------------
const M = {
  wood: new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9 }),
  woodDark: new THREE.MeshStandardMaterial({ color: 0x5d4630, roughness: 0.9 }),
  planks: new THREE.MeshStandardMaterial({ color: 0x9a7b52, roughness: 0.85 }),
  rock: new THREE.MeshStandardMaterial({ color: 0x8f8f88, roughness: 0.95 }),
  rockDark: new THREE.MeshStandardMaterial({ color: 0x5f5e58, roughness: 0.95 }),
  metal: new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.35, metalness: 0.8 }),
  iron: new THREE.MeshStandardMaterial({ color: 0x4a4d55, roughness: 0.5, metalness: 0.7 }),
  brass: new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.3, metalness: 0.9 }),
  copper: new THREE.MeshStandardMaterial({ color: 0xb87333, roughness: 0.35, metalness: 0.85 }),
  cloth: new THREE.MeshStandardMaterial({ color: 0xd8d2c0, roughness: 0.95 }),
  sulfur: new THREE.MeshStandardMaterial({ color: 0xd8c22a, roughness: 0.7 }),
  oreMetal: new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.4, metalness: 0.85 }),
  oreSulfur: new THREE.MeshStandardMaterial({ color: 0xe0c840, roughness: 0.6 }),
  leaf: new THREE.MeshStandardMaterial({ color: 0x4f9a2e, roughness: 0.9 }),
  bag: new THREE.MeshStandardMaterial({ color: 0x6b7050, roughness: 0.9 }),
  label: new THREE.MeshStandardMaterial({ color: 0x7a6a4a, roughness: 0.8 }),
  dark: new THREE.MeshBasicMaterial({ color: 0x141414 }),
  glow: new THREE.MeshBasicMaterial({ color: 0xff6a20 }),
  flame: new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9 }),
  meatRaw: new THREE.MeshStandardMaterial({ color: 0xd06a60, roughness: 0.55 }),
  meatCooked: new THREE.MeshStandardMaterial({ color: 0x8a4a28, roughness: 0.65 }),
  hide: new THREE.MeshStandardMaterial({ color: 0x7a5a38, roughness: 0.95 }),
  hideDark: new THREE.MeshStandardMaterial({ color: 0x54402a, roughness: 0.95 }),
  bone: new THREE.MeshStandardMaterial({ color: 0xe8e0cc, roughness: 0.75 }),
  slime: new THREE.MeshStandardMaterial({ color: 0x58c838, roughness: 0.25, transparent: true, opacity: 0.8 }),
  slimeShine: new THREE.MeshStandardMaterial({ color: 0xa8e890, roughness: 0.3, transparent: true, opacity: 0.9 }),
  feather: new THREE.MeshStandardMaterial({ color: 0xbcb49c, roughness: 0.9 }),
  featherDark: new THREE.MeshStandardMaterial({ color: 0x8a8272, roughness: 0.9 }),
  milk: new THREE.MeshStandardMaterial({ color: 0xf2efe4, roughness: 0.35 }),
  glass: new THREE.MeshStandardMaterial({ color: 0xcfe0e8, roughness: 0.15, transparent: true, opacity: 0.55 }),
  wool: new THREE.MeshStandardMaterial({ color: 0xe8e2d0, roughness: 1.0 }),
  wheat: new THREE.MeshStandardMaterial({ color: 0xd8b040, roughness: 0.8 }),
  soil: new THREE.MeshStandardMaterial({ color: 0x4a3826, roughness: 1.0 }),
  sprout: new THREE.MeshStandardMaterial({ color: 0x6ab03a, roughness: 0.9 }),
  vent: new THREE.MeshStandardMaterial({ color: 0x2e3138, roughness: 0.6, metalness: 0.5 }),
  egg: new THREE.MeshStandardMaterial({ color: 0xf0e8d0, roughness: 0.45 }),
  dna: new THREE.MeshStandardMaterial({ color: 0x5a9ae0, roughness: 0.4 }),
  dna2: new THREE.MeshStandardMaterial({ color: 0x7ad0b0, roughness: 0.4 }),
  // Blueprint research (roadmap 1.1): fragment shard, paper, tier colours.
  frag: new THREE.MeshStandardMaterial({ color: 0x38b8c8, roughness: 0.25, metalness: 0.1, emissive: 0x0a3a44 }),
  fragDark: new THREE.MeshStandardMaterial({ color: 0x1f7a8a, roughness: 0.35, metalness: 0.1 }),
  paper: new THREE.MeshStandardMaterial({ color: 0xe8e2d0, roughness: 0.9 }),
  ink: new THREE.MeshStandardMaterial({ color: 0x4a463c, roughness: 0.9 }),
  tier1: new THREE.MeshStandardMaterial({ color: 0x4f9a2e, roughness: 0.6 }),
  tier2: new THREE.MeshStandardMaterial({ color: 0x3a6ad0, roughness: 0.6 }),
  tier3: new THREE.MeshStandardMaterial({ color: 0x8a3ad0, roughness: 0.6 }),
};

function box(
  g: THREE.Group,
  w: number, h: number, d: number,
  mat: THREE.Material,
  x = 0, y = 0, z = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  g.add(m);
  return m;
}

/** A cut log lying along x, with lighter "cut face" end caps. */
function log(g: THREE.Group, r: number, len: number, mat: THREE.Material, x: number, y: number): void {
  const geo = new THREE.CylinderGeometry(r, r, len, 12);
  geo.rotateZ(Math.PI / 2);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, 0);
  g.add(m);
  for (const s of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.CircleGeometry(r * 0.9, 12), M.planks);
    cap.rotation.y = (s * Math.PI) / 2;
    cap.position.set(x + (s * len) / 2, y, 0);
    g.add(cap);
  }
}

/** A bullet (brass casing + copper tip) pointing +x, as a group at origin. */
function bullet(long: boolean): THREE.Group {
  const b = new THREE.Group();
  const casingLen = long ? 0.34 : 0.22;
  const tipLen = long ? 0.13 : 0.09;
  const cg = new THREE.CylinderGeometry(0.034, 0.034, casingLen, 10);
  cg.rotateZ(-Math.PI / 2); // extend along +x
  const casing = new THREE.Mesh(cg, M.brass);
  casing.position.x = -tipLen / 2;
  b.add(casing);
  const tg = new THREE.ConeGeometry(0.034, tipLen, 10);
  tg.rotateZ(-Math.PI / 2); // point +x
  const tip = new THREE.Mesh(tg, M.copper);
  tip.position.x = casingLen / 2 - tipLen / 2 + tipLen / 2;
  tip.position.x = casingLen / 2;
  b.add(tip);
  return b;
}

/**
 * A 3D mesh for every item id. Tools/weapons/food/torch reuse the real
 * held-item meshes (GLB guns included); resources and buildings get clean
 * representative props; campfire and workbench reuse their world GLBs.
 */
import { skiffModel } from './skiffModel';
import { motorboatModel } from './motorboatModel';
import { buggyModel } from './buggyModel';
import { motorcycleModel } from './motorcycleModel';
import { minicopterModel } from './minicopterModel';
import { handcartModel } from './handcartModel';

export function buildIconMesh(id: string, assets: Assets): THREE.Object3D | null {
  if (id === 'skiff_kit') return skiffModel(assets);
  if (id === 'motorboat_kit') return motorboatModel(assets);
  if (id === 'buggy_kit') return buggyModel();
  if (id === 'motorcycle_kit') return motorcycleModel();
  if (id === 'minicopter_kit') return minicopterModel();
  if (id === 'handcart_kit') return handcartModel();
  switch (id) {
    case 'stone_hatchet': case 'metal_hatchet':
    case 'stone_pickaxe': case 'metal_pickaxe': case 'machete':
    case 'spear': case 'bow': case 'pistol': case 'rifle':
    case 'sniper': case 'shotgun':
    case 'ak47': case 'suomi': case 'luger': case 'uzi': case 'm16':
    case 'knife': case 'fireaxe': case 'katana': case 'sledge': case 'battleaxe':
    case 'boomerang': case 'blowpipe': case 'torch': case 'wire':
      return buildItemMesh(id);
  }

  const g = new THREE.Group();
  switch (id) {
    case 'rock': {
      // Fist-sized cobble you swing — darker and squarer than the stone
      // resource so the two never read as the same item in the hotbar.
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.3, 0), M.rockDark);
      m.scale.set(1, 0.85, 0.9);
      m.rotation.set(0.5, 0.8, 0.3);
      g.add(m);
      break;
    }
    case 'food': {
      const can = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.13, 12), M.metal);
      can.rotation.x = Math.PI / 2;
      g.add(can);
      const label = new THREE.Mesh(new THREE.CylinderGeometry(0.0515, 0.0515, 0.07, 12), M.label);
      label.rotation.x = Math.PI / 2;
      g.add(label);
      break;
    }
    case 'wood':
      log(g, 0.09, 0.62, M.wood, 0, 0);
      log(g, 0.065, 0.5, M.woodDark, -0.06, 0.12);
      break;
    case 'stone': {
      const a = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), M.rock);
      a.rotation.set(0.4, 0.7, 0.2);
      g.add(a);
      const b = new THREE.Mesh(new THREE.DodecahedronGeometry(0.14, 0), M.rock);
      b.position.set(0.22, -0.12, 0.1);
      b.rotation.set(0.9, 0.3, 0.5);
      g.add(b);
      break;
    }
    case 'metal_ore': {
      const a = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), M.rock);
      a.rotation.set(0.4, 0.7, 0.2);
      g.add(a);
      for (let i = 0; i < 4; i++) {
        const t = i * 1.7 + 0.4;
        const f = box(g, 0.09, 0.09, 0.09, M.oreMetal,
          Math.cos(t) * 0.2, Math.sin(t * 1.3) * 0.18, Math.sin(t) * 0.2);
        f.rotation.set(t, t * 0.7, 0);
      }
      break;
    }
    case 'metal_fragment':
      box(g, 0.34, 0.1, 0.2, M.metal, 0, 0, 0).rotation.y = 0.4;
      box(g, 0.3, 0.09, 0.18, M.iron, 0.05, 0.12, 0.05).rotation.y = 0.2;
      break;
    case 'scrap': {
      const bits: [number, number, number, number, number, number][] = [
        [0.05, 0.02, 0.3, 0.1, 0.2, 0.3],
        [0.04, 0.02, 0.26, -0.12, -0.05, 1.1],
        [0.05, 0.02, 0.22, 0.02, 0.12, 2.0],
        [0.04, 0.03, 0.18, -0.05, -0.14, 0.7],
        [0.05, 0.02, 0.28, 0.14, -0.1, 2.6],
      ];
      bits.forEach(([w, h, d, x, y, ry], i) => {
        const p = box(g, w, h, d, i % 2 ? M.metal : M.iron, x, y, (i - 2) * 0.05);
        p.rotation.set(0.2, ry, 0.15);
      });
      break;
    }
    case 'bandage': {
      const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.25, 16), M.cloth);
      roll.rotation.z = Math.PI / 2;
      g.add(roll);
      const core = new THREE.Mesh(new THREE.CircleGeometry(0.043, 12), M.woodDark);
      core.rotation.y = Math.PI / 2;
      core.position.x = 0.126;
      g.add(core);
      box(g, 0.25, 0.018, 0.24, M.cloth, 0, -0.13, 0.12);
      break;
    }
    case 'snare_trap': {
      // Ring of bent stakes around a cord noose.
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.03, 0.34, 6), M.wood);
        stake.position.set(Math.cos(a) * 0.24, -0.02, Math.sin(a) * 0.24);
        stake.rotation.z = Math.cos(a) * 0.4;
        stake.rotation.x = -Math.sin(a) * 0.4;
        g.add(stake);
      }
      const noose = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.014, 6, 18), M.cloth);
      noose.rotation.x = Math.PI / 2;
      noose.position.y = -0.1;
      g.add(noose);
      break;
    }
    case 'gunpowder': {
      // A small cloth pouch spilling a heap of dark grains.
      const pouch = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), M.bag);
      pouch.scale.set(1, 0.85, 1);
      pouch.position.set(-0.08, 0.02, 0);
      g.add(pouch);
      const tie = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.09, 10), M.label);
      tie.position.set(-0.08, 0.17, 0);
      g.add(tie);
      const heap = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.12, 14), M.iron);
      heap.position.set(0.14, -0.12, 0.04);
      g.add(heap);
      break;
    }
    case 'gel_salve': {
      // Squat jar of green gel with a cloth lid.
      const jar = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.15, 0.2, 16), M.glass);
      jar.position.y = -0.04;
      g.add(jar);
      const gel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.135, 0.16, 16), M.slime);
      gel.position.y = -0.05;
      g.add(gel);
      const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 16), M.cloth);
      lid.position.y = 0.09;
      g.add(lid);
      break;
    }
    case 'fried_eggs': {
      // Two eggs in a dark pan with a handle.
      const pan = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.22, 0.05, 18), M.iron);
      g.add(pan);
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.05), M.woodDark);
      handle.position.set(0.37, 0.01, 0);
      g.add(handle);
      for (const x of [-0.08, 0.08]) {
        const white = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.015, 14), M.milk);
        white.position.set(x, 0.033, x * 0.4);
        g.add(white);
        const yolk = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), M.wheat);
        yolk.scale.y = 0.6;
        yolk.position.set(x, 0.05, x * 0.4);
        g.add(yolk);
      }
      break;
    }
    case 'fishing_rod': {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.022, 1.0, 6), M.wood);
      rod.rotation.z = -0.62;
      rod.position.set(-0.02, 0.08, 0);
      g.add(rod);
      const reel = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 10), M.metal);
      reel.rotation.x = Math.PI / 2;
      reel.position.set(0.0, -0.16, 0.03);
      g.add(reel);
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.42, 4), M.cloth);
      line.position.set(0.28, -0.1, 0);
      g.add(line);
      const bobber = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), M.iron);
      bobber.position.set(0.28, -0.31, 0);
      g.add(bobber);
      break;
    }
    case 'medical_kit': {
      const red = new THREE.MeshStandardMaterial({ color: 0xc23a30, roughness: 0.6 });
      box(g, 0.42, 0.3, 0.22, M.cloth);
      box(g, 0.14, 0.04, 0.23, red);
      box(g, 0.04, 0.14, 0.23, red);
      box(g, 0.3, 0.05, 0.06, M.iron, 0, 0.17, 0);
      break;
    }
    case 'repair_kit': {
      // Toolbox: a metal case with a wrench laid across the lid.
      box(g, 0.44, 0.26, 0.26, M.iron, 0, -0.06, 0);
      box(g, 0.44, 0.05, 0.27, M.metal, 0, 0.09, 0);
      box(g, 0.16, 0.05, 0.04, M.dark, 0, 0.13, 0);
      // Wrench: shaft plus an open jaw at each end.
      const shaft = box(g, 0.34, 0.05, 0.05, M.metal, 0.02, 0.19, 0);
      shaft.rotation.y = 0.35;
      const head = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.022, 6, 10, Math.PI * 1.4), M.metal);
      head.position.set(0.21, 0.19, -0.06);
      head.rotation.set(Math.PI / 2, 0, 0.8);
      g.add(head);
      const head2 = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.02, 6, 10, Math.PI * 1.4), M.metal);
      head2.position.set(-0.16, 0.2, 0.05);
      head2.rotation.set(Math.PI / 2, 0, -0.6);
      g.add(head2);
      break;
    }
    case 'cloth':
      box(g, 0.34, 0.06, 0.26, M.cloth, 0, 0, 0);
      box(g, 0.3, 0.05, 0.24, M.cloth, 0.01, 0.06, 0);
      box(g, 0.12, 0.02, 0.2, M.cloth, 0.2, -0.02, 0.1).rotation.y = 0.3;
      break;
    case 'sulfur_ore': {
      const a = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), M.rock);
      a.rotation.set(0.5, 0.4, 0.3);
      g.add(a);
      for (let i = 0; i < 4; i++) {
        const t = i * 1.9 + 0.9;
        const f = box(g, 0.1, 0.1, 0.1, M.oreSulfur,
          Math.cos(t) * 0.2, Math.sin(t * 1.2) * 0.18, Math.sin(t) * 0.2);
        f.rotation.set(t, t * 0.6, 0);
      }
      break;
    }
    case 'sulfur': {
      const a = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), M.sulfur);
      a.rotation.set(0.5, 0.3, 0.2);
      g.add(a);
      const b = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), M.sulfur);
      b.position.set(0.18, -0.1, 0.12);
      b.rotation.set(0.2, 0.8, 0.4);
      g.add(b);
      break;
    }
    case 'ammo_9':
    case 'ammo_556':
    case 'ammo_12':
    case 'ammo_762': {
      const long = id === 'ammo_556' || id === 'ammo_762';
      const shells = id === 'ammo_12' ? 2 : 3;
      for (let i = 0; i < shells; i++) {
        const b = bullet(long);
        b.position.set((i - (shells - 1) / 2) * 0.09, (i % 2) * 0.05, (i - (shells - 1) / 2) * 0.03);
        b.rotation.y = (i - (shells - 1) / 2) * 0.18;
        g.add(b);
      }
      break;
    }
    case 'dart': {
      // Slim dart: wooden shaft, iron tip and a cloth fletch, tip along -z.
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.36, 6), M.wood);
      shaft.rotation.x = Math.PI / 2;
      g.add(shaft);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.1, 6), M.iron);
      tip.rotation.x = -Math.PI / 2;
      tip.position.z = -0.23;
      g.add(tip);
      const fletch = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.008, 0.08), M.cloth);
      fletch.position.z = 0.15;
      g.add(fletch);
      break;
    }
    case 'arrow': {
      // Shaft + iron head + cross fletch, head along -z (matches the projectile).
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 8), M.wood);
      shaft.rotation.x = Math.PI / 2;
      g.add(shaft);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 8), M.iron);
      head.rotation.x = -Math.PI / 2;
      head.position.z = -0.32;
      g.add(head);
      const f1 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.012, 0.13), M.cloth);
      f1.position.z = 0.18;
      g.add(f1);
      const f2 = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.08, 0.13), M.cloth);
      f2.position.z = 0.18;
      g.add(f2);
      break;
    }
    case 'campfire': {
      const pit = assets.glb('campfire-pit');
      g.add(new THREE.Mesh(pit.geo, pit.mat));
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.3, 6), M.flame);
      flame.position.y = 0.35;
      g.add(flame);
      break;
    }
    case 'workbench1':
    case 'workbench2':
    case 'workbench3': {
      const wb = assets.glb('workbench');
      g.add(new THREE.Mesh(wb.geo, wb.mat));
      const lvl = parseInt(id.slice(-1), 10);
      box(g, 0.3, 0.2, 0.05,
        new THREE.MeshStandardMaterial({ color: lvl === 1 ? 0x8899aa : lvl === 2 ? 0xaa8844 : 0x994444 }),
        0, 1.05, 0.42);
      break;
    }
    case 'furnace':
      box(g, 0.5, 0.6, 0.5, M.rock, 0, 0.3, 0);
      box(g, 0.28, 0.2, 0.05, M.dark, 0, 0.26, 0.26);
      box(g, 0.2, 0.14, 0.02, M.glow, 0, 0.26, 0.28);
      break;
    case 'foundation':
      box(g, 0.5, 0.08, 0.5, M.planks);
      break;
    case 'wall':
      box(g, 0.5, 0.9, 0.09, M.planks);
      break;
    case 'roof':
      box(g, 0.52, 0.06, 0.52, M.planks);
      break;
    case 'door':
      box(g, 0.42, 0.9, 0.06, M.woodDark);
      box(g, 0.04, 0.04, 0.04, M.metal, 0.14, 0, 0.05);
      break;
    case 'sapling': {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.4, 6), M.woodDark);
      trunk.position.y = 0.2;
      g.add(trunk);
      const top = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), M.leaf);
      top.position.y = 0.5;
      g.add(top);
      break;
    }
    case 'sleeping_bag': {
      box(g, 0.34, 0.12, 0.22, M.bag);
      const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.34, 8), M.bag);
      roll.rotation.z = Math.PI / 2;
      roll.position.y = 0.1;
      g.add(roll);
      break;
    }
    case 'meat':
    case 'cooked_meat': {
      // Chunk of meat with a bone stub — raw reads pink, cooked brown.
      const chunk = new THREE.Mesh(new THREE.DodecahedronGeometry(0.2, 0),
        id === 'meat' ? M.meatRaw : M.meatCooked);
      chunk.scale.set(1.15, 0.8, 0.95);
      chunk.rotation.set(0.4, 0.6, 0.2);
      g.add(chunk);
      const bone = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.16, 8), M.bone);
      bone.rotation.z = Math.PI / 2 + 0.35;
      bone.position.set(0.22, -0.02, 0);
      g.add(bone);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), M.bone);
      knob.position.set(0.3, -0.08, 0);
      g.add(knob);
      break;
    }
    case 'hide_vest': {
      box(g, 0.42, 0.32, 0.16, M.hide, 0, -0.05, 0);
      for (const side of [-1, 1]) box(g, 0.10, 0.19, 0.14, M.hideDark, side * 0.14, 0.17, 0);
      box(g, 0.43, 0.05, 0.17, M.hideDark, 0, -0.13, 0);
      for (const y of [-0.03, 0.04]) box(g, 0.075, 0.018, 0.02, M.cloth, 0, y, 0.08);
      break;
    }
    case 'bone_armour': {
      box(g, 0.42, 0.32, 0.16, M.bone, 0, -0.05, 0);
      for (const side of [-1, 1]) box(g, 0.10, 0.19, 0.14, M.bone, side * 0.14, 0.17, 0);
      box(g, 0.43, 0.05, 0.17, M.hideDark, 0, -0.13, 0);
      for (const y of [-0.03, 0.04]) box(g, 0.075, 0.018, 0.02, M.hideDark, 0, y, 0.08);
      break;
    }
    case 'metal_armour': {
      box(g, 0.42, 0.32, 0.16, M.metal, 0, -0.05, 0);
      for (const side of [-1, 1]) box(g, 0.10, 0.19, 0.14, M.metal, side * 0.14, 0.17, 0);
      box(g, 0.43, 0.05, 0.17, M.iron, 0, -0.13, 0);
      for (const y of [-0.03, 0.04]) box(g, 0.075, 0.018, 0.02, M.iron, 0, y, 0.08);
      break;
    }
    case 'hide': {
      // Flat, squashed pelt with a darker patch.
      const pelt = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), M.hide);
      pelt.scale.set(1.3, 0.3, 1.05);
      pelt.rotation.set(0.15, 0.5, 0);
      g.add(pelt);
      const patch = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), M.hideDark);
      patch.scale.set(1.2, 0.25, 0.9);
      patch.position.set(0.1, 0.02, 0.05);
      patch.rotation.set(0.1, 0.9, 0);
      g.add(patch);
      break;
    }
    case 'bone': {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 8), M.bone);
      shaft.rotation.z = Math.PI / 2;
      g.add(shaft);
      for (const s of [-1, 1]) {
        for (const o of [-0.028, 0.028]) {
          const k = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), M.bone);
          k.position.set(s * 0.15, 0, o);
          g.add(k);
        }
      }
      break;
    }
    case 'slime_gel': {
      // Translucent green blob with a lighter shine.
      const blob = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), M.slime);
      blob.scale.set(1.15, 0.7, 1.15);
      g.add(blob);
      const shine = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), M.slimeShine);
      shine.position.set(-0.06, 0.12, 0.08);
      g.add(shine);
      break;
    }
    case 'feather': {
      const vane = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.44, 8), M.feather);
      vane.scale.set(1, 1, 0.28);
      vane.position.y = 0.05;
      g.add(vane);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.004, 0.56, 6), M.featherDark);
      shaft.position.set(0.02, -0.02, 0);
      g.add(shaft);
      break;
    }
    case 'egg': {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), M.egg);
      e.scale.set(0.85, 1.1, 0.85);
      g.add(e);
      break;
    }
    case 'dna': {
      // Small double helix: two spiral strands + rungs.
      const N = 7;
      for (let i = 0; i < N; i++) {
        const t = i / (N - 1);
        const y = (t - 0.5) * 0.44;
        const x1 = Math.sin(t * Math.PI * 2) * 0.07;
        const s1 = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), M.dna);
        s1.position.set(x1, y, 0);
        g.add(s1);
        const s2 = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), M.dna2);
        s2.position.set(-x1, y, 0);
        g.add(s2);
        const rung = new THREE.Mesh(
          new THREE.CylinderGeometry(0.012, 0.012, Math.abs(x1) * 2, 6), M.dna2);
        rung.rotation.z = Math.PI / 2;
        rung.position.y = y;
        g.add(rung);
      }
      break;
    }
    case 'fragment': {
      // Blueprint fragment: a glowing teal crystal shard (two interlocked
      // elongated octahedra) — reads as "research material" at hotbar size.
      const s1 = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), M.frag);
      s1.scale.set(0.55, 1.25, 0.55);
      s1.rotation.set(0.2, 0.5, 0.25);
      g.add(s1);
      const s2 = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), M.fragDark);
      s2.scale.set(0.55, 1.3, 0.55);
      s2.position.set(0.2, -0.12, 0.12);
      s2.rotation.set(0.5, 0.2, 0.6);
      g.add(s2);
      break;
    }
    case 'page_1': case 'page_2': case 'page_3': {
      // Blueprint page: a sheet of paper standing toward the camera (a
      // vertical card), with faint text lines and a tier-coloured corner
      // mark (green/blue/purple). A second sheet peeks out behind for depth.
      const tier = id === 'page_1' ? M.tier1 : id === 'page_2' ? M.tier2 : M.tier3;
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.012), M.paper);
      back.position.set(0.03, -0.02, -0.02);
      back.rotation.set(-0.08, 0.18, 0.04);
      g.add(back);
      const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.014), M.paper);
      sheet.rotation.set(-0.08, 0.12, -0.02);
      g.add(sheet);
      const lines = 5;
      for (let i = 0; i < lines; i++) {
        const w = i === lines - 1 ? 0.16 : 0.24;
        const l = new THREE.Mesh(new THREE.BoxGeometry(w, 0.016, 0.006), M.ink);
        l.position.set(-0.02, 0.13 - i * 0.07, 0.008);
        l.rotation.copy(sheet.rotation);
        g.add(l);
      }
      const mark = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.016), tier);
      mark.position.set(0.09, -0.14, 0.008);
      mark.rotation.copy(sheet.rotation);
      g.add(mark);
      break;
    }
    case 'book_1': case 'book_2': case 'book_3': {
      // Blueprint book: an upright closed hardcover, front cover toward the
      // camera. Tier-coloured covers top and bottom, a white page block
      // inset on the fore-edge, and a darker spine band on the left.
      const tier = id === 'book_1' ? M.tier1 : id === 'book_2' ? M.tier2 : M.tier3;
      const grp = new THREE.Group();
      box(grp, 0.34, 0.44, 0.02, tier, 0, 0, 0.045); // front cover
      box(grp, 0.34, 0.44, 0.02, tier, 0, 0, -0.045); // back cover
      box(grp, 0.3, 0.4, 0.07, M.paper, 0.01, 0, 0); // page block
      box(grp, 0.05, 0.44, 0.11, M.ink, -0.155, 0, 0); // spine
      box(grp, 0.22, 0.05, 0.006, M.ink, 0.02, 0.13, 0.052); // title band
      grp.rotation.set(-0.1, 0.32, 0);
      g.add(grp);
      break;
    }
    case 'milk': {
      // Glass bottle: body, milk fill, neck, metal cap.
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.3, 12), M.glass);
      body.position.y = -0.05;
      g.add(body);
      const fill = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.24, 12), M.milk);
      fill.position.y = -0.07;
      g.add(fill);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, 0.1, 12), M.glass);
      neck.position.y = 0.17;
      g.add(neck);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 12), M.metal);
      cap.position.y = 0.24;
      g.add(cap);
      break;
    }
    case 'wool': {
      // A ball of yarn: sphere with winding bands.
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), M.wool);
      g.add(ball);
      for (let i = 0; i < 3; i++) {
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.02, 6, 20), M.wool);
        band.rotation.set(i * 0.9 + 0.4, i * 1.1, 0);
        g.add(band);
      }
      break;
    }
    case 'wheat': {
      // A sheaf of stalks tied mid-way, grain heads at the top.
      for (let i = 0; i < 5; i++) {
        const a = (i - 2) * 0.28;
        const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.5, 6), M.wheat);
        stalk.position.set(Math.sin(a) * 0.1, 0.05, Math.cos(a) * 0.02);
        stalk.rotation.z = -a * 0.7;
        g.add(stalk);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), M.wheat);
        head.scale.set(0.7, 1.5, 0.7);
        head.position.set(Math.sin(a) * 0.16, 0.32, 0);
        g.add(head);
      }
      const tie = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.015, 6, 12), M.cloth);
      tie.rotation.x = Math.PI / 2;
      tie.position.y = -0.05;
      g.add(tie);
      break;
    }
    case 'wheat_seed':
    case 'hemp_seed': {
      // A small cloth pouch with a few kernels spilling out.
      const pouch = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), M.cloth);
      pouch.scale.set(1, 0.85, 0.8);
      pouch.position.y = -0.04;
      g.add(pouch);
      const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.015, 6, 12), M.woodDark);
      mouth.rotation.x = Math.PI / 2;
      mouth.position.y = 0.08;
      g.add(mouth);
      for (let i = 0; i < 5; i++) {
        const k = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 5), id === 'wheat_seed' ? M.wheat : M.sprout);
        k.scale.set(0.7, 1.3, 0.7);
        k.position.set((i - 2) * 0.035, 0.1 + (i % 2) * 0.03, 0.02 * (i % 3 - 1));
        g.add(k);
      }
      break;
    }
    case 'generator': {
      // Metal box with vent slats and a fuel gauge.
      box(g, 0.4, 0.44, 0.3, M.iron, 0, 0, 0);
      for (let i = 0; i < 4; i++) {
        box(g, 0.24, 0.03, 0.02, M.vent, 0, 0.12 - i * 0.06, 0.16);
      }
      box(g, 0.1, 0.08, 0.02, M.dark, -0.12, -0.14, 0.16);
      box(g, 0.07, 0.05, 0.01, M.glow, -0.12, -0.14, 0.17);
      break;
    }
    case 'recycler': {
      // Box with a funnel intake and scrap visible at the front.
      box(g, 0.4, 0.44, 0.3, M.metal, 0, -0.02, 0);
      const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.07, 0.14, 10, 1, true), M.iron);
      funnel.position.y = 0.28;
      g.add(funnel);
      box(g, 0.1, 0.06, 0.1, M.iron, 0.08, 0.05, 0.16);
      box(g, 0.08, 0.05, 0.08, M.metal, -0.08, 0.1, 0.16);
      break;
    }
    case 'battery': {
      // Cell bank: housing, four charge cells and two terminal posts.
      box(g, 0.46, 0.34, 0.26, M.iron, 0, 0, 0);
      for (let i = 0; i < 4; i++) {
        box(g, 0.07, 0.2, 0.02, i < 3 ? M.glow : M.dark, -0.16 + i * 0.1, 0.02, 0.14);
      }
      box(g, 0.05, 0.12, 0.05, M.metal, 0.14, 0.22, 0);
      box(g, 0.05, 0.12, 0.05, M.metal, -0.14, 0.22, 0);
      break;
    }
    case 'crop_plot': {
      // Tilled soil with furrows and young sprouts.
      box(g, 0.5, 0.1, 0.5, M.soil, 0, 0, 0);
      for (let i = 0; i < 3; i++) {
        box(g, 0.44, 0.02, 0.08, M.woodDark, 0, 0.05, -0.14 + i * 0.14);
      }
      for (const [x, z] of [[-0.12, -0.14], [0.1, 0], [-0.05, 0.14], [0.14, 0.1]]) {
        const s = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.1, 5), M.sprout);
        s.position.set(x, 0.1, z);
        g.add(s);
      }
      break;
    }
    case 'cow_pen':
    case 'sheep_pen': {
      // A small pen: four posts, rails, and the animal inside.
      for (const [x, z] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) {
        box(g, 0.04, 0.24, 0.04, M.woodDark, x, 0.12, z);
      }
      for (const z of [-0.2, 0.2]) {
        box(g, 0.44, 0.03, 0.03, M.wood, 0, 0.18, z);
      }
      for (const x of [-0.2, 0.2]) {
        box(g, 0.03, 0.03, 0.44, M.wood, x, 0.18, 0);
      }
      if (id === 'cow_pen') {
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.14), M.milk);
        body.position.y = 0.14;
        g.add(body);
        const spot = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.15), M.iron);
        spot.position.set(0.04, 0.16, 0);
        g.add(spot);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.09), M.milk);
        head.position.set(-0.14, 0.2, 0);
        g.add(head);
      } else {
        const body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.13, 0), M.wool);
        body.scale.set(1.3, 0.9, 1);
        body.position.y = 0.14;
        g.add(body);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), M.wool);
        head.position.set(-0.16, 0.18, 0);
        g.add(head);
      }
      break;
    }
    case 'grilled_fish': {
      // Skewer: a charred fillet on a stick with a lemon wedge.
      const fillet = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.26, 4, 8), M.meatCooked);
      fillet.rotation.z = Math.PI / 2;
      fillet.scale.set(1, 1, 0.6);
      g.add(fillet);
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.62, 6), M.wood);
      stick.rotation.z = Math.PI / 2;
      stick.position.set(0.0, 0.02, 0.02);
      g.add(stick);
      const lemon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), M.wheat);
      lemon.scale.set(1, 0.55, 1);
      lemon.position.set(-0.24, -0.05, 0.06);
      g.add(lemon);
      break;
    }
    case 'hearty_stew': {
      // Iron pot with a lid knob and a wooden spoon.
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.2, 0.24, 14), M.iron);
      pot.position.y = -0.04;
      g.add(pot);
      const broth = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.215, 0.04, 14), M.meatCooked);
      broth.position.y = 0.08;
      g.add(broth);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.022, 6, 16), M.metal);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 0.08;
      g.add(rim);
      const spoon = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.5, 6), M.wood);
      spoon.rotation.z = -0.6;
      spoon.position.set(0.12, 0.24, 0);
      g.add(spoon);
      for (const hx of [-0.3, 0.3]) {
        const handle = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.018, 6, 10), M.iron);
        handle.position.set(hx * 0.85, 0, 0);
        handle.rotation.y = Math.PI / 2;
        g.add(handle);
      }
      break;
    }
    case 'saddle': {
      // Seat, pommel and two hanging flaps with a stirrup.
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.1, 0.3), M.hide);
      seat.position.y = 0.08;
      g.add(seat);
      const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.18, 6), M.hideDark);
      pommel.position.set(-0.21, 0.2, 0);
      g.add(pommel);
      const cantle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.24), M.hideDark);
      cantle.position.set(0.2, 0.16, 0);
      g.add(cantle);
      for (const z of [-0.15, 0.15]) {
        const flap = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.3, 0.025), M.hideDark);
        flap.position.set(0.02, -0.1, z * 1.05);
        g.add(flap);
        const stirrup = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.012, 4, 10), M.metal);
        stirrup.position.set(0.02, -0.28, z * 1.15);
        g.add(stirrup);
      }
      const strap = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.018, 4, 14), M.hideDark);
      strap.rotation.x = Math.PI / 2;
      strap.scale.set(1, 0.55, 1);
      strap.position.y = -0.02;
      g.add(strap);
      break;
    }
    case 'porridge': {
      // Clay bowl with a milky oat fill and a berry on top.
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.14, 0.16, 14), M.planks);
      bowl.position.y = -0.06;
      g.add(bowl);
      const fill = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.16, 0.05, 14), M.milk);
      fill.position.y = 0.05;
      g.add(fill);
      for (let i = 0; i < 5; i++) {
        const oat = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 4), M.wheat);
        const a = (i / 5) * Math.PI * 2;
        oat.position.set(Math.cos(a) * 0.1, 0.09, Math.sin(a) * 0.1);
        g.add(oat);
      }
      const berry = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), M.meatRaw);
      berry.position.set(0, 0.11, 0);
      g.add(berry);
      const spoon = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.02, 0.42, 6), M.wood);
      spoon.rotation.z = 0.9;
      spoon.position.set(0.18, 0.18, 0.02);
      g.add(spoon);
      break;
    }
    default:
      return null;
  }
  return g;
}

// ---- offscreen studio renderer -----------------------------------------

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Exact world-space bounding box: transform every vertex. Box3.setFromObject
 * is conservative for rotated meshes — it applies the world matrix to the
 * local AABB's corners, which lie outside non-boxy geometry (a dodecahedron's
 * box corners are ~1.6x farther out than its vertices) and inflate the box.
 */
export function exactBox(obj: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  obj.updateWorldMatrix(true, true);
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.attributes.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      box.expandByPoint(v);
    }
  });
  return box;
}

let _renderer: THREE.WebGLRenderer | null = null;
let _scene: THREE.Scene | null = null;
let _camera: THREE.PerspectiveCamera | null = null;

function ensureRenderer(size: number): void {
  if (_renderer) return;
  _renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  _renderer.setSize(size, size);
  _renderer.setPixelRatio(1);
  _renderer.setClearColor(0x000000, 0);
  _scene = new THREE.Scene();

  // Studio environment (three.js RoomEnvironment) so metallic surfaces
  // reflect something instead of reading black.
  const pmrem = new THREE.PMREMGenerator(_renderer);
  _scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  // Three-point studio lighting + soft ambient. Keener than the in-game sun
  // but not blown out: RoomEnvironment reflections at reduced intensity keep
  // metals and light materials from reading pure white.
  const key = new THREE.DirectionalLight(0xffffff, 1.7);
  key.position.set(1.6, 2.2, 1.8);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.5);
  fill.position.set(-2.2, 0.6, 1.4);
  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(-0.6, 1.6, -2.2);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x3a3a3a, 0.4);
  _scene.add(key, fill, rim, hemi);
  _scene.environmentIntensity = 0.5;

  // Short focal length (small fov) = "catalog" look, minimal perspective
  // distortion. All icons share this exact camera rig.
  _camera = new THREE.PerspectiveCamera(28, 1, 0.01, 100);
}

/**
 * Render an item icon: the item's 3D model, centered and fit-to-frame, at a
 * fixed 3/4 angle (slightly above, from the right), on a transparent square.
 * Returns a PNG data URL (or '' if the item has no mesh).
 */
export function renderItemIcon(id: string, assets: Assets, size = 512): string {
  ensureRenderer(size);
  const mesh = buildIconMesh(id, assets);
  if (!mesh || !_renderer || !_scene || !_camera) return '';

  // Center the model on the origin.
  const bb = exactBox(mesh);
  const center = bb.getCenter(new THREE.Vector3());
  mesh.position.sub(center);
  mesh.updateWorldMatrix(true, true);

  // Fixed 3/4 "product" angle (slightly above, from the right).
  const elev = 0.42;
  const azim = -0.5;
  const dir = new THREE.Vector3(
    Math.cos(elev) * Math.sin(azim),
    Math.sin(elev),
    Math.cos(elev) * Math.cos(azim),
  ); // unit direction from origin to the camera
  const right = new THREE.Vector3().crossVectors(UP, dir).normalize();
  const trueUp = new THREE.Vector3().crossVectors(dir, right);

  // Fit the projected silhouette to the frame: exact per-vertex NDC extent at
  // the camera angle, so every item fills the same ~83% of the frame with no
  // clipping and no inflation (a bounding-sphere fit leaves chunky items
  // small and is what setFromObject's conservative box made worse).
  const f = 1 / Math.tan((_camera.fov * Math.PI) / 360);
  const verts: THREE.Vector3[] = [];
  mesh.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.attributes.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      verts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    }
  });
  const MARGIN = 1.2;
  let dist = bb.getSize(new THREE.Vector3()).length() * 1.5 + 0.5;
  for (let iter = 0; iter < 5; iter++) {
    let maxNdc = 0;
    for (const v of verts) {
      const zc = dist - v.dot(dir); // depth in front of the camera
      if (zc < 0.05) continue;
      const nx = (Math.abs(v.dot(right)) * f) / zc;
      const ny = (Math.abs(v.dot(trueUp)) * f) / zc;
      if (nx > maxNdc) maxNdc = nx;
      if (ny > maxNdc) maxNdc = ny;
    }
    if (maxNdc < 1e-6) break;
    dist *= maxNdc * MARGIN;
  }

  _camera.position.copy(dir).multiplyScalar(dist);
  _camera.lookAt(0, 0, 0);

  _scene.add(mesh);
  _renderer.render(_scene, _camera);
  const url = _renderer.domElement.toDataURL('image/png');
  _scene.remove(mesh);
  mesh.traverse((o) => {
    if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
  });
  return url;
}
