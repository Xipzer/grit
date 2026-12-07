import * as THREE from 'three';

export function handcartModel(): THREE.Group {
  const root = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x926541 });
  const rim = new THREE.MeshStandardMaterial({ color: 0x424952 });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w,h,d), wood);
    m.position.set(x,y,z); root.add(m);
  };
  box(1,0.12,1.2,0,0.48,0);
  for (const y of [0.62,0.79]) {
    for (const x of [-0.48,0.48]) box(0.08,0.15,1.26,x,y,0);
    for (const z of [-0.6,0.6]) box(0.89,0.15,0.08,0,y,z);
  }
  for (const side of [-1,1]) {
    // Rise from the bed to a graspable handle, inside the original footprint.
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06,0.07,0.79), wood);
    rail.rotation.x = -0.54; rail.position.set(side*0.4,0.68,0.87); root.add(rail);
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.023,0.023,0.17,10), wood);
    grip.rotation.x = Math.PI/2; grip.position.set(side*0.4,0.88,1.19);
    grip.name = side < 0 ? 'grip_l' : 'grip_r'; root.add(grip);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.35,0.35,0.13,12),rim);
    wheel.rotation.z = Math.PI/2; wheel.position.set(side*0.57,0.35,0); root.add(wheel);
    box(0.03,0.09,0.54,side*0.645,0.35,0);
  }
  const load = new THREE.Mesh(new THREE.BoxGeometry(0.82,0.49,1.02), new THREE.MeshStandardMaterial({color:0xc5a473}));
  load.name = 'load'; load.position.y = 0.78; load.visible = false; root.add(load);
  root.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  return root;
}
