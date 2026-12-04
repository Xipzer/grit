// Probe a creature GLB: parse, report world-space mesh bounds (Y-up as exported) + animation clips.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

globalThis.self = globalThis;
const file = process.argv[2];
const buf = readFileSync(file);
const loader = new GLTFLoader();
const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');

gltf.scene.updateMatrixWorld(true);
const box = new THREE.Box3();
let triCount = 0;
let meshCount = 0;
const bb = new THREE.Box3();
gltf.scene.traverse((o) => {
  if (o.isMesh && o.geometry) {
    meshCount++;
    const g = o.geometry;
    g.computeBoundingBox();
    bb.copy(g.boundingBox).applyMatrix4(o.matrixWorld);
    box.union(bb);
    triCount += (g.index ? g.index.count : g.attributes.position.count) / 3;
  }
});
console.log(JSON.stringify({
  file: file.split('/').pop(),
  meshes: meshCount,
  tris: Math.round(triCount),
  size: [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z].map((n) => +n.toFixed(2)),
  baseY: +box.min.y.toFixed(2),
  animations: gltf.animations.map((a) => a.name),
}));
