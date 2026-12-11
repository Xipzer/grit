import * as THREE from 'three';
import { item, ItemDef, WeaponStats } from './items';
import { GUN_DEFS } from './fp/defs';

/** One projectile leaving a weapon (a shotgun fires several at once). */
export interface Shot {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  damage: number;
  speed: number;
  range: number;
  /** Full-damage distance (m); linear falloff from here to `range` (review high 7). */
  fullRange: number;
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
  /** Player sprinting (drives the sprint-to-fire penalty). */
  sprinting?: boolean;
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
const UP = new THREE.Vector3(0, 1, 0);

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
  /** Chained melee swing index (0..2), reset when the chain ends. */
  combo = 0;
  private comboQueued = false;
  /** Sway phase (advances while moving). */
  private swayT = 0;
  /** Shot pattern index (resets after a pause) + time since last shot. */
  private shotIndex = 0;
  private sinceShot = 10;
  /** Spread bloom multiplier (0 = first shot accurate). */
  private bloom = 0;
  /** Gameplay reload duration for the current reload (s). */
  private reloadDur = 0;
  /** True once the current reload has transferred ammo. */
  private reloadDone = false;
  /** Sprint-to-fire stagger remaining (s); blocks the next shot. */
  private staggerT = 0;
  /** Semi-auto trigger edge held back by the sprint stagger (fires when it ends). */
  private pendingEdge = false;

  // ---- callbacks wired by Game -------------------------------------------
  onShot: ((shots: Shot[]) => void) | null = null;
  /** Aim punch: the shot pattern's camera kick (radians, pitch up + yaw). */
  onKick: ((pitch: number, yaw: number) => void) | null = null;
  onDryClick: (() => void) | null = null;
  onReloadStart: ((duration: number) => void) | null = null;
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

  /** Current pitch of the aim (Game wires input.pitch): recoil recovery stops at the spray's start. */
  aimPitch: () => number = () => 0;
  /** Aim climb accumulated by the current spray, partly recovered on release. */
  private kickDebt = 0;
  private sprayPitch0 = 0;
  private moving = false;
  private tmpR = new THREE.Vector3();
  private tmpU = new THREE.Vector3();

  private stats: WeaponStats | null = null;
  private def: ItemDef | null = null;
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  /** Reused Shot records and the list handed to onShot. The consumer fires
   *  them into the projectile pool (which copies every field) before the
   *  next shot, so a spray allocates nothing per trigger pull. */
  private shotPool: Shot[] = [];
  private shotList: Shot[] = [];
  /** Golden-angle step: pellets land in distinct slots around the cone. */
  private static readonly GOLDEN = 2.399963;

