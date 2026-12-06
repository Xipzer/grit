import * as THREE from 'three';
import type { FPBody } from './FPBody';

/** Right-side canoe stroke. Local +X runs from the top hand to the blade;
 * both grip frames travel with the same rigid shaft through the whole loop. */
export class Paddle {
  readonly root = new THREE.Group();
  private phase = 0;
  private drive = 0;
  private weight = 0;

  constructor() {
    const wood = new THREE.MeshStandardMaterial({ color: 0xad7646, roughness: 0.9, flatShading: true });
    const binding = new THREE.MeshStandardMaterial({ color: 0x69533b, roughness: 1 });
    const shaft = (x: number, length: number, r: number, mat = wood) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, length, 10), mat);
      m.rotation.z = -Math.PI / 2;
      m.position.x = x;
      this.root.add(m);
    };
    shaft(0.22, 0.55, 0.016);
    shaft(-0.045, 0.035, 0.024);
    for (const x of [0.443, 0.454, 0.465]) shaft(x, 0.009, 0.019, binding);
    const outline = new THREE.Shape();
    outline.moveTo(0.46, 0.014);
    for (const [x, y] of [[0.53, 0.049], [0.71, 0.06], [0.75, 0.044], [0.75, -0.044],
      [0.71, -0.06], [0.53, -0.049], [0.46, -0.014]]) outline.lineTo(x, y);
    outline.closePath();
    const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(outline, {
      depth: 0.011, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1,
    }), wood);
    blade.position.z = -0.0055;
    this.root.add(blade);
    this.root.traverse(o => o.layers.set(1));
    this.root.visible = false;
  }

  pose(dt: number, throttle: number, body: FPBody | null, cameraFrame: THREE.Matrix4): void {
    if (!this.root.visible) this.phase = this.drive = this.weight = 0;
    this.root.visible = true;
    const k = 1 - Math.exp(-8 * dt);
    this.drive += (throttle - this.drive) * k;
    this.weight += (Math.abs(throttle) - this.weight) * k;
    this.phase += this.drive * dt * 4.8;
    const reach = Math.cos(this.phase) * this.weight;
    const dip = Math.sin(this.phase) * this.weight;
    this.root.position.set(-0.10 + reach * 0.023, -0.045 - dip * 0.035, -0.32 - reach * 0.025);
    this.root.rotation.set(0.12 - dip * 0.43, 0.39 + reach * 0.20, -0.19 - dip * 0.15, 'YXZ');
    this.root.updateMatrixWorld(true);
    if (!body) return;
    body.reset();
    const frame = this.root.matrixWorld;
    for (const side of ['l', 'r'] as const) {
      const s = side === 'l' ? -1 : 1;
      body.setFingers(side, 'wrap');
      body.solve(side, new THREE.Vector3(s < 0 ? 0 : 0.25, 0, 0).applyMatrix4(frame),
        new THREE.Vector3(-s, 0, 0).transformDirection(frame),
        new THREE.Vector3(0, 0.3, -1).transformDirection(frame),
        new THREE.Vector3(s * 0.6, -0.6, 0.25).applyMatrix4(cameraFrame));
    }
  }
}
