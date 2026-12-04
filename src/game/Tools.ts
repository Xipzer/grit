import * as THREE from 'three';

/**
 * Held-item meshes for first person. Melee tools and food are procedural
 * low-poly; firearms are realistic GLB prototypes (Makarov, M4A1, sniper,
 * shotgun) registered via setGunProtos. Every mesh points "forward" (-z).
 */

const WOOD = new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9 });
const WOOD_DARK = new THREE.MeshStandardMaterial({ color: 0x5d4630, roughness: 0.9 });
const STONE = new THREE.MeshStandardMaterial({ color: 0x9a9a94, roughness: 0.95 });
const METAL = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.35, metalness: 0.8 });
const IRON = new THREE.MeshStandardMaterial({ color: 0x4a4d55, roughness: 0.5, metalness: 0.7 });
const BLADE = new THREE.MeshStandardMaterial({ color: 0xd4d8de, roughness: 0.25, metalness: 0.9 });
const FLAME = new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9 });

let gunProtos: Record<string, THREE.Object3D> = {};

/** Register loaded gun prototypes (item id -> prototype Object3D). */
export function setGunProtos(protos: Record<string, THREE.Object3D>): void {
  gunProtos = protos;
}

function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

function cyl(r: number, len: number, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
  m.position.set(x, y, z);
  return m;
}

function handle(len: number, mat: THREE.Material = WOOD): THREE.Group {
  const g = new THREE.Group();
  const h = cyl(0.025, len, mat);
  h.rotation.x = Math.PI / 2;
  h.position.z = -len / 2;
  g.add(h);
  return g;
}

export function buildItemMesh(id: string): THREE.Object3D | null {
  switch (id) {
    case 'rock': {
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.09, 0), STONE);
      m.position.z = -0.15;
      return m;
    }
    case 'stone_hatchet':
    case 'metal_hatchet': {
      const g = new THREE.Group();
      g.add(handle(0.55));
      const head = box(0.14, 0.12, 0.06, id === 'metal_hatchet' ? METAL : STONE, 0.02, 0.03, -0.5);
      g.add(head);
      return g;
    }
    case 'stone_pickaxe':
    case 'metal_pickaxe': {
      const g = new THREE.Group();
      g.add(handle(0.6));
      const head = box(0.34, 0.05, 0.05, id === 'metal_pickaxe' ? METAL : STONE, 0, 0.05, -0.52);
      head.rotation.z = 0.12;
      g.add(head);
      return g;
    }
    case 'machete': {
      const g = new THREE.Group();
      g.add(handle(0.28, WOOD_DARK));
      const blade = box(0.05, 0.16, 0.3, BLADE, 0, 0.02, -0.44);
      blade.rotation.y = 0.15;
      g.add(blade);
      return g;
    }
    case 'spear': {
      const g = new THREE.Group();
      const shaft = cyl(0.018, 1.5, WOOD);
      shaft.rotation.x = Math.PI / 2;
      shaft.position.z = -0.75;
      g.add(shaft);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.22, 6), BLADE);
      tip.rotation.x = -Math.PI / 2;
      tip.position.z = -1.55;
      g.add(tip);
      return g;
    }
    case 'bow': {
      const g = new THREE.Group();
      const arc = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.02, 6, 12, Math.PI * 0.8), WOOD_DARK);
      arc.rotation.z = Math.PI / 2 - Math.PI * 0.4;
      arc.position.z = -0.2;
      g.add(arc);
      const string = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.62, 4), IRON);
      string.rotation.x = Math.PI / 2;
      string.position.set(0, 0, -0.08);
      g.add(string);
      return g;
    }
    case 'pistol': {
      const proto = gunProtos.pistol;
      if (proto) return proto.clone();
      const g = new THREE.Group();
      g.add(box(0.05, 0.09, 0.22, IRON, 0, 0, -0.16));
      const grip = box(0.05, 0.14, 0.06, WOOD_DARK, 0, -0.1, -0.05);
      grip.rotation.x = 0.25;
      g.add(grip);
      g.add(box(0.03, 0.03, 0.12, IRON, 0, 0.02, -0.3));
      return g;
    }
    case 'rifle': {
      const proto = gunProtos.rifle;
      if (proto) return proto.clone();
      const g = new THREE.Group();
      g.add(box(0.05, 0.07, 0.7, IRON, 0, 0, -0.4));
      const barrel = cyl(0.015, 0.35, IRON);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.z = -0.95;
      g.add(barrel);
      const stock = box(0.05, 0.09, 0.22, WOOD_DARK, 0, -0.02, -0.05);
      g.add(stock);
      return g;
    }
    case 'sniper': {
      const proto = gunProtos.sniper;
      if (proto) return proto.clone();
      const g = new THREE.Group();
      g.add(box(0.05, 0.07, 0.9, IRON, 0, 0, -0.45));
      const barrel = cyl(0.012, 0.5, IRON);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.z = -1.2;
      g.add(barrel);
      const scope = cyl(0.025, 0.28, IRON);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.07, -0.5);
      g.add(scope);
      const stock = box(0.05, 0.09, 0.26, WOOD_DARK, 0, -0.02, -0.08);
      g.add(stock);
      return g;
    }
    case 'shotgun': {
      const proto = gunProtos.shotgun;
      if (proto) return proto.clone();
      const g = new THREE.Group();
      g.add(box(0.06, 0.07, 0.75, IRON, 0, 0, -0.38));
      const barrel = cyl(0.018, 0.4, IRON);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.03, -0.85);
      g.add(barrel);
      const stock = box(0.055, 0.09, 0.26, WOOD_DARK, 0, -0.02, -0.06);
      g.add(stock);
      return g;
    }
    case 'torch': {
      const g = new THREE.Group();
      const stick = cyl(0.02, 0.4, WOOD);
      stick.rotation.x = Math.PI / 2;
      stick.position.z = -0.2;
      g.add(stick);
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.14, 6), FLAME);
      flame.rotation.x = -Math.PI / 2;
      flame.position.z = -0.45;
      g.add(flame);
      return g;
    }
    case 'food': {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.12, 10), METAL);
      m.rotation.x = Math.PI / 2;
      m.position.z = -0.15;
      return m;
    }
    default:
      return null;
  }
}
