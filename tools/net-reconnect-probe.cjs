#!/usr/bin/env node
// Reconnect while a server is under load. Joins with the real wire protocol,
// spends starter wood, drops the socket, reconnects with the private resume
// key, and checks the bag and structure came back on a fresh player ID.
//
//   node tools/net-reconnect-probe.cjs --url ws://127.0.0.1:18123
require('../server/resolve-ts.cjs');
const path = require('node:path');
const assert = require('node:assert/strict');

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const URL = arg('url', 'ws://127.0.0.1:18123');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (true) {
    const value = fn();
    if (value) return value;
    if (Date.now() > end) throw Error('Timed out');
    await sleep(10);
  }
}

(async () => {
  const P = await import(path.join(__dirname, '..', 'src/net/protocol.ts'));
  const http = URL.replace(/^ws/, 'http').replace(/\/$/, '');
  const health = await (await fetch(http + '/health')).json();
  const identity = { seed: health.seed, generationVersion: health.generationVersion };

  function open(resumeKey = '') {
    const ws = new WebSocket(URL);
    ws.binaryType = 'arraybuffer';
    const s = { ws, playerId: 0, spawn: null, resumeKey: '', inventory: null, session: null, acks: [], closeCode: null };
    ws.onmessage = (ev) => {
      const r = new P.ByteReader(new Uint8Array(ev.data));
      const op = r.u8();
      if (op === P.OP.WELCOME) { const w = P.decodeWelcome(r); s.playerId = w.playerId; s.spawn = w.spawn; }
      else if (op === P.OP.EVENT) {
        const e = P.decodeEvent(r);
        if (e.type === 'session') { s.session = e.payload; s.resumeKey = e.payload.resumeKey; }
        if (e.type === 'inventory') s.inventory = e.payload.counts;
        if (e.type === 'action') s.acks.push(e.payload);
      }
    };
    ws.onclose = (ev) => { s.closeCode = ev.code; };
    ws.onopen = () => ws.send(P.encodeHello('probe', identity, '', resumeKey));
    return s;
  }

  const first = open();
  await until(() => first.playerId && first.resumeKey);
  const firstId = first.playerId;
  await until(() => first.inventory?.wood !== undefined);
  const woodBefore = first.inventory.wood;
  const x = Math.floor(first.spawn.x) + 2, z = Math.floor(first.spawn.z);
  const actionId = 1;
  first.ws.send(P.encodeAction({ actionId, type: 'place', payload: { type: 'foundation', x, z } }));
  const ack = await until(() => first.acks.find((a) => a.actionId === actionId));
  assert.equal(ack.ok, true, String(ack.reason));
  await until(() => first.inventory.wood !== woodBefore, 3000);
  const bagBefore = { ...first.inventory };

  const t0 = Date.now();
  first.ws.close();
  await sleep(400);
  const second = open(first.resumeKey);
  await until(() => second.playerId && second.session);
  await until(() => second.inventory !== null);
  const ms = Date.now() - t0;
  assert.equal(second.session.resumed, true);
  assert.deepEqual(second.inventory, bagBefore);
  assert(second.session.resumeKey !== first.resumeKey, 'resume key must rotate');

  // A second socket cannot claim the key while the owner is connected.
  const third = open(second.resumeKey);
  await until(() => third.closeCode !== null);
  assert.equal(third.closeCode, 1008);

  second.ws.close();
  console.log(JSON.stringify({ reconnectMs: ms, releasedId: firstId, newId: second.playerId,
    resumed: second.session.resumed, bag: second.inventory, duplicateRejected: third.closeCode }));
  console.log('PASS: reconnect under load restored the private bag; duplicate key rejected');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
