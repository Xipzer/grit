import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
globalThis.self = globalThis;
const buf = readFileSync(process.argv[2]);
const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
gltf.scene.updateMatrixWorld(true);
const V = (o) => { const p = new THREE.Vector3(); o.getWorldPosition(p); return [p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3)]; };
function walk(o, d) {
  console.log('  '.repeat(d) + o.name + (o.isBone ? ' [bone]' : '') + (o.isMesh ? ' [mesh]' : '') + '  w=' + V(o).join(',') + (o.isMesh && o.geometry ? '  local=' + o.position.toArray().map(x=>x.toFixed(3)).join(',') : ''));
  for (const c of o.children) walk(c, d + 1);
}
walk(gltf.scene, 0);
// which clips touch which bones
const affected = {};
for (const c of gltf.animations) {
  const s = new Set();
  for (const t of c.tracks) s.add(t.name.split('.')[0]);
  affected[c.name] = [...s].slice(0, 12);
}
console.log(JSON.stringify(affected, null, 1));
