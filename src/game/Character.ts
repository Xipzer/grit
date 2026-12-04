import * as THREE from 'three';
import { buildItemMesh } from './Tools';
import type { Weapon } from './Weapon';

/**
 * First-person character: tactical arms + held item, positioned CoD/Battlefield
 * style — weapon close to the camera in the lower-right, hands wrapped on the
 * grips, forearms entering from the bottom of the screen (shoulders and
 * elbows sit below the frame).
 *
 * Layout (camera space, metres, eye at origin, looking down -z):
 *   - arm groups pivot at the shoulder (off-screen, below the frame) so the
 *     harvest swing arcs correctly; only the forearms are visible.
 *   - guns: held small + close (viewmodel scale 0.34-0.89), muzzle ~0.3-0.8 m
 *     ahead just right+below the crosshair, pitched so the stock butt exits the
 *     bottom of the frame — modern FPS framing where the rear face of the stock
 *     is never on screen. The gun + both hands are children of the character
 *     group (static two-handed pose); the arms are built to reach the wrists.
 *     Hands are counter-scaled back to ~real size.
 *   - tools: held in the right hand, a child of the right arm so the harvest
 *     swing carries them.
 *
 * `gender` scales the arms (female = thinner).
 */

const SLEEVE = new THREE.MeshStandardMaterial({ color: 0x33372e, roughness: 0.9 });
const GLOVE = new THREE.MeshStandardMaterial({ color: 0x20232a, roughness: 0.85 });

const GUNS = new Set(['pistol', 'rifle', 'sniper', 'shotgun', 'ak47', 'suomi', 'luger']);

/** Tier guns borrow the arms template's clips for their weapon class. */
const CLIP_ALIAS: Record<string, string> = {
  ak47: 'rifle',
  suomi: 'smg',
  luger: 'pistol',
};

/** Camera-space pose per gun: origin (grip rear-bottom) position + Euler
 *  rotation, and the local offsets of the right/left hand grips.
 *  Gun local frame: origin at grip rear-bottom, barrel along -z.
 *  handL may be null → the left arm stays relaxed (one-handed hold). */
interface GunPose {
  pos: [number, number, number];
  rot: [number, number, number];
  /** viewmodel scale: long guns are held small + close (CoD/BF6 style) so the
   *  stock butt exits the frame while the hands stay in it. Hands are
   *  counter-scaled back to ~real size. */
  scale: number;
  /** right hand, gun-local UNSCALED (wraps the trigger grip) */
  handR: [number, number, number];
  /** left hand, gun-local UNSCALED (foregrip / support), or null for one-handed */
  handL: [number, number, number] | null;
  /** left hand grips a horizontal rail (foregrip) vs a vertical grip */
  leftHorizontal: boolean;
}

// Poses solved against the real GLB geometry (origin at grip rear-bottom,
// barrel along -z): the muzzle is pinned just right+below the crosshair and the
// gun is pitched so the stock butt drops out of the bottom of the frame (or
// clips the near plane) while both hands stay in view. `pos` is the camera-space
// origin; `rot` = (pitch, yaw, 0) XYZ; `scale` shrinks the viewmodel.
const GUN_POSE: Record<string, GunPose> = {
  // Makarov: 17 cm. Short gun — the whole pistol stays in frame (butt visible
  // low-right is correct). One-handed. Muzzle pinned just right+below the
  // crosshair; barrel reads forward (not pitched at the sky).
  pistol: {
    pos: [0.0841, -0.1549, -0.3114],
    rot: [0.25, 0.4, 0],
    scale: 1.02,
    handR: [0.0, 0.03, -0.06],
    handL: null,
    leftHorizontal: false,
  },
  // M4A1: 86 cm. Muzzle near the crosshair, stock clipped at the bottom-right.
  // Moderate pitch so the barrel reads forward.
  rifle: {
    pos: [0.1443, -0.1963, -0.3708],
    rot: [0.4, 0.28, 0],
    scale: 0.5,
    handR: [0.0, 0.1, -0.09],
    handL: [0.0, 0.15, -0.5],
    leftHorizontal: true,
  },
  // Sniper: 112 cm. Muzzle near the crosshair; long body runs to the
  // bottom-right. Left hand cradles the fore-end.
  sniper: {
    pos: [0.1566, -0.1984, -0.4633],
    rot: [0.5, 0.26, 0],
    scale: 0.5,
    handR: [0.0, 0.07, -0.13],
    handL: [0.0, 0.13, -0.66],
    leftHorizontal: true,
  },
  // Shotgun: 122 cm (longest). Muzzle near the crosshair, long barrel to the
  // bottom-right.
  shotgun: {
    pos: [0.1667, -0.2331, -0.3307],
    rot: [0.5, 0.28, 0],
    scale: 0.42,
    handR: [0.0, 0.1, -0.06],
    handL: [0.0, 0.12, -0.55],
    leftHorizontal: true,
  },
};

