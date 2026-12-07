import * as THREE from 'three';
import { hash2 } from './noise';

export type MeadowKind = 'tall' | 'short' | 'rosette';

/**
 * Opaque folded blades and ribbed rosette leaves. Geometry is shared by all
 * instances; blade spacing, bend and colour are baked once at asset load.
 * Short blades are the sward layer; tall ones break it into pockets.
 */
export function meadowGeometry(kind: MeadowKind): THREE.BufferGeometry {
  const pos: number[] = [], colors: number[] = [], indices: number[] = [];
  const color = new THREE.Color();
  const rosette = kind === 'rosette';
  const short = kind === 'short';
  const leafCount = rosette ? 14 : short ? 22 : 26;
  const spread = rosette ? 0.045 : short ? 0.55 : 0.6;
  for (let i = 0; i < leafCount; i++) {
    const r = (salt: number) => hash2(i, salt, 0x7ab);
    const angle = i * 2.4 + r(1), dx = Math.cos(angle), dz = Math.sin(angle);
    const rootAngle = r(2) * 2 * Math.PI;
    const radius = spread * Math.sqrt(r(3));
    const x = radius * Math.cos(rootAngle), z = radius * Math.sin(rootAngle);
    const h = rosette ? 0.1 + r(4) * 0.1 : short ? 0.13 + r(4) * 0.16 : 0.22 + r(4) * 0.26;
    const bend = rosette ? 0.32 : short ? 0.2 + r(5) * 0.2 : 0.13 + r(5) * 0.25;
    const w = rosette ? 0.055 + r(6) * 0.025 : short ? 0.014 + r(6) * 0.011 : 0.014 + r(6) * 0.012;
    const start = pos.length / 3;
    const vertex = (t: number, side: number, width: number) => {
      const along = bend * t * t;
      const y = -0.035 + h * (rosette ? Math.sin(t * 2.35) : t * (1.35 - 0.35 * t));
      pos.push(x + dx * along - dz * side * width, y + (side === 0 ? width * 0.38 : 0), z + dz * along + dx * side * width);
      color.setHex(rosette ? 0x719b44 : (r(7) < 0.18 ? 0xb6a766 : 0x92ab50));
      color.multiplyScalar((0.39 + 0.7 * t) * (0.8 + 0.4 * r(8)) * (side === 0 ? 1.14 : 1));
      colors.push(color.r, color.g, color.b);
    };
    for (const side of [-1, 0, 1]) vertex(0, side, rosette ? 0.012 : w);
    for (const side of [-1, 0, 1]) vertex(0.55, side, rosette ? w : w * 0.75);
    vertex(1, 0, 0);
    for (const j of [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 5]) indices.push(start + j);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices); geo.computeVertexNormals(); geo.computeBoundingBox();
  geo.userData.shared = true;
  return geo;
}
