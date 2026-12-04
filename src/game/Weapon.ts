import * as THREE from 'three';
import { item, ItemDef, WeaponStats } from './items';

/** One projectile leaving a weapon (a shotgun fires several at once). */
export interface Shot {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  damage: number;
  speed: number;
  range: number;
  /** True for bow arrows: visible mesh + gravity. */
  arrow: boolean;
  /** Weapon id, for SFX ('pistol' | 'rifle' | 'sniper' | 'shotgun' | 'bow'). */
  gun: string;
}

/** Per-frame input state the weapon controller needs. */
export interface WeaponFrame {
  /** LMB held this frame. */
  triggerHeld: boolean;
  /** LMB pressed this frame (edge). */
  triggerEdge: boolean;
  /** RMB held (ADS). */
  aiming: boolean;
  /** Player moving (drives viewmodel sway). */
  moving: boolean;
}

/**
 * Per-player weapon state machine:
 *  - guns:   magazine + semi/auto fire, reload (manual or auto when empty)
 *  - bow:    draw while LMB is held, release on let-go (power scales with draw)
 *  - melee:  timed swing on LMB press
 * plus the viewmodel animation state (recoil kick, ADS blend, sway phase)
 * that Character applies to the weapon rig.
 *
 * Ammo is owned by the inventory; the weapon only borrows it through
 * getAmmo/spendAmmo so multiplayer can swap these for server authority.
 */
export class Weapon {
  /** Currently held weapon item id (or '' for bare hands / tools). */
  id = '';
  /** Gun rounds in the magazine. */
  mag = 0;
  /** 0..1 decaying recoil kick (drives viewmodel + camera). */
  recoil = 0;
  /** 0..1 ADS blend (smoothed). */
  ads = 0;
  /** Reload remaining (s); >0 while reloading. */
  private reloadT = 0;
  /** Fire cooldown remaining (s). */
  private fireT = 0;
  /** Bow draw 0..1 (>0 while drawing). */
  drawT = 0;
  /** Melee swing 0..1 (>0 while swinging). */
  swingT = 0;
  /** Sway phase (advances while moving). */
  private swayT = 0;

  // ---- callbacks wired by Game -------------------------------------------
  onShot: ((shots: Shot[]) => void) | null = null;
  onDryClick: (() => void) | null = null;
  onReloadStart: (() => void) | null = null;
  onReloadEnd: (() => void) | null = null;
  onBowRelease: (() => void) | null = null;
  onBowDrawStart: (() => void) | null = null;
  onSwing: (() => void) | null = null;
  /** Reserve ammo (inventory count of the weapon's ammo item). */
  getAmmo: () => number = () => 0;
  spendAmmo: (n: number) => void = () => {
    // Game wires this to the inventory; a no-op keeps the controller testable.
  };
  /** Muzzle (guns) / nock (bow) world position. */
  muzzleWorld: (out: THREE.Vector3) => boolean = () => false;
  /** Camera forward (unit). */
  viewDir: (out: THREE.Vector3) => THREE.Vector3 = (o) => o.set(0, 0, -1);

  private stats: WeaponStats | null = null;
  private def: ItemDef | null = null;
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();

  get reloading(): boolean {
    return this.reloadT > 0;
  }
  /** 0..1 reload progress (0 when not reloading) — drives the viewmodel dip. */
  get reloadPhase(): number {
    const s = this.stats;
    if (this.reloadT <= 0 || !s || s.kind !== 'gun') return 0;
    return 1 - this.reloadT / (s.reloadTime ?? 1.5);
  }
  get drawing(): boolean {
    return this.drawT > 0;
  }
  get swinging(): boolean {
    return this.swingT > 0;
  }
  /** Weapon kind ('melee' | 'bow' | 'gun') or null for non-weapons. */
  get kind(): 'melee' | 'bow' | 'gun' | null {
    return this.stats?.kind ?? null;
  }
  /** Damage per hit (melee tools/weapons). */
  get damage(): number {
    return this.def?.damage ?? 0;
  }
  /** Melee reach in meters (0 for non-melee). */
  get reach(): number {
    return this.stats?.kind === 'melee' ? (this.stats.reach ?? 2) : 0;
  }
  /** ADS zoom factor (1 for non-guns). */
  get zoom(): number {
    return this.stats?.kind === 'gun' ? (this.stats.zoom ?? 1) : 1;
  }

  /** Magazine capacity (guns only). */
  magSize(): number {
    return this.stats?.kind === 'gun' ? (this.stats.magSize ?? 8) : 0;
  }
  /** Ammo item id (guns: cartridge, bow: arrow). */
  ammoId(): string | null {
    if (!this.stats) return null;
    return this.stats.kind === 'bow' ? (this.stats.bowAmmo ?? 'arrow') : (this.def?.ammo ?? null);
  }
  /** Reserve ammo count. */
  reserve(): number {
    const id = this.ammoId();
    return id ? this.getAmmo() : 0;
  }

  /** Swap the held weapon. Guns take a full magazine if reserve allows. */
  set(id: string | null): void {
    const nid = id ?? '';
    if (nid === this.id) return; // same weapon: keep mag + viewmodel state
    this.id = nid;
    this.def = this.id ? item(this.id) : null;
    this.stats = this.def?.weapon ?? null;
    this.fireT = 0;
    this.reloadT = 0;
    this.drawT = 0;
    this.swingT = 0;
    this.recoil = 0;
    this.ads = 0;
    this.mag = 0;
    if (this.stats?.kind === 'gun') {
      this.mag = Math.min(this.stats.magSize ?? 8, this.getAmmo());
    }
  }

