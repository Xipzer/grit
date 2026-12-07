import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { viewmodelEnv } from './materials';

/**
 * Rigged first-person body (Quaternius Universal Animation Library mannequin,
 * CC0; head, neck and legs stripped by tools/build-fp-body.py, jacket + glove
 * materials split by bone weight). The body hangs in camera space with the
 * eye at the camera origin; every frame both arms are solved with analytic
 * two-bone IK onto grip targets supplied by the viewmodel controller, the
 * hands are oriented to the grip frame and the fingers curl into a per-grip
 * pose. All first-person motion (idle, walk, fire, reload, melee, bow) is
 * driven through these targets, so hands always stay on the weapon.
 *
 * Grip frame convention (camera or held-item space):
 *   `across` = direction from the pinky knuckle to the index knuckle,
 *   `palm`   = palm normal, pointing from the palm INTO the held object.
 * The finger direction follows from the hand's chirality.
 */

export type Side = 'r' | 'l';

/** Finger curl per joint (radians): index, middle, ring, pinky, then thumb. */
export interface FingerPose {
  f: [number, number, number][];
  t: [number, number, number];
}

const wrap = (a: number, b: number, c: number): [number, number, number] => [a, b, c];
export const FINGER_POSES: Record<string, FingerPose> = {
  relaxed: { f: [wrap(0.25, 0.35, 0.2), wrap(0.3, 0.4, 0.25), wrap(0.35, 0.45, 0.3), wrap(0.4, 0.5, 0.3)], t: [0.1, 0.15, 0.1] },
  /** Power grip on a ~3.5 cm handle. */
  wrap: { f: [wrap(1.05, 1.25, 0.75), wrap(1.15, 1.3, 0.8), wrap(1.2, 1.3, 0.8), wrap(1.25, 1.3, 0.8)], t: [0.55, 0.45, 0.35] },
  /** Pistol grip with the index straight along the frame / on the trigger. */
  trigger: { f: [wrap(0.65, 0.75, 0.35), wrap(1.15, 1.3, 0.8), wrap(1.2, 1.3, 0.8), wrap(1.25, 1.3, 0.8)], t: [0.45, 0.35, 0.25] },
  /** Support hand under a handguard: fingers wrap up the far side. */
  foregrip: { f: [wrap(0.75, 0.9, 0.5), wrap(0.8, 0.95, 0.55), wrap(0.85, 1.0, 0.55), wrap(0.9, 1.0, 0.55)], t: [0.3, 0.2, 0.15] },
  /** Holding a magazine / shell / small object. */
  pinch: { f: [wrap(0.7, 0.8, 0.45), wrap(0.8, 0.9, 0.5), wrap(0.95, 1.0, 0.6), wrap(1.05, 1.1, 0.65)], t: [0.45, 0.35, 0.3] },
  /** Hooking a bowstring (Mediterranean draw). */
  draw: { f: [wrap(0.45, 1.05, 0.55), wrap(0.5, 1.1, 0.6), wrap(0.55, 1.1, 0.6), wrap(1.3, 1.4, 0.9)], t: [0.75, 0.6, 0.4] },
  /** Open flat hand pressing / slapping (bolt, charging handle). */
  flat: { f: [wrap(0.1, 0.1, 0.05), wrap(0.1, 0.1, 0.05), wrap(0.12, 0.12, 0.06), wrap(0.15, 0.15, 0.08)], t: [0.05, 0.05, 0.05] },
};

const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky', 'thumb'] as const;

/** Warm, slightly waxy skin for the bare first-person hand. */
function skinMaterial(): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    name: 'fp_skin',
    color: 0xcf9577,
    roughness: 0.52,
    metalness: 0,
    sheen: 0.5,
    sheenColor: new THREE.Color(0xffc7ae),
    sheenRoughness: 0.7,
    clearcoat: 0.07,
    clearcoatRoughness: 0.6,
    envMap: viewmodelEnv(),
    envMapIntensity: 0.45,
  });
}

