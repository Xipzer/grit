import { readFileSync } from 'node:fs';
const buf = readFileSync(process.argv[2]);
// GLB: 12-byte header, then JSON chunk
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
const nodes = json.nodes || [];
const skins = json.skins || [];
const anims = json.animations || [];
const meshes = json.meshes || [];
// find joint names
const jointNames = skins.map(s => (s.joints||[]).map(j => nodes[j]?.name).filter(Boolean));
console.log(JSON.stringify({
  nodeCount: nodes.length,
  skinCount: skins.length,
  joints: jointNames,
  meshCount: meshes.length,
  animCount: anims.length,
  animTargets: anims.map(a => (a.channels||[]).map(c => {
    const t = c.target; const p = c.sampler;
    return nodes[t.node]?.name + '.' + (t.path);
  }).filter((v,i,arr)=>arr.indexOf(v)===i).slice(0,40)),
  animNames: anims.map(a=>a.name),
  extensionsUsed: json.extensionsUsed,
}, null, 1));
