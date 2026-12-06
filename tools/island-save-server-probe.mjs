// Observe the actual world loaded by server.mjs. No mock generator, restored
// heights, pre-selected version, or alternative boot path in the fixture.
import http from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const file = rel => pathToFileURL(resolve(rel));
createRequire(import.meta.url)(resolve('server/resolve-ts.cjs'));
const { Simulation } = await import(file('src/net/sim/Simulation.ts'));
const { GameServer } = await import(file('src/net/server/GameServer.ts'));
const add = Simulation.prototype.addPlayer, stats = GameServer.prototype.stats;
let allocations = 0;
Simulation.prototype.addPlayer = function (...args) {
  const player = add.apply(this,args);
  if (player) allocations++;
  return player;
};
GameServer.prototype.stats = function () {
  const w = this.sim.world;
  return { ...stats.call(this), allocations, ground:w.heightAt(2224.5,.5), bed:w.heightAt(2136.5,.5), foundation:w.placedById(1000) };
};
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  this.once('listening', () => process.send({port:this.address().port}));
  return listen.apply(this,args);
};
await import(file('server/server.mjs'));
