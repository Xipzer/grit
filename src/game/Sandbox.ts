import * as THREE from 'three';
import { World } from '../world/World';
import { Assets } from '../world/assets';
import { buildItemMesh } from './Tools';
import { buildIconMesh, exactBox } from './icons';
import { ITEMS } from './items';

/**
 * Sandbox display: a ring of labelled pedestals around spawn, one per
 * inspectable item (weapons dead-ahead, where the player faces at spawn),
 * plus a small building cluster in front. Display props only — no
 * collision, no hp, walk right through.
 */

/** Items shown as their real held model (GLB guns / long melee); the rest
 *  use the studio icon mesh. */
const HELD = new Set([
  'pistol', 'rifle', 'sniper', 'shotgun', 'spear', 'bow',
  'stone_hatchet', 'metal_hatchet', 'stone_pickaxe', 'metal_pickaxe',
  'machete', 'torch', 'ak47', 'suomi', 'luger', 'uzi', 'm16',
  'knife', 'fireaxe', 'katana', 'sledge', 'battleaxe',
]);

/** Pedestal ring order: weapons first (dead-ahead), then tools, resources,
 *  buildings, consumable. */
const RING: string[] = [
  'pistol', 'rifle', 'sniper', 'shotgun', 'spear', 'bow',
  'ak47', 'suomi', 'luger', 'uzi', 'm16',
  'knife', 'fireaxe', 'katana', 'sledge', 'battleaxe',
  'rock', 'stone_hatchet', 'metal_hatchet', 'stone_pickaxe', 'metal_pickaxe', 'machete', 'torch',
  'wood', 'stone', 'metal_ore', 'metal_fragment', 'scrap', 'cloth', 'sulfur_ore', 'sulfur',
  'ammo_9', 'ammo_556', 'ammo_12', 'ammo_762',
  'campfire', 'workbench1', 'workbench2', 'workbench3', 'furnace',
  'foundation', 'wall', 'roof', 'door', 'sapling', 'sleeping_bag',
  'food',
];

const RING_RADIUS = 11; // metres from spawn
const MAX_ITEM = 0.9; // shrink anything longer than this to fit the pedestal

function labelSprite(name: string, sub: string): THREE.Sprite {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 80;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = 'rgba(8, 10, 14, 0.72)';
  ctx.fillRect(0, 0, 256, 80);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 254, 78);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 26px system-ui, sans-serif';
  ctx.fillText(name, 128, 34, 240);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.font = '500 16px system-ui, sans-serif';
  ctx.fillText(sub, 128, 60, 240);
  const tex = new THREE.CanvasTexture(cv);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(1.7, 0.53, 1);
  return sp;
}

export function buildSandboxDisplay(
  world: World,
  assets: Assets,
  scene: THREE.Scene,
  spawn: { x: number; y: number; z: number },
): void {
  const group = new THREE.Group();
  group.name = 'sandbox-display';

  const stone = new THREE.MeshStandardMaterial({ color: 0x7d7f85, roughness: 0.95 });
  const stoneDark = new THREE.MeshStandardMaterial({ color: 0x55575d, roughness: 0.95 });
  const N = RING.length;

  RING.forEach((id, i) => {
    // i=0 sits dead-ahead of spawn (yaw 0 faces -Z).
    const a = (i / N) * Math.PI * 2;
    const x = spawn.x + Math.sin(a) * RING_RADIUS;
    const z = spawn.z - Math.cos(a) * RING_RADIUS;
    const y0 = world.heightAt(x, z);

    // Pedestal: base disc, column, top disc.
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.56, 0.14, 10), stoneDark);
    base.position.set(x, y0 + 0.07, z);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 0.95, 8), stone);
    col.position.set(x, y0 + 0.615, z);
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.3, 0.09, 10), stone);
    top.position.set(x, y0 + 1.135, z);
    for (const m of [base, col, top]) {
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }

    // Item mesh: real model for guns/melee/tools, studio icon otherwise.
    const mesh = HELD.has(id) ? buildItemMesh(id) : buildIconMesh(id, assets);
    if (mesh) {
      const holder = new THREE.Group();
      holder.add(mesh);
      holder.updateWorldMatrix(true, true);
      const box = exactBox(holder);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const f = Math.min(1, MAX_ITEM / Math.max(size.x, size.y, size.z));
      // Scale about the mesh origin, then translate so the exact centre
      // lands on the holder origin: p' = (p - c) * f.
      mesh.scale.multiplyScalar(f);
      mesh.position.sub(center).multiplyScalar(f);
      const topY = y0 + 1.18;
      holder.position.set(x, topY + 0.02 + (size.y * f) / 2, z);
      // Item forward is -Z: aim +Z away from spawn so the face/barrel
      // points at the player standing at spawn.
      holder.lookAt(2 * x - spawn.x, holder.position.y, 2 * z - spawn.z);
      holder.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.castShadow = true;
      });
      group.add(holder);

      const def = ITEMS[id];
      const sub = def.kind === 'weapon' ? `weapon · ${def.damage} dmg` : def.kind;
      const label = labelSprite(def.name, sub);
      label.position.set(x, topY + 0.02 + size.y * f + 0.42, z);
      group.add(label);
    }
  });

  scene.add(group);

  // ------------------------------------------------------------ cluster
  // A small built base in front of spawn (cells relative to spawn's cell):
  // lit campfire, workbench, furnace, 2x2 foundations, wall row + door,
  // two roofs, a sapling. Idempotent: existing cells are kept (a save
  // reload restores them) and the campfire is relit if it burned out.
  const cx0 = Math.floor(spawn.x);
  const cz0 = Math.floor(spawn.z);
  const put = (dx: number, dz: number, type: string, extra?: { lit?: number }): void => {
    const cx = cx0 + dx;
    const cz = cz0 + dz;
    if (world.placedAt(cx, cz)) return;
    world.setPlaced({
      id: world.placedKey(cx, cz),
      type,
      x: cx,
      z: cz,
      y: world.heightAt(cx + 0.5, cz + 0.5),
      extra,
    });
  };
  put(0, -5, 'campfire', { lit: 1 });
  put(-3, -4, 'workbench1');
  put(3, -4, 'furnace');
  put(0, -7, 'foundation');
  put(1, -7, 'foundation');
  put(0, -8, 'foundation');
  put(1, -8, 'foundation');
  put(-4, -9, 'wall');
  put(-3, -9, 'wall');
  put(-2, -9, 'wall');
  put(-5, -9, 'door');
  put(4, -8, 'roof');
  put(5, -8, 'roof');
  put(5, -6, 'sapling');

  const fire = world.placedAt(cx0, cz0 - 5);
  if (fire && fire.type === 'campfire' && (fire.extra?.lit ?? 0) <= 0) {
    world.relightCampfire(fire.id);
  }
}