/** Tool grip offsets (item-local, origin at handle butt, handle along -z).
 *  The bow's origin is already on the grip, so its offset is 0. */
const TOOL_GRIP: Record<string, number> = {
  stone_hatchet: 0.1,
  metal_hatchet: 0.1,
  stone_pickaxe: 0.12,
  metal_pickaxe: 0.12,
  machete: 0.11,
  spear: 0.3,
  bow: 0,
  rock: 0.05,
  knife: 0.06,
  fireaxe: 0.1,
  katana: 0.12,
  sledge: 0.12,
  battleaxe: 0.12,
};

/** Muzzle offset in gun-local (unscaled) space, per gun. The GLB barrel runs
 *  along -z from the grip origin, so the muzzle is a fixed distance down -z. */
const MUZZLE_LOCAL: Record<string, [number, number, number]> = {
  // Muzzle face in gun-local (unscaled) space, from the GLB geometry probe
  // (barrel front). Used for the projectile origin and the ADS centre shift.
  pistol: [0.005, 0.048, -0.1305],
  rifle: [0, 0.039, -0.5355],
  sniper: [0, 0.016, -0.5245],
  shotgun: [0, -0.069, -0.4055],
  // Tier guns: normalized-space barrel tip (grip at origin, barrel -z).
  ak47: [-0.0025, 0.2211, -0.8765],
  suomi: [-0.0043, 0.1749, -0.8749],
  luger: [0.0284, 0.1416, -0.2938],
};

// ---- Animated arms (Godot FPS template, MIT) --------------------------------
// The arms scene root carries the hip/ADS pose (the template applies it to the
// scene root, not the skeleton's root bone). The fire/reload clips animate the
// bones on top of that. Guns are parented into the right hand with a fixed
// local transform tuned at the ADS pose, so the muzzle sits on the crosshair
// when aiming and sweeps to the "slightly below-right" hip look automatically.
const HIP_POS = new THREE.Vector3(0.15, -0.1, -0.25);
const HIP_QUAT = new THREE.Quaternion(-0.04358, -0.04358, 0.0019, 0.9981);
const ADS_POS = new THREE.Vector3(0, 0, 0);
const ADS_QUAT = new THREE.Quaternion(); // identity
/** Gun local transform in the handR frame (tuned at the ADS pose). */
const ARM_GUN_LOCAL: Record<string, { pos: [number, number, number]; quat: [number, number, number, number] }> = {
  pistol: { pos: [-0.0002, 0.01, -0.045], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
  rifle: { pos: [0.0075, 0.065, -0.0936], quat: [0.7744, -0.0445, -0.0362, 0.6301] },
  sniper: { pos: [-0.0008, 0.05, -0.105], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
  shotgun: { pos: [0.0034, 0.0298, -0.095], quat: [0.7059, -0.0405, -0.0405, 0.7059] },
  // Tier guns: grip placed at the approved gun's on-screen hold point.
  ak47: { pos: [0.0075, 0.065, -0.0936], quat: [0.7744, -0.0445, -0.0362, 0.6301] },
  suomi: { pos: [0.0224, -0.0677, -0.0694], quat: [0.7368, 0.0056, 0.0052, 0.6761] },
  luger: { pos: [-0.0002, 0.01, -0.045], quat: [0.7071, 0.0054, 0.0054, 0.7071] },
};
const X_AXIS = new THREE.Vector3(1, 0, 0);

/** Shoulders sit below the bottom of the frame so only forearms show. */
const SHOULDER_R = new THREE.Vector3(0.3, -0.52, -0.05);
const SHOULDER_L = new THREE.Vector3(-0.3, -0.52, -0.05);
/** Wrist targets (camera space) for tools and the relaxed pose. */
const WRIST_TOOL = new THREE.Vector3(0.26, -0.32, -0.42);
const RELAXED_R = new THREE.Vector3(0.24, -0.36, -0.36);
const RELAXED_L = new THREE.Vector3(-0.22, -0.38, -0.32);

function shadowed<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => {
    if (c instanceof THREE.Mesh) c.castShadow = true;
  });
  return o;
}

