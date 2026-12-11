import * as THREE from 'three';
import { heldSeed, upgradeHeldMaterial } from './fp/materials';

/**
 * Held-item meshes for first person. Melee tools and food are procedural
 * low-poly; firearms are realistic GLB prototypes (Makarov, M4A1, sniper,
 * shotgun) registered via setHeldProtos. Every mesh points "forward" (-z).
 */

const WOOD = new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9 });
const WOOD_DARK = new THREE.MeshStandardMaterial({ color: 0x5d4630, roughness: 0.9 });
const STONE = new THREE.MeshStandardMaterial({ color: 0x9a9a94, roughness: 0.95 });
const METAL = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.35, metalness: 0.8 });
const IRON = new THREE.MeshStandardMaterial({ color: 0x4a4d55, roughness: 0.5, metalness: 0.7 });
const BLADE = new THREE.MeshStandardMaterial({ color: 0xd4d8de, roughness: 0.25, metalness: 0.9 });
const FLAME = new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9 });
const COPPER = new THREE.MeshStandardMaterial({ color: 0xb87333, roughness: 0.4, metalness: 0.8 });

let heldProtos: Record<string, THREE.Object3D> = {};

/** Register loaded gun prototypes (item id -> prototype Object3D). */
export function setHeldProtos(protos: Record<string, THREE.Object3D>): void {
  heldProtos = protos;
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
  const m = buildItemMeshRaw(id);
  if (!m) return null;
  // Materials are cloned per held item so the per-tool seed (grain phase,
  // colour jitter, wear) never leaks between tools sharing a base material.
  const seed = heldSeed(id);
  m.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const styled = mats.map((x) => upgradeHeldMaterial(x.clone(), seed));
    o.material = Array.isArray(o.material) ? styled : styled[0];
  });
  return m;
}

