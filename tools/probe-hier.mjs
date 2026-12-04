import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
globalThis.self = globalThis;
const buf = readFileSync(process.argv[2]);
const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
gltf.scene.updateMatrixWorld(true);
const names = new Set();
gltf.scene.traverse(o => { if (o.name) names.add(o.name); });
console.log('NODES:', [...names].sort().join(', '));
// bone list
const bones = [];
gltf.scene.traverse(o => { if (o.isBone) bones.push(o.name); });
console.log('BONES:', bones.join(', '));
// materials
const mats = new Map();
gltf.scene.traverse(o => { if (o.isMesh && o.material) { const m = o.material; const c = m.color ? '#' + m.color.getHexString() : '?'; mats.set(m.name || c, c); } });
console.log('MATS:', JSON.stringify([...mats]));