  get reloading(): boolean {
    return this.reloadT > 0;
  }
  /** 0..1 reload progress (0 when not reloading) — drives the viewmodel dip. */
  get reloadPhase(): number {
    const s = this.stats;
    if (this.reloadT <= 0 || !s || s.kind !== 'gun') return 0;
    return 1 - this.reloadT / (this.reloadDur || 1);
  }
  /** True while the current reload is the empty-mag (longer) variant. */
  get reloadEmpty(): boolean {
    return this.reloadT > 0 && this.mag === 0;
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
  /** Melee: fraction of the swing (0..1) at which the tool makes contact. The
   *  creature hit registers on this beat and the viewmodel arc strikes on the
   *  same one, so the blow lands exactly as the tool reaches the crosshair.
   *  0.5 (mid-swing) when unset. */
  get contactTime(): number {
    if (this.stats?.kind !== 'melee') return 0.5;
    const c = this.stats.contactTime;
    return c != null ? Math.max(0.05, Math.min(0.95, c)) : 0.5;
  }
  /** ADS zoom factor (1 for non-guns). */
  get zoom(): number {
    return this.stats?.kind === 'gun' ? (this.stats.zoom ?? 1) : 1;
  }
  /** True for optic weapons (zoom >= 2): the viewmodel hides at full ADS and
   *  a picture-in-picture scope overlay takes over (sniper only today). */
  get scoped(): boolean {
    return this.stats?.kind === 'gun' && (this.stats.zoom ?? 1) >= 2;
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
    this.combo = 0;
    this.comboQueued = false;
    this.recoil = 0;
    this.ads = 0;
    // A swap cancels any in-flight sprint stagger and buffered semi-auto shot,
    // so the new weapon fires cleanly instead of inheriting the old one's
    // pending state (review follow-up).
    this.staggerT = 0;
    this.pendingEdge = false;
    this.kickDebt = 0;
    this.mag = 0;
    if (this.stats?.kind === 'gun') {
      this.mag = Math.min(this.stats.magSize ?? 8, this.getAmmo());
    }
  }

  /** Taking the cart handles interrupts the held action without reloading
   * the magazine or releasing a drawn arrow. */
  cancelHandAction(): void {
    this.drawT = this.swingT = this.reloadT = this.ads = 0;
    this.combo = 0;
    this.comboQueued = false;
    this.pendingEdge = false;
  }

  update(dt: number, f: WeaponFrame): void {
    const s = this.stats;
    // Viewmodel state decays regardless of weapon kind.
    this.recoil *= Math.exp(-6.5 * dt);
    if (this.recoil < 0.001) this.recoil = 0;
    this.sinceShot += dt;
    this.bloom = Math.max(0, this.bloom - dt * 2.2);
    // Sprint-to-fire: while sprinting the gun is down (sprint pose); when the
    // sprint ends (the trigger / ADS cancels it, see Game) the weapon needs
    // its class sprint-out time before the first shot. A trigger pull in that
    // window is buffered, not lost.
    const sprinting = !!(f.sprinting && f.moving);
    const out = GUN_DEFS[this.id]?.sprintOut ?? 0.15;
    if (sprinting) this.staggerT = out;
    else this.staggerT = Math.max(0, this.staggerT - dt);
    // Reload cancels ADS (viewmodel-research S9): the scope overlay and the
    // FOV zoom both key off `ads`, so dropping it here fades the lens out and
    // un-zooms the camera while RELOAD_ARC swings the root. If the player is
    // still aiming, ads re-engages smoothly once the reload finishes.
    const adsTarget = f.aiming && !this.reloading && s?.kind === 'gun' ? 1 : 0;
    this.ads += (adsTarget - this.ads) * Math.min(1, dt * 14);
    if (adsTarget === 0 && this.ads < 0.001) this.ads = 0;
    if (f.moving) this.swayT += dt * 1.7;
    this.moving = f.moving;
    // Recoil recovery: once the trigger has been off for a beat, the aim
    // settles back by the weapon's recover fraction of the spray's climb,
    // never below the pitch the spray started from (a player who already
    // pulled down keeps their aim).
    if (this.kickDebt > 0 && s?.kind === 'gun' && this.sinceShot > (s.fireInterval ?? 0.18) + 0.06) {
      const frac = GUN_DEFS[this.id]?.pattern.recover ?? 0.5;
      const want = Math.min(this.kickDebt, this.kickDebt * Math.min(1, dt * 9));
      const room = Math.max(0, this.aimPitch() - this.sprayPitch0);
      const back = Math.min(want * frac, room);
      if (back > 1e-5) this.onKick?.(-back, 0);
      this.kickDebt = Math.max(0, this.kickDebt - want);
      if (this.kickDebt < 1e-4) this.kickDebt = 0;
    }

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
      // Ammo transfers at ~72% (mag seated), not at the start or end.
      if (!this.reloadDone && 1 - this.reloadT / this.reloadDur >= 0.72) {
        this.reloadDone = true;
        const cap = s.magSize ?? 8;
        const take = Math.min(cap - this.mag, this.getAmmo());
        if (take > 0) {
          this.mag += take;
          this.spendAmmo(take);
        }
      }
      if (this.reloadT <= 0) {
        this.reloadT = 0;
        this.onReloadEnd?.();
      }
      return; // no firing mid-reload
    }
    // Sprint stagger: the first shot after starting a sprint is delayed.
    // A semi-auto pull during the stagger is held back, not lost.
    // Buffer a semi-auto pull that lands during the sprint stagger: it fires
    // as soon as the stagger clears, even if the trigger was released in
    // between. Decision: keep it — a tap is a deliberate shot, so honouring it
    // (rather than dropping it on release) matches player intent. The buffer
    // is cleared on fire and on weapon swap (set()).
    if (!s.auto && f.triggerEdge && this.staggerT > 0) this.pendingEdge = true;
    const want = s.auto ? f.triggerHeld : (f.triggerEdge || this.pendingEdge);
    if (!want || this.fireT > 0 || this.staggerT > 0) return;
    if (this.mag > 0) {
      this.pendingEdge = false;
      this.fire(s, !!(f.sprinting && f.moving));
    } else if (this.getAmmo() > 0) {
      this.startReload(); // empty mag + reserve: auto reload
    } else {
      this.pendingEdge = false;
      this.onDryClick?.();
    }
  }

