import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readFileSync } from 'node:fs';

globalThis.self = globalThis;
const loader = new GLTFLoader();
const file = process.argv[2];
const buf = readFileSync(file);
const gltf = await loader.parseAsync(
  buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), ''
);
const scene = gltf.scene;
scene.updateMatrixWorld(true);

function report(o, depth) {
  if (o.isMesh) {
    const box = new THREE.Box3().setFromObject(o);
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    console.log(
      '  '.repeat(depth) +
        `MESH ${o.name || '(unnamed)'} verts=${o.geometry.attributes.position.count} ` +
        `center=[${c.x.toFixed(3)},${c.y.toFixed(3)},${c.z.toFixed(3)}] ` +
        `size=[${s.x.toFixed(3)},${s.y.toFixed(3)},${s.z.toFixed(3)}]`
    );
  } else {
    console.log(
      '  '.repeat(depth) +
        `NODE ${o.name || '(root)'} pos=[${o.position.x.toFixed(3)},${o.position.y.toFixed(3)},${o.position.z.toFixed(3)}] ` +
        `rot=[${o.rotation.x.toFixed(3)},${o.rotation.y.toFixed(3)},${o.rotation.z.toFixed(3)}] scale=${o.scale.x.toFixed(3)}`
    );
  }
  for (const c of o.children) report(c, depth + 1);
}
report(scene, 0);
const box = new THREE.Box3().setFromObject(scene);
const c = box.getCenter(new THREE.Vector3());
const s = box.getSize(new THREE.Vector3());
console.log(
  `SCENE center=[${c.x.toFixed(3)},${c.y.toFixed(3)},${c.z.toFixed(3)}] size=[${s.x.toFixed(3)},${s.y.toFixed(3)},${s.z.toFixed(3)}]`
);