function buildItemMeshRaw(id: string): THREE.Object3D | null {
  switch (id) {
    case 'wood': return box(0.07, 0.05, 0.25, WOOD, 0, 0, -0.06);
    case 'stone':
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
    case 'fishing_rod': {
      const g = new THREE.Group();
      // Tapered rod angled up and forward out of the grip.
      const rod = new THREE.Group();
      const lower = cyl(0.012, 0.8, WOOD);
      lower.rotation.x = Math.PI / 2;
      lower.position.z = -0.4;
      const upper = cyl(0.006, 0.55, WOOD_DARK);
      upper.rotation.x = Math.PI / 2;
      upper.position.z = -1.05;
      rod.add(lower, upper);
      rod.rotation.x = 0.24; // tip rises
      rod.position.y = 0.08;
      g.add(rod);
      // Reel and crank.
      const reel = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.025, 10), METAL);
      reel.rotation.z = Math.PI / 2;
      reel.position.set(0.01, 0.04, -0.32);
      g.add(reel);
      // Line and bobber hanging from the tip.
      const tip = new THREE.Vector3(0, 0.08 + Math.sin(0.24) * 1.32, -Math.cos(0.24) * 1.32);
      const hook = new THREE.Vector3(0.02, -0.3, -1.15);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([tip, hook]),
        new THREE.LineBasicMaterial({ color: 0xcfc8b8 }),
      );
      g.add(line);
      const bobber = new THREE.Mesh(
        new THREE.SphereGeometry(0.022, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0xd8402a, roughness: 0.6 }),
      );
      bobber.position.copy(hook);
      g.add(bobber);
      return g;
    }
    case 'bow': {
      // Vertical bow: limb tips up/down (±y), string vertical, arrow along -z.
      // The arc is a semicircle in the YZ plane; the belly (grip) sits on the
      // group origin (where the right hand is) and the tips extend up/down and
      // slightly forward. The string is the chord in front of the grip; the
      // nocked arrow rests on it and is pulled back toward the face on draw.
      // userData hooks drive the draw animation (Character updates them):
      //   tips / nockRest / nockDraw : local anchors
      //   string : 3-point line (tipTop, nock, tipBottom)
      //   arrow  : nocked arrow, visible while drawing
      const g = new THREE.Group();
      const R = 0.3;
      const arc = new THREE.Mesh(new THREE.TorusGeometry(R, 0.022, 6, 24, Math.PI), WOOD_DARK);
      // Orient the half-torus into the YZ plane: tips to ±y, belly to +z.
      // (Default half-torus: tips at ±x, belly at +y, in the XY plane.)
      // Euler XYZ composes as Rx·Ry·Rz; with x=0 that is Ry·Rz, which maps
      // tips (±R,0,0) -> (0,±R,0) and belly (0,R,0) -> (0,0,R).
      arc.rotation.set(0, Math.PI / 2, Math.PI / 2);
      // Shift the arc so the belly (grip) lands on the group origin.
      arc.position.set(0, 0, -R);
      g.add(arc);
      // Limb tip caps (string nubs).
      for (const sy of [1, -1]) {
        const tip = new THREE.Mesh(new THREE.SphereGeometry(0.024, 6, 6), WOOD);
        tip.position.set(0, sy * R, -R);
        g.add(tip);
      }
      // Grip handle on the belly (at the origin, where the hand is).
      g.add(box(0.05, 0.16, 0.05, WOOD, 0, 0, 0));
      // String: dynamic 3-point line (updated per frame by Character).
      const stringGeo = new THREE.BufferGeometry();
      stringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      const string = new THREE.Line(
        stringGeo,
        new THREE.LineBasicMaterial({ color: 0xcfc8b8 }),
      );
      string.frustumCulled = false;
      g.add(string);
      // Nocked arrow (head along -z), origin at the nock.
      const arrow = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.55, 6), WOOD);
      shaft.rotation.x = Math.PI / 2;
      shaft.position.z = -0.275;
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.09, 6), BLADE);
      head.rotation.x = -Math.PI / 2;
      head.position.z = -0.59;
      const fletch = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.008, 0.09), new THREE.MeshStandardMaterial({ color: 0xd8d2c0, roughness: 0.9 }));
      fletch.position.z = -0.05;
      arrow.add(shaft, head, fletch);
      arrow.visible = false;
      g.add(arrow);
      g.userData = {
        bow: true,
        tips: [new THREE.Vector3(0, R, -R), new THREE.Vector3(0, -R, -R)],
        nockRest: new THREE.Vector3(0, 0, -R),
        nockDraw: new THREE.Vector3(0, 0, -R + 0.18),
        string,
        arrow,
      };
      return g;
    }
    case 'pistol': {
      const proto = heldProtos.pistol;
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
      const proto = heldProtos.rifle;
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
      const proto = heldProtos.sniper;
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
      const proto = heldProtos.shotgun;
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
    // ---- tier guns + melee (CC0 GLB prototypes) ----
    case 'ak47':
    case 'greaser':
    case 'suomi':
    case 'luger':
    case 'knife':
    case 'fireaxe':
    case 'katana':
    case 'sledge':
    case 'battleaxe': {
      const proto = heldProtos[id];
      if (proto) return proto.clone();
      // Fallback before the GLBs finish loading: a plain held stick.
      const g = new THREE.Group();
      g.add(handle(0.5));
      g.add(box(0.06, 0.1, 0.2, METAL, 0, 0.02, -0.5));
      return g;
    }
    case 'wire': {
      // A coil of copper cable with a stripped lead end.
      const g = new THREE.Group();
      const c1 = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.03, 8, 18), COPPER);
      c1.position.z = -0.12;
      c1.rotation.x = 0.35;
      g.add(c1);
      const c2 = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.026, 8, 18), COPPER);
      c2.position.set(0.02, 0.02, -0.17);
      c2.rotation.x = 0.35;
      g.add(c2);
      const lead = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 6), METAL);
      lead.rotation.x = Math.PI / 2;
      lead.position.set(-0.08, -0.02, -0.22);
      g.add(lead);
      return g;
    }
    // ---- blueprint rework additions (roadmap 1.1): procedural, real-world
    // scale, grip at origin, barrel along -z (matches Character pose tables).
    case 'uzi': {
      const g = new THREE.Group();
      // Receiver body.
      g.add(box(0.04, 0.06, 0.16, IRON, 0, 0.06, -0.1));
      // Short barrel.
      const barrel = cyl(0.012, 0.1, IRON);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.07, -0.24);
      g.add(barrel);
      // Distinctive forward magazine (in front of the grip).
      g.add(box(0.03, 0.13, 0.05, IRON, 0, 0.01, -0.15));
      // Trigger grip at the origin.
      const grip = box(0.035, 0.09, 0.04, WOOD_DARK, 0, -0.04, 0);
      grip.rotation.x = 0.15;
      g.add(grip);
      // Small wire stock at the rear.
      g.add(box(0.02, 0.05, 0.06, IRON, 0, 0.04, 0.04));
      return g;
    }
    case 'm16': {
      const g = new THREE.Group();
      // Receiver.
      g.add(box(0.05, 0.07, 0.4, IRON, 0, 0.05, -0.25));
      // Long barrel.
      const barrel = cyl(0.013, 0.5, IRON);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.06, -0.65);
      g.add(barrel);
      // Handguard forward of the receiver.
      g.add(box(0.055, 0.05, 0.25, WOOD_DARK, 0, 0.05, -0.45));
      // Curved magazine (approximated) in front of the grip.
      const mag = box(0.04, 0.15, 0.08, IRON, 0, -0.05, -0.18);
      mag.rotation.x = 0.2;
      g.add(mag);
      // Stock at the rear.
      g.add(box(0.05, 0.08, 0.22, WOOD_DARK, 0, 0.02, 0.06));
      // Trigger grip at the origin.
      const grip = box(0.035, 0.09, 0.04, WOOD_DARK, 0, -0.04, 0);
      grip.rotation.x = 0.15;
      g.add(grip);
      // Front sight post.
      g.add(box(0.01, 0.04, 0.02, IRON, 0, 0.1, -0.85));
      return g;
    }
    case 'boomerang': {
      // Bent V throwing stick: two flattened arms swept forward.
      const g = new THREE.Group();
      const arm = (rot: number): THREE.Mesh => {
        const m = box(0.05, 0.03, 0.3, WOOD, 0, 0, -0.15);
        m.rotation.y = rot;
        return m;
      };
      g.add(arm(0.35));
      g.add(arm(-0.35));
      const grip = box(0.045, 0.06, 0.08, WOOD_DARK, 0, 0, 0);
      g.add(grip);
      return g;
    }
    case 'blowpipe': {
      // Long hollow tube with a mouthpiece; dart leaves the far end (-z).
      const g = new THREE.Group();
      const tube = cyl(0.018, 0.9, WOOD);
      tube.rotation.x = Math.PI / 2;
      tube.position.z = -0.45;
      g.add(tube);
      const mouth = cyl(0.028, 0.08, WOOD_DARK);
      mouth.rotation.x = Math.PI / 2;
      mouth.position.z = -0.04;
      g.add(mouth);
      const band = cyl(0.022, 0.05, WOOD_DARK);
      band.rotation.x = Math.PI / 2;
      band.position.z = -0.8;
      g.add(band);
      return g;
    }
    case 'torch': {      const g = new THREE.Group();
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
