// Dump the animation clip names + durations baked into arms.glb.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readFileSync } from 'node:fs';

globalThis.self = globalThis;
const loader = new GLTFLoader();
const buf = readFileSync('public/assets/models/arms.glb');
const gltf = await loader.parseAsync(
  buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), ''
);
console.log('clips: ' + gltf.animations.length);
for (const c of gltf.animations) {
  const tracks = c.tracks.map((t) => t.name.split('.').slice(0, 2).join('.')).filter((v, i, a) => a.indexOf(v) === i);
  console.log(
    `${c.name.padEnd(24)} dur=${c.duration.toFixed(3)}s tracks=${c.tracks.length} bones=[${[...new Set(c.tracks.map((t) => t.name.split('.')[0]))].join(', ')}]`
  );
}
