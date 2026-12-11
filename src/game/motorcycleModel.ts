import * as THREE from 'three';

/** Wheel radius (m) shared by the model, the suspension and the tests. */
export const MOTORCYCLE_WHEEL = 0.34;

/**
 * Scrambler motorcycle: two inline wheels, a tube frame, a fuel tank, a low
 * seat, forks and handlebars. Base at y=0 (tyres touch the ground), nose
 * toward -z like every hull. The body hangs on a `lean` group so the renderer
 * can bank it into turns; the wheels stay vertical for exact ground contact.
 */
export function motorcycleModel(): THREE.Group {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0x2f6f4f, roughness: 0.5, metalness: 0.3 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x24282c, roughness: 0.55, metalness: 0.7 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.3, metalness: 0.9 });
  const seat = new THREE.MeshStandardMaterial({ color: 0x30261f, roughness: 0.95 });
  const tyre = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.95 });
  const lamp = new THREE.MeshStandardMaterial({ color: 0xfff1c4, emissive: 0xffe08a, emissiveIntensity: 0.8 });

  const wheel = (z: number): THREE.Group => {
    const g = new THREE.Group();
    const t = new THREE.Mesh(new THREE.TorusGeometry(MOTORCYCLE_WHEEL - 0.07, 0.07, 8, 18), tyre);
    t.rotation.y = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.16, 8), chrome);
    hub.rotation.z = Math.PI / 2;
    for (let i = 0; i < 6; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.02, (MOTORCYCLE_WHEEL - 0.07) * 2, 0.02), chrome);
      spoke.rotation.x = i / 6 * Math.PI;
      g.add(spoke);
    }
    g.add(t, hub);
    g.position.set(0, MOTORCYCLE_WHEEL, z);
    g.name = z < 0 ? 'wheel-f' : 'wheel-b';
    g.userData.radius = MOTORCYCLE_WHEEL;
    root.add(g);
    return g;
  };
  wheel(-0.86);
  wheel(0.82);

  const lean = new THREE.Group();
  lean.name = 'lean';
  root.add(lean);

  // Swingarm and frame spine.
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.86), frame);
  arm.position.set(0, 0.36, 0.42);
  lean.add(arm);
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 1.0), frame);
  spine.position.set(0, 0.62, 0.02);
  spine.rotation.x = -0.12;
  lean.add(spine);
  const down = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), frame);
  down.position.set(0, 0.42, -0.42);
  down.rotation.x = 0.35;
  lean.add(down);

  // Fuel tank, seat and tail.
  const tank = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.52), paint);
  tank.position.set(0, 0.78, -0.12);
  lean.add(tank);
  const seatTop = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.09, 0.5), seat);
  seatTop.position.set(0, 0.76, 0.34);
  lean.add(seatTop);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.14, 0.28), paint);
  tail.position.set(0, 0.7, 0.66);
  tail.rotation.x = -0.2;
  lean.add(tail);

  // Forks, handlebar, headlight and mudguards.
  for (const x of [-0.09, 0.09]) {
    const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.78, 6), chrome);
    fork.position.set(x, 0.52, -0.72);
    fork.rotation.x = 0.42;
    lean.add(fork);
  }
  const bars = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.62, 6), frame);
  bars.rotation.z = Math.PI / 2;
  bars.position.set(0, 0.94, -0.5);
  lean.add(bars);
  const light = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.08, 10), lamp);
  light.rotation.x = Math.PI / 2;
  light.position.set(0, 0.84, -0.6);
  lean.add(light);
  const fender = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.4), paint);
  fender.position.set(0, 0.56, -0.8);
  fender.rotation.x = -0.25;
  lean.add(fender);

  // Exhaust along the right flank.
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.9, 6), chrome);
  pipe.rotation.x = Math.PI / 2 - 0.08;
  pipe.position.set(0.16, 0.42, 0.24);
  lean.add(pipe);

  root.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
