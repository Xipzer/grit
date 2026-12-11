import * as THREE from 'three';
import type { Assets } from '../world/assets';

/** A small open speedboat: painted hull, windscreen, helm console with a
 *  wheel, a bench and an outboard motor over the stern. Same model in the
 *  water and on the packed kit's icon. Nose toward -z like every hull. */
export function motorboatModel(assets: Assets): THREE.Group {
  const root = new THREE.Group();
  const mat = (color: number, rough = 0.65, metal = 0.2) =>
    new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const paint = mat(0xc9512e);
  const trim = mat(0xe8dcc0, 0.8, 0.05);
  const iron = mat(0x2f343a, 0.5, 0.7);
  const glass = new THREE.MeshStandardMaterial({ color: 0x9fc7d8, transparent: true, opacity: 0.45, roughness: 0.1, metalness: 0.5 });
  const hull = new THREE.Mesh(assets.glb('raft').geo, paint);
  hull.scale.set(0.82, 0.62, 0.86);
  root.add(hull);
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh;
  };
  // Deck and gunwale trim.
  box(1.0, 0.06, 2.1, trim, 0, 0.34, -0.05);
  box(1.06, 0.07, 0.1, trim, 0, 0.4, -1.08);
  // Windscreen, raked back.
  const screen = box(0.9, 0.34, 0.05, glass, 0, 0.6, -0.5);
  screen.rotation.x = -0.32;
  box(0.94, 0.05, 0.06, iron, 0, 0.78, -0.45);
  // Helm console and wheel.
  box(0.5, 0.32, 0.34, iron, 0, 0.53, -0.22);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.025, 6, 14), trim);
  wheel.position.set(0, 0.64, -0.05);
  wheel.rotation.x = 0.5;
  root.add(wheel);
  // Bench behind the helm.
  box(0.78, 0.12, 0.44, trim, 0, 0.47, 0.55);
  box(0.78, 0.34, 0.1, trim, 0, 0.64, 0.78);
  // Outboard: cowling, shaft and propeller over the stern.
  box(0.3, 0.34, 0.26, iron, 0, 0.6, 1.22);
  box(0.24, 0.08, 0.28, paint, 0, 0.8, 1.22);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.5, 8), iron);
  shaft.position.set(0, 0.25, 1.22);
  root.add(shaft);
  const prop = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.16, 6), trim);
  prop.position.set(0, 0.02, 1.28);
  prop.rotation.x = Math.PI / 2;
  root.add(prop);
  root.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
