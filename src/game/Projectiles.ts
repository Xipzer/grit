import * as THREE from 'three';
import { World, Hit } from '../world/World';
import { Shot } from './Weapon';

interface Bullet {
  active: boolean;
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  dist: number;
  range: number;
  fullRange: number;
  damage: number;
  gun: string;
}

interface Arrow {
  active: boolean;
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  dist: number;
  range: number;
  fullRange: number;
  damage: number;
}

interface Tracer {
  line: THREE.Line;
  mat: THREE.LineBasicMaterial;
  life: number;
}

const GRAV = 9.8;
const BULLET_POOL = 64;
const ARROW_POOL = 16;
const TRACER_POOL = 24;
const TRACER_LIFE = 0.07;

/**
 * Pooled projectile simulation. Bullets are fast and invisible (a tracer
 * line is drawn muzzle-to-impact); arrows are slow, fall under gravity and
 * are visible. Collision is the world's own raycast (terrain + objects +
 * placed structures) over the exact step distance, so a shot can never
 * tunnel through anything.
 */
export class Projectiles {
  /** Impact callback. `stick` is true when an arrow embeds in the terrain
   *  (its mesh stays visible until the pool recycles it). */
  /** dist: muzzle-to-impact distance (m); range: the weapon's range stat;
   *  fullRange: the full-damage distance. All feed the distance falloff
   *  applied by the impact handler (creatures only — review high 7). */
  onImpact: ((hit: Hit, shot: { damage: number; gun: string; arrow: boolean; dist: number; range: number; fullRange: number }, stick: boolean) => void) | null = null;

  private world: World;
  private bullets: Bullet[] = [];
  private arrows: Arrow[] = [];
  private tracers: Tracer[] = [];
  private v = new THREE.Vector3();

  constructor(world: World, scene: THREE.Scene) {
    this.world = world;
    for (let i = 0; i < BULLET_POOL; i++) {
      this.bullets.push({
        active: false,
        pos: new THREE.Vector3(),
        dir: new THREE.Vector3(),
        speed: 0,
        dist: 0,
        range: 0,
        fullRange: 0,
        damage: 0,
        gun: '',
      });
    }
    // Arrow: shaft + head + fletching, head along -z.
    const wood = new THREE.MeshStandardMaterial({ color: 0x9a7a50, roughness: 0.9 });
    const iron = new THREE.MeshStandardMaterial({ color: 0x888c94, roughness: 0.4, metalness: 0.8 });
    const cloth = new THREE.MeshStandardMaterial({ color: 0xd8d2c0, roughness: 0.9 });
    const proto = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 6), wood);
    shaft.rotation.x = Math.PI / 2;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.09, 6), iron);
    head.rotation.x = -Math.PI / 2;
    head.position.z = -0.29;
    const fletch = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.008, 0.09), cloth);
    fletch.position.z = 0.22;
    proto.add(shaft, head, fletch);
    for (let i = 0; i < ARROW_POOL; i++) {
      const m = proto.clone();
      m.visible = false;
      scene.add(m);
      this.arrows.push({
        active: false,
        mesh: m,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        dist: 0,
        range: 0,
        fullRange: 0,
        damage: 0,
      });
    }
    for (let i = 0; i < TRACER_POOL; i++) {
      const mat = new THREE.LineBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0 });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      line.frustumCulled = false;
      scene.add(line);
      this.tracers.push({ line, mat, life: 0 });
    }
  }

  /** Fire a shot (a shotgun fires several at once). */
  fire(shot: Shot): void {
    if (shot.arrow) {
      const a = this.arrows.find((x) => !x.active);
      if (!a) return;
      a.active = true;
      a.pos.copy(shot.origin);
      a.vel.copy(shot.dir).multiplyScalar(shot.speed);
      a.dist = 0;
      a.range = shot.range;
      a.fullRange = shot.fullRange;
      a.damage = shot.damage;
      a.mesh.visible = true;
      a.mesh.position.copy(a.pos);
    } else {
      const b = this.bullets.find((x) => !x.active);
      if (!b) return;
      b.active = true;
      b.pos.copy(shot.origin);
      b.dir.copy(shot.dir);
      b.speed = shot.speed;
      b.dist = 0;
      b.range = shot.range;
      b.fullRange = shot.fullRange;
      b.damage = shot.damage;
      b.gun = shot.gun;
    }
  }

  update(dt: number): void {
    // Bullets: raycast the exact step distance — no tunneling.
    for (const b of this.bullets) {
      if (!b.active) continue;
      const step = Math.min(b.speed * dt, b.range - b.dist);
      b.dist += step;
      const h = this.world.raycast(
        b.pos.x, b.pos.y, b.pos.z,
        b.dir.x, b.dir.y, b.dir.z,
        step,
        { ignoreOpenDoors: true, fromOrigin: true },
      );
      if (h && h.dist <= step + 1e-4) {
        b.active = false;
        this.tracer(b.pos, h);
        this.onImpact?.(h, { damage: b.damage, gun: b.gun, arrow: false, dist: (b.dist - step) + h.dist, range: b.range, fullRange: b.fullRange }, false);
      } else {
        b.pos.addScaledVector(b.dir, step);
        if (b.dist >= b.range) b.active = false;
      }
    }

    // Arrows: gravity + substepped raycast (slow, must not tunnel).
    for (const a of this.arrows) {
      if (!a.active) continue;
      a.vel.y -= GRAV * dt;
      const step = a.vel.length() * dt;
      const sub = Math.max(1, Math.ceil(step / 0.4));
      let hit: Hit | null = null;
      for (let i = 0; i < sub; i++) {
        const d = step / sub;
        const dir = this.v.copy(a.vel).normalize();
        const h = this.world.raycast(
          a.pos.x, a.pos.y, a.pos.z,
          dir.x, dir.y, dir.z,
          d,
          { ignoreOpenDoors: true, fromOrigin: true },
        );
        if (h && h.dist <= d + 1e-4) {
          hit = h;
          a.pos.set(h.x, h.y, h.z);
          break;
        }
        a.pos.addScaledVector(dir, d);
      }
      a.dist += step;
      a.mesh.position.copy(a.pos);
      if (hit) {
        a.active = false;
        // Arrows embed in the terrain (visible until the pool recycles them);
        // on objects/structures they are absorbed.
        const stick = hit.kind === 'terrain';
        if (!stick) a.mesh.visible = false;
        this.onImpact?.(hit, { damage: a.damage, gun: 'bow', arrow: true, dist: a.dist, range: a.range, fullRange: a.fullRange }, stick);
      } else if (a.dist >= a.range) {
        a.active = false;
        a.mesh.visible = false;
      } else {
        // Head (-z) points along the velocity.
        a.mesh.lookAt(this.v.copy(a.pos).sub(a.vel));
      }
    }

    // Tracers fade fast.
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      if (t.life <= 0) {
        t.line.visible = false;
        continue;
      }
      t.mat.opacity = Math.min(0.9, t.life / TRACER_LIFE);
    }
  }

  /** Muzzle-to-impact flash line. */
  private tracer(from: THREE.Vector3, h: Hit): void {
    const t = this.tracers.find((x) => x.life <= 0);
    if (!t) return;
    const pos = t.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, from.x, from.y, from.z);
    pos.setXYZ(1, h.x, h.y, h.z);
    pos.needsUpdate = true;
    t.line.visible = true;
    t.life = TRACER_LIFE;
  }
}
