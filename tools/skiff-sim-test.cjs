const assert = require('node:assert/strict');
require('../server/resolve-ts.cjs');
(async () => {
  const { createVehicleState, stepVehicle } = await import('../src/game/vehicles.ts');
  const sea = { heightAt: () => 0 };
  function drive(s, throttle, n) {
    for (let i = 0; i < n; i++) stepVehicle(s, { throttle, steer: 0 }, sea, 0.05);
  }
  const raft = createVehicleState('raft', 0, 0), boat = createVehicleState('skiff', 0, 0);
  drive(boat, 1, 200); assert.equal(boat.z, 0);
  boat.fuel = 10; drive(boat, 1, 100); drive(raft, 1, 100);
  assert(Math.abs(boat.fuel - 5) < 1e-9 && Math.abs(boat.z) > 2 * Math.abs(raft.z));
  const remaining = boat.fuel; drive(boat, 0, 100); assert.equal(boat.fuel, remaining);
  drive(boat, -1, 200); assert.equal(boat.fuel, 0); assert(boat.vz > 0);
  assert(!('fuel' in raft)); console.log('PASS empty tank, powered forward/reverse, idle conservation, exhaustion and free raft');
})().catch(e => { console.error(e); process.exitCode = 1; });
