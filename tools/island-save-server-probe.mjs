// Observe the actual world loaded by server.mjs. No mock generator, restored
// heights, pre-selected version, or alternative boot path in the fixture.
import http from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const file = rel => pathToFileURL(resolve(rel));
createRequire(import.meta.url)(resolve('server/resolve-ts.cjs'));
const { SimWorld } = await import(file('src/net/sim/SimWorld.ts'));
const load = SimWorld.prototype.load;
let restored;
SimWorld.prototype.load = function (...args) {
  const ok = load.apply(this, args);
  if (ok) restored = this;
  return ok;
};
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (_port, ...args) {
  this.once('listening', () => process.send({ port: this.address().port, seed: restored?.seed,
    ground: restored?.heightAt(2224.5, 0.5), bed: restored?.heightAt(2136.5, 0.5),
    foundation: restored?.placedById(1000) }));
  return listen.call(this, 0, '127.0.0.1', ...args);
};
await import(file('server/server.mjs'));
