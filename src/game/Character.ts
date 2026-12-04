import * as THREE from 'three';
import { buildItemMesh } from './Tools';

const SKIN = new THREE.MeshStandardMaterial({ color: 0xe8e2d8, roughness: 0.85 });
const SLEEVE = new THREE.MeshStandardMaterial({ color: 0xcfc8bc, roughness: 0.9 });

/**
 * First-person character: two visible arms and the held item.
 * The group is attached to the camera. `gender` scales the arms
 * (female = thinner, slightly lower).
 */
export class Character {
  readonly group = new THREE.Group();

  private rightArm: THREE.Group;
  private leftArm: THREE.Group;
  private held: THREE.Object3D | null = null;
  private heldId: string | null = null;
  private swing = 0; // 0..1 harvest swing phase
  private bobT = 0;

  constructor(gender: 'm' | 'f') {
    const thin = gender === 'f' ? 0.82 : 1;
    this.rightArm = this.buildArm(1, thin);
    this.leftArm = this.buildArm(-1, thin);
    this.group.add(this.rightArm, this.leftArm);
    this.group.position.set(0, -0.34, -0.42);
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
  }

  private buildArm(side: 1 | -1, thin: number): THREE.Group {
    const g = new THREE.Group();
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.03 * thin, 0.13, 4, 10), SKIN);
    upper.position.set(side * 0.24, -0.09, -0.1);
    upper.rotation.x = 0.5;
    upper.rotation.z = -side * 0.22;
    g.add(upper);
    const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.026 * thin, 0.13, 4, 10), SKIN);
    fore.position.set(side * 0.33, -0.2, -0.24);
    fore.rotation.x = 0.9;
    fore.rotation.z = -side * 0.1;
    g.add(fore);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.03 * thin, 10, 8), SKIN);
    hand.position.set(side * 0.36, -0.25, -0.31);
    g.add(hand);
    // Sleeve hint at the shoulder.
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.034 * thin, 0.05, 4, 10), SLEEVE);
    sleeve.position.set(side * 0.21, -0.06, -0.04);
    sleeve.rotation.x = 0.5;
    sleeve.rotation.z = -side * 0.22;
    g.add(sleeve);
    return g;
  }

  /** Show the held item (or hide it). */
  setHeld(id: string | null): void {
    if (id === this.heldId) return;
    this.heldId = id;
    if (this.held) {
      this.rightArm.remove(this.held);
      this.held.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
      });
      this.held = null;
    }
    if (id) {
      const m = buildItemMesh(id);
      if (m) {
        const isGun = id === 'pistol' || id === 'rifle' || id === 'sniper' || id === 'shotgun';
        // Guns have their origin at the grip base and extend +y/-z.
        m.position.set(0.34, isGun ? -0.17 : -0.2, isGun ? -0.32 : -0.34);
        m.rotation.x = isGun ? -0.18 : -0.25;
        this.rightArm.add(m);
        this.held = m;
      }
    }
  }

  /**
   * Animate: walk bob + harvest swing.
   * @param harvesting true while the player is actively chopping/mining.
   */
  update(dt: number, moving: boolean, harvesting: boolean): void {
    if (harvesting) {
      this.swing += dt * 2.2;
      const s = Math.sin(this.swing * Math.PI);
      this.rightArm.rotation.x = -0.9 * s;
      this.rightArm.rotation.z = 0.25 * s;
    } else {
      this.rightArm.rotation.x *= 0.85;
      this.rightArm.rotation.z *= 0.85;
    }

    if (moving) this.bobT += dt * 7;
    const bob = moving ? Math.sin(this.bobT) * 0.012 : 0;
    this.group.position.y = -0.34 + bob;
    this.leftArm.rotation.x = bob * 2;
  }
}