/** Tapered limb segment between two points (cylinder + joint spheres). */
function limb(
  from: THREE.Vector3,
  to: THREE.Vector3,
  r1: number,
  r2: number,
  mat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const dir = to.clone().sub(from);
  const len = Math.max(0.001, dir.length());
  const mid = from.clone().add(to).multiplyScalar(0.5);
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, 10), mat);
  cyl.position.copy(mid);
  cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  g.add(cyl);
  const j1 = new THREE.Mesh(new THREE.SphereGeometry(r1, 10, 8), mat);
  j1.position.copy(from);
  const j2 = new THREE.Mesh(new THREE.SphereGeometry(r2, 10, 8), mat);
  j2.position.copy(to);
  g.add(j1, j2);
  return shadowed(g);
}

/**
 * Procedural hand: palm + four wrapping fingers + thumb, all in a dark
 * tactical glove so it reads as a clean silhouette. The origin sits ON the
 * grip centre; the palm encloses the near side and the fingers curl around
 * the far side so they show past the grip's outline.
 *
 * `axis`: 'vertical' wraps an upright grip (palm on the +z / camera side,
 * fingers stacked along y curling to -z); 'horizontal' wraps a rail along z
 * (palm on top, fingers side-by-side curling under the front).
 */
function buildHand(side: 1 | -1, axis: 'vertical' | 'horizontal'): THREE.Group {
  const g = new THREE.Group();
  if (axis === 'vertical') {
    // Palm on the near (+z) side of the grip.
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.075, 0.024), GLOVE);
    palm.position.set(0, 0.004, 0.015);
    g.add(palm);
    // Four fingers stacked along y, each curling from the palm around the
    // far (-z) side of the grip.
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.032, 4, 8), GLOVE);
      f.position.set(0, 0.026 - i * 0.017, -0.008);
      f.rotation.x = 1.85;
      g.add(f);
    }
    // Thumb up the near-left side (right hand) / near-right (left hand).
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.038, 4, 8), GLOVE);
    thumb.position.set(-side * 0.03, 0.02, 0.012);
    thumb.rotation.z = -side * 0.18;
    g.add(thumb);
  } else {
    // Palm on top of the rail.
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.07), GLOVE);
    palm.position.set(0, 0.013, 0);
    g.add(palm);
    // Four fingers side-by-side along x, curling under the front of the rail.
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.03, 4, 8), GLOVE);
      f.position.set((i - 1.5) * 0.013, -0.012, -0.018);
      f.rotation.x = 1.5;
      g.add(f);
    }
    // Thumb along the side, pointing forward.
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.036, 4, 8), GLOVE);
    thumb.position.set(-side * 0.03, 0.006, -0.02);
    thumb.rotation.x = 1.57;
    g.add(thumb);
  }
  return shadowed(g);
}

export class Character {
  readonly group = new THREE.Group();
  /** Viewmodel animation node: guns (with hands) are children of the rig so
   *  recoil / reload / ADS / sway move the weapon as a unit. Tools stay
   *  children of the right arm so the harvest swing carries them. */
  readonly rig = new THREE.Group();