  /** Begin a reload if the mag is not full and reserve ammo exists. */
  startReload(): void {
    const s = this.stats;
    if (!s || s.kind !== 'gun' || this.reloadT > 0) return;
    const cap = s.magSize ?? 8;
    if (this.mag >= cap || this.getAmmo() <= 0) return;
    // Empty-mag reloads are longer (bolt/charging handle stage).
    this.reloadDur = (s.reloadTime ?? 1.5) * (this.mag === 0 ? 1.25 : 1);
    this.reloadT = this.reloadDur;
    this.reloadDone = false;
    this.onReloadStart?.(this.reloadDur);
  }

  private fire(s: WeaponStats, sprinting: boolean): void {
    this.mag -= 1;
    this.fireT = s.fireInterval ?? 0.18;
    this.recoil = Math.min(1, this.recoil + (s.recoil ?? 0.5));
    // Aim recoil (moves the real aim, the player pulls it back): a per-weapon
    // pattern, BF6/Warzone style: a steady vertical climb that ramps in over
    // the first shots, plus a deterministic horizontal wander with a little
    // noise, so a spray is learnable. ADS steadies it slightly. The climb is
    // logged so part of it recovers once the trigger is released.
    if (this.sinceShot > Math.max(0.25, (s.fireInterval ?? 0.18) * 1.6)) {
      this.shotIndex = 1;
      this.sprayPitch0 = this.aimPitch();
      this.kickDebt = 0;
    } else {
      this.shotIndex += 1;
    }
    this.sinceShot = 0;
    const i = this.shotIndex;
    const pat = GUN_DEFS[this.id]?.pattern ?? { v: (s.recoil ?? 0.5) * 0.012, h: (s.recoil ?? 0.5) * 0.005, seed: 0, recover: 0.5 };
    const ramp = 0.7 + 0.3 * Math.min(1, (i - 1) / 4);
    const steady = 1 - 0.2 * this.ads;
    const kv = pat.v * ramp * steady;
    const wander = Math.sin(i * 0.85 + pat.seed) * 0.7 + Math.sin(i * 0.31 + pat.seed * 2.1) * 0.5;
    const kh = pat.h * (wander + (Math.random() - 0.5) * 0.7) * steady;
    this.kickDebt += kv;
    this.onKick?.(kv, kh);
    const pellets = s.pellets ?? 1;
    const dmg = (this.def?.damage ?? 10) / pellets;
    this.muzzleWorld(this.v1);
    const o = this.v1;
    const d = this.viewDir(this.v2);
    // Bloom widens the cone per shot; ADS tightens it; moving and
    // sprinting widen it; the first shot is base. The offset is applied in
    // the view's own right/up basis so the cone is round at any pitch.
    const sp = s.spread ?? 0;
    const move = this.moving ? 1.35 - 0.25 * this.ads : 1;
    const cone = sp * (1 + this.bloom) * (1 - this.ads * 0.6) * (sprinting ? 1.5 : 1) * move;
    if (cone > 0) {
      const right = this.tmpR.crossVectors(d, UP);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      this.tmpU.crossVectors(right, d).normalize();
    }
    for (let i = 0; i < pellets; i++) {
      let shot = this.shotPool[i];
      if (!shot) {
        shot = {
          origin: new THREE.Vector3(), dir: new THREE.Vector3(), damage: 0, speed: 0,
          range: 0, fullRange: 0, arrow: false, gun: '',
        };
        this.shotPool[i] = shot;
      }
      const dir = shot.dir.copy(d);
      if (cone > 0) {
        // Stratified pellet pattern: each pellet takes its own golden-angle
        // slot and radial band, jittered, so a shotgun shell covers the cone
        // instead of sometimes clustering into one blob. Single bullets use
        // the plain uniform disc.
        const a = pellets > 1 ? i * Weapon.GOLDEN + Math.random() * 0.6 : Math.random() * Math.PI * 2;
        const band = pellets > 1
          ? Math.sqrt(Math.max(0, (i + 0.5 + (Math.random() - 0.5) * 0.7) / pellets))
          : Math.sqrt(Math.random());
        const rr = band * cone;
        dir.addScaledVector(this.tmpR, Math.cos(a) * rr).addScaledVector(this.tmpU, Math.sin(a) * rr).normalize();
      }
      shot.origin.copy(o);
      shot.damage = dmg;
      shot.speed = s.speed ?? 300;
      shot.range = s.range ?? 100;
      shot.fullRange = s.fullRange ?? (s.range ?? 100) * 0.4;
      shot.gun = this.id;
      this.shotList[i] = shot;
    }
    this.shotList.length = pellets;
    this.bloom = Math.min(2.2, this.bloom + 0.55);
    this.onShot?.(this.shotList);
  }

