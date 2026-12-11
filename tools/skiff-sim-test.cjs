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

  // Motorboat: the quick, thirsty hull. Same fuel model, faster top speed,
  // tighter turn, smaller tank.
  const { MOTORBOAT_TANK, MOTORBOAT_BURN, boatTank, isPoweredBoat } = await import('../src/game/vehicles.ts');
  const moto = createVehicleState('motorboat', 0, 0), skiff = createVehicleState('skiff', 0, 0);
  assert.equal(moto.fuel, 0); drive(moto, 1, 100); assert.equal(moto.z, 0);
  assert(isPoweredBoat('motorboat') && !isPoweredBoat('raft') && boatTank('motorboat') === MOTORBOAT_TANK && MOTORBOAT_TANK < boatTank('skiff'));
  moto.fuel = skiff.fuel = 30;
  let topM = 0, topS = 0;
  for (let i = 0; i < 200; i++) {
    stepVehicle(moto, { throttle: 1, steer: 0 }, sea, 0.05); stepVehicle(skiff, { throttle: 1, steer: 0 }, sea, 0.05);
    topM = Math.max(topM, Math.hypot(moto.vx, moto.vz)); topS = Math.max(topS, Math.hypot(skiff.vx, skiff.vz));
  }
  assert(Math.abs(30 - moto.fuel - 10 * MOTORBOAT_BURN) < 1e-9 && Math.abs(30 - skiff.fuel - 10) < 1e-9);
  assert(topM > topS * 1.3, `motorboat ${topM} vs skiff ${topS}`);
  const turn = (s) => { const h = s.heading; for (let i = 0; i < 40; i++) stepVehicle(s, { throttle: 1, steer: 1 }, sea, 0.05); return h - s.heading; };
  const tM = turn(moto), tS = turn(skiff);
  assert(tM > tS * 1.15, `turn ${tM} vs ${tS}`);
  console.log(`PASS motorboat: top ${topM.toFixed(2)} m/s vs skiff ${topS.toFixed(2)}, burn ${MOTORBOAT_BURN}x, tank ${MOTORBOAT_TANK}s, 2 s right turn ${tM.toFixed(2)} vs ${tS.toFixed(2)} rad`);
})().catch(e => { console.error(e); process.exitCode = 1; });
