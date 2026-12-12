import * as THREE from 'three';
import { buildItemMesh } from './Tools';
import { item } from './items';
import type { Weapon } from './Weapon';
import { FPBody, type Side } from './fp/FPBody';
import { Paddle } from './fp/Paddle';
import { heldSeed, upgradeHeldMaterial } from './fp/materials';
import { BOW, DEFAULT_SWING, GUN_DEFS, TOOL_DEFS, type GunDef, type ToolDef, type ToolKey, type V3 } from './fp/defs';
import {
  CYCLES, TIMELINES, sampleChannel, sampleFingers, sampleHand,
  type HandTarget, type ReloadEvent, type TLKey,
} from './fp/reload';

/**
 * First-person character: a rigged body (arms + hands + upper torso) whose
 * hands are IK-solved onto the held item every frame, and a procedural
 * viewmodel controller that moves the item the way modern shooters do:
 *
 *  - guns: authored hip pose per weapon, ADS that puts the rear sight on the
 *    camera axis at a per-weapon eye relief (exact by construction), spring
 *    recoil (back + muzzle flip + roll, pivoting about the sight in ADS),
 *    camera punch, look-lag sway, stride-locked bob, sprint pose and
 *    sprint-out, raise on equip, tactical vs empty reload choreography with
 *    real magazine beats (strip, stow, fetch, seat, charge), per-shot
 *    mechanical cycles (slide, pump, bolt) and ejected casings;
 *  - melee + tools: per-family swing tracks (chop, pick, smash, slash, stab,
 *    thrust) of the tool's full pose with the contact key pinned to the
 *    weapon's contactTime; two-handed tools put the support hand on the haft;
 *  - bow: bow in the left hand, the right hand hooks the string and draws it
 *    to the anchor; the string and nocked arrow follow the hand.
 *
 * Everything renders on layer 1 (Game's viewmodel pass, 54 deg camera).
 */

