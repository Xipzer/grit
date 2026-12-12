/**
 * Browser/Node WebSocket client.
 *
 * Ties the wire protocol to prediction (local player), interpolation
 * (remote entities) and reliable action resends. No DOM: the browser's
 * WebSocket and Node's global WebSocket both satisfy the same API.
 */
import {
  OP, PROTOCOL_VERSION, TICK_MS, BUTTON, ENTITY_FLAG,
  ByteReader, ByteWriter,
  InputCmd, ActionCmd, Snapshot, EventMsg, type WorldIdentity, sameWorld,
  encodeHello, encodeInput, encodeAction, encodePing,
  decodeWelcome, decodeSnapshot, decodeEvent, decodePong,
} from './protocol';
import { MoveWorld, MoveState } from '../game/movement';
import { Predictor } from './prediction';
import { Interpolator } from './interpolation';
import { withinBoardReach } from '../game/vehicles';
import { placedTypeAt } from './placedTypes';
import { ENTITY_KIND, PLACED_FLAG } from './protocol';
import type { Stats } from '../game/Survival';

export interface ClientInput {
  forward: number;
  strafe: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  fire: boolean;
  aim: boolean;
  place: boolean;
  /** Aircraft collective down. */
  descend?: boolean;
}

export interface NetClientOptions {
  /** Browser supplies tab-scoped storage. Headless clients can keep this in memory. */
  resume?: { get(): string; set(key: string): void };
  identity: WorldIdentity;
  url: string;
  name: string;
  authToken?: string;
  world: MoveWorld;
  onWelcome?: (playerId: number, seed: number, spawn: { x: number; y: number; z: number }) => void;
  onSnapshot?: (snap: Snapshot) => void;
  onEvent?: (e: EventMsg) => void;
  onClose?: (reason: string) => void;
}

/** Remote entities are rendered this many ticks in the past (~100 ms). */
export const INTERP_DELAY_TICKS = 2;

interface PendingAction {
  cmd: ActionCmd;
  sentAt: number;
}

