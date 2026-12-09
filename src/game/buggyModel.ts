import * as THREE from 'three';

/** Open-top dune buggy: tube frame, four wheels, a bench and a roll bar.
 *  Base at y=0 (wheels touch the ground), nose toward -z like every hull. */
export function buggyModel(): THREE.Group {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xc8612b, roughness: 0.55, metalness: 0.3 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x2f343a, roughness: 0.6, metalness: 0.6 });
  const seat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.9 });
  const tyre = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.95 });
  const hub = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.4, metalness: 0.8 });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 2.6), paint);
  chassis.position.y = 0.5;
  root.add(chassis);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.18, 0.7), paint);
  nose.position.set(0, 0.46, -1.55);
  root.add(nose);
  for (const x of [-0.55, 0.55]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 2.2), frame);
    rail.position.set(x, 0.62, 0.1);
    root.add(rail);
  }
  const bar = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 6, 10, Math.PI), frame);
  bar.position.set(0, 0.95, 0.55);
  bar.rotation.y = Math.PI / 2;
  root.add(bar);
  const bench = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.16, 0.55), seat);
  bench.position.set(0, 0.7, 0.45);
  root.add(bench);
  const back = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.5, 0.12), seat);
  back.position.set(0, 0.98, 0.75);
  root.add(back);
  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.12, 0.3), frame);
  dash.position.set(0, 0.68, -0.65);
  root.add(dash);
  const wheel = (x: number, z: number): THREE.Group => {
    const g = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.3, 14), tyre);
    t.rotation.z = Math.PI / 2;
    const h = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.32, 8), hub);
    h.rotation.z = Math.PI / 2;
    g.add(t, h);
    g.position.set(x, 0.44, z);
    g.name = z < 0 ? 'wheel-f' : 'wheel-b';
    root.add(g);
    return g;
  };
  wheel(-0.82, -1.25); wheel(0.82, -1.25); wheel(-0.82, 1.3); wheel(0.82, 1.3);

  root.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
