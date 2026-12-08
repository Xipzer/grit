import * as THREE from 'three';
import { NetClient } from '../net/NetClient';
import { ENTITY_KIND } from '../net/protocol';
import type { Snapshot, EventMsg, WorldIdentity } from '../net/protocol';
import { placedTypeAt, PLACED_RENDER_HEIGHT } from '../net/placedTypes';
import type { MoveWorld } from './movement';
import { Vehicle, type SeaFrame } from './Vehicle';
import type { Assets } from '../world/assets';

export interface MultiplayerHooks {
  onInventory?(): void;
  onStationSnapshot?(): void;
  /** Private container receipt: mirror loot, remainder and depletion. */
  onContainer?(payload: Record<string, unknown>): void;
  toast(text: string, opts?: { kind?: 'damage' | 'good' }): void;
  onLocalDamage?(dmg: number): void;
}

export interface MultiplayerOptions {
  identity: WorldIdentity;
  url: string;
  name: string;
  world: MoveWorld;
  assets: Assets;
  scene: THREE.Scene;
  hooks: MultiplayerHooks;
}

const BODY_GEO = new THREE.CapsuleGeometry(0.32, 0.8, 4, 10);
const HEAD_GEO = new THREE.SphereGeometry(0.24, 12, 10);
const PLACED_GEO = new THREE.BoxGeometry(1, 1, 1);
const BAG_GEO = new THREE.BoxGeometry(0.5, 0.35, 0.4);
const BAG_MAT = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 });

/** Short "wood ×10, scrap ×2" summary for clan toasts. */
function countsText(value: unknown): string {
  const entries = Object.entries((value ?? {}) as Record<string, number>);
  return entries.length ? entries.map(([id, n]) => `${id} ×${n}`).join(', ') : 'empty';
}

/**
 * Browser-side multiplayer presentation: remote avatars, placed structures
 * and event toasts. Movement authority and prediction live in NetClient;
 * this class only draws what the server sent.
 */
export class Multiplayer {
  readonly net: NetClient;
  readonly group = new THREE.Group();
  private avatars = new Map<number, { group: THREE.Group; label: THREE.Sprite; name: string }>();
  private placed = new Map<number, THREE.Mesh>();
  private bags = new Map<number, THREE.Mesh>();
  // Presentation only. Network hulls never enter Vehicles.list or a local save.
  readonly hulls = new Map<number, Vehicle>();
  private names = new Map<number, string>();
  private hooks: MultiplayerHooks;
  private bodyMats = new Map<number, THREE.MeshStandardMaterial>();
  private placedMats = new Map<string, THREE.MeshStandardMaterial>();

  constructor(private opts: MultiplayerOptions) {
    this.hooks = opts.hooks;
    const slot = `grit-session:${opts.url}:${opts.identity.seed}:${opts.identity.generationVersion}`;
    this.net = new NetClient({
      resume: {
        get() { try { return sessionStorage.getItem(slot) ?? ''; } catch { return ''; } },
        set(key) { try { sessionStorage.setItem(slot, key); } catch { /* private browsing */ } },
      },
      url: opts.url,
      identity: opts.identity,
      name: opts.name,
      world: opts.world,
      onWelcome: (playerId) => {
        this.hooks.toast(`Connected as #${playerId}`);
      },
      onSnapshot: (s) => {
        this.onSnapshot(s);
        this.hooks.onStationSnapshot?.();
      },
      onEvent: (e) => this.onEvent(e),
      onClose: (reason) => {
        for (const hull of this.hulls.values()) this.group.remove(hull.group);
        this.hulls.clear();
        for (const bag of this.bags.values()) this.group.remove(bag);
        this.bags.clear();
        for (const id of this.avatars.keys()) this.removeAvatar(id);
        for (const mesh of this.placed.values()) this.group.remove(mesh);
        this.placed.clear();
        this.names.clear();
        this.hooks.onInventory?.(); // disconnect cleared both authoritative stock and reach
        this.hooks.toast(reason || 'Disconnected from server', { kind: 'damage' });
      },
    });
    opts.scene.add(this.group);
    this.net.connect();
  }

  update(dt: number, sea: SeaFrame): void {
    this.net.update(dt);
    for (const hull of this.hulls.values()) hull.sync(sea);
    for (const [id, a] of this.avatars) {
      if (id === this.net.playerId) continue;
      const pose = this.net.sampleEntity(id);
      if (!pose) continue;
      a.group.position.set(pose.x, pose.y, pose.z);
      a.group.rotation.y = pose.yaw;
    }
  }