interface Arm {
  forearmOffset: THREE.Vector3;
  handOffset: THREE.Vector3;
  /** Hand-local palm normal (points from the palm into the grip). */
  palmLocal: THREE.Vector3;
  clav: THREE.Bone;
  upper: THREE.Bone;
  lower: THREE.Bone;
  hand: THREE.Bone;
  /** [finger][joint] bones (index, middle, ring, pinky, thumb). */
  fingers: THREE.Bone[][];
  /** Curl axis per finger joint, in that bone's local frame. */
  curlAxis: THREE.Vector3[][];
  /** Hand-local finger dir / across / palm normal at bind. */
  basisInv: THREE.Quaternion;
  /** +1 / -1: finger = k * cross(across, palm). */
  k: number;
  /** Hand-local offset from the wrist (hand bone) to the grip centre. */
  gripOffset: THREE.Vector3;
  /** Current finger pose (blended per frame). */
  pose: FingerPose;
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();

function basisQuat(f: THREE.Vector3, a: THREE.Vector3, n: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  // Columns (f, a, n) may be left-handed: fold the handedness into the third
  // column so the matrix is a proper rotation, consistently for bind + target.
  _v4.crossVectors(f, a);
  const s = _v4.dot(n) >= 0 ? 1 : -1;
  _m1.makeBasis(f, a, _v4.copy(n).multiplyScalar(s));
  return out.setFromRotationMatrix(_m1);
}

/** World-space rotation `qW` applied on top of a bone's current world rotation. */
function rotateBoneWorld(bone: THREE.Bone, qW: THREE.Quaternion): void {
  const parent = bone.parent!;
  parent.getWorldQuaternion(_q2);
  bone.getWorldQuaternion(_q3);
  _q3.premultiply(qW);
  bone.quaternion.copy(_q2.invert().multiply(_q3));
  bone.updateMatrixWorld(true);
}

/** Set a bone's world rotation. */
function setBoneWorldQuat(bone: THREE.Bone, qW: THREE.Quaternion): void {
  bone.parent!.getWorldQuaternion(_q2);
  bone.quaternion.copy(_q2.invert().multiply(qW));
  bone.updateMatrixWorld(true);
}

export class FPBody {
  /** Camera-space root (child of Character.group). */
  readonly root: THREE.Object3D;
  readonly meshes: THREE.SkinnedMesh[] = [];
  private arms: Record<Side, Arm>;
  private bones: THREE.Bone[] = [];
  private bind = new Map<THREE.Bone, THREE.Quaternion>();
  private spine: THREE.Bone | null;