/** Named moving parts in the fp GLBs (everything else under the root is a socket). */
const PART_NAMES = new Set(['mag', 'slide', 'pump', 'bolt', 'head', 'string']);

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Radial muzzle-flash sprite: hot white core, orange petals, transparent edge. */
function flashTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,235,1)');
  g.addColorStop(0.18, 'rgba(255,230,150,0.95)');
  g.addColorStop(0.45, 'rgba(255,150,50,0.5)');
  g.addColorStop(1, 'rgba(255,90,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    ctx.save();
    ctx.translate(64, 64);
    ctx.rotate(a);
    const pg = ctx.createLinearGradient(0, 0, 62, 0);
    pg.addColorStop(0, 'rgba(255,240,200,0.9)');
    pg.addColorStop(1, 'rgba(255,120,20,0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(62, 0);
    ctx.lineTo(0, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const FLASH_DUR = 0.05;
/** Kick spring -> viewmodel pose gains (rad per unit, m per unit). */
const KICK_ROT = 0.5;
const KICK_POS = 0.7;
const EQUIP_DUR = 0.32;
const HOLSTER_DUR = 0.16;
const HURT_DUR = 0.3;
const VAULT_DUR = 0.42;
const LAND_DUR = 0.55;

/** Held-carry family for idle/walk/run feel (presentation only). */
type LocoFamily = 'pistol' | 'smg' | 'rifle' | 'long' | 'bow' | 'slash' | 'stab' | 'smash' | 'chop' | 'item';
/** bob scales x/y/z/roll, stride lag (rad), idle breathe and fidget, and a
 *  sprint carry accent (pos xyz, rot xyz) laid over the shared sprint pose. */
interface LocoProfile { bx: number; by: number; bz: number; br: number; lag: number; idle: number; fidget: number; run: [number, number, number, number, number, number] }
const LOCO: Record<LocoFamily, LocoProfile> = {
  // Compact one-hander: small, quick bob; tucked to the chest at a run.
  pistol: { bx: 0.75, by: 0.7, bz: 0, br: 0.7, lag: 0, idle: 0.8, fidget: 0.4, run: [-0.02, 0.025, 0.03, 0.1, 0, 0] },
  smg: { bx: 0.9, by: 0.85, bz: 0, br: 0.85, lag: 0.1, idle: 0.9, fidget: 0.3, run: [-0.01, 0.01, 0.02, 0.05, 0, 0] },
  rifle: { bx: 1, by: 1, bz: 0, br: 1, lag: 0.2, idle: 1, fidget: 0.2, run: [0, 0, 0, 0, 0, 0] },
  // Shotgun / sniper: heavier, lagging, muzzle hangs lower at a run.
  long: { bx: 1.1, by: 1.25, bz: 0.3, br: 1.15, lag: 0.4, idle: 1.25, fidget: 0.2, run: [0, -0.015, 0, -0.12, 0, 0] },
  bow: { bx: 1.2, by: 0.8, bz: 0, br: 1.45, lag: 0.25, idle: 1.1, fidget: 0.5, run: [0, -0.03, 0, 0, 0, 0.2] },
  // Blades trail back along the forearm; thrusts point down and pump.
  slash: { bx: 1.3, by: 0.9, bz: 0.2, br: 1.25, lag: 0.15, idle: 0.9, fidget: 0.8, run: [0, -0.02, 0, 0.25, 0, 0] },
  stab: { bx: 0.9, by: 1.05, bz: 1, br: 0.8, lag: 0.05, idle: 0.85, fidget: 1, run: [0, 0, 0.01, -0.25, 0, 0] },
  // Heavy heads ride the shoulder at a run and sag at rest.
  smash: { bx: 0.85, by: 1.6, bz: 0.4, br: 0.9, lag: 0.55, idle: 1.5, fidget: 0.15, run: [0.02, 0.06, 0.06, 0.5, 0, 0] },
  chop: { bx: 1, by: 1, bz: 0, br: 1, lag: 0.2, idle: 1, fidget: 0.3, run: [0, 0, 0, 0, 0, 0] },
  item: { bx: 0.8, by: 0.8, bz: 0, br: 0.8, lag: 0, idle: 0.9, fidget: 0.6, run: [0, 0, 0, 0, 0, 0] },
};
const DOOR_DUR = 0.5;

/** Damped spring, 3 channels. */
class Spring3 {
  readonly x = new THREE.Vector3();
  readonly v = new THREE.Vector3();
  constructor(public k: number, public c: number) {}
  step(dt: number): void {
    const n = Math.min(8, Math.max(1, Math.ceil(dt / (1 / 240))));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v.x += (-this.k * this.x.x - this.c * this.v.x) * h;
      this.v.y += (-this.k * this.x.y - this.c * this.v.y) * h;
      this.v.z += (-this.k * this.x.z - this.c * this.v.z) * h;
      this.x.addScaledVector(this.v, h);
    }
  }
  reset(): void {
    this.x.set(0, 0, 0);
    this.v.set(0, 0, 0);
  }
}

/** Quaternion from a tool key: local -Z -> handle dir, +Y -> edge. */
function toolQuat(d: THREE.Vector3, e: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  const z = d.clone().normalize().negate();
  const y = e.clone().addScaledVector(z, -e.dot(z)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Pin the contact key of a swing to contactTime (clamped between neighbours). */
function swingAtContact(s: ToolDef['swing'], contactTime: number): ToolDef['swing'] {
  const k = s.keys;
  const ci = s.contact;
  const lo = ci > 0 ? k[ci - 1][0] + 0.02 : 0;
  const hi = ci < k.length - 1 ? k[ci + 1][0] - 0.02 : 1;
  const t = Math.max(lo, Math.min(hi, contactTime));
  if (Math.abs(t - k[ci][0]) < 1e-6) return s;
  const keys = k.slice();
  keys[ci] = [t, ...k[ci].slice(1)] as ToolKey;
  return { keys, contact: ci };
}

/**
 * Audit every melee tool's contact beat (asserted by verify-weapons): the
 * weapon's contactTime must fall strictly inside its swing's neighbouring
 * keys (0.02 margin), or swingAtContact would clamp it and the on-screen
 * strike would land on a different beat than the damage.
 */
export function auditContactBeats(): { id: string; contactTime: number; lo: number; hi: number; clamped: boolean }[] {
  const out = [];
  for (const [id, def] of Object.entries(TOOL_DEFS)) {
    const w = item(id)?.weapon;
    if (!w || w.kind !== 'melee') continue;
    const ct = Math.max(0.05, Math.min(0.95, w.contactTime ?? 0.5));
    const k = def.swing.keys, ci = def.swing.contact;
    const lo = ci > 0 ? k[ci - 1][0] + 0.02 : 0;
    const hi = ci < k.length - 1 ? k[ci + 1][0] - 0.02 : 1;
    out.push({ id, contactTime: ct, lo, hi, clamped: ct < lo || ct > hi });
  }
  return out;
}

/** Sample a swing: position + rotation of the tool grip in camera space. */
function sampleSwing(s: ToolDef['swing'], t: number, pos: THREE.Vector3, quat: THREE.Quaternion): void {
  const k = s.keys;
  let i = 0;
  while (i < k.length - 2 && t > k[i + 1][0]) i++;
  const a = k[i], b = k[i + 1];
  const span = b[0] - a[0];
  const u0 = span > 0 ? Math.max(0, Math.min(1, (t - a[0]) / span)) : 1;
  // Accelerate into the contact; ease everywhere else.
  const u = i + 1 === s.contact ? u0 * u0 : u0 * u0 * (3 - 2 * u0);
  pos.set(a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u);
  const qa = toolQuat(new THREE.Vector3(a[4], a[5], a[6]), new THREE.Vector3(a[7], a[8], a[9]), new THREE.Quaternion());
  const qb = toolQuat(new THREE.Vector3(b[4], b[5], b[6]), new THREE.Vector3(b[7], b[8], b[9]), new THREE.Quaternion());
  quat.slerpQuaternions(qa, qb, u);
}

interface Casing {
  mesh: THREE.Mesh;
  v: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
}

const BRASS = new THREE.MeshStandardMaterial({ color: 0xc9a043, roughness: 0.35, metalness: 0.8 });
const SHELL_RED = new THREE.MeshStandardMaterial({ color: 0xa82a20, roughness: 0.6 });
const MAG_MAT = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.6, metalness: 0.3 });

export class Character {
  readonly group = new THREE.Group();
  /** Visual arms/item frame. Shifted inward on narrow screens; gameplay's
   *  muzzle frame stays on `group`. */
  readonly presentation = new THREE.Group();
  readonly paddle = new Paddle();
  private lastThrottle: number | undefined;
  private yieldedPaddle = false;
  /** Rigged first-person body (null only if the asset failed to load). */
  readonly body: FPBody | null;
  /** Held viewmodel item root (child of `group`, camera space). */
  held: THREE.Object3D | null = null;
  heldId: string | null = null;
  private kind: 'gun' | 'tool' | 'bow' | 'item' | null = null;
  private gun: GunDef | null = null;
  private tool: ToolDef | null = null;
  private parts: Record<string, THREE.Object3D> = {};
  private partRest: Record<string, { p: THREE.Vector3; q: THREE.Quaternion }> = {};
  private sockets: Record<string, THREE.Object3D> = {};
  private models: Record<string, THREE.Object3D>;

  // ---- motion state ------------------------------------------------------
  swayX = 0;
  swayY = 0;
  swayVX = 0;
  swayVY = 0;
  private bobPhase = 0;
  private swimCarry = 0;
  private swimDrive = 0;
  /** Damage flinch (viewmodel only; it never moves the aim). */
  private hurtT = 0;
  private hurtSide = 1;
  /** Airborne ledge reach, eased in/out. */
  private climbK = 0;
  /** Two-handed vault push when the body rises over a step. */
  private vaultT = 1;
  /** Creature windup brace (0..1) and its side. */
  private braceK = 0;
  private braceSide = 1;
  /** Telegraph shape: lateral bearing (-1..1), frontness (-1..1), weight (0..1). */
  private braceBearing = 0;
  private braceAhead = 0;
  private braceHeavy = 0;
  /** Hard landing tuck-and-roll (0 -> 1) and its strength. */
  private landT = 1;
  private landK = 0;
  /** Free-hand swim stroke weight (0..1). */
  private strokeK = 0;
  /** Free-hand treading scull weight (0..1) when swimming in place. */
  private treadK = 0;
  /** Water carry for guns and bows (held clear of the water). */
  private wetCarry = 0;
  /** Vault height class: 0 low hand plant, 1 high ledge pull-up. */
  private vaultHigh = 0;
  /** Bow string snap after a release (1 -> 0). */
  private bowSnapT = 0;
  /** Reach-and-push door action (0..1 progress, 1 = finished). */
  private doorT = 1;
  private time = 0;
  private equipT = 1;
  /** Old viewmodel item while it holsters; purely visual. */
  private outgoing: THREE.Object3D | null = null;
  private holsterT = 1;
  private holsterPos = new THREE.Vector3();
  private holsterQuat = new THREE.Quaternion();
  private sprintT = 0;
  private harvestT = 0;
  private harvestReturn = 0;
  private kickPos = new Spring3(200, 19);
  private kickRot = new Spring3(200, 19);
  /** Recoil punch spring (pitch, yaw, roll). Game folds pitch/yaw into the
   *  real aim each frame; roll is a camera-only tilt about the view axis. */
  readonly punch = new Spring3(260, 26);
  private cycle: { keys: TLKey[]; dur: number; t: number } | null = null;
  private prevPhase = 0;
  private wasReloading = false;
  private reloadKeys: TLKey[] | null = null;
  private slideLocked = false;

  // ---- magazine / shells / casings -------------------------------------
  private mag: THREE.Object3D | null = null;
  private magState: 'gun' | 'hand' | 'drop' | 'hidden' = 'gun';
  private magVel = new THREE.Vector3();
  private magDropT = 0;
  private shell: THREE.Mesh;
  private casings: Casing[] = [];
  private casingNext = 0;

  // ---- scope ---------------------------------------------------------------
  private scopeFade = 0;
  private vmFade = 0;
  vmMats: { m: THREE.Material; op: number; tr: boolean }[] = [];
  scopeAmount = 0;
  readonly scopeEye = new THREE.Vector3();

  // ---- bow -----------------------------------------------------------------
  private bowString: THREE.Line | null = null;
  private bowArrow: THREE.Object3D | null = null;
  private nockLocal = new THREE.Vector3();

  // ---- muzzle flash ------------------------------------------------------
  private flashSprite: THREE.Sprite;
  /** Gunshot light. It sits on the world layer (0) as well as the viewmodel
   *  layer (1), so a shot lights the ground and trees around the player, not
   *  just the gun. */
  readonly flashLight: THREE.PointLight;
  private flashT = 0;
  private flashDur = FLASH_DUR;
  private flashEnergy = 0;
  private flashLightT = 0;
  private flashLightDur = 0.12;

  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private q1 = new THREE.Quaternion();
  private camToWorld = new THREE.Matrix4();
  /** Stable (unanimated) hip/ADS pose of the gun: the projectile origin frame. */
  private aimPos = new THREE.Vector3(0.13, -0.17, -0.33);
  private aimQuat = new THREE.Quaternion();

  constructor(gender: 'm' | 'f', fp?: { body: THREE.Object3D; models: Record<string, THREE.Object3D> }) {
    this.models = fp?.models ?? {};
    this.group.add(this.presentation);
    this.presentation.add(this.paddle.root);
    this.body = fp ? new FPBody(fp.body, gender === 'f' ? 0.95 : 1) : null;
    if (this.body) {
      this.presentation.add(this.body.root);
      this.body.root.visible = false;
    }
    this.flashSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: flashTexture(), blending: THREE.AdditiveBlending,
        depthWrite: false, transparent: true, opacity: 0,
      }),
    );
    this.flashSprite.visible = false;
    // Decay 2 (physical): the intensity is in candela, so a shot is a real
    // pool of light on the ground a few metres away rather than a dim tint.
    this.flashLight = new THREE.PointLight(0xffa050, 0, 14, 2);
    this.flashLight.layers.set(0);
    this.flashLight.layers.enable(1);
    this.group.add(this.flashSprite, this.flashLight);
    // Viewmodel-only fill (layer 1): AAA viewmodels carry their own soft
    // key/fill so the gun never sinks into the world's shadow side.
    const fill = new THREE.HemisphereLight(0xcdd8e8, 0x4a3b30, 0.45);
    fill.layers.set(1);
    const key = new THREE.DirectionalLight(0xffe6cc, 0.85);
    key.position.set(0.6, 1, 0.4);
    key.layers.set(1);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 0.9);
    rim.position.set(-0.7, 0.4, 0.8);
    rim.layers.set(1);
    this.group.add(fill, key, key.target, rim, rim.target);
    this.shell = new THREE.Mesh(new THREE.CylinderGeometry(0.0095, 0.0095, 0.06, 8), SHELL_RED);
    this.shell.visible = false;
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.022, 6), BRASS);
      m.visible = false;
      this.group.add(m);
      this.casings.push({ mesh: m, v: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0 });
    }
  }

  /** Short viewmodel flinch away from a hit (side -1 left, +1 right). */
  playHurt(side = 1): void {
    this.hurtT = HURT_DUR;
    this.hurtSide = side < 0 ? -1 : 1;
  }

  /** Both hands plant and push over a step the body just climbed. */
  playVault(rise = 0.5): void {
    this.vaultT = 0;
    this.vaultHigh = smooth(0.7, 1.1, rise);
  }

  /** Hard landing: the item tucks low and rolls through, harder for
   *  bigger drops (k 0..1). Viewmodel only; the camera is untouched. */
  playLand(k: number): void {
    this.landK = Math.max(0, Math.min(1, k));
    this.landT = 0;
  }

  /** Bow released: string and bow hand snap forward. */
  playBowRelease(): void {
    this.bowSnapT = 1;
  }

  /** Reach for a door; the world swing itself stays in the door system. */
  playDoor(): void {
    this.doorT = 0;
  }

  /** True while the door reach owns the arms. */
  get inDoorAction(): boolean {
    return this.doorT < 1;
  }

  /** True while an outgoing item is holstering and the incoming is hidden. */
  get switching(): boolean {
    return this.holsterT < 1;
  }

  /** Contact-beat audit for the harnesses (see auditContactBeats). */
  auditContactBeats(): ReturnType<typeof auditContactBeats> {
    return auditContactBeats();
  }

  /** Legacy alias used by the harnesses: the body root is the arms root. */
  get armsRoot(): THREE.Object3D | null {
    return this.body?.root ?? null;
  }

  // ======================================================================
  // equip
  // ======================================================================

  setHeld(id: string | null): void {
    if (id === this.heldId) return;
    if (this.lastThrottle !== undefined) this.yieldedPaddle = true;
    if (this.outgoing) {
      this.outgoing.parent?.remove(this.outgoing);
      this.outgoing = null;
      this.holsterT = 1;
    }
    this.applyVmFade(0);
    this.scopeFade = 0;
    this.vmFade = 0;
    this.scopeAmount = 0;
    if (this.held) {
      // Keep the old mesh as a short holster ghost instead of cutting it.
      this.outgoing = this.held;
      this.holsterT = 0;
      this.holsterPos.copy(this.held.position);
      this.holsterQuat.copy(this.held.quaternion);
      this.held.visible = true;
      this.held = null;
    }
    if (this.mag && this.mag.parent) this.mag.parent.remove(this.mag);
    this.shell.parent?.remove(this.shell);
    this.shell.visible = false;
    this.mag = null;
    this.magState = 'gun';
    this.parts = {};
    this.partRest = {};
    this.sockets = {};
    this.bowString = null;
    this.bowArrow = null;
    this.cycle = null;
    this.reloadKeys = null;
    this.wasReloading = false;
    this.slideLocked = false;
    this.kickPos.reset();
    this.kickRot.reset();
    this.heldId = id;
    this.harvestT = this.harvestReturn = 0;
    this.gun = id ? GUN_DEFS[id] ?? null : null;
    this.tool = id ? TOOL_DEFS[id] ?? null : null;
    this.kind = null;
    this.equipT = 0;
    if (!id) {
      if (this.body) this.body.root.visible = this.holsterT < 1;
      return;
    }
    let m: THREE.Object3D | null = null;
    const modelName = this.gun?.model ?? this.tool?.model ?? (id === 'bow' ? 'bow' : null);
    const proto = modelName ? this.models[modelName] : undefined;
    if (proto) {
      m = proto.clone(true);
      m.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = false;
          o.frustumCulled = false;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const cl = mats.map((x) => {
            const c = x.clone();
            // The pack's gunmetal is near-black in linear space; lift it so
            // the viewmodel reads under the game's lighting.
            const std = c as THREE.MeshStandardMaterial;
            if (std.color && !std.map) {
              const l = std.color.r + std.color.g + std.color.b;
              if (l < 0.3) std.color.multiplyScalar(2.6).addScalar(0.025);
            }
            return upgradeHeldMaterial(c, heldSeed(id));
          });
          o.material = Array.isArray(o.material) ? cl : cl[0];
        }
      });
      // GLB: scene -> model root empty -> body / parts / socket empties.
      // A multi-material part loads as a Group of meshes, so classify by name.
      const root = m.getObjectByName(modelName!) ?? m.children[0] ?? m;
      for (const c of root.children) {
        if (c.name === 'body') continue;
        if (PART_NAMES.has(c.name)) {
          this.parts[c.name] = c;
          this.partRest[c.name] = { p: c.position.clone(), q: c.quaternion.clone() };
        } else {
          this.sockets[c.name] = c;
        }
      }
      // Parts/sockets are read in the held root's frame: flatten the model
      // root (identity in every exported GLB) so held == model root.
      if (root !== m) {
        root.updateMatrix();
        if (!root.matrix.equals(new THREE.Matrix4())) console.warn('fp model root not identity', modelName);
      }
      if (this.tool?.headTint && this.parts.head) {
        const tint = new THREE.Color(this.tool.headTint);
        this.parts.head.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const mt of mats) (mt as THREE.MeshStandardMaterial).color?.multiply(tint).multiplyScalar(1.6);
        });
      }
    } else {
      m = buildItemMesh(id);
    }
    if (!m) {
      if (this.body) this.body.root.visible = false;
      return;
    }
    m.traverse((o) => o.layers.set(1));
    this.held = m;
    this.presentation.add(m);
    if (this.holsterT < 1) m.visible = false;
    if (this.body) this.body.root.visible = true;
    if (this.gun) {
      this.kind = 'gun';
      this.aimPos.set(...this.gun.hip.pos);
      this.aimQuat.setFromEuler(new THREE.Euler(...this.gun.hip.rot));
      this.kickPos.k = this.kickRot.k = this.gun.spring.k;
      this.kickPos.c = this.kickRot.c = this.gun.spring.c;
      this.setupMag();
    } else if (id === 'bow' && proto) {
      this.kind = 'bow';
      this.setupBow();
    } else if (this.tool) {
      this.kind = 'tool';
    } else {
      this.kind = 'item';
    }
    this.collectVmMats();
  }

  /** The gun's magazine: the `mag` part, or a procedural one in the grip. */
  private setupMag(): void {
    const g = this.gun!;
    if (this.parts.mag) {
      this.mag = this.parts.mag;
    } else if (g.procMag) {
      const s = g.procMag.size;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(s[0], s[1], s[2]), MAG_MAT.clone());
      mesh.position.set(...g.procMag.pos);
      mesh.layers.set(1);
      mesh.name = 'mag';
      mesh.visible = false; // seated inside the grip
      this.held!.add(mesh);
      this.mag = mesh;
      this.parts.mag = mesh;
      this.partRest.mag = { p: mesh.position.clone(), q: mesh.quaternion.clone() };
    }
  }

  private setupBow(): void {
    const s = this.parts.string;
    if (s) s.visible = false;
    const tt = this.sockets.tip_t?.position ?? new THREE.Vector3(0, 0.55, 0.2);
    const tb = this.sockets.tip_b?.position ?? new THREE.Vector3(0, -0.5, 0.2);
    const nk = this.sockets.nock?.position ?? new THREE.Vector3(0, 0, 0.22);
    this.nockLocal.copy(nk);
    const geo = new THREE.BufferGeometry().setFromPoints([tt.clone(), nk.clone(), tb.clone()]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xe8e2cc }));
    line.layers.set(1);
    line.frustumCulled = false;
    this.held!.add(line);
    this.bowString = line;
    const ap = this.models.arrow;
    if (ap) {
      const a = ap.clone(true);
      a.traverse((o) => o.layers.set(1));
      a.visible = false;
      this.held!.add(a);
      this.bowArrow = a;
    }
  }

  private collectVmMats(): void {
    this.vmMats = [];
    const seen = new Set<THREE.Material>();
    const grab = (o: THREE.Object3D | null | undefined): void => {
      o?.traverse((c) => {
        if (c instanceof THREE.Mesh || c instanceof THREE.SkinnedMesh) {
          const mats = Array.isArray(c.material) ? c.material : [c.material];
          for (const m of mats) {
            if (seen.has(m)) continue;
            seen.add(m);
            this.vmMats.push({ m, op: m.opacity, tr: m.transparent });
          }
        }
      });
    };
    grab(this.body?.root);
    grab(this.held);
  }

  /** Dim (or restore) the viewmodel by f (0 visible .. 1 hidden). */
  private applyVmFade(f: number): void {
    for (const e of this.vmMats) {
      if (f > 0.001) {
        e.m.transparent = true;
        e.m.opacity = e.op * (1 - f);
      } else if (e.m.transparent !== e.tr || Math.abs(e.m.opacity - e.op) > 1e-4) {
        e.m.transparent = e.tr;
        e.m.opacity = e.op;
      }
    }
  }

  // ======================================================================
  // events from Weapon / Game
  // ======================================================================

  /** A shot left the gun: recoil impulses, camera punch, mechanical cycle, casing. */
  playFire(): void {
    if (this.kind === 'bow') {
      this.kickRot.v.x += 1.2;
      this.punch.v.x += 0.25;
      return;
    }
    const g = this.gun;
    if (!g) return;
    const ads = this.lastAds;
    // Aimed flip is ~a quarter of the hip flip (FP_FRAMING: rifle 2.7 deg
    // hip vs 0.7 aimed); the push back stays about the same.
    const ka = 1 - 0.72 * ads;
    this.kickPos.v.z += g.kick.back * (1 - 0.15 * ads);
    this.kickPos.v.x += (Math.random() - 0.5) * 2 * g.kick.side;
    this.kickRot.v.x += g.kick.up * ka;
    this.kickRot.v.z += (Math.random() < 0.5 ? -1 : 1) * g.kick.roll * ka;
    this.kickRot.v.y += (Math.random() - 0.5) * g.kick.roll * 0.6 * ka;
    this.punch.v.x += g.punch;
    this.punch.v.z += (Math.random() - 0.5) * g.punch * 0.5;
    if (g.cycle !== 'none' && CYCLES[g.cycle]) {
      const c = CYCLES[g.cycle];
      this.cycle = { keys: c.keys, dur: c.dur, t: 0 };
    }
    if (g.cycle === 'slide' || g.cycle === 'none') this.ejectCasing(false);
  }

  /** Reload began (duration is the gameplay timer). The timeline is chosen
   *  when the weapon's reload state is first seen in update(). */
  playReload(_duration?: number): void {
    this.cycle = null;
  }

  playMuzzleFlash(): void {
    const g = this.gun;
    const s = g?.flash ?? 0.18;
    // Bigger bores flash longer and throw more light. The sprite is a short
    // blink; the light lingers a little so the lit patch reads as a flash
    // instead of a one-frame pop (research: sprite 30-50 ms, light ~10x).
    this.flashDur = 0.045 + s * 0.1;
    this.flashT = this.flashDur;
    this.flashLightDur = 0.09 + s * 0.2;
    this.flashLightT = this.flashLightDur;
    this.flashEnergy = 30 + s * 180;
    this.flashSprite.scale.setScalar(s * (0.8 + Math.random() * 0.4));
    this.flashSprite.material.rotation = Math.random() * Math.PI * 2;
    this.flashSprite.material.opacity = 1;
    this.flashSprite.visible = true;
    this.flashLight.intensity = this.flashEnergy;
  }

  /**
   * Projectile origin: the muzzle of the gun's STABLE hip/ADS pose (no raise,
   * sprint, sway, kick or reload offsets), so shots leave from a consistent
   * point on the aim line while the visible gun animates. The caller must
   * have updated the camera's matrix world first.
   */
  muzzleWorld(out: THREE.Vector3): boolean {
    if (this.kind !== 'gun' || !this.held) return false;
    const s = this.sockets.muzzle;
    out.copy(s ? s.position : new THREE.Vector3(0, 0.05, -0.6));
    out.applyQuaternion(this.aimQuat).add(this.aimPos);
    this.group.updateWorldMatrix(true, false);
    out.applyMatrix4(this.group.matrixWorld);
    return true;
  }

  /** Muzzle of the animated (visible) gun: where the flash is drawn. */
  private muzzleVisualWorld(out: THREE.Vector3): boolean {
    if (this.kind !== 'gun' || !this.held) return false;
    this.held.updateWorldMatrix(true, true);
    const s = this.sockets.muzzle;
    if (s) s.getWorldPosition(out);
    else out.set(0, 0.05, -0.6).applyMatrix4(this.held.matrixWorld);
    return true;
  }

  bowNockWorld(out: THREE.Vector3, _draw: number): boolean {
    if (this.kind !== 'bow' || !this.held) return false;
    this.held.updateWorldMatrix(true, false);
    out.copy(this.nockLocal).applyMatrix4(this.held.matrixWorld);
    return true;
  }

  // ======================================================================
  // per-frame
  // ======================================================================

  private lastAds = 0;

  update(
    dt: number, moving: boolean, harvesting: boolean, weapon: Weapon | null,
    vm?: { speed: number; dYaw: number; dPitch: number; sprinting?: boolean; swimming?: boolean; climbReach?: number; threat?: number; threatSide?: number; threatBearing?: number; threatAhead?: number; threatHeavy?: number; raftThrottle?: number; usingItem?: boolean; aspect?: number },
  ): void {
    const w = weapon && weapon.id === this.heldId ? weapon : null;
    this.time += dt;
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.climbK += ((vm?.climbReach ?? 0) - this.climbK) * Math.min(1, dt * 10);
    this.braceK += ((vm?.threat ?? 0) - this.braceK) * Math.min(1, dt * 12);
    if (vm?.threatSide) this.braceSide = vm.threatSide;
    if ((vm?.threat ?? 0) > 0) {
      const e = Math.min(1, dt * 12);
      this.braceBearing += ((vm?.threatBearing ?? this.braceSide) - this.braceBearing) * e;
      this.braceAhead += ((vm?.threatAhead ?? 0) - this.braceAhead) * e;
      this.braceHeavy += ((vm?.threatHeavy ?? 0) - this.braceHeavy) * e;
    }
    this.landT = Math.min(1, this.landT + dt / LAND_DUR);
    this.vaultT = Math.min(1, this.vaultT + dt / VAULT_DUR);
    this.bowSnapT = Math.max(0, this.bowSnapT - dt / 0.22);
    if (this.holsterT >= 1) this.equipT = Math.min(1, this.equipT + dt / EQUIP_DUR);
    const ads = w?.ads ?? 0;
    const adsE = ads * ads * (3 - 2 * ads);
    this.lastAds = adsE;

    // ---- look sway spring + stride bob (shared) ----------------------------
    const sw = 13 + 9 * adsE, sz = 0.74 + 0.14 * adsE, sg = 1 - 0.85 * adsE;
    if (vm) {
      this.swayVX += -vm.dYaw * 6 * sg;
      this.swayVY += vm.dPitch * 5 * sg;
    }
    const sub = Math.min(8, Math.max(1, Math.ceil(dt / (1 / 240))));
    const h = dt / sub;
    for (let i = 0; i < sub; i++) {
      this.swayVX += (-sw * sw * this.swayX - 2 * sz * sw * this.swayVX) * h;
      this.swayVY += (-sw * sw * this.swayY - 2 * sz * sw * this.swayVY) * h;
      this.swayX = Math.max(-0.34, Math.min(0.34, this.swayX + this.swayVX * h));
      this.swayY = Math.max(-0.34, Math.min(0.34, this.swayY + this.swayVY * h));
    }
    const spd = vm?.speed ?? (moving ? 4 : 0);
    // Reloading keeps its timeline but may still lower into the sprint carry.
    const sprintWant = !!vm?.sprinting && moving && adsE < 0.05 && !(w && (w.swinging || w.drawing));
    const sprintRate = 1 / Math.max(0.08, this.gun?.sprintOut ?? 0.18);
    this.sprintT += ((sprintWant ? 1 : 0) - this.sprintT) * Math.min(1, dt * sprintRate * 2.2);
    this.bobPhase += ((spd * dt) / 2.9) * Math.PI * 2;
    // Water carry is a grip offset, never a camera offset. Crossfade the
    // footstep bob into a slower scull; relax the stroke when treading still.
    const swimWant = vm?.swimming && this.tool && !harvesting && !w?.swinging ? 1 : 0;
    const blend = 1 - Math.exp(-12 * dt);
    this.swimCarry += (swimWant - this.swimCarry) * blend;
    this.swimDrive += (Math.min(1, spd / 2.4) - this.swimDrive) * blend;
    const swim = this.tool ? this.swimCarry : 0;
    const sweep = swim * this.swimDrive * Math.sin(this.time * 3.4);
    // Guns and bows are held clear of the water while not in use; the free
    // hand strokes (or treads) whenever it is not needed on the item.
    const wetWant = vm?.swimming && (this.kind === 'gun' || this.kind === 'bow') && !vm.usingItem &&
      !(w && (w.reloading || w.drawing || w.drawT > 0.02)) && !this.cycle ? 1 : 0;
    this.wetCarry += (wetWant - this.wetCarry) * blend;
    const freeWet = this.kind === 'gun' ? this.wetCarry : swim;
    this.strokeK = freeWet * this.swimDrive;
    this.treadK = freeWet * (1 - this.swimDrive);
    const lp = LOCO[this.locoFamily()];
    const wet = Math.max(swim, this.wetCarry);
    const bw = Math.min(1.45, spd / 4.4) * (1 - 0.85 * adsE) * (1 + 0.6 * this.sprintT) * (1 - wet);
    const ph = this.bobPhase - lp.lag;
    const bobX = 0.011 * bw * lp.bx * Math.sin(ph);
    const bobY = 0.008 * bw * lp.by * Math.cos(ph * 2);
    const bobZ = 0.006 * bw * lp.bz * Math.sin(ph * 2);
    const bobRx = 0.006 * bw * lp.by * Math.cos(ph * 2);
    const bobRz = 0.014 * bw * lp.br * Math.sin(ph);
    const breathe = (1 - 0.7 * adsE) * (moving ? 0.3 : 1) * lp.idle;
    const brY = Math.sin(this.time * 1.4) * 0.0022 * breathe;
    const brRx = Math.sin(this.time * 1.4 + 0.6) * 0.004 * breathe;
    // Idle fidget: a slow roll of the wrist, gone once walking or aiming.
    const fid = (1 - 0.9 * adsE) * (1 - Math.min(1, spd / 1.5)) * lp.fidget;
    const fidRz = fid * 0.02 * Math.sin(this.time * 0.55) * Math.sin(this.time * 0.23 + 1.1);

    this.kickPos.step(dt);
    this.kickRot.step(dt);
    this.punch.step(dt);

    // ---- muzzle flash -------------------------------------------------------
    if (this.flashT > 0 || this.flashLightT > 0) {
      this.flashT = Math.max(0, this.flashT - dt);
      this.flashLightT = Math.max(0, this.flashLightT - dt);
      this.flashSprite.material.opacity = this.flashT / this.flashDur;
      const lk = this.flashLightT / this.flashLightDur;
      this.flashLight.intensity = lk * lk * this.flashEnergy;
      if (this.muzzleVisualWorld(this.v1)) {
        this.group.worldToLocal(this.v1);
        this.flashSprite.position.copy(this.v1);
        this.flashLight.position.copy(this.v1);
      }
      if (this.flashT === 0) this.flashSprite.visible = false;
      if (this.flashLightT === 0) this.flashLight.intensity = 0;
    }
    this.updateCasings(dt);

    const held = this.held;
    // Portrait crops the right-hand item and both hands off the narrow
    // horizontal FOV. Pull only the visual frame inward; aim/muzzle math
    // still reads the unshifted group below.
    const narrow = 1 - smooth(0.95, 1.5, vm?.aspect ?? 1.78);
    // A small zoom-out around a point just ahead of the eye keeps both hands
    // and the item in a portrait frame without changing the aim frame.
    const zoom = 1 - 0.28 * narrow;
    const pivot = new THREE.Vector3(0, -0.04, -0.38);
    this.presentation.scale.setScalar(zoom);
    this.presentation.position.copy(pivot).multiplyScalar(1 - zoom)
      .add(new THREE.Vector3(-0.06 * narrow, 0.02 * narrow, 0));
    this.group.updateMatrixWorld(true);
    this.camToWorld.copy(this.presentation.matrixWorld);
    if (this.holsterT < 1) {
      this.updateHolster(dt);
      return;
    }
    // A selected item takes the hands until a fresh paddle command. Keep
    // weapon actions on their regular timeline (including reload cleanup).
    const throttle = vm?.raftThrottle;
    if (throttle === undefined || (throttle && throttle !== this.lastThrottle)) this.yieldedPaddle = false;
    if (throttle !== undefined && (vm?.usingItem || harvesting || w?.reloading || w?.swinging || w?.drawing)) {
      this.yieldedPaddle = true;
    }
    this.lastThrottle = throttle;
    if (throttle !== undefined && !this.yieldedPaddle && !this.wasReloading && !this.cycle && !this.flashT && !this.vmFade) {
      if (held) held.visible = false;
      if (this.body) this.body.root.visible = true;
      this.paddle.pose(dt, throttle, this.body, this.camToWorld);
      return;
    }
    if (this.paddle.root.visible) {
      this.paddle.root.visible = false;
      if (held) held.visible = true;
      if (this.body) this.body.root.visible = !!held;
    }
    if (this.doorT < 1) {
      this.updateDoor(dt);
      return;
    }
    if (!held) {
      this.scopeAmount = 0;
      return;
    }

    // Equip raise (ease-out), sprint pose, sway/bob composite.
    const e = 1 - this.equipT;
    const raise = e * e;
    // Draw from low-right and slightly farther out. Pulling toward the camera
    // made the incoming item fill the screen on the first frame.
    const swayPos = new THREE.Vector3(
      this.swayX * 0.022 + bobX + raise * 0.04,
      this.swayY * 0.022 + bobY + brY - raise * 0.16,
      -raise * 0.10 + bobZ,
    );
    const swayRot = new THREE.Euler(
      this.swayY * 0.22 + bobRx + brRx - raise * 0.55,
      this.swayX * 0.28,
      this.swayX * 0.32 + bobRz + fidRz + raise * 0.2,
    );
    if (this.sprintT > 0.001) {
      const r = lp.run, s = this.sprintT;
      swayPos.x += r[0] * s; swayPos.y += r[1] * s; swayPos.z += r[2] * s;
      swayRot.x += r[3] * s; swayRot.y += r[4] * s; swayRot.z += r[5] * s;
    }
    if (this.wetCarry > 0.001) {
      // Out of the water: guns muzzle-up at the shoulder, bows lifted flat.
      const k = this.wetCarry, b = 0.012 * Math.sin(this.time * 3.4) * k;
      if (this.kind === 'gun') {
        swayPos.x += 0.02 * k; swayPos.y += 0.07 * k + b; swayPos.z += 0.05 * k;
        swayRot.x += 0.45 * k; swayRot.z -= 0.25 * k;
      } else {
        swayPos.y += 0.05 * k + b; swayPos.z += 0.03 * k;
        swayRot.z += 0.6 * k;
      }
    }
    if (this.climbK > 0.03) {
      // Climbing frees the left hand: each class gets its item out of the
      // way so the reach reads clearly.
      const k = this.climbK;
      const fam = this.locoFamily();
      if (this.kind === 'gun') {
        swayPos.x += 0.03 * k; swayPos.y -= 0.05 * k;
        swayRot.x -= 0.4 * k; swayRot.y -= 0.2 * k;
      } else if (this.kind === 'bow') {
        swayPos.y -= 0.06 * k; swayRot.z += 0.4 * k;
      } else if (fam === 'smash' || this.tool?.twoHanded) {
        swayPos.x += 0.03 * k; swayPos.y += 0.04 * k; swayRot.x += 0.4 * k;
      } else {
        swayPos.y -= 0.03 * k; swayRot.x -= 0.15 * k;
      }
    }
    swayPos.x += 0.018 * sweep;
    swayPos.y -= 0.060 * swim;
    swayPos.z += 0.032 * swim;
    swayRot.z += 0.19 * swim + 0.045 * sweep;
    if (this.hurtT > 0) {
      const hk = Math.sin((1 - this.hurtT / HURT_DUR) * Math.PI);
      // Each class answers a hit differently: guns jump and dip, bows roll,
      // heavy tools get knocked back, loose items flop.
      const cls = this.kind;
      const hx = cls === 'tool' ? 0.06 : cls === 'bow' ? 0.055 : cls === 'gun' ? 0.025 : 0.035;
      const hy = cls === 'tool' ? 0.07 : cls === 'gun' ? 0.055 : cls === 'bow' ? 0.03 : 0.025;
      const hrx = cls === 'gun' ? 0.3 : cls === 'tool' ? 0.18 : cls === 'bow' ? 0.16 : 0.12;
      const hrz = cls === 'bow' ? 0.28 : cls === 'tool' ? 0.26 : cls === 'gun' ? 0.12 : 0.22;
      swayPos.x += hk * hx * this.hurtSide;
      swayPos.y -= hk * hy;
      swayRot.x -= hk * hrx;
      swayRot.z += hk * hrz * this.hurtSide;
    }
    // A creature winding up close by: the item pulls in toward the threat,
    // ready to block, before the hit (or the miss) arrives.
    if (this.braceK > 0.01) {
      const bk = this.braceK * this.braceK * (3 - 2 * this.braceK);
      // Heavier attackers get a bigger brace. A frontal threat raises the
      // item across the body as a guard; a flank threat turns it toward
      // the attacker. Late in the windup the grip tightens into a tremor.
      const amp = 0.75 + 0.6 * this.braceHeavy;
      const front = Math.max(0, this.braceAhead) * (1 - Math.abs(this.braceBearing));
      const lat = this.braceBearing;
      swayPos.x += -0.025 * bk * amp * lat;
      swayPos.y += (-0.02 + 0.045 * front) * bk * amp;
      swayPos.z += 0.03 * bk * amp;
      swayRot.y += 0.18 * bk * amp * lat;
      swayRot.z += 0.35 * bk * front;
      swayRot.x += 0.12 * bk * front;
      const late = smooth(0.75, 1, this.braceK);
      if (late > 0) {
        const tr = late * (0.0022 * Math.sin(this.time * 53) + 0.0014 * Math.sin(this.time * 71));
        swayPos.x += tr; swayPos.y += tr * 0.8;
      }
    }
    if (this.landT < 1 && this.landK > 0) {
      // Tuck low, roll the item over the shoulder line, come back up.
      const t = this.landT;
      const tuck = Math.sin(Math.min(1, t / 0.7) * Math.PI);
      const roll = smooth(0.08, 0.75, t);
      const lk = this.landK;
      swayPos.y -= 0.11 * tuck * lk;
      swayPos.z += 0.05 * tuck * lk;
      swayPos.x -= 0.03 * tuck * lk;
      swayRot.x -= 0.35 * tuck * lk;
      // A full turn of roll reads as tumbling over the item; fade it with
      // the tuck so the pose arrives back at rest exactly.
      swayRot.z += Math.sin(roll * Math.PI * 2) * 0.55 * lk * (1 - smooth(0.75, 1, t));
    }

    if (this.kind === 'gun') this.updateGun(dt, w, adsE, swayPos, swayRot);
    else if (this.kind === 'bow') this.updateBow(w, swayPos, swayRot);
    else this.updateTool(dt, harvesting, w, swayPos, swayRot);

    this.applyClimbReach(w, harvesting);
    this.applySwimStroke();
    this.updateScope(dt, w);
  }

  /** Bare right hand reaches forward, presses, and comes back while the
   *  door's own swing plays in the world. */
  private updateDoor(dt: number): void {
    this.doorT = Math.min(1, this.doorT + dt / DOOR_DUR);
    const k = smooth(0, 1, this.doorT);
    const reach = Math.sin(Math.PI * Math.min(1, k * 1.1));
    if (this.held) this.held.visible = false;
    if (!this.body) return;
    this.body.root.visible = true;
    this.body.reset();
    this.body.setFingers('r', 'flat');
    this.body.solve('r',
      new THREE.Vector3(0.14, -0.12 + 0.05 * reach, -0.40 - 0.12 * reach).applyMatrix4(this.camToWorld),
      new THREE.Vector3(-1, 0, 0).transformDirection(this.camToWorld),
      new THREE.Vector3(0, 0, -1).transformDirection(this.camToWorld),
      new THREE.Vector3(0.6, -0.5, 0.2).applyMatrix4(this.camToWorld));
    this.body.setFingers('l', 'relaxed');
    this.body.lower('l', this.camToWorld);
    if (this.doorT >= 1 && this.held) this.held.visible = true;
  }

  /** Old item drops out of frame while both hands release it. The new item
   *  stays hidden until this finishes, then draws on its normal raise. */
  private updateHolster(dt: number): void {
    this.holsterT = Math.min(1, this.holsterT + dt / HOLSTER_DUR);
    const k = smooth(0, 1, this.holsterT);
    const out = this.outgoing;
    if (out) {
      out.visible = true;
      out.position.copy(this.holsterPos).add(new THREE.Vector3(0.03 * k, -0.24 * k, -0.05 * k));
      this.q1.setFromEuler(new THREE.Euler(-0.6 * k, 0, 0.35 * k));
      out.quaternion.copy(this.holsterQuat).multiply(this.q1);
    }
    if (this.body) {
      this.body.reset();
      this.body.lower('l', this.camToWorld);
      this.body.lower('r', this.camToWorld);
    }
    if (this.holsterT >= 1) {
      out?.parent?.remove(out);
      this.outgoing = null;
      this.equipT = 0;
      if (this.held) this.held.visible = true;
      if (this.body) this.body.root.visible = !!this.held;
    }
  }

  // ---------------------------------------------------------------- guns

  private updateGun(dt: number, w: Weapon | null, ads: number, swayPos: THREE.Vector3, swayRot: THREE.Euler): void {
    const g = this.gun!;
    const held = this.held!;
    // ---- reload / cycle timelines --------------------------------------
    const reloading = !!w?.reloading;
    if (reloading && !this.wasReloading) {
      const empty = !!w?.reloadEmpty;
      // Choose the feed count first; starting empty changes the finish.
      const base = g.reload === 'shells' && w && Math.min(w.magSize() - w.mag, w.reserve()) === 1
        ? 'shells1' : g.reload;
      const name = empty && TIMELINES[base + 'Empty'] ? base + 'Empty' : base;
      this.reloadKeys = TIMELINES[name] ?? TIMELINES.mag;
      this.prevPhase = 0;
      this.cycle = null;
    }
    if (!reloading && this.wasReloading) {
      // Reload finished (or was cut): make sure the magazine is home.
      this.seatMag();
      this.shell.visible = false;
      this.slideLocked = false;
      this.reloadKeys = null;
    }
    this.wasReloading = reloading;
    const phase = reloading ? (w?.reloadPhase ?? 0) : 0;
    let tl: TLKey[] | null = null;
    let tlT = 0;
    if (reloading && this.reloadKeys) {
      tl = this.reloadKeys;
      tlT = phase;
      for (const k of tl) if (k.ev && k.t > this.prevPhase && k.t <= phase) this.fire(k.ev);
      this.prevPhase = phase;
    } else if (this.cycle) {
      const prev = this.cycle.t;
      this.cycle.t += dt / this.cycle.dur;
      for (const k of this.cycle.keys) if (k.ev && k.t > prev && k.t <= this.cycle.t) this.fire(k.ev);
      // Eject on the pump stroke / bolt pull.
      if (prev < 0.4 && this.cycle.t >= 0.4 && (g.cycle === 'pump' || g.cycle === 'bolt')) this.ejectCasing(g.cycle === 'pump');
      tl = this.cycle.keys;
      tlT = Math.min(1, this.cycle.t);
      if (this.cycle.t >= 1) this.cycle = null;
    }
    // Pistol slide locks back on the last round.
    if (g.cycle === 'slide' && w && w.mag === 0 && !reloading && !this.cycle) this.slideLocked = true;

    // ---- gun pose: hip <-> ADS + sprint + reload offset + kicks + sway ---
    const hipP = new THREE.Vector3(...g.hip.pos);
    const hipQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...g.hip.rot));
    const sight = this.sockets.sight?.position ?? new THREE.Vector3(0, 0.08, -0.05);
    const adsP = new THREE.Vector3(0, 0, -g.relief).sub(sight);
    const pos = hipP.lerp(adsP, ads);
    const quat = hipQ.slerp(new THREE.Quaternion(), ads);
    this.aimPos.copy(pos);
    this.aimQuat.copy(quat);
    // Sprint: gun canted down-in across the chest.
    const sp = this.sprintT * (reloading ? 0.55 : 1);
    if (sp > 0.001) {
      // Low-ready sprint carry: muzzle dipped and canted in toward centre,
      // gun pulled in and down a little (premultiplied: camera-space axes).
      // Sprint convention for every held item: the business end yaws IN
      // across the chest (+yaw) and cants (+roll); tools/bow follow suit.
      pos.add(new THREE.Vector3(-0.035, -0.01, 0.06).multiplyScalar(sp));
      quat.premultiply(this.q1.setFromEuler(new THREE.Euler(0.12 * sp, 0.5 * sp, 0.55 * sp)));
    }
    const off = tl ? sampleChannel(tl, tlT, 'gun') : null;
    if (off) {
      const r = 1 - 0.3 * ads;
      pos.add(new THREE.Vector3(off[0], off[1], off[2]).multiplyScalar(r));
      quat.premultiply(this.q1.setFromEuler(new THREE.Euler(off[3] * r, off[4] * r, off[5] * r)));
    }
    // Sway + bob: full at the hip, mostly gone in ADS.
    const sk = 1 - 0.8 * ads;
    pos.addScaledVector(swayPos, sk);
    quat.premultiply(this.q1.setFromEuler(new THREE.Euler(swayRot.x * sk, swayRot.y * sk, swayRot.z * sk)));
    // Recoil: kick back + flip. In ADS the rotation pivots about the sight
    // so the sight picture stays readable.
    const kr = this.kickRot.x;
    // Spring state -> pose gains: a rifle shot peaks ~2.7 deg flip and ~1.8 cm
    // push at the hip (review H3; aaa-viewmodel-reference 5).
    const kq = new THREE.Quaternion().setFromEuler(new THREE.Euler(kr.x * KICK_ROT, kr.y * KICK_ROT * 0.8, kr.z * KICK_ROT * 0.8));
    const pivot = sight.clone().applyQuaternion(quat).add(pos);
    const pivotW = pivot.clone().lerp(pos, 1 - ads);
    pos.sub(pivotW).applyQuaternion(kq).add(pivotW);
    quat.premultiply(kq);
    pos.add(new THREE.Vector3(this.kickPos.x.x * KICK_POS * 0.7, this.kickPos.x.y * KICK_POS * 0.7, this.kickPos.x.z * KICK_POS));
    held.position.copy(pos);
    held.quaternion.copy(quat);

    // ---- moving parts -----------------------------------------------------
    let part = tl ? (sampleChannel(tl, tlT, 'part')?.[0] ?? 0) : 0;
    if (this.slideLocked && !reloading) part = 1;
    this.posePart(g, part);
    this.updateMag(dt);
    held.updateMatrixWorld(true);

    // ---- hands --------------------------------------------------------------
    const body = this.body;
    if (!body) return;
    body.reset();
    if (this.sprintT > 0.01) body.lean(0.05 * this.sprintT, 0);
    const lh = tl ? sampleHand(tl, tlT, 'lh') : null;
    const rh = tl ? sampleHand(tl, tlT, 'rh') : null;
    const fl = (tl && sampleFingers(tl, tlT, 'fl')) || (g.lh === 'cup' ? 'wrap' : 'foregrip');
    const fr = (tl && sampleFingers(tl, tlT, 'fr')) || 'trigger';
    const fk = Math.min(1, dt * 14);
    body.setFingers('r', fr, fk);
    body.setFingers('l', fl, fk);
    const defL: HandTarget = g.lh === 'cup' ? 'cup' : g.lh === 'pump' ? 'pump' : 'grip';
    this.solveHand('r', rh ?? { a: 'grip', b: 'grip', u: 1 }, 'grip');
    this.solveHand('l', lh ?? { a: defL, b: defL, u: 1 }, defL);
    if (this.shell.visible) this.attachShell();
  }

  /** Resolve a named hand target to a world grip frame. */
  private handFrame(side: Side, name: HandTarget, out: { p: THREE.Vector3; a: THREE.Vector3; n: THREE.Vector3 }): void {
    const held = this.held!;
    const gq = held.getWorldQuaternion(new THREE.Quaternion());
    const camQ = new THREE.Quaternion().setFromRotationMatrix(this.camToWorld);
    const local = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(held.matrixWorld);
    const dirG = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(gq);
    const dirC = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(camQ);
    const g = this.gun;
    const longGrip = g && (g.cls === 'shotgun' || g.cls === 'sniper');
    switch (name) {
      case 'grip':
        if (side === 'r') {
          out.p.copy(local(0.004, -0.004, 0.004));
          out.a.copy(longGrip ? dirG(0, 0.75, -0.65) : dirG(0, 0.95, -0.3));
          out.n.copy(dirG(-1, 0, 0));
        } else {
          const s = this.sockets.grip_l;
          out.p.copy(s ? s.getWorldPosition(new THREE.Vector3()) : local(0, 0.05, -0.3));
          out.p.add(dirG(0, -0.012, 0));
          out.a.copy(dirG(0.15, 0, -1));
          out.n.copy(dirG(0.45, 0.9, 0));
        }
        return;
      case 'cup':
        out.p.copy(local(-0.03, -0.022, 0.004));
        out.a.copy(dirG(0, 0.95, -0.3));
        out.n.copy(dirG(1, 0, 0.2));
        return;
      case 'pump': {
        const pp = this.parts.pump;
        out.p.copy(pp ? pp.getWorldPosition(new THREE.Vector3()) : local(0, 0.03, -0.4));
        out.p.add(dirG(0, -0.012, 0));
        out.a.copy(dirG(0.1, 0, -1));
        out.n.copy(dirG(0.45, 0.9, 0));
        return;
      }
      case 'mag':
      case 'magOut': {
        const rest = this.partRest.mag;
        const base = rest ? rest.p.clone() : new THREE.Vector3(0, -0.06, -0.12);
        const m = this.mag;
        let p: THREE.Vector3;
        if (name === 'mag' && m && this.magState === 'hand') {
          // Carrying it: aim the hand so the mag lines up under the well.
          p = local(base.x, base.y - 0.045, base.z);
        } else if (name === 'mag') {
          p = local(base.x, base.y - 0.045, base.z);
        } else {
          p = local(base.x - 0.01, base.y - 0.12, base.z + 0.03);
        }
        out.p.copy(p);
        out.a.copy(dirG(0, 0, -1));
        out.n.copy(dirG(0.3, 1, 0));
        return;
      }
      case 'pouch':
        out.p.copy(new THREE.Vector3(-0.14, -0.46, -0.22).applyMatrix4(this.camToWorld));
        out.a.copy(dirC(0, 0, -1));
        out.n.copy(dirC(0.3, 1, 0));
        return;
      case 'charge':
      case 'chargeBack': {
        const c = g?.charge ?? [0, 0.1, 0];
        const back = name === 'chargeBack' ? 0.07 : 0;
        out.p.copy(local(c[0] - 0.012, c[1] + 0.012, c[2] + back));
        out.a.copy(dirG(0, 0, -1));
        out.n.copy(dirG(0.6, -0.8, 0));
        return;
      }
      case 'port': {
        // Rounds feed from underneath (tube / internal box): loading from
        // below keeps the support forearm out of the sight line.
        out.p.copy(local(0, -0.02, -0.12));
        out.a.copy(dirG(0, 0, -1));
        out.n.copy(dirG(0, 1, 0));
        return;
      }
      case 'bolt':
      case 'boltBack': {
        const b = this.parts.bolt;
        out.p.copy(b ? b.getWorldPosition(new THREE.Vector3()) : local(0.02, 0.06, -0.03));
        out.p.add(dirG(0.022, 0.0, 0.0));
        out.a.copy(dirG(0, 0.3, -1));
        out.n.copy(dirG(-0.8, -0.5, 0));
        return;
      }
    }
  }

  private solveHand(side: Side, seg: { a: HandTarget; b: HandTarget; u: number }, _def: HandTarget): void {
    const body = this.body!;
    const A = { p: new THREE.Vector3(), a: new THREE.Vector3(), n: new THREE.Vector3() };
    this.handFrame(side, seg.a, A);
    if (seg.a !== seg.b && seg.u < 1) {
      const B = { p: new THREE.Vector3(), a: new THREE.Vector3(), n: new THREE.Vector3() };
      this.handFrame(side, seg.b, B);
      // Arc the travel slightly away from the gun so hands do not cut through it.
      const lift = Math.sin(seg.u * Math.PI) * 0.04;
      A.p.lerp(B.p, seg.u).add(new THREE.Vector3(side === 'l' ? -lift : lift, -lift * 0.5, lift * 0.3).applyMatrix4(this.camToWorld).sub(new THREE.Vector3().setFromMatrixPosition(this.camToWorld)));
      A.a.lerp(B.a, seg.u).normalize();
      A.n.lerp(B.n, seg.u).normalize();
    } else if (seg.u >= 1) {
      this.handFrame(side, seg.b, A);
    }
    const pole = (side === 'r' ? new THREE.Vector3(0.55, -0.65, 0.35) : new THREE.Vector3(-0.6, -0.7, 0.25)).applyMatrix4(this.camToWorld);
    body.solve(side, A.p, A.a, A.n, pole);
  }

  private posePart(g: GunDef, open: number): void {
    const apply = (name: string, fn: (o: THREE.Object3D, r: { p: THREE.Vector3; q: THREE.Quaternion }) => void) => {
      const o = this.parts[name];
      const r = this.partRest[name];
      if (o && r) {
        o.position.copy(r.p);
        o.quaternion.copy(r.q);
        fn(o, r);
      }
    };
    if (g.cycle === 'slide') apply('slide', (o) => { o.position.z += 0.024 * Math.min(1.15, open); });
    if (g.cycle === 'pump') apply('pump', (o) => { o.position.z += 0.085 * open; });
    if (g.cycle === 'bolt') {
      apply('bolt', (o) => {
        const lift = Math.min(1, open * 2);
        const pull = Math.max(0, open * 2 - 1);
        o.rotateZ(1.1 * lift);
        o.position.z += 0.075 * pull;
      });
    }
  }

  // ---- magazine state machine -------------------------------------------

  private fire(ev: ReloadEvent): void {
    const body = this.body;
    const m = this.mag;
    switch (ev) {
      case 'grab':
        if (m && body) {
          m.visible = true;
          body.handBone('l').attach(m);
          this.magState = 'hand';
        }
        break;
      case 'drop':
        if (m) {
          m.visible = true;
          this.group.attach(m);
          this.magState = 'drop';
          this.magDropT = 0;
          this.magVel.set(-0.15, -0.6, 0.15);
        }
        break;
      case 'stow':
        if (m) {
          m.visible = false;
          this.magState = 'hidden';
        }
        break;
      case 'new':
        if (m && body && this.held) {
          // Fresh mag in the support hand, aligned with the gun so the
          // insertion path lines up with the magwell.
          this.group.attach(m);
          const gq = this.held.getWorldQuaternion(new THREE.Quaternion());
          const hp = body.gripWorld('l', new THREE.Vector3());
          m.position.copy(this.group.worldToLocal(hp.add(new THREE.Vector3(0, 0.045, 0).applyQuaternion(gq))));
          const gl = this.group.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(gq);
          m.quaternion.copy(gl).multiply(this.partRest.mag?.q ?? new THREE.Quaternion());
          body.handBone('l').attach(m);
          m.visible = true;
          this.magState = 'hand';
        }
        break;
      case 'seat':
        this.seatMag();
        this.jolt(0.35);
        break;
      case 'shell':
        this.shell.visible = true;
        this.attachShell();
        break;
      case 'load':
        this.shell.visible = false;
        this.shell.parent?.remove(this.shell);
        break;
      case 'jolt':
        this.jolt(0.5);
        break;
    }
  }

  private jolt(s: number): void {
    this.kickRot.v.x -= 0.9 * s;
    this.kickPos.v.y -= 0.25 * s;
    this.kickRot.v.z += (Math.random() - 0.5) * 0.6 * s;
  }

  private seatMag(): void {
    const m = this.mag;
    if (!m || !this.held) return;
    const r = this.partRest.mag;
    this.held.add(m);
    if (r) {
      m.position.copy(r.p);
      m.quaternion.copy(r.q);
    }
    // A procedural mag lives inside the grip: hide it when seated.
    m.visible = !!this.parts.mag && !this.gun?.procMag;
    this.magState = 'gun';
  }

  private attachShell(): void {
    const body = this.body;
    if (!body) return;
    const hb = body.handBone('l');
    if (this.shell.parent !== hb) {
      hb.add(this.shell);
      this.shell.layers.set(1);
      this.shell.position.set(0, 0.11, 0.03);
      this.shell.rotation.set(0, 0, Math.PI / 2);
      const s = 1 / Math.max(1e-3, hb.getWorldScale(this.v2).x);
      this.shell.scale.setScalar(s);
    }
  }

  private updateMag(dt: number): void {
    if (this.magState !== 'drop' || !this.mag) return;
    this.magDropT += dt;
    this.magVel.y -= 9.8 * dt;
    this.mag.position.addScaledVector(this.magVel, dt);
    this.mag.rotation.x += dt * 2.5;
    if (this.magDropT > 0.7) {
      this.mag.visible = false;
      this.magState = 'hidden';
    }
  }

  private ejectCasing(shotgun: boolean): void {
    if (!this.held) return;
    const c = this.casings[this.casingNext];
    this.casingNext = (this.casingNext + 1) % this.casings.length;
    const ej = this.sockets.eject;
    this.held.updateWorldMatrix(true, true);
    const wp = ej ? ej.getWorldPosition(this.v1) : this.v1.set(0.01, 0.08, -0.1).applyMatrix4(this.held.matrixWorld);
    c.mesh.position.copy(this.group.worldToLocal(wp.clone()));
    c.mesh.material = shotgun ? SHELL_RED : BRASS;
    c.mesh.scale.setScalar(shotgun ? 2.1 : 1);
    c.mesh.visible = true;
    c.mesh.layers.set(1);
    c.v.set(1.4 + Math.random() * 0.6, 1.1 + Math.random() * 0.5, 0.25 + Math.random() * 0.3);
    c.spin.set(Math.random() * 20, Math.random() * 20, Math.random() * 20);
    c.life = 0.55;
  }

  private updateCasings(dt: number): void {
    for (const c of this.casings) {
      if (c.life <= 0) continue;
      c.life -= dt;
      c.v.y -= 9.8 * dt;
      c.mesh.position.addScaledVector(c.v, dt);
      c.mesh.rotation.x += c.spin.x * dt;
      c.mesh.rotation.y += c.spin.y * dt;
      c.mesh.rotation.z += c.spin.z * dt;
      if (c.life <= 0) c.mesh.visible = false;
    }
  }

  // ---------------------------------------------------------------- bow

  private updateBow(w: Weapon | null, swayPos: THREE.Vector3, swayRot: THREE.Euler): void {
    const held = this.held!;
    const draw = w?.drawT ?? 0;
    const d = draw * draw * (3 - 2 * draw);
    const pos = new THREE.Vector3(...BOW.rest.pos).lerp(new THREE.Vector3(...BOW.drawn.pos), d);
    const r0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(...BOW.rest.rot));
    const r1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(...BOW.drawn.rot));
    const quat = r0.slerp(r1, d);
    const sk = 1 - 0.6 * d;
    // Holding full draw costs strength: a small tremble that grows with time
    // at full draw. A release snaps the bow forward and rolls it out.
    if (draw > 0.98) {
      const tr = 0.0016 * Math.sin(this.time * 31) + 0.0011 * Math.sin(this.time * 47);
      pos.x += tr; pos.y += tr * 0.7;
    }
    if (this.bowSnapT > 0) {
      const sn = Math.sin(this.bowSnapT * Math.PI);
      pos.z -= 0.035 * sn;
      quat.premultiply(this.q1.setFromEuler(new THREE.Euler(0.05 * sn, 0, -0.12 * sn)));
    }
    if (this.sprintT > 0.001) {
      // Same sprint convention as guns/tools: lowered, yawed in (+), canted.
      pos.add(new THREE.Vector3(0.02, -0.06, 0.04).multiplyScalar(this.sprintT));
      quat.premultiply(this.q1.setFromEuler(new THREE.Euler(-0.2 * this.sprintT, 0.2 * this.sprintT, 0.15 * this.sprintT)));
    }
    pos.addScaledVector(swayPos, sk);
    quat.premultiply(this.q1.setFromEuler(new THREE.Euler(swayRot.x * sk, swayRot.y * sk, swayRot.z * sk)));
    const kr = this.kickRot.x;
    quat.premultiply(this.q1.setFromEuler(new THREE.Euler(kr.x * 0.05, 0, 0)));
    held.position.copy(pos);
    held.quaternion.copy(quat);
    // Nock: pulled straight back (bow-local +z) by the draw.
    const rest = this.sockets.nock?.position ?? new THREE.Vector3(0, 0, 0.22);
    this.nockLocal.copy(rest).add(new THREE.Vector3(0, 0, BOW.draw * d));
    if (this.bowString) {
      const attr = this.bowString.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(1, this.nockLocal.x, this.nockLocal.y, this.nockLocal.z);
      attr.needsUpdate = true;
    }
    if (this.bowArrow) {
      this.bowArrow.visible = draw > 0.02 || (w?.reserve() ?? 0) > 0;
      // Arrow from the nock forward along bow-local -z, resting on the riser.
      this.bowArrow.position.copy(this.nockLocal);
      this.bowArrow.position.x -= 0.012;
      this.bowArrow.quaternion.identity();
    }
    held.updateMatrixWorld(true);
    const body = this.body;
    if (!body) return;
    body.reset();
    body.setFingers('l', 'wrap', 1);
    body.setFingers('r', 'draw', 1);
    const gq = held.getWorldQuaternion(new THREE.Quaternion());
    const dirG = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(gq);
    const grip = new THREE.Vector3(0.012, 0, 0.01).applyMatrix4(held.matrixWorld);
    body.solve('l', grip, dirG(0, 1, 0), dirG(0.35, 0, -1),
      new THREE.Vector3(-0.6, -0.6, 0.3).applyMatrix4(this.camToWorld));
    const nockW = this.nockLocal.clone().applyMatrix4(held.matrixWorld);
    body.solve('r', nockW.add(dirG(0.0, -0.018, 0.035)), dirG(0, 1, 0), dirG(-1, 0, -0.25),
      new THREE.Vector3(0.7, -0.4, 0.4).applyMatrix4(this.camToWorld));
  }

  // ---------------------------------------------------------------- tools

  private updateTool(dt: number, harvesting: boolean, w: Weapon | null, swayPos: THREE.Vector3, swayRot: THREE.Euler): void {
    const held = this.held!;
    const tool = this.tool;
    const swing = tool?.swing ?? DEFAULT_SWING;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    let swayW = 1;
    if (!harvesting && w && w.kind === 'melee' && w.swingT > 0) {
      this.harvestT = this.harvestReturn = 0;
      const s = swingAtContact(swing, w.contactTime);
      sampleSwing(s, w.swingT, pos, quat);
      // Chain flavour fades to zero on the contact beat: the strike itself
      // stays exactly on the crosshair for every combo step.
      if (w.combo) {
        const away = smooth(0.05, 0.24, Math.abs(w.swingT - w.contactTime));
        if (w.combo === 1) {
          pos.x += 0.06 * away;
          quat.premultiply(this.q1.setFromEuler(new THREE.Euler(0, 0.35 * away, -0.45 * away)));
        } else {
          pos.y -= 0.04 * away;
          pos.z += 0.05 * away;
          quat.premultiply(this.q1.setFromEuler(new THREE.Euler(-0.35 * away, 0, 0.35 * away)));
        }
      }
      // Family follow-through after contact: blades flick out, thrusts and
      // stabs twist free, heavy heads drop with their weight.
      const after = smooth(w.contactTime + 0.04, w.contactTime + 0.22, w.swingT) * (1 - smooth(0.78, 1, w.swingT));
      if (after > 0) {
        const fam = this.toolFamily();
        if (fam === 'slash') quat.premultiply(this.q1.setFromEuler(new THREE.Euler(0, -0.2 * after, 0.25 * after)));
        else if (fam === 'stab') quat.premultiply(this.q1.setFromEuler(new THREE.Euler(0, 0, 0.5 * after)));
        else if (fam === 'smash') pos.y -= 0.05 * after;
      }
      // Sway fades out around the contact beat so the strike lands on the
      // crosshair ray (the hit is raycast from the eye).
      swayW = smooth(0.06, 0.22, Math.abs(w.swingT - w.contactTime));
    } else {
      const r = tool?.rest ?? (this.kind === 'item'
        ? [0, 0.16, -0.2, -0.36, -0.1, 0.5, -0.85, 0, 0.6, 0.4] as ToolKey
        : swing.keys[0]);
      pos.set(r[1], r[2], r[3]);
      toolQuat(new THREE.Vector3(r[4], r[5], r[6]), new THREE.Vector3(r[7], r[8], r[9]), quat);
      // Gathering can end anywhere along the arc, including on depletion.
      // Ease from that authored pose to carry before adding live look/bob.
      if (harvesting) {
        this.harvestReturn = this.harvestT === 0 ? 1 : Math.min(1, this.harvestReturn + dt / 0.18);
        this.harvestT = (this.harvestT + dt * 1.1) % 1;
      } else this.harvestReturn = Math.max(0, this.harvestReturn - dt / 0.18);
      if (this.harvestReturn > 0) {
        const from = new THREE.Vector3(), rot = new THREE.Quaternion();
        sampleSwing(swing, this.harvestT, from, rot);
        const k = smooth(0, 1, this.harvestReturn);
        pos.lerp(from, k);
        quat.slerp(rot, k);
      } else this.harvestT = 0;
    }
    // Sprint: tool lowered and tucked.
    if (this.sprintT > 0.001) {
      pos.add(new THREE.Vector3(0.02, -0.06, 0.05).multiplyScalar(this.sprintT));
      quat.premultiply(this.q1.setFromEuler(new THREE.Euler(-0.35 * this.sprintT, 0.2 * this.sprintT, 0)));
    }
    pos.addScaledVector(swayPos, swayW);
    quat.premultiply(this.q1.setFromEuler(new THREE.Euler(swayRot.x * swayW, swayRot.y * swayW, swayRot.z * swayW)));
    held.position.copy(pos);
    held.quaternion.copy(quat);
    held.updateMatrixWorld(true);
    const body = this.body;
    if (!body) return;
    body.reset();
    const gq = held.getWorldQuaternion(new THREE.Quaternion());
    const dirG = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(gq);
    body.setFingers('r', tool?.fingers ?? 'wrap', 1);
    const isItem = this.kind === 'item';
    body.solve('r', new THREE.Vector3(0, 0, 0).applyMatrix4(held.matrixWorld),
      isItem ? dirG(0, 0, -1) : dirG(0, 0, -1), isItem ? dirG(-1, 0, 0) : dirG(1, 0, 0),
      new THREE.Vector3(0.6, -0.6, 0.3).applyMatrix4(this.camToWorld));
    const gl = this.sockets.grip_l;
    if (tool?.twoHanded && gl) {
      body.setFingers('l', 'wrap', 1);
      body.solve('l', gl.getWorldPosition(new THREE.Vector3()), dirG(0, 0, -1), dirG(-1, 0, 0),
        new THREE.Vector3(-0.6, -0.7, 0.2).applyMatrix4(this.camToWorld));
    } else {
      body.setFingers('l', 'relaxed', 1);
      body.lower('l', this.camToWorld);
    }
  }

  /** Swing family of the held tool (presentation only). */
  toolFamily(): 'slash' | 'stab' | 'smash' | 'chop' {
    const id = this.heldId ?? '';
    if (id === 'machete' || id === 'katana') return 'slash';
    if (id === 'knife' || id === 'spear') return 'stab';
    if (id === 'sledge' || id === 'battleaxe' || id === 'rock') return 'smash';
    return 'chop';
  }

  /** Locomotion carry family of the held item (presentation only). */
  locoFamily(): LocoFamily {
    if (this.kind === 'gun') {
      const c = this.gun?.cls;
      return c === 'pistol' ? 'pistol' : c === 'smg' ? 'smg' : c === 'rifle' ? 'rifle' : 'long';
    }
    if (this.kind === 'bow') return 'bow';
    if (this.kind === 'tool') return this.toolFamily();
    return 'item';
  }

  /** Airborne left-hand reach toward a ledge. Runs after the item pose so
   *  the right hand and the selected item keep their state. */
  private applyClimbReach(w: Weapon | null, harvesting: boolean): void {
    if (this.vaultT < 1 && this.body && !(w && (w.reloading || w.swinging || w.drawing))) {
      // Plant low and forward, then push down past the hips.
      const t = this.vaultT;
      const plant = smooth(0, 0.3, t) * (1 - smooth(0.65, 1, t));
      const push = smooth(0.25, 0.7, t);
      // A high ledge is grabbed above the eyes and pulled down to the chest
      // before the push; a low one is planted straight away.
      const hi = this.vaultHigh;
      const grab = hi * (1 - smooth(0.15, 0.5, t));
      this.body.setFingers('l', grab > 0.3 ? 'wrap' : 'flat', plant);
      this.body.solve('l',
        new THREE.Vector3(-0.2 + 0.04 * grab, -0.34 + 0.1 * plant - 0.14 * push + 0.5 * grab, -0.42 + 0.16 * push - 0.08 * grab).applyMatrix4(this.camToWorld),
        new THREE.Vector3(0, 0, -1).transformDirection(this.camToWorld),
        new THREE.Vector3(0, -1, 0).transformDirection(this.camToWorld),
        new THREE.Vector3(-0.7, -0.2, 0.3).applyMatrix4(this.camToWorld));
      if (this.held) this.held.position.y -= 0.06 * plant;
      return;
    }
    if (this.climbK < 0.03 || !this.body) return;
    if (harvesting || (w && (w.reloading || w.swinging || w.drawing))) return;
    const k = this.climbK;
    this.body.setFingers('l', 'flat', k);
    this.body.solve('l',
      new THREE.Vector3(-0.17, 0.02 + 0.12 * k, -0.42 - 0.18 * k).applyMatrix4(this.camToWorld),
      new THREE.Vector3(1, 0, 0).transformDirection(this.camToWorld),
      new THREE.Vector3(0, 0, -1).transformDirection(this.camToWorld),
      new THREE.Vector3(-0.6, -0.4, 0.3).applyMatrix4(this.camToWorld));
  }

  /** Breaststroke with the free hand while the other keeps the tool. The
   *  stroke shares the scull phase so the item's sweep and the hand pull
   *  together. Two-handed tools drop to a one-hand carry in the water. */
  private applySwimStroke(): void {
    if (!this.body || this.kind === 'bow') return;
    const kt = this.treadK;
    if (kt > 0.05 && this.strokeK < 0.05) {
      // Treading in place: a slow sculling figure-eight at chest height.
      const a = this.time * 2.2;
      const from = this.body.gripWorld('l', new THREE.Vector3());
      const tgt = new THREE.Vector3(-0.2 + 0.07 * Math.sin(a), -0.3 + 0.025 * Math.sin(2 * a), -0.32)
        .applyMatrix4(this.camToWorld);
      this.body.setFingers('l', 'flat', kt);
      this.body.solve('l', from.lerp(tgt, kt),
        new THREE.Vector3(0, 0, -1).transformDirection(this.camToWorld),
        new THREE.Vector3(0.4 * Math.cos(a), -1, 0).normalize().transformDirection(this.camToWorld),
        new THREE.Vector3(-0.7, -0.3, 0.3).applyMatrix4(this.camToWorld));
      return;
    }
    const k = this.strokeK;
    if (k < 0.05 || this.kind !== 'tool' && this.kind !== 'item' && this.kind !== 'gun') return;
    const ph = (this.time * 3.4) / (Math.PI * 2);
    const c = ph - Math.floor(ph);
    // 0..0.45 pull out and back, 0.45..0.7 sweep in under the chest,
    // 0.7..1 glide forward to full reach.
    const pull = smooth(0, 0.45, c);
    const tuck = smooth(0.45, 0.7, c);
    const glide = smooth(0.7, 1, c);
    const reach = (1 - pull) * (1 - tuck) + glide;
    const x = -0.14 - 0.22 * pull * (1 - tuck);
    const y = -0.16 - 0.06 * pull + 0.06 * glide;
    const z = -0.24 - 0.3 * reach + 0.08 * pull * (1 - tuck);
    const rest = this.body.gripWorld('l', new THREE.Vector3());
    const tgt = rest.lerp(new THREE.Vector3(x, y, z).applyMatrix4(this.camToWorld), k);
    this.body.setFingers('l', 'flat', k);
    this.body.solve('l', tgt,
      new THREE.Vector3(0, 0, -1).transformDirection(this.camToWorld),
      new THREE.Vector3(0.3 * (1 - pull), -1, 0).normalize().transformDirection(this.camToWorld),
      new THREE.Vector3(-0.7, -0.3, 0.3).applyMatrix4(this.camToWorld));
  }

  // ---------------------------------------------------------------- scope

  private updateScope(dt: number, w: Weapon | null): void {
    const scoped = !!(w && w.scoped);
    const lensTarget = scoped ? smooth(0.45, 1.0, w!.ads) : 0;
    const gunTarget = scoped ? smooth(0.25, 0.65, w!.ads) : 0;
    this.scopeFade += (lensTarget - this.scopeFade) * Math.min(1, dt * 18);
    if (lensTarget === 0 && this.scopeFade < 0.001) this.scopeFade = 0;
    this.vmFade += (gunTarget - this.vmFade) * Math.min(1, dt * 24);
    if (gunTarget === 0 && this.vmFade < 0.001) this.vmFade = 0;
    if (this.vmFade < this.scopeFade) this.vmFade = this.scopeFade;
    this.scopeAmount = this.scopeFade;
    this.applyVmFade(this.vmFade);
    this.scopeEye.set(this.swayX, this.swayY, 0);
  }
}

export type { V3 };
