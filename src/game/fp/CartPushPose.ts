import * as THREE from 'three';
import { FPBody } from './FPBody';

/** Handles are world geometry: draw the gloves with their FOV and depth,
 * not the fixed-FOV held-item camera. Keep shoulders at the walker's eye. */
export class CartPushPose {
  private rig?: FPBody;
  constructor(private prototype: THREE.Object3D | undefined, private scale: number) {}

  bind(cart: THREE.Group | undefined, eye: THREE.Vector3): void {
    if (!cart) { this.rig?.root.removeFromParent(); return; }
    if (!this.prototype) return;
    if (!this.rig) {
      this.rig = new FPBody(this.prototype, this.scale);
      for (const mesh of this.rig.meshes) for (const mat of [mesh.material].flat()) {
        if (mat.name === 'fp_vest') mat.visible = false;
      }
    }
    const rig = this.rig;
    if (rig.root.parent !== cart) cart.add(rig.root);
    rig.root.position.copy(cart.worldToLocal(eye.clone()));
    // Lean into the load. Bring shoulders forward/down before using the
    // sleeve reach allowance so the elbows can stay bent at walking range.
    rig.root.position.y -= 0.31;
    rig.root.position.z -= 0.20;
    cart.updateWorldMatrix(true, true);
    rig.reset();
    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? -1 : 1;
      const grip = cart.getObjectByName('grip_' + side)!;
      rig.setFingers(side, 'wrap');
      rig.solve(side, grip.getWorldPosition(new THREE.Vector3()),
        new THREE.Vector3(0, 0, -1).transformDirection(cart.matrixWorld),
        new THREE.Vector3(-sign, -0.6, 0).transformDirection(cart.matrixWorld),
        cart.localToWorld(new THREE.Vector3(sign * 0.63, 1, 1.9)), true);
    }
  }
}
