/**
 * GRIT multiplayer wire protocol.
 *
 * Compact binary, little-endian, one WebSocket binary frame per message.
 * This module is isomorphic: the browser client, the Node server and the
 * load-test bots all speak it through these functions. No DOM.
 *
 * Layout convention: every message starts with a u8 opcode.
 */

import type { GenerationVersion } from '../world/generation.ts';
import { STRUCTURE_MATERIAL_LIST, normalizeMaterial } from '../world/structureMaterials.ts';
import type { StructureMaterial } from '../world/structureMaterials.ts';
import { KIND_CODES } from '../game/vehicles.ts';
import type { VehicleKind } from '../game/vehicles.ts';

export const PROTOCOL_VERSION = 7;
export const TICK_RATE = 20;
export const TICK_MS = 1000 / TICK_RATE;
/** Interest radius in chunks (matches the client's RENDER_DIST). */
export const INTEREST_CHUNKS = 4;
export const CHUNK_SIZE = 64;
/** Quantization: 1/64 m (1.5625 cm) for positions, u16 for angles. */
export const POS_SCALE = 64;

export const OP = {
  // client -> server
  HELLO: 0x01,
  INPUT: 0x02,
  ACTION: 0x03,
  PING: 0x04,
  DESCRIBE: 0x05,
  // server -> client
  WELCOME: 0x81,
  SNAPSHOT: 0x82,
  EVENT: 0x83,
  PONG: 0x84,
  WORLD: 0x85,
} as const;

export const BUTTON = {
  JUMP: 1 << 0,
  SPRINT: 1 << 1,
  FIRE: 1 << 2,
  AIM: 1 << 3,
  RELOAD: 1 << 4,
  USE: 1 << 5,
  PLACE: 1 << 6,
  /** Aircraft collective down (Ctrl / C / left trigger); JUMP is up. */
  DESCEND: 1 << 7,
} as const;

export const ENTITY_FLAG = {
  ON_GROUND: 1 << 0,
  IN_WATER: 1 << 1,
  FLYING: 1 << 2,
  DEAD: 1 << 3,
  SPRINTING: 1 << 4,
  FIRING: 1 << 5,
} as const;

export const ENTITY_KIND = {
  PLAYER: 0,
  PLACED: 1,
  RESOURCE: 2,
  CREATURE: 3,
} as const;

export type EntityKind = (typeof ENTITY_KIND)[keyof typeof ENTITY_KIND];

/**
 * PLACED entities pack the structure material into the low bits of the
 * per-entity `flags` byte. Movement flags are PLAYER-only and old clients
 * ignore placed flags, so they keep rendering the correct structure type
 * from `aux` while a new client reads the material. Doors add their
 * server-owned state above the material bits; old clients mask them off.
 */
export const PLACED_FLAG = {
  MATERIAL_MASK: 0x03,
  DOOR_OPEN: 1 << 2,
  DOOR_LOCKED: 1 << 3,
  /** Campfires reuse bit 2 (flags are per type): the fire is burning. */
  CAMPFIRE_LIT: 1 << 2,
} as const;

export function placedFlags(
  material: StructureMaterial,
  door?: { open?: boolean; locked?: boolean },
  campfireLit = false,
): number {
  let flags = Math.max(0, STRUCTURE_MATERIAL_LIST.indexOf(material));
  if (door?.open) flags |= PLACED_FLAG.DOOR_OPEN;
  if (door?.locked) flags |= PLACED_FLAG.DOOR_LOCKED;
  if (campfireLit) flags |= PLACED_FLAG.CAMPFIRE_LIT;
  return flags;
}

export function materialFromFlags(flags: number): StructureMaterial {
  return normalizeMaterial(STRUCTURE_MATERIAL_LIST[flags & PLACED_FLAG.MATERIAL_MASK]);
}

/** Door state carried by placed flags (the code itself never leaves the server). */
export function doorStateFromFlags(flags: number): { open: boolean; locked: boolean } {
  return {
    open: (flags & PLACED_FLAG.DOOR_OPEN) !== 0,
    locked: (flags & PLACED_FLAG.DOOR_LOCKED) !== 0,
  };
}

/**
 * CREATURE entities pack the high bits of hp into flags (hp is an 11-bit
 * value: flags bits 0-2 + the u8 hp). Bits 3-5 carry the AI mode as
 * 1 + its index in creatureBrain MODE_LIST; 0 means no mode (an older
 * server). Creature flags are their own namespace, so old clients ignore
 * them and keep decoding the rest of the record.
 */
