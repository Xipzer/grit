#!/usr/bin/env node
// GRIT multiplayer load test: N bots against a local server.
//
//   node tools/net-load.cjs --bots 128 --duration 15
//   node tools/net-load.cjs --bots 128 --url ws://127.0.0.1:8091
//
// With no --url it starts its own server (seed 12345, spawns spread over
// 2 km so interest management is exercised) and shuts it down afterwards.
// Reports connect time, snapshot rate, bandwidth per client, RTT and
// input-to-ack latency percentiles, plus server tick time from /stats.

const { spawn } = require('node:child_process');
const path = require('node:path');
require('../server/resolve-ts.cjs');
const http = require('node:http');

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
}
const BOTS = Number(arg('bots', 128));
const DURATION = Number(arg('duration', 15));
let PORT = Number(arg('port', 8099));
const RAFT = args.includes('--raft');
const SEED = Number(arg('seed', 12345));
const SPAWN_SPREAD = Number(arg('spread', 2000));
// Optional headroom for probes that connect alongside the bot fleet.
const MAX_PLAYERS = arg('max-players', '');
let URL = arg('url', '');

const ROOT = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getJson(port, route) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function pct(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

function max(values) {
  let m = 0;
  for (const v of values) if (v > m) m = v;
  return m;
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

async function main() {
  const protocol = await import(path.join(ROOT, 'src/net/protocol.ts'));
  const {
    encodeHello, encodeInput, encodePing, encodeAction, decodeWelcome, decodeSnapshot,
    decodeEvent, decodePong, ByteReader, OP, BUTTON,
  } = protocol;

  let server = null;
  if (RAFT && URL) throw new Error('--raft requires its own loopback fixture');
  if (!URL) {
    const env = {
      ...process.env,
      GRIT_PORT: String(PORT),
      GRIT_SEED: String(SEED),
      GRIT_SPAWN_SPREAD: String(SPAWN_SPREAD),
      ...(MAX_PLAYERS ? { GRIT_MAX_PLAYERS: String(MAX_PLAYERS) } : {}),
      GRIT_STATS_MS: '0',
      GRIT_SAVE: '',
    };
    server = spawn(process.execPath, [RAFT ? 'tools/raft-test-server.cjs' : 'server/server.mjs'],
      { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    process.once('exit', () => server.kill('SIGTERM'));
    server.stdout.on('data', (d) => process.stderr.write('[server] ' + d));
    server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
    if (RAFT) PORT = await new Promise((resolve, reject) => {
      server.once('message', m => resolve(m.port));
      server.once('exit', () => reject(new Error('raft server exited')));
    });
    // Wait for the health endpoint.
    for (let i = 0; i < 100; i++) {
      try { await getJson(PORT, '/health'); break; } catch { await sleep(100); }
    }
    URL = `ws://127.0.0.1:${PORT}`;
  }

  const statsPoll = [];
  const { discoverServerWorld } = await import(path.join(ROOT, 'src/net/worldIdentity.ts'));
  const identity = await discoverServerWorld(URL);
  let poller = null;
  if (server) {
    poller = setInterval(async () => {
      try { statsPoll.push(await getJson(PORT, '/stats')); } catch { /* ignore */ }
    }, 250);
  }

  const bots = [];
  const connectTimes = [];
  const rtts = [];
  const ackLatencies = [];
  const snapshotsPerBot = [];
  const bytesPerBot = [];
  const errors = [];

  async function startBot(i) {
    const t0 = Date.now();
    const ws = new WebSocket(URL);
    ws.binaryType = 'arraybuffer';
    const bot = {
      i, ws, playerId: 0, seq: 0, snapshots: 0, bytes: 0,
      sendTimes: new Map(), lastAck: 0, pingAt: 0, closed: false,
      interval: null, pingInterval: null, spawn: null, entities: 0,
    };
    bots.push(bot);

    ws.addEventListener('open', () => {
      connectTimes.push(Date.now() - t0);
      ws.send(encodeHello(`bot-${i}`, identity));
    });

    ws.addEventListener('message', (ev) => {
      const data = new Uint8Array(ev.data);
      bot.bytes += data.byteLength;
      const r = new ByteReader(data);
      const op = r.u8();
      if (op === OP.WELCOME) {
        const w = decodeWelcome(r);
        bot.playerId = w.playerId;
        bot.spawn = w.spawn;
        if (RAFT) ws.send(encodeAction({ actionId: 1, type: 'boardRaft', payload: { raftId: 1 } }));
        // Input loop at 20 Hz.
        bot.interval = setInterval(() => {
          if (bot.closed || ws.readyState !== 1) return;
          const t = Date.now();
          const seq = ++bot.seq;
          bot.sendTimes.set(seq, t);
          // Wander: slow yaw drift, forward + occasional sprint/jump/fire.
          const yaw = (i * 0.7 + t * 0.0003) % (Math.PI * 2);
          const buttons = BUTTON.SPRINT | (seq % 97 === 0 ? BUTTON.JUMP : 0);
          ws.send(encodeInput({
            seq, dtMs: 50, forward: bot.raftId ? -1 : 1, strafe: Math.sin(t * 0.001 + i) * 0.4,
            raftId: bot.raftId || 0,
            yaw, pitch: 0, buttons,
          }));
        }, 50);
        bot.pingInterval = setInterval(() => {
          if (bot.closed || ws.readyState !== 1) return;
          bot.pingAt = Date.now();
          ws.send(encodePing(bot.pingAt & 0xffffffff));
        }, 1000);
      } else if (op === OP.SNAPSHOT) {
        const snap = decodeSnapshot(r);
        if (RAFT) {
          bot.raftId = snap.rafts.find(h => h.driver === bot.playerId)?.id ?? 0;
          bot.seesDriver = snap.rafts.some(h => h.id === 1 && h.driver !== 0);
        }
        bot.snapshots++;
        bot.entities = snap.entities.length;
        const t = Date.now();
        if (snap.ackedSeq > bot.lastAck) {
          for (let s = bot.lastAck + 1; s <= snap.ackedSeq; s++) {
            const sent = bot.sendTimes.get(s);
            if (sent !== undefined) {
              ackLatencies.push(t - sent);
              bot.sendTimes.delete(s);
            }
          }
          bot.lastAck = snap.ackedSeq;
        }
      } else if (op === OP.PONG) {
        decodePong(r);
        if (bot.pingAt) rtts.push(Date.now() - bot.pingAt);
      } else if (op === OP.EVENT) {
        decodeEvent(r);
      }
    });

    ws.addEventListener('error', (e) => {
      errors.push(`bot ${i}: ${e.message || 'websocket error'}`);
    });
    ws.addEventListener('close', () => { bot.closed = true; });
    return bot;
  }

  // Ramp connections in small batches so we measure steady state, not the
  // thundering herd of 128 simultaneous TCP handshakes.
  for (let i = 0; i < BOTS; i += 16) {
    const batch = [];
    for (let j = i; j < Math.min(BOTS, i + 16); j++) batch.push(startBot(j));
    await Promise.all(batch);
    await sleep(100);
  }
  // Let everyone join.
  await sleep(1500);

  const statsStart = server ? await getJson(PORT, '/health') : null;
  // Exclude connection ramp/warmup from both numerators and denominators.
  for (const bot of bots) bot.snapshots = bot.bytes = 0;
  ackLatencies.length = rtts.length = statsPoll.length = 0;
  const startTime = performance.now();
  await sleep(DURATION * 1000);
  const statsEnd = server ? await getJson(PORT, '/health') : null;
  const secs = (performance.now() - startTime) / 1000;

  for (const bot of bots) {
    snapshotsPerBot.push(bot.snapshots);
    bytesPerBot.push(bot.bytes);
    if (bot.interval) clearInterval(bot.interval);
    if (bot.pingInterval) clearInterval(bot.pingInterval);
    try { bot.ws.close(); } catch { /* ignore */ }
  }
  await sleep(300);
  if (poller) clearInterval(poller);
  if (server) server.kill('SIGTERM');

  const totalSnapshots = snapshotsPerBot.reduce((a, b) => a + b, 0);
  const totalBytes = bytesPerBot.reduce((a, b) => a + b, 0);
  const tickTimes = RAFT ? statsEnd.tickTimes.slice(-Math.max(1, statsEnd.tick - statsStart.tick))
    : statsPoll.map((s) => s.tickMs).filter((v) => typeof v === 'number');
  const playersSeen = statsPoll.map((s) => s.players);

  const result = {
    bots: BOTS,
    ...(RAFT ? { drivers: bots.filter(b => b.raftId).length, seeOccupiedHull: bots.filter(b => b.seesDriver).length } : {}),
    durationSec: DURATION,
    connected: connectTimes.length,
    errors: errors.slice(0, 10),
    connectMs: { p50: pct(connectTimes, 50), p95: pct(connectTimes, 95), max: max(connectTimes) },
    rttMs: { p50: pct(rtts, 50), p95: pct(rtts, 95), p99: pct(rtts, 99), samples: rtts.length },
    inputToAckMs: {
      p50: pct(ackLatencies, 50), p95: pct(ackLatencies, 95),
      p99: pct(ackLatencies, 99), max: max(ackLatencies), samples: ackLatencies.length,
    },
    snapshotRatePerBot: totalSnapshots / Math.max(1, BOTS) / secs,
    downKBpsPerBot: totalBytes / Math.max(1, BOTS) / secs / 1024,
    serverTickMs: {
      p50: pct(tickTimes, 50), p95: pct(tickTimes, 95), max: max(tickTimes),
      samples: tickTimes.length,
    },
    playersOnServer: { start: statsStart ? statsStart.players : null, end: statsEnd ? statsEnd.players : null, maxPolled: max(playersSeen) },
    entitiesLastSnapshotAvg: mean(bots.map((b) => b.entities)),
  };
  console.log(JSON.stringify(result, null, 2));

  const budget = 1000 / 20;
  const ok = result.connected === BOTS
    && errors.length === 0
    && bots.every(b => b.playerId && b.snapshots > 0 && b.lastAck > 0)
    && (!server || (statsStart.players === BOTS && statsEnd.players === BOTS))
    && (!RAFT || (result.drivers === 1 && result.seeOccupiedHull === BOTS))
    && result.snapshotRatePerBot >= 19 && ackLatencies.length > 0
    && result.serverTickMs.p95 < budget * 0.5
    && result.inputToAckMs.p95 < 100;
  console.log(ok
    ? `PASS: ${BOTS} bots, tick p95 ${result.serverTickMs.p95.toFixed(2)} ms (< ${budget / 2} ms), ack p95 ${result.inputToAckMs.p95} ms (< 100 ms)`
    : `FAIL: see the numbers above (tick budget ${budget} ms, latency budget 100 ms)`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
