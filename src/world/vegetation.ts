import * as THREE from 'three';
import type { GlbModel } from './assets';

/**
 * GLB tree instancing. Each tree variant is a merged, normalized GLB
 * geometry from the curated CC0 catalog (Quaternius Ultimate Nature),
 * so a chunk's trees render as one InstancedMesh per variant present.
 *
 * `hide(i)` returns the instanced mesh(es) to zero-scale to hide tree
 * at input index i.
 */

export interface TreeSpec {
  x: number;
  y: number;
  z: number;
  /** Catalog name of the tree variant (e.g. 'commontree_3'). */
  variant: string;
  scale: number;
  rot: number;
}

export interface TreeInstances {
  /** All instanced meshes to add to the scene. */
  meshes: THREE.InstancedMesh[];
  /** The meshes that must be zeroed to hide tree at input index i. */
  hide: (i: number) => THREE.InstancedMesh[];
  /** Instance index of tree i inside its mesh (-1 if its variant is missing). */
  index: (i: number) => number;
}

/**
 * Build the instanced meshes for one chunk's trees.
 */
export function buildTreeInstances(
  trees: TreeSpec[],
  catalog: Record<string, GlbModel>,
): TreeInstances {
  if (trees.length === 0) return { meshes: [], hide: () => [], index: () => -1 };

  const byVariant = new Map<string, number[]>();
  trees.forEach((t, i) => {
    const arr = byVariant.get(t.variant) ?? [];
    arr.push(i);
    byVariant.set(t.variant, arr);
  });

  const meshes: THREE.InstancedMesh[] = [];
  const slot: { mesh: THREE.InstancedMesh; idx: number }[] = new Array(trees.length);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  for (const [variant, idxs] of byVariant) {
    const gm = catalog[variant];
    if (!gm) continue;
    const im = new THREE.InstancedMesh(gm.geo, gm.mat, idxs.length);
    im.userData.kind = 'tree';
    im.userData.model = variant;
    im.castShadow = true;
    im.receiveShadow = true;
    idxs.forEach((ti, i) => {
      const t = trees[ti];
      q.setFromAxisAngle(up, t.rot);
      pos.set(t.x, t.y, t.z);
      scl.set(t.scale, t.scale, t.scale);
      m4.compose(pos, q, scl);
      im.setMatrixAt(i, m4);
      // Subtle per-tree tint so a stand of one variant is not uniform: a
      // brightness jitter plus three leaf families (sun-warmed, deep green,
      // cool blue-green). Multiplicative, so trunk and leaves stay coherent.
      const h = (x: number, z: number): number => (((Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1) + 1) % 1;
      const shade = 0.82 + 0.32 * h(t.x, t.z);
      const family = h(t.x + 17.3, t.z - 9.1);
      const r = family < 1 / 3 ? 1.08 : family < 2 / 3 ? 0.85 : 0.88;
      const gg = family < 1 / 3 ? 1.0 : family < 2 / 3 ? 1.08 : 0.95;
      const b = family < 1 / 3 ? 0.78 : family < 2 / 3 ? 0.85 : 1.12;
      im.setColorAt(i, new THREE.Color(shade * r, shade * gg, shade * b));
      slot[ti] = { mesh: im, idx: i };
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    meshes.push(im);
  }

  return {
    meshes,
    hide: (i) => (slot[i] ? [slot[i].mesh] : []),
    index: (i) => (slot[i] ? slot[i].idx : -1),
  };
}
