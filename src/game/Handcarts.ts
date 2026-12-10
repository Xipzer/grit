import * as THREE from 'three';
import type { World } from '../world/World';
import { WATER_LEVEL } from '../world/terrain';
import { WORLD_EXTENT } from '../world/worldgen';
import { radTown, overlapsPanel } from '../world/radTown';
import { ITEMS } from './items';
import type { Inventory } from './Inventory';
import type { Player } from './Player';
import type { Input } from './Input';
import { handcartModel } from './handcartModel';

type Cargo = { id: string; count: number };
export type CartSave = { x: number; z: number; yaw: number; cargo: Cargo | null };
type Cart = { model: THREE.Group; cargo: Cargo | null };
const RADIUS = 1.32; // encloses bed, wheels and handle tips at every yaw

export class Handcarts {
  private list: Cart[] = [];
  pushing: Cart | null = null;
  private prev = new THREE.Vector3();
  constructor(private world: World, private scene: THREE.Scene, private bag: Inventory) {}

  serialize(): CartSave[] {
    return this.list.map(({model,cargo}) => ({x:model.position.x,z:model.position.z,yaw:model.rotation.y,cargo: cargo && {...cargo}}));
  }
  restore(rows?: CartSave[]): void {
    if (!Array.isArray(rows)) return;
    for (const c of rows) {
      if (!c || ![c.x,c.z,c.yaw].every(Number.isFinite) || Math.max(Math.abs(c.x),Math.abs(c.z)) > WORLD_EXTENT) continue;
      const s = c.cargo;
      if (s !== null && !(s && ITEMS[s.id]?.kind === 'resource' && Number.isInteger(s.count) && s.count > 0 && s.count <= ITEMS[s.id].max)) continue;
      this.add(c); // restored carts are parked; cargo never moves to the respawning player
    }
  }
  private add(row: CartSave): void {
    const model = handcartModel();
    model.position.set(row.x,this.world.heightAt(row.x,row.z),row.z);
    model.rotation.y = row.yaw; model.getObjectByName('load')!.visible = !!row.cargo;
    this.scene.add(model); this.list.push({model,cargo:row.cargo});
  }
  private clear(x: number,z: number, except?: Cart): boolean {
    if (Math.max(Math.abs(x),Math.abs(z)) + RADIUS > WORLD_EXTENT) return false;
    const y = this.world.heightAt(x,z);
    const annex = radTown(this.world.seed);
    if (annex && Math.abs(annex.x-x)<35 && Math.abs(annex.z-z)<35 &&
        annex.panels.some(panel=>overlapsPanel(panel,x,y,z,RADIUS,1.1))) return false;
    for (const dx of [-RADIUS,0,RADIUS]) for (const dz of [-RADIUS,0,RADIUS]) {
      const h = this.world.heightAt(x+dx,z+dz);
      if (h < WATER_LEVEL+0.65 || Math.abs(h-y)>0.75) return false;
    }
    for (const p of this.world.placedList()) {
      if (y + 1.1 < p.y || y > p.y + this.world.placedHeight(p.type)+0.05) continue;
      if (Math.abs(x-p.x-0.5)<RADIUS+0.5 && Math.abs(z-p.z-0.5)<RADIUS+0.5) return false;
    }
    for (const o of this.world.objectsNear(x,z,3)) {
      if (o.hp>0 && Math.hypot(x-o.x,z-o.z) < RADIUS+o.radius*o.scale) return false;
    }
    return !this.list.some(c => c!==except && Math.hypot(x-c.model.position.x,z-c.model.position.z)<2*RADIUS);
  }
  blocksBuild(x:number,y:number,z:number,h:number): boolean {
    return this.list.some(({model:{position:p}}) => p.y<=y+h+0.05 && p.y+1.1>=y &&
      Math.abs(p.x-x-0.5)<RADIUS+0.5 && Math.abs(p.z-z-0.5)<RADIUS+0.5);
  }
  deploy(p: Player,yaw: number): boolean {
    if (this.pushing || !p.onGround || p.flying || p.inWater) return false;
    const dx=-Math.sin(yaw), dz=-Math.cos(yaw);
    for (const d of [0.5,1,1.5,2]) if (!this.clear(p.pos.x+d*dx,p.pos.z+d*dz)) return false;
    this.add({x:p.pos.x+2*dx,z:p.pos.z+2*dz,yaw,cargo:null}); return true;
  }
  target(p: Player,yaw: number): Cart | null {
    if (this.pushing) return this.pushing;
    if (p.flying || p.inWater || !p.onGround) return null;
    let best: Cart | null=null, nearest=2.65;
    for (const c of this.list) {
      const pos=c.model.position, dx=pos.x-p.pos.x,dz=pos.z-p.pos.z,d=Math.hypot(dx,dz);
      if (d>nearest || Math.abs(pos.y-p.pos.y)>1 || -Math.sin(yaw)*dx-Math.cos(yaw)*dz < 0.6*d) continue;
      // Do not service or take the handles through a wall (an open door is
      // passable, so it does not count as one).
      if (d && this.world.raycast(p.pos.x,p.pos.y+0.7,p.pos.z,dx/d,0,dz/d,d,{ ignoreOpenDoors: true })?.kind === 'placed') continue;
      best=c; nearest=d;
    }
    return best;
  }
  use(c: Cart, key: 'KeyH'|'KeyG'): string {
    if (key==='KeyH') { this.pushing=this.pushing ? null : c; return this.pushing ? 'Pushing handcart' : 'Handcart parked'; }
    if (this.pushing) return 'Park to transfer cargo';
    if (c.cargo) {
      const {id,count}=c.cargo;
      if (!this.bag.canFit(id,count)) return 'No room for the whole stack';
      this.bag.add(id,count); c.cargo=null;
    } else {
      const id=this.bag.selectedId();
      if (!id || ITEMS[id].kind!=='resource') return 'Select a supply stack to load';
      c.cargo={id,count:this.bag.counts[this.bag.selected]}; this.bag.takeSelectedStack();
    }
    c.model.getObjectByName('load')!.visible=!!c.cargo;
    return c.cargo ? 'Stack loaded' : 'Stack unloaded';
  }
  hint(c: Cart): string {
    const load=c.cargo ? `${c.cargo.count} ${ITEMS[c.cargo.id].name}` : 'Empty';
    return this.pushing ? `${load} · Walk to push · H Park` : `${load} · G ${c.cargo?'Unload':'Load stack'} · H Push`;
  }
  /** Move the walker first. Bound the turn rate and sweep the cart with
   * the walker; a rejected step leaves both on their last clear ground. */
  walk(dt:number,p:Player,input:Input,stamina:number): void {
    const c=this.pushing!; this.prev.copy(p.pos); p.update(dt,input,stamina,true);
    const dx=p.pos.x-this.prev.x,dz=p.pos.z-this.prev.z;
    if (!dx && !dz) return;
    const pos=c.model.position, ox=pos.x-this.prev.x,oz=pos.z-this.prev.z;
    const yaw=Math.atan2(-ox,-oz), diff=input.yaw-yaw;
    const turn=THREE.MathUtils.clamp(Math.atan2(Math.sin(diff),Math.cos(diff)),-2*dt,2*dt);
    const h=yaw+turn, length=Math.max(1.4, Math.hypot(ox,oz));
    const x=p.pos.x-Math.sin(h)*length, z=p.pos.z-Math.cos(h)*length;
    const n=Math.max(1,Math.ceil(Math.hypot(x-pos.x,z-pos.z)/0.2));
    for (let i=1;i<=n;i++) {
      if (p.inWater || !this.clear(pos.x+(x-pos.x)*i/n,pos.z+(z-pos.z)*i/n,c)) {
        p.pos.copy(this.prev); p.vel.set(0,0,0); p.onGround=true; p.inWater=false; return;
      }
    }
    pos.set(x,this.world.heightAt(x,z),z); c.model.rotation.y=h;
  }
}