  // ------------------------------------------------------------------ bow

  private updateBow(dt: number, f: WeaponFrame): void {
    const s = this.stats!;
    if (this.drawT > 0) {
      this.drawT = Math.min(1, this.drawT + dt / (s.drawTime ?? 0.7));
      if (!f.triggerHeld) this.releaseBow(!!(f.sprinting && f.moving));
      return;
    }
    if (f.triggerEdge && this.getAmmo() > 0) {
      this.drawT = 0.0001;
      this.onBowDrawStart?.();
    }
  }

  private releaseBow(sprinting: boolean): void {
    const s = this.stats!;
    const power = 0.45 + 0.55 * this.drawT; // 45-100% damage by draw
    this.drawT = 0;
    if (this.getAmmo() <= 0) return;
    this.spendAmmo(1);
    this.recoil = Math.min(1, this.recoil + (s.recoil ?? 0.3) * 0.6);
    this.onKick?.(0.0045, (Math.random() - 0.5) * 0.003);
    this.muzzleWorld(this.v1);
    const o = this.v1;
    const d = this.viewDir(this.v2);
    let shot = this.shotPool[0];
    if (!shot) {
      shot = {
        origin: new THREE.Vector3(), dir: new THREE.Vector3(), damage: 0, speed: 0,
        range: 0, fullRange: 0, arrow: false, gun: '',
      };
      this.shotPool[0] = shot;
    }
    const dir = shot.dir.copy(d);
    const sp = s.spread ?? 0;
    if (sp > 0) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * sp * (sprinting ? 1.5 : 1);
      dir.x += Math.cos(a) * r;
      dir.y += Math.sin(a) * r;
      dir.normalize();
    }
    shot.origin.copy(o);
    shot.damage = (this.def?.damage ?? 15) * power;
    shot.speed = (s.speed ?? 38) * (0.75 + 0.25 * power);
    shot.range = s.range ?? 80;
    shot.fullRange = s.fullRange ?? (s.range ?? 80) * 0.4;
    shot.arrow = true;
    shot.gun = 'bow';
    this.shotList[0] = shot;
    this.shotList.length = 1;
    this.onShot?.(this.shotList);
    this.onBowRelease?.();
  }

  // ---------------------------------------------------------------- melee

  private updateMelee(dt: number, f: WeaponFrame): void {
    const s = this.stats!;
    if (this.swingT > 0) {
      // Queue a follow-up after the windup. The next swing keeps the same
      // track and contact beat, only the presentation reads the combo index.
      if (f.triggerEdge && this.swingT > 0.45) this.comboQueued = true;
      this.swingT += dt / (s.swingTime ?? 0.55);
      if (this.swingT >= 1) {
        if (this.comboQueued) {
          this.combo = (this.combo + 1) % 3;
          this.comboQueued = false;
          this.swingT = 0.0001;
          this.recoil = Math.min(1, this.recoil + 0.3);
          this.onSwing?.();
        } else {
          this.swingT = 0;
          this.combo = 0;
        }
      }
      return;
    }
    if (f.triggerEdge) {
      this.combo = 0;
      this.swingT = 0.0001;
      this.recoil = Math.min(1, this.recoil + 0.3);
      this.onSwing?.();
    }
  }
}