export function creatureFlags(hp: number, mode = -1): number {
  const hi = (Math.max(0, Math.min(2047, Math.round(hp))) >> 8) & 0x07;
  return mode < 0 || mode > 6 ? hi : hi | ((mode + 1) << 3);
}

/** AI mode index from creature flags, or undefined from an older server. */
export function creatureMode(flags: number): number | undefined {
  const m = (flags >> 3) & 0x07;
  return m ? m - 1 : undefined;
}

export function creatureHp(flags: number, hpByte: number): number {
  return ((flags & 0x07) << 8) | (hpByte & 0xff);
}

// ---------------------------------------------------------------- quantize

const TAU = Math.PI * 2;

export function qpos(v: number): number {
  return Math.round(v * POS_SCALE) | 0;
}
export function dpos(v: number): number {
  return v / POS_SCALE;
}
export function qangle(a: number): number {
  const t = ((a % TAU) + TAU) % TAU;
  return Math.round((t / TAU) * 65535) & 0xffff;
}
export function dangle(q: number): number {
  return (q / 65535) * TAU;
}
/** 8-bit angle: 256 uniform bins (1.4 deg). */
export function qangle8(a: number): number {
  const t = ((a % TAU) + TAU) % TAU;
  return Math.round((t / TAU) * 256) & 0xff;
}
export function dangle8(q: number): number {
  return (q / 256) * TAU;
}
export function qunit(v: number): number {
  return Math.max(-127, Math.min(127, Math.round(v * 127)));
}
export function dunit(v: number): number {
  return v / 127;
}
/** Reinterpret a wire byte as int8. */
function s8(v: number): number {
  return v > 127 ? v - 256 : v;
}

// ---------------------------------------------------------------- buffers