  private onSnapshot(snap: Snapshot): void {
    for (const r of snap.rafts) {
      let hull = this.hulls.get(r.id);
      if (!hull) {
        hull = new Vehicle(`net:raft:${r.id}`, r.x, r.z, r.heading, this.opts.assets, this.opts.world);
        this.hulls.set(r.id, hull);
        this.group.add(hull.group);
      }
      Object.assign(hull.state, { x: r.x, y: r.y, z: r.z, heading: r.heading,
        grounded: r.grounded, occupants: r.driver ? [String(r.driver)] : [] });
    }
    for (const [id, hull] of this.hulls) {
      if (!snap.rafts.some((r) => r.id === id)) {
        this.group.remove(hull.group);
        this.hulls.delete(id);
      }
    }
    const seenPlaced = new Set<number>();
    const seenBags = new Set<number>();
    const seenPlayers = new Set<number>();
    for (const e of snap.entities) {
      if (e.kind === ENTITY_KIND.PLAYER) {
        if (e.id === this.net.playerId) continue;
        seenPlayers.add(e.id);
        this.ensureAvatar(e.id);
      } else if (e.kind === ENTITY_KIND.PLACED) {
        seenPlaced.add(e.id);
        this.ensurePlaced(e.id, e.aux, e.x, e.y, e.z, e.hp);
      } else if (e.kind === ENTITY_KIND.RESOURCE) {
        // Loot bag dropped on death (aux 0). Press E next to it to loot.
        seenBags.add(e.id);
        let bag = this.bags.get(e.id);
        if (!bag) {
          bag = new THREE.Mesh(BAG_GEO, BAG_MAT);
          bag.castShadow = true;
          this.group.add(bag);
          this.bags.set(e.id, bag);
        }
        bag.position.set(e.x, e.y + 0.18, e.z);
      }
    }
    for (const id of this.avatars.keys()) if (!seenPlayers.has(id)) this.removeAvatar(id);
    // Interest management: structures outside the radius are hidden until
    // the server sends them again.
    for (const [id, mesh] of this.placed) {
      if (!seenPlaced.has(id)) {
        this.group.remove(mesh);
        this.placed.delete(id);
      }
    }
    for (const [id, mesh] of this.bags) {
      if (!seenBags.has(id)) {
        this.group.remove(mesh);
        this.bags.delete(id);
      }
    }
  }

  private ensureAvatar(id: number): void {
    let a = this.avatars.get(id);
    if (!a) {
      const g = new THREE.Group();
      const mat = this.colorMat(id);
      const body = new THREE.Mesh(BODY_GEO, mat);
      body.position.y = 0.9;
      body.castShadow = true;
      g.add(body);
      const head = new THREE.Mesh(HEAD_GEO, mat);
      head.position.y = 1.62;
      head.castShadow = true;
      g.add(head);
      const label = this.makeLabel(`#${id}`);
      g.add(label);
      this.group.add(g);
      a = { group: g, label, name: `#${id}` };
      this.avatars.set(id, a);
    }
    const name = this.names.get(id);
    if (name && name !== a.name) {
      a.name = name;
      a.group.remove(a.label);
      a.label = this.makeLabel(name);
      a.group.add(a.label);
    }
  }

  private removeAvatar(id: number): void {
    const avatar = this.avatars.get(id);
    if (!avatar) return;
    this.group.remove(avatar.group);
    avatar.label.material.map?.dispose();
    avatar.label.material.dispose();
    this.avatars.delete(id);
  }

  private ensurePlaced(id: number, aux: number, x: number, y: number, z: number, hp: number): void {
    const type = placedTypeAt(aux);
    const h = PLACED_RENDER_HEIGHT[type] ?? 1;
    let mesh = this.placed.get(id);
    if (!mesh) {
      mesh = new THREE.Mesh(PLACED_GEO, this.placedMaterial(type));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.id = id;
      this.group.add(mesh);
      this.placed.set(id, mesh);
    }
    mesh.position.set(x, y + h / 2, z);
    mesh.scale.set(1, h, 1);
    // Damaged structures darken toward red.
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const frac = Math.max(0, Math.min(1, hp / 15));
    mat.color.setRGB(0.55 + (1 - frac) * 0.4, 0.42 * frac + 0.1, 0.28 * frac + 0.1);
  }