/** WebSocket.send wants a real ArrayBuffer in newer TS lib types. */
function toBuffer(b: Uint8Array): ArrayBuffer {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

export class NetClient {
  readonly options: NetClientOptions;
  ws: WebSocket | null = null;
  playerId = 0;
  serverTick = 0;
  seed = 0;
  rtt = 0;
  predictor: Predictor | null = null;
  entities = new Map<number, Interpolator>();
  lastSnapshot: Snapshot | null = null;
  /** Server-owned day/night phase from the latest `time` event. */
  serverTimeOfDay: number | null = null;
  /** Server-owned survival stats from the latest `stats` event. */
  serverStats: Stats | null = null;
  /** Private count mirror. Never used to authorise a server transaction. */
  inventory: Record<string, number> = {};
  /** Confirmed by a snapshot, never set optimistically on E. */
  raftId = 0;
  /** True while this player rides an aircraft's passenger seat. */
  passengerSeat = false;

  private inputSeq = 0;
  private actionSeq = 0;
  private pendingActions = new Map<number, PendingAction>();
  /** Smelt requests by action id, for the older-server limit fallback. */
  private smeltRequests = new Map<number, { recipeId: string; batches: number }>();
  private sendAccum = 0;
  private pingT = 0;
  private pingSentAt = 0;
  private entitySeen = new Map<number, number>();
  private input: ClientInput = {
    forward: 0, strafe: 0, yaw: 0, pitch: 0,
    jump: false, sprint: false, fire: false, aim: false, place: false,
  };

  constructor(opts: NetClientOptions) {
    this.options = opts;
  }

  connect(): void {
    const ws = new WebSocket(this.options.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      const hello = encodeHello(this.options.name, this.options.identity, this.options.authToken ?? '', this.options.resume?.get() ?? '');
      ws.send(toBuffer(hello));
    };
    ws.onmessage = (ev: MessageEvent) => {
      const data = typeof ev.data === 'string'
        ? new TextEncoder().encode(ev.data)
        : new Uint8Array(ev.data as ArrayBuffer);
      try { this.handle(data); }
      catch { ws.close(4002, 'Incompatible server response; reload to rejoin'); }
    };
    ws.onclose = (event) => {
      this.lastSnapshot = null;
      this.serverTimeOfDay = null;
      this.serverStats = null;
      this.inventory = {};
      this.raftId = 0;
      this.predictor = null;
      this.playerId = 0;
      this.entities.clear();
      this.entitySeen.clear();
      this.pendingActions.clear();
      this.options.onClose?.(event.reason);
    };
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /** Set the current local intent (call every frame with fresh input). */
  setInput(input: Partial<ClientInput>): void {
    Object.assign(this.input, input);
  }

  nearestRaft() {
    const feet = this.predictor?.state;
    if (!feet) return undefined;
    let nearest: Snapshot['rafts'][number] | undefined;
    let distance = Infinity;
    for (const raft of this.lastSnapshot?.rafts ?? []) {
      const d = Math.hypot(raft.x - feet.x, raft.z - feet.z);
      if (d < distance && withinBoardReach(raft, feet)) { nearest = raft; distance = d; }
    }
    return nearest;
  }

  nearFurnace(): boolean {
    const snap = this.lastSnapshot;
    return !!snap?.entities.some(e => e.kind === ENTITY_KIND.PLACED && placedTypeAt(e.aux) === 'furnace'
      && Math.hypot(e.x - 0.5 - snap.self.x, e.z - 0.5 - snap.self.z) <= 8);
  }

  /** Nearest server campfire within `maxDistance`, with its lit state. */
  nearCampfire(maxDistance = 3): { id: number; lit: boolean } | null {
    const snap = this.lastSnapshot;
    if (!snap) return null;
    let best: { id: number; lit: boolean } | null = null;
    let bestD = maxDistance;
    for (const e of snap.entities) {
      if (e.kind !== ENTITY_KIND.PLACED || placedTypeAt(e.aux) !== 'campfire') continue;
      const d = Math.hypot(e.x - snap.self.x, e.z - snap.self.z);
      if (d <= bestD) { bestD = d; best = { id: e.id, lit: (e.flags & PLACED_FLAG.CAMPFIRE_LIT) !== 0 }; }
    }
    return best;
  }

  /** Relight or cook at a server campfire (private receipt). */
  campfire(op: 'relight' | 'cook', payload: Record<string, unknown>): number {
    return this.sendAction('campfire', { op, ...payload });
  }

  /** Nearest server placed structure within reach, for repair targeting. */
  nearestPlaced(maxDistance = 6): { id: number; type: string; hp: number } | null {
    const snap = this.lastSnapshot;
    if (!snap) return null;
    let best: { id: number; type: string; hp: number } | null = null;
    let bestD = maxDistance;
    for (const e of snap.entities) {
      if (e.kind !== ENTITY_KIND.PLACED) continue;
      const d = Math.hypot(e.x - snap.self.x, e.z - snap.self.z);
      if (d <= bestD) { bestD = d; best = { id: e.id, type: placedTypeAt(e.aux), hp: e.hp }; }
    }
    return best;
  }

  /** Highest workbench level the server says is within reach (8 m). */  workbenchLevel(): number {
    const snap = this.lastSnapshot;
    if (!snap) return 0;
    let level = 0;
    for (const e of snap.entities) {
      if (e.kind !== ENTITY_KIND.PLACED) continue;
      const type = placedTypeAt(e.aux);
      const n = type === 'workbench3' ? 3 : type === 'workbench2' ? 2 : type === 'workbench1' ? 1 : 0;
      if (!n) continue;
      if (Math.hypot(e.x - 0.5 - snap.self.x, e.z - 0.5 - snap.self.z) <= 8) level = Math.max(level, n);
    }
    return level;
  }

  smelt(recipeId: string, batches = 1): number {
    const id = this.sendAction('smelt', { recipeId, batches });
    if (id) this.smeltRequests.set(id, { recipeId, batches });
    if (this.smeltRequests.size > 16) this.smeltRequests.delete(this.smeltRequests.keys().next().value!);
    return id;
  }

  /**
   * An older server refuses a batch above its own limit with
   * `Choose 1 to N batches`. Resend once at N so a client with a larger
   * SMELT_BATCH_LIMIT keeps working during a rollout. True when handled.
   */
  private retrySmeltAtServerLimit(p: Record<string, unknown>): boolean {
    const req = this.smeltRequests.get(Number(p.actionId));
    if (!req) return false;
    this.smeltRequests.delete(Number(p.actionId));
    if (p.ok || p.recovered) return false;
    const m = /^Choose 1 to (\d+) batches$/.exec(String(p.reason ?? ''));
    const limit = m ? Number(m[1]) : 0;
    if (!limit || limit >= req.batches) return false;
    this.sendAction('smelt', { recipeId: req.recipeId, batches: limit });
    return true;
  }

  /** Ask the server to craft a recipe (it validates gate, cost and space). */
  craft(recipeId: string, count = 1): number {
    return this.sendAction('craft', { recipeId, count });
  }

  /** Stack rearrangement / equip intent (never changes counts). */
  inventoryIntent(op: string, payload: Record<string, unknown> = {}): number {
    return this.sendAction('inventory', { op, ...payload });
  }

  /** Deploy a vehicle kit facing `yaw` (the server checks the site). */
  deployVehicle(kit: string, yaw: number): number {
    return this.sendAction('vehicle', { op: 'deploy', kit, yaw });
  }

  /** Load one wood into the boarded boat's tank. */
  refuelVehicle(): number {
    return this.sendAction('vehicle', { op: 'fuel' });
  }

  /** Spend a repair kit on a hull (ridden or within reach). */
  repairVehicle(hullId: number): number {
    return this.sendAction('vehicle', { op: 'repair', hullId });
  }

  /** The hull this player drives, from the latest snapshot. */
  boardedHull(): Snapshot['rafts'][number] | undefined {
    return this.raftId ? this.lastSnapshot?.rafts.find((r) => r.id === this.raftId) : undefined;
  }

  /** Ask the server to use a consumable (or drink water at `water`). */
  consume(item: string): number {
    return this.sendAction('consume', { item });
  }

  /** True if E targets a hull (even if the server refuses the seat). */
  useRaft(): boolean {
    const raftId = this.raftId || this.nearestRaft()?.id;
    if (!raftId) return false;
    this.sendAction(this.raftId ? 'exitRaft' : 'boardRaft', { raftId });
    return true;
  }

  /**
   * Frame update: sends inputs on the tick cadence, retries unacked
   * actions, and measures RTT. Call once per rendered frame.
   */
  update(dtSeconds: number, now = performance.now()): void {
    if (!this.connected || !this.predictor) return;
    this.sendAccum += dtSeconds * 1000;
    // Send an input at most once per server tick, carrying the elapsed dt.
    if (this.sendAccum >= TICK_MS) {
      const dtMs = Math.min(100, this.sendAccum);
      this.sendAccum = 0;
      const i = this.input;
      let buttons = 0;
      if (i.jump) buttons |= BUTTON.JUMP;
      if (i.sprint) buttons |= BUTTON.SPRINT;
      if (i.fire) buttons |= BUTTON.FIRE;
      if (i.aim) buttons |= BUTTON.AIM;
      if (i.place) buttons |= BUTTON.PLACE;
      if (i.descend) buttons |= BUTTON.DESCEND;
      const cmd: InputCmd = {
        seq: ++this.inputSeq,
        dtMs,
        forward: i.forward,
        strafe: i.strafe,
        yaw: i.yaw,
        pitch: i.pitch,
        buttons,
        raftId: this.raftId,
        // Lag compensation: the tick remote entities are drawn at.
        renderTick: Math.max(0, this.serverTick - INTERP_DELAY_TICKS),
      };
      if (!this.raftId) this.predictor.predict(cmd);
      this.ws!.send(toBuffer(encodeInput(cmd)));
    }
    // Reliable actions: resend anything unacked after 1 s.
    for (const [id, pending] of this.pendingActions) {
      if (now - pending.sentAt > 1000) {
        pending.sentAt = now;
        this.ws!.send(toBuffer(encodeAction(pending.cmd)));
      } else if (this.lastSnapshot && id <= this.lastSnapshot.ackedAction) {
        this.pendingActions.delete(id);
      }
    }
    // Keepalive ping every 2 s.
    if (now - this.pingT > 2000) {
      this.pingT = now;
      this.pingSentAt = now;
      this.ws!.send(toBuffer(encodePing(Math.floor(now) & 0xffffffff)));
    }
  }

  /** Send a reliable action; it is resent until the server acks it. */
  sendAction(type: string, payload: Record<string, unknown> = {}, now = performance.now()): number {
    if (!this.connected) return 0;
    const cmd: ActionCmd = { actionId: ++this.actionSeq, type, payload };
    this.pendingActions.set(cmd.actionId, { cmd, sentAt: now });
    this.ws!.send(toBuffer(encodeAction(cmd)));
    return cmd.actionId;
  }

  /** Interpolated pose of a remote entity at the render time. */
  sampleEntity(id: number, renderTick?: number): ReturnType<Interpolator['sample']> {
    const interp = this.entities.get(id);
    if (!interp) return null;
    const delayTicks = INTERP_DELAY_TICKS;
    return interp.sample(renderTick ?? this.serverTick - delayTicks);
  }

  private handle(data: Uint8Array): void {
    const r = new ByteReader(data);
    const op = r.u8();
    switch (op) {
      case OP.WELCOME: {
        const w = decodeWelcome(r);
        if (!sameWorld(w, this.options.identity)) {
          this.ws?.close(4008, 'World changed since discovery; reload to rejoin');
          return;
        }
        this.playerId = w.playerId;
        this.seed = w.seed;
        this.serverTick = w.serverTick;
        this.predictor = new Predictor(w.spawn, this.options.world);
        this.options.onWelcome?.(w.playerId, w.seed, w.spawn);
        break;
      }
      case OP.SNAPSHOT: {
        const snap = decodeSnapshot(r);
        this.serverTick = snap.tick;
        this.lastSnapshot = snap;
        this.onSnapshot(snap);
        break;
      }
      case OP.EVENT: {
        const e = decodeEvent(r);
        if (e.type === 'session') {
          this.actionSeq = Math.max(this.actionSeq, Number(e.payload.ackedAction) || 0);
          if (typeof e.payload.resumeKey === 'string') this.options.resume?.set(e.payload.resumeKey);
          return; // private transport metadata, never forward to HUD/log callbacks
        }
        if (e.type === 'inventory') this.inventory = e.payload.counts as Record<string, number>;
        if (e.type === 'time') {
          const t = Number(e.payload.timeOfDay);
          if (Number.isFinite(t)) this.serverTimeOfDay = ((t % 1) + 1) % 1;
        }
        if (e.type === 'stats') {
          // One authoritative stat block; every field is range-checked.
          const raw = e.payload as Partial<Stats>;
          const num = (v: unknown, max: number): number =>
            typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0;
          this.serverStats = {
            health: num(raw.health, 100),
            hunger: num(raw.hunger, 100),
            thirst: num(raw.thirst, 100),
            temp: num(raw.temp, 50),
            stamina: num(raw.stamina, 100),
            bleeding: num(raw.bleeding, 2),
            radiation: num(raw.radiation, 40),
          };
        }
        if (e.type === 'action') {
          if ((e.payload.action === 'smelt' || e.payload.action === 'openContainer'
            || e.payload.action === 'clan' || e.payload.action === 'shop' || e.payload.action === 'door'
            || e.payload.action === 'craft' || e.payload.action === 'inventory'
            || e.payload.action === 'repair' || e.payload.action === 'vehicle'
            || e.payload.action === 'loot' || e.payload.action === 'consume'
            || e.payload.action === 'campfire')
            && e.payload.inventory) {
            this.inventory = e.payload.inventory as Record<string, number>;
          }
          const actionId = Number(e.payload.actionId ?? 0);
          if (actionId) this.pendingActions.delete(actionId);
          // Swallow the refusal the client resolves itself by resending.
          if (e.payload.action === 'smelt' && this.retrySmeltAtServerLimit(e.payload)) break;
        }
        this.options.onEvent?.(e);
        break;
      }
      case OP.PONG: {
        decodePong(r);
        if (this.pingSentAt) this.rtt = performance.now() - this.pingSentAt;
        break;
      }
      default:
        // Unknown opcode: ignore so old/new peers never crash each other.
        break;
    }
  }

  private onSnapshot(snap: Snapshot): void {
    const p = this.predictor;
    if (!p) return;
    const s = snap.self;
    const seat = snap.rafts.find((r) => r.driver === this.playerId || r.passenger === this.playerId);
    const raftId = seat?.id ?? 0;
    if (raftId !== this.raftId) p.pending.length = 0; // no replay across a seat transition
    this.raftId = raftId;
    this.passengerSeat = !!seat && seat.passenger === this.playerId;
    const auth: MoveState = {
      x: s.x, y: s.y, z: s.z,
      vx: 0, vy: s.vy, vz: 0,
      onGround: (s.flags & ENTITY_FLAG.ON_GROUND) !== 0,
      flying: (s.flags & ENTITY_FLAG.FLYING) !== 0,
      inWater: (s.flags & ENTITY_FLAG.IN_WATER) !== 0,
      sprinting: (s.flags & ENTITY_FLAG.SPRINTING) !== 0,
    };
    p.reconcile(auth, snap.ackedSeq);
    p.stamina = s.stamina;

    const now = snap.tick;
    for (const e of snap.entities) {
      this.entitySeen.set(e.id, now);
      let interp = this.entities.get(e.id);
      if (!interp) {
        interp = new Interpolator();
        this.entities.set(e.id, interp);
      }
      interp.push({ tick: snap.tick, x: e.x, y: e.y, z: e.z, yaw: e.yaw });
    }
    // Each snapshot is a complete visible set. Departure and interest exit
    // take effect together; never interpolate a disconnected player's ghost.
    for (const [id, seen] of this.entitySeen) {
      if (seen !== now) {
        this.entitySeen.delete(id);
        this.entities.delete(id);
      }
    }
    this.options.onSnapshot?.(snap);
  }
}

/** Re-export for callers that build raw frames. */
export { ByteWriter, ByteReader, PROTOCOL_VERSION };