  constructor(src: THREE.Object3D, scale = 1) {
    const root = cloneSkinned(src);
    root.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = o as THREE.SkinnedMesh;
        sm.frustumCulled = false;
        sm.castShadow = false;
        sm.receiveShadow = false;
        // Own materials: the scope fade mutates opacity per frame.
        const mats = Array.isArray(sm.material) ? sm.material : [sm.material];
        sm.material = mats.map((m) => m.name === 'fp_glove' ? skinMaterial() : m.clone()) as unknown as THREE.Material;
        if (mats.length === 1) sm.material = (sm.material as unknown as THREE.Material[])[0];
        if (mats.some((m) => m.name === 'fp_glove')) this.tintHandGeometry(sm);
        this.meshes.push(sm);
      }
      if ((o as THREE.Bone).isBone) this.bones.push(o as THREE.Bone);
    });
    // The mannequin faces +Z; turn it to face the camera's -Z, then put the
    // eye (just above + ahead of the head bone) at the origin.
    const pivot = new THREE.Group();
    pivot.add(root);
    root.rotation.y = Math.PI;
    root.scale.setScalar(scale);
    this.root = pivot;
    const head = this.bone('Head');
    pivot.updateMatrixWorld(true);
    const eye = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 1.57, 0);
    // Eye ~8 cm above the skull base, ~9 cm forward of it (-Z after the turn).
    eye.y += 0.08 * scale;
    eye.z -= 0.09 * scale;
    // Shoulders sit a touch forward of the eye plane in first person so the
    // support hand reaches a rifle handguard (AAA rigs pull the arms in).
    root.position.set(-eye.x, -eye.y, -eye.z - 0.04 * scale);
    // Longer forearms/upper arms (bone offsets only, mesh thickness kept).
    for (const n of ['lowerarm_r', 'lowerarm_l', 'hand_r', 'hand_l']) {
      this.bone(n)?.position.multiplyScalar(1.2);
    }
    // Slightly smaller hands than the mannequin's (they read huge at 30 cm).
    for (const n of ['hand_r', 'hand_l']) this.bone(n)?.scale.setScalar(0.86);
    // The mannequin thumb is oversized for a glove: slim it.
    for (const n of ['thumb_01_r', 'thumb_01_l']) this.bone(n)?.scale.setScalar(0.82);
    pivot.updateMatrixWorld(true);
    for (const b of this.bones) this.bind.set(b, b.quaternion.clone());
    this.spine = this.bone('spine_03');
    this.arms = { r: this.calibrate('r'), l: this.calibrate('l') };
    this.detailHands();
  }

  /** Joint-aware tint: knuckle creases darker, fingertips warmer. */
  private tintHandGeometry(sm: THREE.SkinnedMesh): void {
    const geo = sm.geometry = sm.geometry.clone();
    const pos = geo.attributes.position, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
    if (!si || !sw) return;
    // The exported hand has split vertices with faceted normals. Average by
    // position (topology untouched) so the small skin blobs read as one form.
    const nrm = geo.attributes.normal;
    if (nrm) {
      const sums = new Map<string, THREE.Vector3>();
      const key = (i: number) => `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},${Math.round(pos.getZ(i) * 1e5)}`;
      for (let i = 0; i < pos.count; i++) {
        const k = key(i);
        sums.set(k, (sums.get(k) ?? new THREE.Vector3()).add(new THREE.Vector3(nrm.getX(i), nrm.getY(i), nrm.getZ(i))));
      }
      for (let i = 0; i < pos.count; i++) {
        const n = sums.get(key(i))!.clone().normalize();
        nrm.setXYZ(i, n.x, n.y, n.z);
      }
      nrm.needsUpdate = true;
    }
    const names = sm.skeleton.bones.map((b) => b.name);
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      let k = 0;
      for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, k)) k = j;
      const name = names[si.getComponent(i, k)] ?? '';
      const f = /^(index|middle|ring|pinky|thumb)_0([123])_/.exec(name);
      let v = 1;
      if (f) {
        const j = +f[2];
        v = f[1] === 'thumb' ? [0, 0.9, 0.86, 1.05][j] : j === 1 ? 0.68 : j === 2 ? 0.8 : 1.04;
      } else if (name.startsWith('hand')) v = 1.02;
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      v *= 0.975 + 0.05 * (0.5 + 0.5 * Math.sin(x * 91 + y * 47 + z * 73));
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    for (const m of [sm.material].flat()) {
      m.vertexColors = true;
      m.needsUpdate = true;
    }
  }

  /** Nail plates on the distal joints: real detail that curls with the grip. */
  private detailHands(): void {
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xe3b7a5, roughness: 0.38, clearcoat: 0.4, clearcoatRoughness: 0.3,
      envMap: viewmodelEnv(), envMapIntensity: 0.6,
    });
    const outline = new THREE.Shape();
    const w = 0.5, h = 0.72, r = 0.22;
    outline.moveTo(-w + r, -h);
    outline.lineTo(w - r, -h); outline.quadraticCurveTo(w, -h, w, -h + r);
    outline.lineTo(w, h - r); outline.quadraticCurveTo(w, h, w - r, h);
    outline.lineTo(-w + r, h); outline.quadraticCurveTo(-w, h, -w, h - r);
    outline.lineTo(-w, -h + r); outline.quadraticCurveTo(-w, -h, -w + r, -h);
    const geo = new THREE.ExtrudeGeometry(outline, { depth: 0.12, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.04, bevelSegments: 1 });
    geo.translate(0, 0, -0.06);
    for (const side of ['l', 'r'] as const) {
      const arm = this.arms[side];
      const handQ = arm.hand.getWorldQuaternion(new THREE.Quaternion());
      const dorsal = arm.palmLocal.clone().applyQuaternion(handQ).normalize().negate();
      arm.fingers.forEach((chain, fi) => {
        const p1 = chain[1].getWorldPosition(new THREE.Vector3());
        const p2 = chain[2].getWorldPosition(new THREE.Vector3());
        const len = p1.distanceTo(p2);
        const dir = p2.sub(p1).normalize();
        const across = new THREE.Vector3().crossVectors(dir, dorsal).normalize();
        const centre = chain[2].worldToLocal(
          chain[1].getWorldPosition(new THREE.Vector3()).addScaledVector(dir, len * 1.28).addScaledVector(dorsal, 0.0035),
        );
        const qW = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, dir, dorsal));
        const nail = new THREE.Mesh(geo, mat);
        nail.name = 'nail_' + side + '_' + fi;
        nail.position.copy(centre);
        nail.quaternion.copy(chain[2].getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qW));
        nail.scale.setScalar(fi === 4 ? 0.0042 : 0.0048);
        nail.layers.set(1);
        nail.frustumCulled = false;
        chain[2].add(nail);
      });
    }
  }

  private bone(name: string): THREE.Bone | null {
    return this.bones.find((b) => b.name === name) ?? null;
  }

  private calibrate(side: Side): Arm {
    const b = (n: string) => this.bone(`${n}_${side}`)!;
    const hand = b('hand');
    const fingers = FINGER_NAMES.map((f) => [1, 2, 3].map((i) => b(`${f}_0${i}`)));
    const H = hand.getWorldPosition(new THREE.Vector3());
    const M = b('middle_01').getWorldPosition(new THREE.Vector3());
    const I = b('index_01').getWorldPosition(new THREE.Vector3());
    const P = b('pinky_01').getWorldPosition(new THREE.Vector3());
    const T = b('thumb_03').getWorldPosition(new THREE.Vector3());
    const F = M.clone().sub(H).normalize();
    const A = I.clone().sub(P);
    A.addScaledVector(F, -A.dot(F)).normalize();
    const N = new THREE.Vector3().crossVectors(F, A).normalize();
    if (N.dot(T.clone().sub(H)) < 0) N.negate();
    const k = new THREE.Vector3().crossVectors(A, N).dot(F) >= 0 ? 1 : -1;
    const hq = hand.getWorldQuaternion(new THREE.Quaternion());
    const hqi = hq.clone().invert();
    const Fl = F.clone().applyQuaternion(hqi);
    const Al = A.clone().applyQuaternion(hqi);
    const Nl = N.clone().applyQuaternion(hqi);
    const basisInv = basisQuat(Fl, Al, Nl, new THREE.Quaternion()).invert();
    const palmLen = M.distanceTo(H);
    const grip = F.clone().multiplyScalar(palmLen * 0.8).addScaledVector(N, palmLen * 0.32);
    const gripOffset = grip.applyQuaternion(hqi);
    // Curl axes: fingers rotate from F toward the palm normal (axis F x N);
    // the thumb folds across the palm about its own (dir x N) axis.
    const curl = new THREE.Vector3().crossVectors(F, N).normalize();
    const curlAxis = fingers.map((chain, fi) => {
      let axis = curl;
      if (fi === 4) {
        const t1 = chain[0].getWorldPosition(new THREE.Vector3());
        const t2 = chain[1].getWorldPosition(new THREE.Vector3());
        axis = new THREE.Vector3().crossVectors(t2.sub(t1).normalize(), N).normalize();
      }
      return chain.map((bn) => axis.clone().applyQuaternion(bn.getWorldQuaternion(new THREE.Quaternion()).invert()));
    });
    return {
      clav: b('clavicle'), upper: b('upperarm'), lower: b('lowerarm'), hand,
      forearmOffset: b('lowerarm').position.clone(), handOffset: hand.position.clone(),
      palmLocal: N.clone().applyQuaternion(hqi),
      fingers, curlAxis, basisInv, k, gripOffset,
      pose: { f: FINGER_POSES.relaxed.f.map((j) => [...j] as [number, number, number]), t: [...FINGER_POSES.relaxed.t] },
    };
  }

  /** Reset every bone to bind; call once per frame before solving. */
  reset(): void {
    for (const [b, q] of this.bind) b.quaternion.copy(q);
    this.root.updateMatrixWorld(true);
  }

  /** Slight upper-body lean (pitch, roll) for sprint / inspect, radians. */
  lean(pitch: number, roll: number): void {
    if (!this.spine) return;
    _q1.setFromEuler(new THREE.Euler(pitch, 0, roll));
    rotateBoneWorld(this.spine, _q1);
  }

  /** World-space hand rotation that puts the grip frame on (across, palm). */
  handQuat(side: Side, across: THREE.Vector3, palm: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
    const arm = this.arms[side];
    _v1.copy(across).normalize();
    _v2.copy(palm);
    _v2.addScaledVector(_v1, -_v2.dot(_v1)).normalize();
    _v3.crossVectors(_v1, _v2).multiplyScalar(arm.k);
    basisQuat(_v3, _v1, _v2, out);
    return out.multiply(arm.basisInv);
  }

  /**
   * Solve one arm so the grip centre lands on `grip` with the hand frame
   * (across, palm), elbow bent toward `pole`. All vectors in WORLD space.
   */
  solve(side: Side, grip: THREE.Vector3, across: THREE.Vector3, palm: THREE.Vector3, pole: THREE.Vector3, reachWorldGrip = false): void {
    const arm = this.arms[side];
    const hq = this.handQuat(side, across, palm, new THREE.Quaternion());
    const wrist = arm.gripOffset.clone().applyQuaternion(hq).negate().add(grip);
    if (reachWorldGrip) {
      arm.lower.position.copy(arm.forearmOffset);
      arm.hand.position.copy(arm.handOffset);
    }
    const S = arm.upper.getWorldPosition(new THREE.Vector3());
    const E0 = arm.lower.getWorldPosition(new THREE.Vector3());
    const H0 = arm.hand.getWorldPosition(new THREE.Vector3());
    // World handles may sit beyond the authored reach (walker's standoff
    // varies). Lengthen just the sleeve links; keep glove size unchanged.
    if (reachWorldGrip) {
      const stretch = Math.max(1, S.distanceTo(wrist) * 1.04 / (S.distanceTo(E0) + E0.distanceTo(H0)));
      arm.lower.position.multiplyScalar(stretch);
      arm.hand.position.multiplyScalar(stretch);
      arm.lower.getWorldPosition(E0); arm.hand.getWorldPosition(H0);
    }
    const a = S.distanceTo(E0);
    const b = E0.distanceTo(H0);
    const toT = wrist.clone().sub(S);
    let d = toT.length();
    const dmax = (a + b) * 0.999;
    const dmin = Math.abs(a - b) * 1.05 + 1e-3;
    if (d > dmax) {
      toT.multiplyScalar(dmax / d);
      d = dmax;
    } else if (d < dmin) {
      toT.multiplyScalar(dmin / Math.max(d, 1e-5));
      d = dmin;
    }
    const n = toT.clone().normalize();
    const x = (a * a - b * b + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a * a - x * x));
    const m = pole.clone().sub(S);
    m.addScaledVector(n, -m.dot(n));
    if (m.lengthSq() < 1e-8) m.set(0, -1, 0).addScaledVector(n, -n.y);
    m.normalize();
    const E = S.clone().addScaledVector(n, x).addScaledVector(m, h);
    // Upper arm: swing the elbow onto E.
    _q1.setFromUnitVectors(E0.clone().sub(S).normalize(), E.clone().sub(S).normalize());
    rotateBoneWorld(arm.upper, _q1);
    // Forearm: swing the wrist onto the (clamped) target.
    const H1 = arm.hand.getWorldPosition(new THREE.Vector3());
    const T = S.clone().add(toT);
    _q1.setFromUnitVectors(H1.sub(E).normalize(), T.clone().sub(E).normalize());
    rotateBoneWorld(arm.lower, _q1);
    // Share half of the wrist twist with the forearm so the cuff rolls with
    // the hand instead of the wrist snapping.
    const axis = T.clone().sub(E).normalize();
    arm.hand.getWorldQuaternion(_q2);
    const delta = hq.clone().multiply(_q2.invert());
    const r = new THREE.Vector3(delta.x, delta.y, delta.z);
    const proj = axis.clone().multiplyScalar(r.dot(axis));
    const twist = new THREE.Quaternion(proj.x, proj.y, proj.z, delta.w).normalize();
    if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
    const half = new THREE.Quaternion().slerp(twist, 0.9);
    rotateBoneWorld(arm.lower, half);
    setBoneWorldQuat(arm.hand, hq);
    this.applyFingers(side);
  }

  /** Drop an arm out of view (no target this frame). */
  lower(side: Side, camToWorld: THREE.Matrix4): void {
    const sx = side === 'r' ? 1 : -1;
    const g = new THREE.Vector3(0.22 * sx, -0.62, -0.05).applyMatrix4(camToWorld);
    const q = new THREE.Quaternion().setFromRotationMatrix(camToWorld);
    const across = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const palm = new THREE.Vector3(-sx, 0, 0).applyQuaternion(q);
    const pole = new THREE.Vector3(0.6 * sx, -0.4, 0.4).applyMatrix4(camToWorld);
    this.solve(side, g, across, palm, pole);
  }

  /** Blend the finger pose toward a named preset (call before solve). */
  setFingers(side: Side, name: string, k = 1): void {
    const p = FINGER_POSES[name] ?? FINGER_POSES.relaxed;
    const cur = this.arms[side].pose;
    for (let f = 0; f < 4; f++) for (let j = 0; j < 3; j++) cur.f[f][j] += (p.f[f][j] - cur.f[f][j]) * k;
    for (let j = 0; j < 3; j++) cur.t[j] += (p.t[j] - cur.t[j]) * k;
  }

  private applyFingers(side: Side): void {
    const arm = this.arms[side];
    for (let f = 0; f < 5; f++) {
      const chain = arm.fingers[f];
      for (let j = 0; j < 3; j++) {
        const ang = f === 4 ? arm.pose.t[j] : arm.pose.f[f][j];
        const bq = this.bind.get(chain[j])!;
        _q1.setFromAxisAngle(arm.curlAxis[f][j], ang);
        chain[j].quaternion.copy(bq).multiply(_q1);
      }
    }
    arm.hand.updateMatrixWorld(true);
  }

  /** World position of a hand's grip centre (after solving). */
  gripWorld(side: Side, out: THREE.Vector3): THREE.Vector3 {
    const arm = this.arms[side];
    arm.hand.getWorldQuaternion(_q1);
    return arm.hand.getWorldPosition(out).add(_v1.copy(arm.gripOffset).applyQuaternion(_q1));
  }

  /** The hand bone (for attaching a carried magazine / shell). */
  handBone(side: Side): THREE.Bone {
    return this.arms[side].hand;
  }
}