  private onEvent(e: EventMsg): void {
    switch (e.type) {
      case 'roster': {
        const list = (e.payload.players as { id: number; name: string }[] | undefined) ?? [];
        for (const p of list) this.names.set(p.id, p.name);
        break;
      }
      case 'join': {
        const id = Number(e.payload.id);
        const name = String(e.payload.name ?? `#${id}`);
        this.names.set(id, name);
        break;
      }
      case 'leave': {
        const id = Number(e.payload.id);
        this.names.delete(id);
        this.removeAvatar(id);
        break;
      }
      case 'hit': {
        if (Number(e.payload.target) === this.net.playerId) {
          const dmg = Number(e.payload.dmg ?? 0);
          this.hooks.onLocalDamage?.(dmg);
          this.hooks.toast(`-${dmg} HP`, { kind: 'damage' });
        }
        break;
      }
      case 'death':
        this.hooks.toast(`${e.payload.name} was killed by ${e.payload.byName}`);
        break;
      case 'looted':
        if (Number(e.payload.by) === this.net.playerId) this.hooks.toast('Looted a bag', { kind: 'good' });
        break;
      case 'chat':
        this.hooks.toast(`${e.payload.name}: ${e.payload.text}`);
        break;
      case 'wipe':
        // A live Game and its meshes belong to one generator and seed.
        // Rediscover both before constructing the replacement world.
        this.net.close();
        location.reload();
        break;
      case 'clan': {
        const clan = e.payload.clan as string | null;
        const members = ((e.payload.members as { name: string }[] | undefined) ?? []).map((m) => m.name).join(', ');
        if (e.payload.op === 'storage') this.hooks.toast(`Clan storage: ${countsText(e.payload.storage)}`, { kind: 'good' });
        else if (clan) this.hooks.toast(`Clan ${clan}${members ? `: ${members}` : ''}`, { kind: 'good' });
        else this.hooks.toast('Left clan');
        break;
      }
      case 'clanInvite':
        this.hooks.toast(`Clan invite from ${e.payload.from}: ${e.payload.clan}`, { kind: 'good' });
        break;
      case 'action':
        if (e.payload.action === 'openContainer') this.hooks.onContainer?.(e.payload);
        else if (e.payload.action === 'clan') this.clanReceipt(e.payload);
        else if (e.payload.action === 'shop') this.shopReceipt(e.payload);
        else if (!e.payload.ok) this.hooks.toast(String(e.payload.reason ?? 'Action failed'), { kind: 'damage' });
        else if (e.payload.action === 'smelt') this.hooks.toast(`${e.payload.recovered ? 'Last smelt' : 'Smelted'}: ${e.payload.produced} × ${e.payload.recipeId}`, { kind: 'good' });
        else if (e.payload.action === 'boardRaft') this.hooks.toast('Boarded raft: W/S paddle, A/D steer, E to exit');
        else if (e.payload.action === 'exitRaft') this.hooks.toast('Left raft');
        break;
      case 'inventory': this.hooks.onInventory?.(); break;
      default:
        break;
    }
  }

  /** Private clan storage receipt: the box and bag are already committed. */
  private clanReceipt(p: Record<string, unknown>): void {
    if (!p.ok) {
      this.hooks.toast(String(p.reason ?? 'Clan action failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last clan action: ${String(p.op)}`, { kind: 'good' });
      return;
    }
    if (p.op === 'deposit' || p.op === 'withdraw') {
      const moved = ((p.moved as [string, number][] | undefined) ?? [])
        .map(([id, n]) => `${id} ×${n}`).join(', ');
      this.hooks.toast(`${p.op === 'deposit' ? 'Stored' : 'Took'} ${moved || 'nothing'} · box ${countsText(p.storage)}`, { kind: 'good' });
      return;
    }
    const members = ((p.members as { name: string }[] | undefined) ?? []).map((m) => m.name).join(', ');
    if (p.clan) this.hooks.toast(`Clan ${String(p.clan)}${members ? `: ${members}` : ''}`, { kind: 'good' });
    else this.hooks.toast('Left clan');
  }

  /** Private trade-post receipt: listings, held scrap and the bag. */
  private shopReceipt(p: Record<string, unknown>): void {
    if (!p.ok) {
      this.hooks.toast(String(p.reason ?? 'Trade failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      this.hooks.toast(`Last trade: ${String(p.op)}`, { kind: 'good' });
      return;
    }
    const op = String(p.op);
    const moved = ((p.moved as [string, number][] | undefined) ?? [])
      .map(([id, n]) => `${id} ×${n}`).join(', ');
    if (op === 'place') this.hooks.toast(`Trade post #${String(p.postId)} raised`, { kind: 'good' });
    else if (op === 'browse') {
      const listings = (p.listings as { item: string; count: number; price: number }[] | undefined) ?? [];
      this.hooks.toast(listings.length
        ? `Trade post: ${listings.map((l) => `${l.count} ${l.item} for ${l.price} scrap`).join('; ')}`
        : 'Trade post: no listings');
    } else if (op === 'collect') this.hooks.toast(`Collected ${moved || 'nothing'}`, { kind: 'good' });
    else this.hooks.toast(`${op === 'list' ? 'Listed' : op === 'cancel' ? 'Returned' : 'Bought'} ${moved || 'nothing'}`
      + (p.price ? ` for ${String(p.price)} scrap` : ''), { kind: 'good' });
  }

  private colorMat(id: number): THREE.MeshStandardMaterial {
    let m = this.bodyMats.get(id);
    if (!m) {
      const hue = ((id * 137.508) % 360) / 360;
      m = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setHSL(hue, 0.6, 0.55),
        roughness: 0.8,
      });
      this.bodyMats.set(id, m);
    }
    return m;
  }

  private placedMaterial(type: string): THREE.MeshStandardMaterial {
    let m = this.placedMats.get(type);
    if (!m) {
      const wood = type === 'foundation' || type === 'wall' || type === 'roof' || type === 'door';
      m = new THREE.MeshStandardMaterial({ color: wood ? 0x8a6a42 : 0x777777, roughness: 0.9 });
      this.placedMats.set(type, m);
    }
    return m;
  }

  private makeLabel(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.roundRect(8, 8, 240, 48, 10);
    ctx.fill();
    ctx.fillStyle = '#e8f0ff';
    ctx.fillText(text.slice(0, 18), 128, 33);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
    sprite.position.y = 2.15;
    sprite.scale.set(2.4, 0.6, 1);
    return sprite;
  }
}