  update(dt: number, f: WeaponFrame): void {
    const s = this.stats;
    // Viewmodel state decays regardless of weapon kind.
    this.recoil *= Math.exp(-6.5 * dt);
    if (this.recoil < 0.001) this.recoil = 0;
    const adsTarget = f.aiming && s?.kind === 'gun' ? 1 : 0;
    this.ads += (adsTarget - this.ads) * Math.min(1, dt * 14);
    if (adsTarget === 0 && this.ads < 0.001) this.ads = 0;
    if (f.moving) this.swayT += dt * 1.7;

    if (!s) return;
    if (s.kind === 'gun') this.updateGun(dt, f);
    else if (s.kind === 'bow') this.updateBow(dt, f);
    else this.updateMelee(dt, f);
  }

  /** Sway offset for the viewmodel rig (camera space). */
  sway(out: THREE.Vector3): void {
    out.set(
      Math.sin(this.swayT) * 0.004,
      Math.sin(this.swayT * 0.9 + 1.3) * 0.003,
      0,
    );
  }

  // ------------------------------------------------------------------ guns

  private updateGun(dt: number, f: WeaponFrame): void {
    const s = this.stats!;
    this.fireT -= dt;
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        this.reloadT = 0;
        const cap = s.magSize ?? 8;
        const take = Math.min(cap - this.mag, this.getAmmo());
        if (take > 0) {
          this.mag += take;
          this.spendAmmo(take);
        }
        this.onReloadEnd?.();
      }
      return; // no firing mid-reload
    }
    const want = s.auto ? f.triggerHeld : f.triggerEdge;
    if (!want || this.fireT > 0) return;
    if (this.mag > 0) {
      this.fire(s);
    } else if (this.getAmmo() > 0) {
      this.startReload(); // empty mag + reserve: auto reload
    } else {
      this.onDryClick?.();
    }
  }

  /** Begin a reload if the mag is not full and reserve ammo exists. */
  startReload(): void {
    const s = this.stats;
    if (!s || s.kind !== 'gun' || this.reloadT > 0) return;
    const cap = s.magSize ?? 8;
    if (this.mag >= cap || this.getAmmo() <= 0) return;
    this.reloadT = s.reloadTime ?? 1.5;
    this.onReloadStart?.();
  }

  private fire(s: WeaponStats): void {
    this.mag -= 1;
    this.fireT = s.fireInterval ?? 0.18;
    this.recoil = Math.min(1, this.recoil + (s.recoil ?? 0.5));
    const pellets = s.pellets ?? 1;
    const dmg = (this.def?.damage ?? 10) / pellets;
    this.muzzleWorld(this.v1);
    const o = this.v1;
    const d = this.viewDir(this.v2);
    const shots: Shot[] = [];
    for (let i = 0; i < pellets; i++) {
      const dir = new THREE.Vector3().copy(d);
      const sp = s.spread ?? 0;
      if (sp > 0) {
        // Random cone around the crosshair; ADS tightens it.
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * sp * (1 - this.ads * 0.6);
        dir.x += Math.cos(a) * r;
        dir.y += Math.sin(a) * r;
        dir.normalize();
      }
      shots.push({
        origin: o.clone(),
        dir,
        damage: dmg,
        speed: s.speed ?? 300,
        range: s.range ?? 100,
        arrow: false,
        gun: this.id,
      });
    }
    this.onShot?.(shots);
  }

  // ------------------------------------------------------------------ bow

  private updateBow(dt: number, f: WeaponFrame): void {
    const s = this.stats!;
    if (this.drawT > 0) {
      this.drawT = Math.min(1, this.drawT + dt / (s.drawTime ?? 0.7));
      if (!f.triggerHeld) this.releaseBow();
      return;
    }
    if (f.triggerEdge && this.getAmmo() > 0) {
      this.drawT = 0.0001;
      this.onBowDrawStart?.();
    }
  }

  private releaseBow(): void {
    const s = this.stats!;
    const power = 0.45 + 0.55 * this.drawT; // 45-100% damage by draw
    this.drawT = 0;
    if (this.getAmmo() <= 0) return;
    this.spendAmmo(1);
    this.recoil = Math.min(1, this.recoil + (s.recoil ?? 0.3) * 0.6);
    this.muzzleWorld(this.v1);
    const o = this.v1;
    const d = this.viewDir(this.v2);
    const dir = new THREE.Vector3().copy(d);
    const sp = s.spread ?? 0;
    if (sp > 0) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * sp;
      dir.x += Math.cos(a) * r;
      dir.y += Math.sin(a) * r;
      dir.normalize();
    }
    this.onShot?.([
      {
        origin: o.clone(),
        dir,
        damage: (this.def?.damage ?? 15) * power,
        speed: (s.speed ?? 38) * (0.75 + 0.25 * power),
        range: s.range ?? 80,
        arrow: true,
        gun: 'bow',
      },
    ]);
    this.onBowRelease?.();
  }

  // ---------------------------------------------------------------- melee

  private updateMelee(dt: number, f: WeaponFrame): void {
    const s = this.stats!;
    if (this.swingT > 0) {
      this.swingT += dt / (s.swingTime ?? 0.55);
      if (this.swingT >= 1) this.swingT = 0;
      return;
    }
    if (f.triggerEdge) {
      this.swingT = 0.0001;
      this.recoil = Math.min(1, this.recoil + 0.3);
      this.onSwing?.();
    }
  }
}
