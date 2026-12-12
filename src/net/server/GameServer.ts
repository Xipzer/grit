/**
 * Server-side session manager: transport-agnostic.
 *
 * The Node entry point (server/server.mjs) owns the WebSocket transport;
 * this class owns connections, message routing, the 20 Hz tick and
 * per-client snapshot fan-out.
 */
import {
  OP, PROTOCOL_VERSION, TICK_RATE,
  ByteReader,
  decodeHello, decodeInput, decodeAction, decodePing,
  encodeWorld, sameWorld, encodeWelcome, encodePong, encodeEvent, SnapshotEncoder,
} from '../protocol.ts';
import { Simulation } from '../sim/Simulation.ts';
import type { SimWorldDef } from '../sim/SimWorld.ts';
import type { SimEvent } from '../sim/Simulation.ts';
import type { SimPlayer } from '../sim/SimPlayer.ts';
import type { InputCmd } from '../protocol.ts';
import { ReconnectCache } from './ReconnectCache.ts';

export interface Transport {
  send(bytes: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface ClientConn {
  id: number;
  transport: Transport;
  playerId: number | null;
  name: string;
  closed: boolean;
  bytesOut: number;
  messagesIn: number;
  windowStart: number;
  inventoryRevision: number;
  resumeKey: string;
  joinedWipe: number;
}

export interface GameServerOptions {
  seed: number;
  adminToken?: string;
  maxPlayers?: number;
  spawnSpread?: number;
  dropInventoryOnDeath?: boolean;
  /** Authoritative WorldDef generated once at server init. */
  worldDef?: SimWorldDef | null;
  /** Regenerate the WorldDef for a wipe seed. */
  worldDefFor?: (seed: number) => SimWorldDef | null;
}

export interface TickStats {
  tick: number;
  players: number;
  clients: number;
  tickMs: number;
  bytesOut: number;
  snapshots: number;
  events: number;
}

const MAX_MSG_PER_SEC = 400;
/** Ids per depletedSync event: about 30 bytes each, well inside 64 KB. */
export const DEPLETED_SYNC_PART = 1000;

export class GameServer {
  readonly sim: Simulation;
  readonly options: GameServerOptions;
  readonly clients = new Map<number, ClientConn>();
  startTime = Date.now();
  lastStats: TickStats = {
    tick: 0, players: 0, clients: 0, tickMs: 0,
    bytesOut: 0, snapshots: 0, events: 0,
  };

  private nextClientId = 1;
  private reconnect = new ReconnectCache();
  private snapEnc = new SnapshotEncoder();
  private eventSeq = 1;

  constructor(options: GameServerOptions) {
    this.options = options;
    this.sim = new Simulation(options.seed, {
      spawnSpread: options.spawnSpread,
      dropInventoryOnDeath: options.dropInventoryOnDeath,
      worldDef: options.worldDef,
      worldDefFor: options.worldDefFor,
    });
    this.sim.maxPlayers = options.maxPlayers ?? 128;
    this.sim.warmSpawn();
  }

  addClient(transport: Transport): ClientConn {
    const c: ClientConn = {
      id: this.nextClientId++,
      transport,
      playerId: null,
      name: '',
      closed: false,
      bytesOut: 0,
      messagesIn: 0,
      windowStart: Date.now(),
      inventoryRevision: -1,
      resumeKey: '', joinedWipe: -1,
    };
    this.clients.set(c.id, c);
    return c;
  }

  removeClient(clientId: number): void {
    const c = this.clients.get(clientId);
    if (!c) return;
    c.closed = true;
    if (c.playerId !== null) {
      const p = this.sim.players.get(c.playerId);
      // Read the clan before removePlayer detaches the member.
      const clan = p?.clan ?? null;
      this.sim.removePlayer(c.playerId);
      if (p && c.resumeKey && c.joinedWipe === this.sim.wipeSerial) {
        this.reconnect.park(c.resumeKey, p, c.joinedWipe, Date.now(), clan);
      }
    }
    this.clients.delete(clientId);
  }

  player(clientId: number): SimPlayer | null {
    const c = this.clients.get(clientId);
    if (!c || c.playerId === null) return null;
    return this.sim.players.get(c.playerId) ?? null;
  }

  /**
   * Handle one binary frame. Returns false when the client should be
   * disconnected (malformed or rate-limited).
   */
  handleMessage(clientId: number, data: Uint8Array): boolean {
    const c = this.clients.get(clientId);
    if (!c || c.closed) return false;
    c.messagesIn++;
    const now = Date.now();
    if (now - c.windowStart > 1000) {
      c.messagesIn = 0;
      c.windowStart = now;
    } else if (c.messagesIn > MAX_MSG_PER_SEC) {
      return false; // flood
    }

    let r: ByteReader;
    try {
      r = new ByteReader(data);
      const op = r.u8();
      switch (op) {
        case OP.DESCRIBE:
          if (c.playerId !== null || r.u16() !== PROTOCOL_VERSION || r.remaining) return false;
          this.send(c, encodeWorld(this.sim.world));
          break;
        case OP.HELLO:
          this.hello(c, r);
          break;
        case OP.INPUT: {
          const p = this.player(clientId);
          if (!p) return true;
          const cmd: InputCmd = decodeInput(r);
          this.sim.queueInput(p.id, cmd);
          break;
        }
        case OP.ACTION: {
          const p = this.player(clientId);
          if (!p) return true;
          this.sim.applyAction(p.id, decodeAction(r));
          break;
        }
        case OP.PING: {
          const t = decodePing(r);
          this.send(c, encodePong(t, Date.now()));
          break;
        }
        default:
          break; // unknown opcode: ignore
      }
      return true;
    } catch {
      return false; // truncated/garbage frame
    }
  }

  private hello(c: ClientConn, r: ByteReader): void {
    if (c.playerId !== null) return; // already joined
    const h = decodeHello(r);
    if (h.version !== PROTOCOL_VERSION) {
      c.transport.close(1002, 'protocol version mismatch');
      c.closed = true;
      return;
    }
    const name = (h.name || 'survivor').slice(0, 32);
    if (!sameWorld(h, this.sim.world)) {
      c.transport.close(1008, 'World changed since discovery; reload to rejoin');
      c.closed = true;
      return;
    }
    const admin = !!this.options.adminToken && h.authToken === this.options.adminToken;
    if (h.resumeKey && [...this.clients.values()].some(peer => peer.resumeKey === h.resumeKey
        && peer.joinedWipe === this.sim.wipeSerial)) {
      c.transport.close(1008, 'Session is still connected');
      return;
    }
    const p = this.sim.addPlayer(name, admin);
    if (!p) {
      c.transport.close(1013, 'server full');
      c.closed = true;
      return;
    }
    c.playerId = p.id;
    c.name = name;
    const restored = this.reconnect.take(h.resumeKey, this.sim.wipeSerial);
    if (restored) Object.assign(p, restored);
    // The live clan set dropped this id on disconnect; put it back so the
    // same clan and its shared box continue after the resume.
    if (restored) this.sim.rejoinClan(p);
    c.resumeKey = crypto.randomUUID();
    c.joinedWipe = this.sim.wipeSerial;
    const spawn = { x: p.ms.x, y: p.ms.y, z: p.ms.z };
    this.send(c, encodeWelcome({
      playerId: p.id,
      seed: this.sim.seed,
      generationVersion: this.sim.world.generationVersion,
      tickRate: TICK_RATE,
      serverTick: this.sim.tick,
      spawn,
      maxPlayers: this.sim.maxPlayers,
    }));
    this.send(c, encodeEvent({ type: 'session', eventId: this.eventSeq++, payload: {
      resumeKey: c.resumeKey, ackedAction: p.ackedAction, resumed: !!restored,
    } }));
    this.sendDepletedSync(c);
    if (restored && p.lastSmelt) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastSmelt, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastContainer) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastContainer, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastClan) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastClan, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastShop) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastShop, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastDoor) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastDoor, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastInventoryAction) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastInventoryAction, recovered:true, inventory:{...p.inventory}}}));
    if (restored && p.lastLoot) this.send(c, encodeEvent({type:'action',eventId:this.eventSeq++,
      payload:{...p.lastLoot, recovered:true, inventory:{...p.inventory}}}));
    // Join events are drained by the next tick; keep them visible even if
    // the new client is the only one connected.
    this.sim.events.push({ type: 'welcome', payload: { id: p.id, name }, to: p.id });
    this.sim.events.push({
      type: 'roster',
      payload: {
        players: [...this.sim.players.values()].map((q) => ({
          id: q.id, name: q.name, clan: q.clan,
        })),
      },
      to: p.id,
    });
  }

  /** Run one simulation tick and fan out events + snapshots. */
  tick(): TickStats {
    const t0 = performance.now();
    this.sim.step();

    const events = this.sim.drainEvents();
    for (const e of events) this.routeEvent(e);

    let bytesOut = 0;
    let snapshots = 0;
    for (const c of this.clients.values()) {
      if (c.closed || c.playerId === null) continue;
      const p = this.sim.players.get(c.playerId);
      if (!p) continue;
      if (p.inventoryRevision !== c.inventoryRevision) {
        this.send(c, encodeEvent({ type: 'inventory', eventId: this.eventSeq++,
          payload: { counts: p.inventory } }));
        c.inventoryRevision = p.inventoryRevision;
      }
      bytesOut += this.send(c, this.sim.encodeSnapshotInto(p, this.snapEnc));
      snapshots++;
    }

    this.lastStats = {
      tick: this.sim.tick,
      players: this.sim.players.size,
      clients: this.clients.size,
      tickMs: performance.now() - t0,
      bytesOut,
      snapshots,
      events: events.length,
    };
    return this.lastStats;
  }

  private routeEvent(e: SimEvent): void {
    if (e.recipient && this.sim.players.get(e.recipient.id) !== e.recipient) return;
    const msg = encodeEvent({ eventId: this.eventSeq++, type: e.type, payload: e.payload });
    if (e.to === 'all') {
      for (const c of this.clients.values()) this.send(c, msg);
      return;
    }
    if (e.to === 'others') {
      for (const c of this.clients.values()) {
        if (c.playerId !== e.except) this.send(c, msg);
      }
      return;
    }
    for (const c of this.clients.values()) {
      if (c.playerId === e.to) {
        this.send(c, msg);
        return;
      }
    }
  }

  /**
   * The full depleted set, so a joining client hides what others felled or
   * emptied and redraws what its own stale save still hides. Event payloads
   * are u16-length strings, so the ids go out in parts; part 0 always goes,
   * also when nothing is depleted.
   */
  private sendDepletedSync(c: ClientConn): void {
    const ids = this.sim.world.depletedIds();
    const parts = Math.max(1, Math.ceil(ids.length / DEPLETED_SYNC_PART));
    for (let part = 0; part < parts; part++) {
      this.send(c, encodeEvent({ type: 'depletedSync', eventId: this.eventSeq++, payload: {
        part, parts, ids: ids.slice(part * DEPLETED_SYNC_PART, (part + 1) * DEPLETED_SYNC_PART),
      } }));
    }
  }

  private send(c: ClientConn, bytes: Uint8Array): number {
    if (c.closed) return 0;
    try {
      c.transport.send(bytes);
      c.bytesOut += bytes.byteLength;
      return bytes.byteLength;
    } catch {
      c.closed = true;
      return 0;
    }
  }

  /** Aggregate stats for the health endpoint. */
  stats(): Record<string, unknown> {
    const players = this.sim.players.size;
    const s = this.lastStats;
    return {
      tick: s.tick,
      tickMs: s.tickMs,
      players,
      clients: this.clients.size,
      bytesOutLastTick: s.bytesOut,
      snapshots: s.snapshots,
      events: s.events,
      uptimeMs: Date.now() - this.startTime,
      seed: this.sim.seed,
      generationVersion: this.sim.world.generationVersion,
      placed: this.sim.world.placedCount(),
      extent: this.sim.world.worldDef?.extent ?? null,
      spawn: this.sim.world.worldDef?.spawn ?? null,
    };
  }
}