  private rightArm: THREE.Group;
  private leftArm: THREE.Group;
  private limbsR = new THREE.Group();
  private limbsL = new THREE.Group();
  private held: THREE.Object3D | null = null;
  private heldId: string | null = null;
  private heldIsGun = false;
  /** Camera-space shift that centres the muzzle on the crosshair (ADS). */
  private adsShift = new THREE.Vector3();
  private swing = 0; // 0..1 harvest swing phase
  private bobT = 0;
  private thin: number;
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private q1 = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();

  // ---- animated arms (Godot FPS template, MIT) ---------------------------
  private armsRoot: THREE.Object3D | null = null;
  private armsMixer: THREE.AnimationMixer | null = null;
  private armsClips: Map<string, THREE.AnimationClip> = new Map();
  private fireAction: THREE.AnimationAction | null = null;
  private reloadAction: THREE.AnimationAction | null = null;

  constructor(
    gender: 'm' | 'f',
    arms?: { scene: THREE.Object3D; clips: THREE.AnimationClip[] },
  ) {
    this.thin = gender === 'f' ? 0.82 : 1;
    this.rightArm = new THREE.Group();
    this.rightArm.position.copy(SHOULDER_R);
    this.leftArm = new THREE.Group();
    this.leftArm.position.copy(SHOULDER_L);
    this.rightArm.add(this.limbsR);
    this.leftArm.add(this.limbsL);
    this.group.add(this.rig, this.rightArm, this.leftArm);
    if (arms) this.setupArms(arms);
    this.rebuildArms();
  }

