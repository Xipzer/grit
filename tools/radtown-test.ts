// bun tools/radtown-test.ts -- render-free layout, resource and movement checks
import assert from 'node:assert/strict';
import { radTown, overlapsPanel, panelHit } from '../src/world/radTown';
import { selectGeneration } from '../src/world/generation';
import { CHUNK, terrainHeight } from '../src/world/terrain';
import { generateChunkObjects } from '../src/world/gen';
import { spawnForChunk } from '../src/game/creatures';
import { createMoveState, stepMovement } from '../src/game/movement';

const variants = new Set<string>();
for (const seed of [123, 44, 7, 1234, -20, 4321]) {
  const a = radTown(seed)!;
  const serial = JSON.stringify(a);
  radTown(seed + 1); assert.equal(JSON.stringify(radTown(seed)), serial);
  variants.add(a.sockets.map(s => `${Math.round(s.x - a.x)},${Math.round(s.z - a.z)}`).join(';'));
  const ids = new Set<string>();
  for (const s of a.sockets) {
    const cx = Math.floor(s.x / CHUNK), cz = Math.floor(s.z / CHUNK);
    const o = generateChunkObjects(seed, cx, cz).find(o => o.x === s.x && o.z === s.z && o.type === s.type)!;
    assert(o); ids.add(o.id);
    assert(!a.panels.some(p => overlapsPanel(p, s.x, o.y, s.z, o.radius, 1)));
    assert(!generateChunkObjects(seed, cx, cz, { [o.id]: 0 }).some(e => e.id === o.id));
  }
  assert.equal(ids.size, 6);
  for (const g of a.guards) {
    const chunk = spawnForChunk(Math.floor(g.x / CHUNK), Math.floor(g.z / CHUNK), seed);
    assert(chunk.some(s => s.guard && s.species === g.species && s.x === g.x && s.z === g.z));
  }
  const wall = a.panels[0], alongZ = wall.w > wall.d;
  const dx = alongZ ? 0 : 1, dz = alongZ ? 1 : 0;
  const state = createMoveState(wall.x - dx * 2, wall.y, wall.z - dz * 2);
  const world = { seed, heightAt: (x: number, z: number) => terrainHeight(x, z, seed),
    objectsNear: () => [], placedList: () => [], placedHeight: () => 0 };
  for (let i = 0; i < 60; i++) stepMovement(state, { yaw: alongZ ? Math.PI : -Math.PI / 2,
    jump: false, sprint: true, forward: 1, strafe: 0 }, world, 1/60, 100);
  assert((alongZ ? wall.z - state.z : wall.x - state.x) >= 0.5);
  assert(panelHit(wall, wall.x - dx * 2, wall.y + 1, wall.z - dz * 2, dx, 0, dz, 5));
}
assert(variants.size > 1);
selectGeneration(1); assert.equal(radTown(123), null);
console.log('rad-town: 6 seeds, varied layouts, live loot IDs, depletion, guard sockets, wall collisions, legacy generation OK');
