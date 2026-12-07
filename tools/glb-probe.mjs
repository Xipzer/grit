import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readFileSync } from 'node:fs';

globalThis.self = globalThis;

const DIR = new URL('../public/assets/models/', import.meta.url).pathname;
const names = readFileSync('/tmp/opencode/grit-glb-list.txt', 'utf8')
  .split('\n').map(s => s.trim()).filter(Boolean);

const loader = new GLTFLoader();

function loadGlb(name) {
  const buf = readFileSync(`${DIR}/${name}.glb`);
  return new Promise((resolve, reject) => {
    loader.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', resolve, reject);
  });
}

for (const name of names) {
  try {
    const gltf = await loadGlb(name);
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const meshes = [];
    scene.traverse((o) => {
      if (o.isMesh) {
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        const attrs = Object.keys(o.geometry.attributes).join(',');
        meshes.push({
          n: o.name || '(unnamed)',
          v: o.geometry.attributes.position.count,
          attrs,
          map: mat.map ? 'Y' : '-',
          col: '#' + (mat.color ? mat.color.getHexString() : '000000'),
        });
      }
    });
    console.log(JSON.stringify({
      name,
      size: [size.x.toFixed(2), size.y.toFixed(2), size.z.toFixed(2)],
      min: [box.min.x.toFixed(2), box.min.y.toFixed(2), box.min.z.toFixed(2)],
      meshes: meshes.length,
      m: meshes.slice(0, 8),
    }));
  } catch (e) {
    console.log(JSON.stringify({ name, error: String(e).slice(0, 120) }));
  }
}