  /**
   * Clone the arms scene into the character group, rebind the skeleton to the
   * cloned bones, hide the placeholder weapon + ammo meshes, and set up the
   * animation mixer. The scene root carries the hip/ADS pose; the clips
   * animate the bones on top of it.
   */
  private setupArms(arms: { scene: THREE.Object3D; clips: THREE.AnimationClip[] }): void {
    const root = arms.scene.clone(true);
    // Hide every mesh except the SkinnedMesh body: the placeholder weapon and
    // ammo meshes are siblings of the hand bones and would otherwise show.
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name !== 'fps_arms_extended') o.visible = false;
    });
    // scene.clone(true) keeps the ORIGINAL skeleton's bones; rebind to the
    // cloned bones or the skin renders at the rest pose (behind the camera).
    const sm = root.getObjectByName('fps_arms_extended') as THREE.SkinnedMesh | null;
    if (sm) {
      const bones = sm.skeleton.bones.map(
        (b) => root.getObjectByName(b.name) as THREE.Bone,
      );
      sm.bind(new THREE.Skeleton(bones), new THREE.Matrix4());
      sm.frustumCulled = false;
    }
    root.scale.setScalar(this.thin);
    root.visible = false; // shown when a gun is held
    this.group.add(root);
    this.armsRoot = root;
    this.armsMixer = new THREE.AnimationMixer(root);
    for (const c of arms.clips) this.armsClips.set(c.name, c);
    this.armsMixer.addEventListener('finished', (e) => {
      // Reload clip finished: blend back to the ready (idle) frame.
      if (e.action === this.reloadAction) this.setArmsIdle();
    });
  }

  /** (Re)build the arm meshes reaching for the current held item.
   *  Arm meshes live in arm-local space (shoulder at origin). Only the
   *  limb groups are cleared — held tools/hands survive. */
  private rebuildArms(): void {
    this.limbsR.clear();
    this.limbsL.clear();

    const t = this.thin;
    // Wrist targets in camera space.
    let wristR = RELAXED_R.clone();
    let wristL = RELAXED_L.clone();
    if (this.heldIsGun && this.held) {
      const pose = GUN_POSE[this.heldId!];
      if (pose) {
        const q = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
        );
        const p = new THREE.Vector3(...pose.pos);
        // Hands are children of the (scaled) gun, so their camera-space position
        // is the scaled local offset rotated by the gun quaternion.
        wristR = p
          .clone()
          .add(new THREE.Vector3(...pose.handR).multiplyScalar(pose.scale).applyQuaternion(q));
        wristL = pose.handL
          ? p
              .clone()
              .add(new THREE.Vector3(...pose.handL).multiplyScalar(pose.scale).applyQuaternion(q))
          : RELAXED_L.clone();
      }
    } else if (this.held) {
      wristR = WRIST_TOOL.clone();
    }

    // Elbows: midpoint pushed down/back (elbows point down, off-screen).
    const elbowR = wristR
      .clone()
      .add(SHOULDER_R)
      .multiplyScalar(0.5)
      .add(new THREE.Vector3(0.06 * t, -0.12 * t, 0.05));
    const elbowL = wristL
      .clone()
      .add(SHOULDER_L)
      .multiplyScalar(0.5)
      .add(new THREE.Vector3(-0.06 * t, -0.12 * t, 0.05));

    const r1 = 0.04 * t; // upper-arm radius (sleeve, mostly off-screen)
    const r2 = 0.026 * t; // elbow
    const r3 = 0.019 * t; // wrist
    this.limbsR.add(
      limb(new THREE.Vector3(0, 0, 0), elbowR.clone().sub(SHOULDER_R), r1, r2, SLEEVE),
      limb(elbowR.clone().sub(SHOULDER_R), wristR.clone().sub(SHOULDER_R), r2, r3, SLEEVE),
    );
    this.limbsL.add(
      limb(new THREE.Vector3(0, 0, 0), elbowL.clone().sub(SHOULDER_L), r1, r2, SLEEVE),
      limb(elbowL.clone().sub(SHOULDER_L), wristL.clone().sub(SHOULDER_L), r2, r3, SLEEVE),
    );
    // Wrist cuffs: short cylinders along the forearm, just before the wrist,
    // so they read as a sleeve opening rather than a ball on the hand.
    this.limbsR.add(this.cuff(elbowR, wristR, SHOULDER_R, r3));
    this.limbsL.add(this.cuff(elbowL, wristL, SHOULDER_L, r3));

    // Relaxed hands when nothing is held.
    if (!this.held) {
      const handR = buildHand(1, 'vertical');
      handR.position.copy(wristR.clone().sub(SHOULDER_R));
      handR.rotation.x = 0.5;
      const handL = buildHand(-1, 'vertical');
      handL.position.copy(wristL.clone().sub(SHOULDER_L));
      handL.rotation.x = 0.5;
      this.limbsR.add(handR);
      this.limbsL.add(handL);
    }
  }

  /** Sleeve cuff: a cylinder oriented along the forearm near the wrist. */
  private cuff(
    elbow: THREE.Vector3,
    wrist: THREE.Vector3,
    shoulder: THREE.Vector3,
    r3: number,
  ): THREE.Group {
    const g = new THREE.Group();
    const dir = wrist.clone().sub(elbow);
    // Place the cuff 85% of the way from elbow to wrist.
    const pos = elbow.clone().add(dir.multiplyScalar(0.85));
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r3 * 1.25, r3 * 1.35, 0.045, 10), SLEEVE);
    cyl.position.copy(pos.sub(shoulder));
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    g.add(cyl);
    return shadowed(g);
  }

  /** Show the held item (or hide it). */
  setHeld(id: string | null): void {
    if (id === this.heldId) return;
    this.heldId = id;
    if (this.held) {
      this.held.parent?.remove(this.held);
      this.held.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
      });
      this.held = null;
    }
    this.heldIsGun = false;
    this.adsShift.set(0, 0, 0);
    // Reset the rig so a swap never inherits recoil/reload offsets.
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    const isGun = !!id && GUNS.has(id);
    const useArms = isGun && this.armsRoot != null;
    // Animated arms for guns, procedural arms for everything else.
    if (this.armsRoot) this.armsRoot.visible = useArms;
    this.rightArm.visible = !useArms;
    this.leftArm.visible = !useArms;
    this.rig.visible = isGun && !useArms;
    let armedGun = false;
    if (id) {
      const m = buildItemMesh(id);
      if (m) {
        this.held = m;
        if (isGun) {
          this.heldIsGun = true;
          if (useArms) {
            // Parent the gun (real size) into the right hand with the
            // ADS-tuned local transform: muzzle on the crosshair when aiming,
            // "slightly below-right" hip look otherwise (the hand carries it).
            const local = ARM_GUN_LOCAL[id];
            const hand = this.armsRoot!.getObjectByName('handR');
            if (hand) {
              m.position.set(local.pos[0], local.pos[1], local.pos[2]);
              m.quaternion.set(local.quat[0], local.quat[1], local.quat[2], local.quat[3]);
              m.scale.setScalar(1.0);
              hand.add(m);
              armedGun = true;
            }
          } else {
            // Procedural fallback (no animated arms loaded).
            const pose = GUN_POSE[id];
            m.position.set(...pose.pos);
            m.rotation.set(...pose.rot);
            m.scale.setScalar(pose.scale);
            // Hands wrap the grips — children of the gun so they stay put.
            const handScale = 1 / pose.scale;
            const handR = buildHand(1, 'vertical');
            handR.position.set(...pose.handR);
            handR.scale.setScalar(handScale);
            m.add(handR);
            if (pose.handL) {
              const handL = buildHand(-1, pose.leftHorizontal ? 'horizontal' : 'vertical');
              handL.position.set(...pose.handL);
              handL.scale.setScalar(handScale);
              m.add(handL);
            }
            this.rig.add(m);
            // ADS target: the camera-space muzzle position, so the rig shift
            // (-x, -y) centres the muzzle on the crosshair when ads = 1.
            const q = new THREE.Quaternion().setFromEuler(
              new THREE.Euler(pose.rot[0], pose.rot[1], pose.rot[2]),
            );
            const ml = MUZZLE_LOCAL[id] ?? [0, 0, -0.5];
            this.v1.set(ml[0], ml[1], ml[2]).multiplyScalar(pose.scale).applyQuaternion(q);
            this.v2.set(pose.pos[0], pose.pos[1], pose.pos[2]).add(this.v1);
            this.adsShift.set(-this.v2.x, -this.v2.y, 0);
          }
        } else {
          // Tool/rock: held in the right hand, a child of the right arm so
          // the harvest swing carries it. The grip point (gripZ ahead of
          // the handle butt) lands on the wrist.
          const gripZ = TOOL_GRIP[id] ?? 0.12;
          const wristLocal = WRIST_TOOL.clone().sub(SHOULDER_R);
          m.position.copy(wristLocal);
          m.position.z += gripZ;
          m.rotation.x = -0.15;
          // Hand is a child of the tool so it is removed with it; its local
          // offset (-gripZ) lands it back on the wrist.
          const handR = buildHand(1, 'vertical');
          handR.position.set(0, 0, -gripZ);
          m.add(handR);
          this.rightArm.add(m);
        }
      }
    }
    if (armedGun) this.setupArmsForGun(id!);
    this.rebuildArms();
  }

  /**
   * Prepare the animated arms for a gun: pose the arms at the clip's ready
   * frame and (re)create the fire/reload actions. The previous gun's actions
   * are hard-cut (weight 0) so the bones never snap back to the bind pose.
   */
  private setupArmsForGun(id: string): void {
    const mixer = this.armsMixer!;
    const oldFire = this.fireAction;
    const oldReload = this.reloadAction;
    this.fireAction = null;
    this.reloadAction = null;
    // Tier guns reuse the template's proven clips for their weapon class.
    const clipId = CLIP_ALIAS[id] ?? id;
    const fireClip = this.armsClips.get(`${clipId}_fire`);
    const reloadClip = this.armsClips.get(`${clipId}_reload`);
    if (fireClip) {
      const fa = mixer.clipAction(fireClip);
      fa.setLoop(THREE.LoopOnce, 1);
      fa.clampWhenFinished = true;
      fa.reset().play();
      fa.paused = true;
      fa.time = 0;
      fa.setEffectiveWeight(1);
      this.fireAction = fa;
    }
    if (reloadClip) {
      const ra = mixer.clipAction(reloadClip);
      ra.setLoop(THREE.LoopOnce, 1);
      ra.clampWhenFinished = true;
      ra.setEffectiveWeight(0);
      this.reloadAction = ra;
    }
    if (oldFire && oldFire !== this.fireAction) oldFire.setEffectiveWeight(0);
    if (oldReload && oldReload !== this.reloadAction) oldReload.setEffectiveWeight(0);
  }

  /** Play the fire clip (wired to Weapon.onShot). Auto weapons outpace the
   *  clip, so only restart it once it has finished. */
  playFire(): void {
    const fa = this.fireAction;
    if (!fa || !this.armsRoot?.visible) return;
    if (!fa.isRunning()) {
      fa.reset().play();
      fa.setEffectiveWeight(1);
    }
  }

  /** Play the reload clip (wired to Weapon.onReloadStart). */
  playReload(): void {
    const ra = this.reloadAction;
    if (!ra || !this.armsRoot?.visible) return;
    ra.reset().play();
    ra.setEffectiveWeight(1);
    if (this.fireAction) this.fireAction.setEffectiveWeight(0);
  }

  /** Return the arms to the ready (idle) frame. */
  private setArmsIdle(): void {
    const fa = this.fireAction;
    if (!fa) return;
    fa.reset().play();
    fa.paused = true;
    fa.time = 0;
    fa.setEffectiveWeight(1);
    if (this.reloadAction) this.reloadAction.setEffectiveWeight(0);
  }

  /**
   * World-space muzzle position (guns) — the projectile origin.
   * The caller must have updated the camera's matrix world first.
   */
  muzzleWorld(out: THREE.Vector3): boolean {
    if (!this.heldIsGun || !this.held || !this.heldId) return false;
    const ml = MUZZLE_LOCAL[this.heldId];
    if (!ml) return false;
    this.held.updateWorldMatrix(true, false);
    out.set(ml[0], ml[1], ml[2]).applyMatrix4(this.held.matrixWorld);
    return true;
  }

  /**
   * World-space bow nock position (the arrow origin while drawing).
   * The nock rests on the string and is pulled back toward the face.
   */
  bowNockWorld(out: THREE.Vector3, draw: number): boolean {
    if (this.heldId !== 'bow' || !this.held) return false;
    const ud = this.held.userData;
    if (!ud.bow) return false;
    this.held.updateWorldMatrix(true, false);
    out.copy(ud.nockRest as THREE.Vector3).lerp(ud.nockDraw as THREE.Vector3, draw);
    out.applyMatrix4(this.held.matrixWorld);
    return true;
  }

  /**
   * Animate: walk bob, harvest swing, and weapon viewmodel motion
   * (recoil kick, reload dip, ADS blend, sway, bow draw, melee swing).
   * @param harvesting true while the player is actively chopping/mining.
   * @param weapon the held weapon's state machine (null for tools/food).
   */
  update(dt: number, moving: boolean, harvesting: boolean, weapon: Weapon | null): void {
    const w = weapon && weapon.id === this.heldId ? weapon : null;

    // ---- viewmodel: recoil + ADS + sway ----------------------------------
    if (this.heldIsGun && this.armsRoot && this.armsRoot.visible) {
      // Animated arms: the scene root carries the hip<->ADS blend (the
      // template applies it to the root, not the skeleton). Recoil kicks the
      // root back + up; the fire/reload clips animate the bones on top.
      const ads = w?.ads ?? 0;
      const recoil = w?.recoil ?? 0;
      this.armsMixer!.update(dt);
      this.v1.lerpVectors(HIP_POS, ADS_POS, ads);
      this.armsRoot.position.copy(this.v1);
      this.armsRoot.position.z += recoil * 0.055;
      this.q1.slerpQuaternions(HIP_QUAT, ADS_QUAT, ads);
      this.q2.setFromAxisAngle(X_AXIS, recoil * 0.1);
      this.armsRoot.quaternion.copy(this.q1).multiply(this.q2);
      if (w) {
        w.sway(this.v2);
        this.armsRoot.position.x += this.v2.x;
        this.armsRoot.position.y += this.v2.y;
      }
      // Keep the (hidden) procedural rig at rest.
      this.rig.position.multiplyScalar(0.8);
      this.rig.rotation.x *= 0.8;
      this.rig.rotation.z *= 0.8;
    } else if (this.heldIsGun && w) {
      // Procedural gun (no animated arms): the old rig offsets.
      const dip = Math.sin(w.reloadPhase * Math.PI);
      this.rig.position.set(
        w.ads * this.adsShift.x,
        w.ads * this.adsShift.y - dip * 0.14,
        w.recoil * 0.055,
      );
      this.rig.rotation.set(
        w.recoil * 0.1 + dip * 0.18,
        0,
        dip * 0.3,
      );
      w.sway(this.v1);
      this.rig.position.x += this.v1.x;
      this.rig.position.y += this.v1.y;
    } else {
      this.rig.position.multiplyScalar(0.8);
      this.rig.rotation.x *= 0.8;
      this.rig.rotation.z *= 0.8;
    }

    // Arms follow the rig with a lag so the hands stay near the grips.
    const follow = 0.7;
    this.rightArm.position.set(
      SHOULDER_R.x + this.rig.position.x * follow,
      SHOULDER_R.y + this.rig.position.y * follow,
      SHOULDER_R.z + this.rig.position.z * follow,
    );
    this.leftArm.position.set(
      SHOULDER_L.x + this.rig.position.x * follow,
      SHOULDER_L.y + this.rig.position.y * follow,
      SHOULDER_L.z + this.rig.position.z * follow,
    );

    // ---- right arm: harvest swing / melee whiff / bow draw pull ----------
    if (harvesting && !this.heldIsGun) {
      // Continuous time-based harvest swing (pacing unchanged).
      this.swing += dt * 2.2;
      const s = Math.sin(this.swing * Math.PI);
      this.rightArm.rotation.x = -0.9 * s;
      this.rightArm.rotation.z = 0.25 * s;
    } else if (w && w.swingT > 0 && w.kind === 'melee') {
      // Punchy one-shot melee swing (whiff or creature hit) — spear,
      // rock, hatchets, pickaxes, machete.
      const s = Math.sin(w.swingT * Math.PI);
      this.rightArm.rotation.x = -1.15 * s;
      this.rightArm.rotation.z = 0.35 * s;
    } else if (w && w.id === 'bow' && w.drawT > 0) {
      // Draw: the arm pulls the string back slightly.
      this.rightArm.rotation.x = -0.12 * w.drawT;
      this.rightArm.rotation.z = 0;
    } else {
      this.rightArm.rotation.x *= 0.85;
      this.rightArm.rotation.z *= 0.85;
    }

    // ---- bow string + nocked arrow (local to the bow mesh) ---------------
    if (this.heldId === 'bow' && this.held) {
      const ud = this.held.userData;
      if (ud.bow) {
        const draw = w?.drawT ?? 0;
        const tips = ud.tips as THREE.Vector3[];
        const nock = this.v2
          .copy(ud.nockRest as THREE.Vector3)
          .lerp(ud.nockDraw as THREE.Vector3, draw);
        const pos = (ud.string as THREE.Line).geometry.getAttribute(
          'position',
        ) as THREE.BufferAttribute;
        pos.setXYZ(0, tips[0].x, tips[0].y, tips[0].z);
        pos.setXYZ(1, nock.x, nock.y, nock.z);
        pos.setXYZ(2, tips[1].x, tips[1].y, tips[1].z);
        pos.needsUpdate = true;
        const arrow = ud.arrow as THREE.Group;
        arrow.visible = draw > 0.02;
        arrow.position.copy(nock);
      }
    }

    // ---- walk bob + idle breathing ---------------------------------------
    if (moving) this.bobT += dt * 7;
    const bob = moving ? Math.sin(this.bobT) * 0.012 : 0;
    this.group.position.y = bob;
    // Subtle idle sway on the left arm (breathing).
    this.leftArm.rotation.x = Math.sin(this.bobT * 0.5) * 0.008;
  }
}
