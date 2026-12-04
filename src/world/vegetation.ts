import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm2 } from './noise';

/**
 * Procedural low-poly trees. Poly Haven's tree models are 60-900 MB,
 * so trees are generated: a bark-textured trunk (slightly bent, with
 * branch stubs) plus a leaf canopy (oak = merged fbm-displaced blobs,
 * pine = stacked jittered cones). Rendered as per-chunk InstancedMeshes.
 *
 * All three meshes (trunk / oak / pine) share one index space = the
 * order of the input list; non-matching canopy slots get a zero matrix.
 * That makes "hide tree i" trivially [trunk, canopy][i].
 */

export interface TreeGeos {
  trunk: THREE.BufferGeometry;
  oak: THREE.BufferGeometry;
  pine: THREE.BufferGeometry;
}

let cache: TreeGeos | null = null;

export function treeGeometries(): TreeGeos {
  if (cache) return cache;

  // Trunk: tapered, gently bent, with three upward branch stubs.
  const trunkGeo = new THREE.CylinderGeometry(0.14, 0.34, 3.0, 8, 4);
  {
    const p = trunkGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const h = (y + 1.5) / 3.0; // 0 at base, 1 at top
      p.setXYZ(i, x + h * h * 0.3, y, z + h * h * 0.12);
    }
    trunkGeo.computeVertexNormals();
  }
  trunkGeo.translate(0, 1.5, 0);
  const branches: THREE.BufferGeometry[] = [];
  for (let b = 0; b < 3; b++) {
    const br = new THREE.CylinderGeometry(0.035, 0.07, 0.95, 5);
    br.translate(0, 0.475, 0);
    const ang = (b / 3) * Math.PI * 2 + 0.7;
    br.rotateZ(-0.95); // tilt outward from vertical
    br.rotateY(ang);
    br.translate(Math.cos(ang) * 0.16, 1.9 + b * 0.4, Math.sin(ang) * 0.16);
    branches.push(br);
  }
  const trunk = mergeGeometries([trunkGeo, ...branches])!;

  // Oak canopy: four fbm-displaced blobs merged into one broad, lumpy
  // crown. Displacement is a pure function of the original vertex
  // position, so duplicated (non-indexed) vertices never crack.
  const blob = (r: number, seed: number, squash: number): THREE.BufferGeometry => {
    const g = new THREE.IcosahedronGeometry(r, 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const n = fbm2(x * 0.7 + seed * 13.7, y * 0.7 + z * 0.5 + seed * 7.3, 911, 3);
      const j = 0.86 + 0.3 * n;
      p.setXYZ(i, x * j, y * j * squash, z * j);
    }
    g.computeVertexNormals();
    return g;
  };
  const main = blob(1.9, 1, 0.82);
  const s1 = blob(1.25, 2, 0.8);
  s1.translate(1.15, 0.3, 0.55);
  const s2 = blob(1.05, 3, 0.85);
  s2.translate(-1.0, 0.5, -0.65);
  const s3 = blob(1.0, 4, 0.8);
  s3.translate(0.25, 1.25, -0.2);
  const oak = mergeGeometries([main, s1, s2, s3])!;
  oak.translate(0, 3.35, 0);

  // Pine: three stacked cones with fbm-jittered radii (fir silhouette).
  const tiers: { r: number; h: number; y: number }[] = [
    { r: 1.5, h: 2.5, y: 2.55 },
    { r: 1.15, h: 2.1, y: 3.85 },
    { r: 0.72, h: 1.8, y: 4.95 },
  ];
  const cones: THREE.BufferGeometry[] = [];
  for (const t of tiers) {
    const c = new THREE.ConeGeometry(t.r, t.h, 10, 2);
    const p = c.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const ang = Math.atan2(z, x);
      const n = fbm2(ang * 1.4 + 3.1, y * 0.9 + t.y, 555, 3);
      const s = 0.88 + 0.24 * n;
      p.setXYZ(i, x * s, y, z * s);
    }
    c.computeVertexNormals();
    c.translate(0, t.y, 0);
    cones.push(c);
  }
  const pine = mergeGeometries(cones)!;

  cache = { trunk, oak, pine };
  return cache;
}

export interface TreeInstances {
  /** All instanced meshes to add to the scene. */
  meshes: THREE.InstancedMesh[];
  /** The meshes that must be zeroed to hide tree at input index i. */
  hide: (i: number) => THREE.InstancedMesh[];
}

/**
 * Build the instanced meshes for one chunk's trees.
 * `trees` is a list of {x, z, y, type, scale, rot}.
 */
export function buildTreeInstances(
  trees: { x: number; y: number; z: number; type: 'oak' | 'pine'; scale: number; rot: number }[],
  barkMat: THREE.Material,
  leafMat: THREE.Material,
  pineLeafMat: THREE.Material,
): TreeInstances {
  const geos = treeGeometries();
  if (trees.length === 0) return { meshes: [], hide: () => [] };

  const n = trees.length;
  const trunk = new THREE.InstancedMesh(geos.trunk, barkMat, n);
  const oak = new THREE.InstancedMesh(geos.oak, leafMat, n);
  const pine = new THREE.InstancedMesh(geos.pine, pineLeafMat, n);
  for (const m of [trunk, oak, pine]) {
    m.castShadow = true;
    m.receiveShadow = true;
  }
  // Canopies don't receive their own shadow: self-shadowing made the
  // crowns read as near-black blobs.
  oak.receiveShadow = false;
  pine.receiveShadow = false;

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  trees.forEach((t, i) => {
    q.setFromAxisAngle(up, t.rot);
    pos.set(t.x, t.y, t.z);
    scl.set(t.scale, t.scale, t.scale);
    m4.compose(pos, q, scl);
    trunk.setMatrixAt(i, m4);
    if (t.type === 'oak') {
      oak.setMatrixAt(i, m4);
      pine.setMatrixAt(i, zero);
    } else {
      pine.setMatrixAt(i, m4);
      oak.setMatrixAt(i, zero);
    }
  });
  trunk.instanceMatrix.needsUpdate = true;
  oak.instanceMatrix.needsUpdate = true;
  pine.instanceMatrix.needsUpdate = true;

  return {
    meshes: [trunk, oak, pine],
    hide: (i) => [trunk, trees[i].type === 'oak' ? oak : pine],
  };
}
