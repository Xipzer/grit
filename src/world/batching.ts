import * as THREE from 'three';

/**
 * Cross-chunk instance batching.
 *
 * Each chunk builds one InstancedMesh per model (the source of truth for
 * matrices, colours and hidden instances). Drawing those directly costs one
 * draw call per model per chunk. A ChunkBatcher copies the instances of a
 * chosen set of chunks into one InstancedMesh per model, so the whole set
 * draws with one call per model.
 *
 * Sources are tagged with `userData.model`; sources with the same model
 * share geometry and material. Plain InstancedMesh (not BatchedMesh) is used
 * on purpose: BatchedMesh needs WEBGL_multi_draw, and without it three falls
 * back to one draw call per instance.
 */
/** Cull context for per-instance frustum culling inside a batch. */
export interface InstanceCull {
  frustum: THREE.Frustum;
  /** Camera position, for the range-scaled margin. */
  eye: THREE.Vector3;
  /** Tangent of the extra angular margin kept around the frustum. The batch
   *  is rebuilt when the view token changes, so a small turn between rebuilds
   *  must not expose an instance that was culled for the previous view. */
  tanMargin: number;
  /** Drop instances whose nearest point is past this distance. Only used for
   *  geometry whose material fades to nothing at the same distance, so the
   *  cut is exact rather than visible. */
  maxDist?: number;
  /** Second frustum: an instance inside either one is kept. Solid layers pass
   *  the sun's shadow camera here, since an instance outside the view can
   *  still cast a shadow into it (and vice versa). */
  also?: THREE.Frustum;
}

const cullM = new THREE.Matrix4();
const cullP = new THREE.Vector3();

/**
 * Conservative per-instance visibility: the instance's bounding sphere
 * (geometry sphere scaled by the instance's uniform scale) against the
 * frustum, widened by an angular margin. Shared with tools/batch-test.cjs so
 * the parity check applies exactly the rule production does.
 */
export function instanceVisible(m: THREE.InstancedMesh, i: number, cull: InstanceCull): boolean {
  cullM.fromArray(m.instanceMatrix.array as ArrayLike<number>, i * 16);
  cullP.setFromMatrixPosition(cullM);
  const e = cullM.elements;
  const scale = Math.sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]);
  if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
  const radius = (m.geometry.boundingSphere?.radius ?? 0) * scale;
  const dist = cullP.distanceTo(cull.eye);
  // The detail fade discards every fragment past its end, but only geometry
  // carrying detailMask fades (models shared with solid props do not).
  if (cull.maxDist !== undefined && dist - radius >= cull.maxDist
    && m.geometry.getAttribute('detailMask')) return false;
  const margin = radius + dist * cull.tanMargin;
  const outside = (f: THREE.Frustum): boolean => {
    for (const p of f.planes) {
      const n = p.normal;
      if (n.x * cullP.x + n.y * cullP.y + n.z * cullP.z + p.constant < -margin) return true;
    }
    return false;
  };
  if (outside(cull.frustum) && (!cull.also || outside(cull.also))) return false;
  return true;
}

export class ChunkBatcher {
  readonly group = new THREE.Group();
  private batches = new Map<string, THREE.InstancedMesh>();
  private signature = '';

  constructor(
    parent: THREE.Object3D,
    private readonly opts: {
      castShadow: boolean;
      receiveShadow: boolean;
      layer?: number;
      /** Far-LOD geometry for a source (vegetation past the near ring). */
      geometry?: (src: THREE.InstancedMesh) => THREE.BufferGeometry | undefined;
    },
  ) {
    parent.add(this.group);
  }

  /** Rebuild from `sources` unless `signature` matches the last build.
   *  With `cull`, instances whose bounding sphere is outside the (margin-
   *  widened) frustum are skipped. Only pass it for batches that never cast
   *  shadows: a culled shadow caster would drop its shadow from the view. */
  update(signature: string, sources: Iterable<THREE.InstancedMesh>, cull?: InstanceCull): boolean {
    if (signature === this.signature) return false;
    this.signature = signature;

    const byModel = new Map<string, THREE.InstancedMesh[]>();
    for (const m of sources) {
      const key = `${m.userData.kind}:${m.userData.model}`;
      let l = byModel.get(key);
      if (!l) { l = []; byModel.set(key, l); }
      l.push(m);
    }

    // Models with nothing in the set keep their buffer (no churn).
    for (const [key, im] of this.batches) if (!byModel.has(key)) im.count = 0;

    for (const [key, list] of byModel) {
      // Upper bound for allocation: culling only ever removes instances, and
      // the buffer keeps 25% headroom, so sizing for the full set is cheap.
      let total = 0;
      let colored = false;
      for (const m of list) {
        total += m.count;
        if (m.instanceColor) colored = true;
      }
      let im = this.batches.get(key);
      const needColor = colored && (!im || !im.instanceColor);
      if (!im || im.instanceMatrix.count < total || needColor) {
        if (im) { this.group.remove(im); im.dispose(); }
        const src = list[0];
        // The far solid batch draws the cheap vegetation index instead of the
        // source mesh; everything else keeps the source geometry.
        const geo = this.opts.geometry?.(src) ?? src.geometry;
        // Headroom so small set changes don't reallocate the buffer.
        im = new THREE.InstancedMesh(geo, src.material, Math.ceil(total * 1.25) + 16);
        im.userData.kind = src.userData.kind;
        im.userData.model = src.userData.model;
        im.userData.batched = true;
        im.castShadow = this.opts.castShadow;
        if (this.opts.layer !== undefined) im.layers.set(this.opts.layer);
        im.receiveShadow = this.opts.receiveShadow && src.receiveShadow;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        // Culling is done per chunk by the caller; the batch spans many
        // chunks, so three's whole-mesh sphere test would never cull it.
        im.frustumCulled = false;
        if (colored) {
          im.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(im.instanceMatrix.count * 3), 3,
          );
          im.instanceColor.setUsage(THREE.DynamicDrawUsage);
        }
        this.group.add(im);
        this.batches.set(key, im);
      }
      const dst = im.instanceMatrix.array as Float32Array;
      const dstC = im.instanceColor ? (im.instanceColor.array as Float32Array) : null;
      let o = 0;
      for (const m of list) {
        if (!cull) {
          dst.set((m.instanceMatrix.array as Float32Array).subarray(0, m.count * 16), o * 16);
          if (dstC) {
            if (m.instanceColor) dstC.set((m.instanceColor.array as Float32Array).subarray(0, m.count * 3), o * 3);
            else dstC.fill(1, o * 3, (o + m.count) * 3);
          }
          o += m.count;
          continue;
        }
        const src = m.instanceMatrix.array as Float32Array;
        const srcC = m.instanceColor ? (m.instanceColor.array as Float32Array) : null;
        for (let i = 0; i < m.count; i++) {
          if (!instanceVisible(m, i, cull)) continue;
          dst.set(src.subarray(i * 16, i * 16 + 16), o * 16);
          if (dstC) {
            if (srcC) dstC.set(srcC.subarray(i * 3, i * 3 + 3), o * 3);
            else dstC.fill(1, o * 3, o * 3 + 3);
          }
          o++;
        }
      }
      im.count = o;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    return true;
  }

  /** Drop all GPU buffers (world teardown). */
  dispose(): void {
    for (const im of this.batches.values()) im.dispose();
    this.batches.clear();
    this.group.clear();
    this.signature = '';
  }
}
