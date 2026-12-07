import * as THREE from 'three';
import { WATER_LEVEL } from './terrain';
import type { DiveSite } from './diveSite';

// One striped salvage spar, pennant and descent line, sharing resources on restream.
const post = new THREE.CylinderGeometry(1, 1, 1, 8);
const flag = new THREE.BoxGeometry(1,1,1);
const orange = new THREE.MeshStandardMaterial({ color: 0xf55a20, roughness: 0.85 });
const cream = new THREE.MeshStandardMaterial({ color: 0xffe9b4 });
const rope = new THREE.MeshStandardMaterial({ color: 0x886e4d });

export function markerMesh(s: DiveSite): THREE.Group {
  const g = new THREE.Group();
  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, w: number, h: number, d: number) => {
    const mesh = new THREE.Mesh(geo, mat); mesh.position.set(x,y,0); mesh.scale.set(w,h,d); g.add(mesh);
  };
  part(post,orange,0,0.4,0.65,1.5,0.65);
  part(post,cream,0,0.75,0.66,0.24,0.66);
  part(post,cream,0,2,0.10,2.6,0.10);
  part(flag,orange,0.63,2.9,1.25,0.75,0.05);
  const depth = WATER_LEVEL - s.y;
  part(post,rope,0,-depth/2,0.035,depth,0.035);
  g.position.set(s.x,WATER_LEVEL,s.z); g.name = 'salvage-spar';
  return g;
}
