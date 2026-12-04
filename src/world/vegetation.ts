import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hash2 } from './noise';

/**
 * Procedural low-poly trees. Poly Haven's tree models are 60-900 MB,
 * so trees are generated: a bark-textured cylinder trunk plus a leaf
 * canopy (oak = jittered icosahedron blob, pine = cone). Rendered as
 * per-chunk InstancedMeshes.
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

  const trunk = new THREE.CylinderGeometry(0.16, 0.34, 2.9, 7, 1);
  trunk.translate(0, 1.45, 0);

  // Oak canopy: two jittered icosahedron blobs merged for a lumpy,
  // organic silhouette (detail 2 keeps it round, not rock-like).
  const blob = (r: number, seed: number): THREE.BufferGeometry => {
    const g = new THREE.IcosahedronGeometry(r, 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const j = 0.82 + 0.36 * hash2(Math.round(x * 31.7), Math.round(y * 17.3 + z * 23.9), seed);
      pos.setXYZ(i, x * j, y * j * 0.85, z * j);
    }
    g.computeVertexNormals();
    return g;
  };
  const main = blob(1.8, 4242);
  const side = blob(1.1, 777);
  side.translate(0.75, 0.55, 0.45);
  const oak = mergeGeometries([main, side])!;
  oak.translate(0, 3.7, 0);

  const pine = new THREE.ConeGeometry(1.55, 4.4, 9, 2);
  pine.translate(0, 3.9, 0);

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
