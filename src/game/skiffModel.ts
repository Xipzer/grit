import * as THREE from 'three';
import type { Assets } from '../world/assets';

/** A salvage launch: painted hull, copper boiler behind the helm and a
 * short funnel. Same model in the water and on the packed kit's icon. */
export function skiffModel(assets: Assets): THREE.Group {
  const root = new THREE.Group();
  const mat = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.25 });
  const hull = new THREE.Mesh(assets.glb('raft').geo, mat(0x34717a));
  root.add(hull);
  const iron = mat(0x303c45), copper = mat(0xb07445), trim = mat(0xf2c673);
  const part = (geo: THREE.BufferGeometry, m: THREE.Material, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, m); mesh.position.set(0,y,z); root.add(mesh); return mesh;
  };
  part(new THREE.BoxGeometry(1.02,0.22,1.32), iron, 0.49, 1.12);
  part(new THREE.CylinderGeometry(0.42,0.42,1.15,12), copper, 0.86, 1.12).rotation.x = Math.PI/2;
  for (const z of [0.68,1.52]) part(new THREE.CylinderGeometry(0.44,0.44,0.09,12), iron, 0.86,z).rotation.x = Math.PI/2;
  part(new THREE.CylinderGeometry(0.13,0.18,0.72,10), iron, 1.47, 1.38);
  part(new THREE.CylinderGeometry(0.18,0.16,0.1,10), copper, 1.84, 1.38);
  part(new THREE.BoxGeometry(0.86,0.38,0.18), trim, 0.73, -0.75);
  root.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
