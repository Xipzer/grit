import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
globalThis.self = globalThis;
const buf = readFileSync(process.argv[2]);
const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
const scene = gltf.scene;
scene.updateMatrixWorld(true);
const mixer = new THREE.AnimationMixer(scene);
const nodes = {};
scene.traverse(o => { if (['handR','handL','HolderR','HolderL','root'].includes(o.name)) nodes[o.name] = o; });
const v = new THREE.Vector3();
for (const clipName of process.argv.slice(3)) {
  const clip = gltf.animations.find(c => c.name === clipName);
  if (!clip) { console.log(clipName, 'NOT FOUND'); continue; }
  const action = mixer.clipAction(clip);
  action.reset().play();
  const times = [0, clip.duration * 0.25, clip.duration * 0.5, clip.duration * 0.75];
  for (const t of times) {
    mixer.setTime(t);
    scene.updateMatrixWorld(true);
    const out = { t: +t.toFixed(2) };
    for (const [k, n] of Object.entries(nodes)) { n.getWorldPosition(v); out[k] = [v.x.toFixed(2), v.y.toFixed(2), v.z.toFixed(2)]; }
    console.log(clipName, JSON.stringify(out));
  }
  action.stop();
  mixer.update(0);
}
console.log('CLIPS:', gltf.animations.map(c => c.name + ':' + c.duration.toFixed(2)).join(', '));