export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(size = 256) {
    this.buf = new Uint8Array(size);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number): this { this.ensure(1); this.view.setUint8(this.pos, v & 0xff); this.pos += 1; return this; }
  u16(v: number): this { this.ensure(2); this.view.setUint16(this.pos, v & 0xffff, true); this.pos += 2; return this; }
  i16(v: number): this { this.ensure(2); this.view.setInt16(this.pos, v | 0, true); this.pos += 2; return this; }
  u32(v: number): this { this.ensure(4); this.view.setUint32(this.pos, v >>> 0, true); this.pos += 4; return this; }
  i32(v: number): this { this.ensure(4); this.view.setInt32(this.pos, v | 0, true); this.pos += 4; return this; }
  f32(v: number): this { this.ensure(4); this.view.setFloat32(this.pos, v, true); this.pos += 4; return this; }

  bytes(b: Uint8Array): this {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
    return this;
  }

  /** u16 length + UTF-8 payload. */
  str(s: string): this {
    const b = new TextEncoder().encode(s);
    this.u16(b.length);
    return this.bytes(b);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export class ByteReader {
  private view: DataView;
  private data: Uint8Array;
  private pos = 0;
  readonly length: number;

  constructor(data: Uint8Array) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.length = data.byteLength;
  }

  get remaining(): number { return this.length - this.pos; }
  get offset(): number { return this.pos; }

  private need(n: number): void {
    if (this.pos + n > this.length) throw new Error('GRIT protocol: truncated message');
  }

  u8(): number { this.need(1); const v = this.view.getUint8(this.pos); this.pos += 1; return v; }
  u16(): number { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16(): number { this.need(2); const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32(): number { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32(): number { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32(): number { this.need(4); const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }

  bytes(n: number): Uint8Array {
    this.need(n);
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  str(): string {
    return new TextDecoder().decode(this.bytes(this.u16()));
  }
}

function clampI16(v: number): number {
  return v < -32768 ? -32768 : v > 32767 ? 32767 : v;
}

// ---------------------------------------------------------------- messages

export interface InputCmd {
  seq: number;
  /** Milliseconds simulated by this input (client frame delta). */
  dtMs: number;
  forward: number;
  strafe: number;
  yaw: number;
  pitch: number;
  buttons: number;
  /** Server tick the client is rendering remote entities at (lag
   *  compensation). 0 = unknown, no rewind. */
  renderTick?: number;
  /** Seat this input was sampled for. Zero denotes on foot. */
  raftId?: number;
}

export function encodeInput(cmd: InputCmd): Uint8Array {
  return new ByteWriter(20)
    .u8(OP.INPUT)
    .u32(cmd.seq)
    .u8(Math.max(1, Math.min(100, Math.round(cmd.dtMs))))
    .u8(qunit(cmd.strafe) & 0xff)
    .u8(qunit(cmd.forward) & 0xff)
    .u16(qangle(cmd.yaw))
    .i16(Math.round(cmd.pitch * 10000))
    .u16(cmd.buttons)
    .u32(cmd.renderTick ?? 0)
    .u8(cmd.raftId ?? 0)
    .finish();
}

export function decodeInput(r: ByteReader): InputCmd {
  return {
    seq: r.u32(),
    dtMs: r.u8(),
    strafe: dunit(s8(r.u8())),
    forward: dunit(s8(r.u8())),
    yaw: dangle(r.u16()),
    pitch: r.i16() / 10000,
    buttons: r.u16(),
    renderTick: r.u32(),
    raftId: r.u8(),
  };
}

export interface ActionCmd {
  actionId: number;
  type: string;
  payload: Record<string, unknown>;
}

export function encodeAction(cmd: ActionCmd): Uint8Array {
  const w = new ByteWriter(64).u8(OP.ACTION).u32(cmd.actionId).str(cmd.type);
  w.str(JSON.stringify(cmd.payload ?? {}));
  return w.finish();
}

export function decodeAction(r: ByteReader): ActionCmd {
  const actionId = r.u32();
  const type = r.str();
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(r.str()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return { actionId, type, payload };
}

export interface WorldIdentity {
  seed: number;
  generationVersion: GenerationVersion;
}

export function readGeneration(value: unknown): GenerationVersion {
  if (value === 1 || value === 2) return value;
  throw new Error('Unsupported world generation version');
}

export function sameWorld(a: WorldIdentity, b: WorldIdentity): boolean {
  return a.seed === b.seed && a.generationVersion === b.generationVersion;
}

export function encodeDescribe(): Uint8Array<ArrayBuffer> {
  return Uint8Array.of(OP.DESCRIBE, PROTOCOL_VERSION, 0);
}

export function encodeWorld(w: WorldIdentity): Uint8Array {
  return new ByteWriter(8).u8(OP.WORLD).u16(PROTOCOL_VERSION).i32(w.seed).u8(w.generationVersion).finish();
}

export function decodeWorld(r: ByteReader): WorldIdentity {
  if (r.u16() !== PROTOCOL_VERSION) throw new Error('GRIT protocol mismatch');
  return { seed: r.i32(), generationVersion: readGeneration(r.u8()) };
}

export function encodeHello(name: string, world: WorldIdentity, authToken = '', resumeKey = ''): Uint8Array {
  const w = new ByteWriter(64).u8(OP.HELLO).u16(PROTOCOL_VERSION).str(name).str(authToken)
    .i32(world.seed).u8(world.generationVersion);
  if (resumeKey) w.str(resumeKey);
  return w.finish();
}

export function decodeHello(r: ByteReader) {
  return { version: r.u16(), name: r.str(), authToken: r.str(), seed: r.i32(), generationVersion: readGeneration(r.u8()),
    resumeKey: r.remaining ? r.str() : '' };
}

export function encodePing(t: number): Uint8Array {
  return new ByteWriter(5).u8(OP.PING).u32(t).finish();
}
export function decodePing(r: ByteReader): number {
  return r.u32();
}
export function encodePong(t: number, serverTime: number): Uint8Array {
  return new ByteWriter(9).u8(OP.PONG).u32(t).u32(serverTime).finish();
}
export function decodePong(r: ByteReader): { t: number; serverTime: number } {
  return { t: r.u32(), serverTime: r.u32() };
}

export interface Welcome extends WorldIdentity {
  playerId: number;
  tickRate: number;
  serverTick: number;
  spawn: { x: number; y: number; z: number };
  maxPlayers: number;
}

export function encodeWelcome(w: Welcome): Uint8Array {
  return new ByteWriter(40)
    .u8(OP.WELCOME)
    .u16(PROTOCOL_VERSION)
    .u16(w.playerId)
    .i32(w.seed)
    .u8(w.generationVersion)
    .u8(w.tickRate)
    .u32(w.serverTick)
    .i32(qpos(w.spawn.x)).i32(qpos(w.spawn.y)).i32(qpos(w.spawn.z))
    .u16(w.maxPlayers)
    .finish();
}

export function decodeWelcome(r: ByteReader): Welcome {
  const version = r.u16();
  if (version !== PROTOCOL_VERSION) throw new Error(`GRIT protocol: server speaks v${version}, client v${PROTOCOL_VERSION}`);
  const playerId = r.u16();
  const seed = r.i32();
  const generationVersion = readGeneration(r.u8());
  const tickRate = r.u8();
  const serverTick = r.u32();
  const spawn = { x: dpos(r.i32()), y: dpos(r.i32()), z: dpos(r.i32()) };
  const maxPlayers = r.u16();
  return { playerId, seed, generationVersion, tickRate, serverTick, spawn, maxPlayers };
}

export interface EntityState {
  id: number;
  kind: EntityKind;
  flags: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  /** Kind-specific: placed/resource type index, player held-weapon index. */
  aux: number;
}

export interface SelfState {
  x: number;
  y: number;
  z: number;
  vy: number;
  yaw: number;
  flags: number;
  health: number;
  stamina: number;
}

export interface Snapshot {
  tick: number;
  /** Last input seq the server simulated for this player. */
  ackedSeq: number;
  /** Last reliable action id applied for this player. */
  ackedAction: number;
  self: SelfState;
  entities: EntityState[];
  rafts: RaftPose[];
}

/** One server-owned hull of any kind (the name predates land vehicles).
 *  A separate id space from players, structures and loot bags. `fuel` is
 *  whole seconds left in a powered boat's tank (0 for the rest). */
export interface RaftPose {
  id: number; driver: number; grounded: boolean;
  x: number; y: number; z: number; heading: number;
  kind: VehicleKind; hp: number; fuel: number;
  /** Aircraft passenger seat (player id, 0 when free). */
  passenger: number;
}

const RAFT_BYTES = 23;
function writeRaft(v: DataView, o: number, r: RaftPose): void {
  v.setUint8(o, r.id);
  v.setUint16(o + 1, r.driver, true);
  v.setUint8(o + 3, +r.grounded);
  v.setInt32(o + 4, qpos(r.x), true);
  v.setInt32(o + 8, qpos(r.y), true);
  v.setInt32(o + 12, qpos(r.z), true);
  v.setUint16(o + 16, qangle(r.heading), true);
  v.setUint8(o + 18, Math.max(0, KIND_CODES.indexOf(r.kind)));
  v.setUint8(o + 19, Math.max(0, Math.min(255, Math.ceil(r.hp))));
  v.setUint8(o + 20, Math.max(0, Math.min(255, Math.ceil(r.fuel))));
  v.setUint16(o + 21, r.passenger, true);
}

export function encodeSnapshot(s: Snapshot): Uint8Array {
  const w = new ByteWriter(256 + s.entities.length * 20)
    .u8(OP.SNAPSHOT)
    .u32(s.tick)
    .u32(s.ackedSeq)
    .u32(s.ackedAction)
    .i32(qpos(s.self.x)).i32(qpos(s.self.y)).i32(qpos(s.self.z))
    .i16(Math.round(s.self.vy * 100))
    .u16(qangle(s.self.yaw))
    .u8(s.self.flags)
    .u8(Math.max(0, Math.min(255, Math.round(s.self.health))))
    .u8(Math.max(0, Math.min(255, Math.round(s.self.stamina))))
    .u16(s.entities.length);
  // Entities are encoded as i16 offsets from the viewer's own position:
  // interest management bounds them to ~362 m, well inside i16 at 1/64 m.
  const sx = qpos(s.self.x);
  const sy = qpos(s.self.y);
  const sz = qpos(s.self.z);
  for (const e of s.entities) {
    w.u16(e.id)
      .u8((e.kind & 0x03) | ((e.flags & 0x3f) << 2))
      .i16(clampI16(qpos(e.x) - sx))
      .i16(clampI16(qpos(e.y) - sy))
      .i16(clampI16(qpos(e.z) - sz))
      .u8(qangle8(e.yaw))
      .u8(Math.max(0, Math.min(255, Math.round(e.hp))))
      .u8(e.aux & 0xff);
  }
  const rafts = s.rafts;
  w.u8(rafts.length);
  for (const raft of rafts) {
    const bytes = new Uint8Array(RAFT_BYTES);
    writeRaft(new DataView(bytes.buffer), 0, raft);
    w.bytes(bytes);
  }
  return w.finish();
}

/**
 * Allocation-free snapshot encoder for the server's hot path. One instance
 * is reused for every viewer every tick; `finish()` returns a view into the
 * shared buffer, so the transport must copy it before the next `begin()`
 * (server/ws.mjs does: it concatenates the frame header synchronously).
 * Produces exactly the bytes encodeSnapshot() would.
 */
export class SnapshotEncoder {
  private buf = new Uint8Array(4096);
  private view = new DataView(this.buf.buffer);
  private pos = 0;
  private countAt = 0;
  private count = 0;
  private sx = 0;
  private sy = 0;
  private sz = 0;

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  begin(tick: number, ackedSeq: number, ackedAction: number, self: SelfState): void {
    this.pos = 0;
    this.count = 0;
    this.ensure(40);
    const v = this.view;
    this.sx = qpos(self.x);
    this.sy = qpos(self.y);
    this.sz = qpos(self.z);
    v.setUint8(0, OP.SNAPSHOT);
    v.setUint32(1, tick >>> 0, true);
    v.setUint32(5, ackedSeq >>> 0, true);
    v.setUint32(9, ackedAction >>> 0, true);
    v.setInt32(13, this.sx, true);
    v.setInt32(17, this.sy, true);
    v.setInt32(21, this.sz, true);
    v.setInt16(25, Math.round(self.vy * 100), true);
    v.setUint16(27, qangle(self.yaw), true);
    v.setUint8(29, self.flags & 0xff);
    v.setUint8(30, Math.max(0, Math.min(255, Math.round(self.health))));
    v.setUint8(31, Math.max(0, Math.min(255, Math.round(self.stamina))));
    this.countAt = 32;
    this.pos = 34;
  }

  /** Append one entity; q* are already-quantised absolute positions. */
  entity(id: number, kind: number, flags: number, qx: number, qy: number, qz: number, yaw8: number, hp: number, aux: number): void {
    this.ensure(12);
    const v = this.view;
    const o = this.pos;
    v.setUint16(o, id, true);
    v.setUint8(o + 2, (kind & 0x03) | ((flags & 0x3f) << 2));
    v.setInt16(o + 3, clampI16(qx - this.sx), true);
    v.setInt16(o + 5, clampI16(qy - this.sy), true);
    v.setInt16(o + 7, clampI16(qz - this.sz), true);
    v.setUint8(o + 9, yaw8);
    v.setUint8(o + 10, hp < 0 ? 0 : hp > 255 ? 255 : Math.round(hp));
    v.setUint8(o + 11, aux & 0xff);
    this.pos = o + 12;
    this.count++;
  }

  finish(rafts: RaftPose[]): Uint8Array {
    this.view.setUint16(this.countAt, this.count, true);
    this.ensure(1 + RAFT_BYTES * rafts.length);
    this.view.setUint8(this.pos++, rafts.length);
    for (const raft of rafts) {
      writeRaft(this.view, this.pos, raft);
      this.pos += RAFT_BYTES;
    }
    return this.buf.subarray(0, this.pos);
  }
}

export function decodeSnapshot(r: ByteReader): Snapshot {
  const tick = r.u32();
  const ackedSeq = r.u32();
  const ackedAction = r.u32();
  const self: SelfState = {
    x: dpos(r.i32()), y: dpos(r.i32()), z: dpos(r.i32()),
    vy: r.i16() / 100,
    yaw: dangle(r.u16()),
    flags: r.u8(),
    health: r.u8(),
    stamina: r.u8(),
  };
  const n = r.u16();
  const entities: EntityState[] = [];
  const sx = qpos(self.x);
  const sy = qpos(self.y);
  const sz = qpos(self.z);
  for (let i = 0; i < n; i++) {
    const id = r.u16();
    const kindFlags = r.u8();
    entities.push({
      id,
      kind: (kindFlags & 0x03) as EntityKind,
      flags: kindFlags >> 2,
      x: dpos(sx + r.i16()), y: dpos(sy + r.i16()), z: dpos(sz + r.i16()),
      yaw: dangle8(r.u8()),
      hp: r.u8(),
      aux: r.u8(),
    });
  }
  const rafts: RaftPose[] = [];
  const count = r.u8();
  for (let i = 0; i < count; i++) rafts.push({
    id: r.u8(), driver: r.u16(), grounded: !!r.u8(),
    x: dpos(r.i32()), y: dpos(r.i32()), z: dpos(r.i32()), heading: dangle(r.u16()),
    kind: KIND_CODES[r.u8()] ?? 'raft', hp: r.u8(), fuel: r.u8(), passenger: r.u16(),
  });
  return { tick, ackedSeq, ackedAction, self, entities, rafts };
}

export interface EventMsg {
  eventId: number;
  type: string;
  payload: Record<string, unknown>;
}

export function encodeEvent(e: EventMsg): Uint8Array {
  const w = new ByteWriter(64).u8(OP.EVENT).u32(e.eventId).str(e.type);
  w.str(JSON.stringify(e.payload ?? {}));
  return w.finish();
}

export function decodeEvent(r: ByteReader): EventMsg {
  const eventId = r.u32();
  const type = r.str();
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(r.str()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return { eventId, type, payload };
}
