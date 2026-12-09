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

  /** Rebuild from `sources` unless `signature` matches the last build. */
  update(signature: string, sources: Iterable<THREE.InstancedMesh>): boolean {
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
        dst.set((m.instanceMatrix.array as Float32Array).subarray(0, m.count * 16), o * 16);
        if (dstC) {
          if (m.instanceColor) dstC.set((m.instanceColor.array as Float32Array).subarray(0, m.count * 3), o * 3);
          else dstC.fill(1, o * 3, (o + m.count) * 3);
        }
        o += m.count;
      }
      im.count = total;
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
