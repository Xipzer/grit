/** Pure ray tests used by server-authoritative combat. No DOM. */

export interface Vec3 { x: number; y: number; z: number }

/** Ray vs sphere. Returns the near hit distance, or -1. */
export function raySphere(
  o: Vec3, d: Vec3, c: Vec3, r: number, maxDist: number,
): number {
  const fx = o.x - c.x;
  const fy = o.y - c.y;
  const fz = o.z - c.z;
  const b = fx * d.x + fy * d.y + fz * d.z;
  const cc = fx * fx + fy * fy + fz * fz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  const t = cc < 0 ? 0 : -b - Math.sqrt(disc);
  if (t < 0 || t > maxDist) return -1;
  return t;
}

/** Ray vs axis-aligned box (slab method). Returns entry distance, or -1. */
export function rayAABB(
  o: Vec3, d: Vec3,
  min: Vec3, max: Vec3,
  maxDist: number,
): number {
  let tmin = 0;
  let tmax = maxDist;
  const oo = [o.x, o.y, o.z];
  const dd = [d.x, d.y, d.z];
  const mn = [min.x, min.y, min.z];
  const mx = [max.x, max.y, max.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-8) {
      if (oo[i] < mn[i] || oo[i] > mx[i]) return -1;
    } else {
      let t1 = (mn[i] - oo[i]) / dd[i];
      let t2 = (mx[i] - oo[i]) / dd[i];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return -1;
    }
  }
  return tmin;
}

/** Unit direction from yaw/pitch, matching the client view convention. */
export function viewDir(yaw: number, pitch: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
}
