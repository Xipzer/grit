import * as THREE from 'three';
import { HELI_ROTOR } from './vehicles';

/** Main rotor radius (m): the blade tips the rotor disc reaches. */
export const MINICOPTER_ROTOR = HELI_ROTOR;

/**
 * Low-poly minicopter (Rust-style gyro): an open two-seat cabin with a
 * bubble canopy, a tail boom with a fin and tail rotor, twin skids, and a
 * two-blade main rotor on a mast. Base at y=0 (skids on the ground), nose
 * toward -z like every hull. The rotors are named `rotor-main` and
 * `rotor-tail` so the vehicle can spin them. Same model in the world and on
 * the kit's icon.
 */
export function minicopterModel(): THREE.Group {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xd2a23a, roughness: 0.55, metalness: 0.25, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.6, metalness: 0.6, flatShading: true });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9aa2aa, roughness: 0.35, metalness: 0.85, flatShading: true });
  const seat = new THREE.MeshStandardMaterial({ color: 0x3d342c, roughness: 0.9 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x9ccbe0, roughness: 0.08, metalness: 0.4,
    transparent: true, opacity: 0.38, flatShading: true });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh;
  };

  // Skids: two rails on struts.
  for (const x of [-0.62, 0.62]) {
    const rail = add(new THREE.CylinderGeometry(0.045, 0.045, 2.1, 6), dark, x, 0.05, 0);
    rail.rotation.x = Math.PI / 2;
    for (const z of [-0.55, 0.55]) {
      const strut = add(new THREE.CylinderGeometry(0.035, 0.035, 0.5, 5), dark, x * 0.8, 0.3, z);
      strut.rotation.z = x < 0 ? -0.35 : 0.35;
    }
  }
  // Cabin floor, body and engine block behind the seats.
  add(new THREE.BoxGeometry(1.15, 0.16, 1.7), paint, 0, 0.6, 0);
  add(new THREE.BoxGeometry(1.1, 0.55, 0.7), paint, 0, 0.92, 0.6);
  add(new THREE.BoxGeometry(0.7, 0.4, 0.55), dark, 0, 1.38, 0.55);
  const nose = add(new THREE.CylinderGeometry(0.3, 0.58, 0.5, 6), paint, 0, 0.78, -0.95);
  nose.rotation.x = Math.PI / 2;
  // Bench and controls.
  add(new THREE.BoxGeometry(0.9, 0.12, 0.45), seat, 0, 0.78, 0.1);
  add(new THREE.BoxGeometry(0.9, 0.42, 0.1), seat, 0, 1.0, 0.3);
  add(new THREE.CylinderGeometry(0.025, 0.025, 0.45, 5), dark, 0, 0.95, -0.3).rotation.x = -0.35;
  // Canopy: a low-poly half bubble over the front seats.
  const canopy = add(new THREE.SphereGeometry(0.66, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.68, -0.35);
  canopy.scale.set(0.95, 1.05, 1.25);
  // Tail boom, fin and stabiliser.
  const boom = add(new THREE.CylinderGeometry(0.07, 0.14, 2.3, 6), paint, 0, 1.05, 1.95);
  boom.rotation.x = Math.PI / 2;
  add(new THREE.BoxGeometry(0.05, 0.6, 0.35), paint, 0, 1.3, 3.05);
  add(new THREE.BoxGeometry(0.8, 0.04, 0.22), paint, 0, 1.06, 2.85);
  // Mast and main rotor: a tilting head (the cyclic leans the disc) holding
  // the spinner (two blades + hub) and a blur disc shown at speed.
  add(new THREE.CylinderGeometry(0.06, 0.08, 0.45, 6), metal, 0, 1.78, 0.35);
  const head = new THREE.Group();
  head.name = 'rotor-head';
  head.position.set(0, 2.02, 0.35);
  const rotor = new THREE.Group();
  rotor.name = 'rotor-main';
  for (const s of [-1, 1]) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, MINICOPTER_ROTOR), dark);
    blade.name = 'rotor-blade';
    blade.userData.side = s;
    blade.position.z = s * MINICOPTER_ROTOR / 2;
    rotor.add(blade);
  }
  rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.1, 6), metal));
  head.add(rotor);
  const blur = new THREE.Mesh(new THREE.CircleGeometry(MINICOPTER_ROTOR, 24),
    new THREE.MeshBasicMaterial({ color: 0x23272b, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  blur.name = 'rotor-disc';
  blur.rotation.x = -Math.PI / 2;
  blur.visible = false;
  head.add(blur);
  root.add(head);
  // Tail rotor on the fin.
  const tail = new THREE.Group();
  tail.name = 'rotor-tail';
  tail.position.set(0.08, 1.35, 3.1);
  for (const s of [-1, 1]) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.07, 0.42), dark);
    blade.position.z = s * 0.21;
    tail.add(blade);
  }
  root.add(tail);

  root.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
