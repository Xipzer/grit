import * as THREE from 'three';
import { Block, blockFaceColor } from '../game/blocks';
import { Chunk } from './Chunk';
import { WORLD_HEIGHT } from './terrain';
import { World } from './World';

/**
 * Face table. Winding is CCW seen from outside (verified against
 * dot(cross(p1-p0, p2-p0), normal) > 0), which is what three.js FrontSide
 * culling expects.
 *
 * Face index: 0:+x 1:-x 2:+y 3:-y 4:+z 5:-z
 */
const FACES: { dir: [number, number, number]; corners: [number, number, number][] }[] = [
  { dir: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { dir: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { dir: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
];

/** The two in-plane axes of each face (used for AO sampling). */
const FACE_AXES: [number, number][] = [
  [1, 2], // +x: y, z
  [1, 2], // -x
  [0, 2], // +y: x, z
  [0, 2], // -y
  [0, 1], // +z: x, y
  [0, 1], // -z
];

/** Baked directional shade per face (top brightest, bottom darkest). */
const FACE_SHADE = [0.82, 0.82, 1.0, 0.55, 0.7, 0.7];

/** AO brightness levels, indexed by occlusion count 0..3. */
const AO_LEVELS = [0.45, 0.66, 0.84, 1.0];

type Solid = (x: number, y: number, z: number) => boolean;

function cornerAO(solid: Solid, px: number, py: number, pz: number, face: number, corner: [number, number, number]): number {
  const [ax, bx] = FACE_AXES[face];
  const da = corner[ax] === 1 ? 1 : -1;
  const db = corner[bx] === 1 ? 1 : -1;
  const offA = [0, 0, 0];
  const offB = [0, 0, 0];
  const offC = [0, 0, 0];
  offA[ax] = da;
  offB[bx] = db;
  offC[ax] = da;
  offC[bx] = db;
  const s1 = solid(px + offA[0], py + offA[1], pz + offA[2]) ? 1 : 0;
  const s2 = solid(px + offB[0], py + offB[1], pz + offB[2]) ? 1 : 0;
  const sc = solid(px + offC[0], py + offC[1], pz + offC[2]) ? 1 : 0;
  return s1 && s2 ? 0 : 3 - (s1 + s2 + sc);
}

/**
 * Build the render geometry for one chunk: one quad per exposed face,
 * with per-vertex color = block tint * face shade * ambient occlusion.
 * Returns null when the chunk has no exposed faces.
 */
export function buildChunkGeometry(world: World, chunk: Chunk): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const x0 = chunk.cx * 16;
  const z0 = chunk.cz * 16;

  const solid: Solid = (x, y, z) => world.isSolid(x, y, z);

  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const id = chunk.get(x, y, z);
        if (id === Block.Air) continue;
        const wx = x0 + x;
        const wz = z0 + z;

        for (let f = 0; f < 6; f++) {
          const face = FACES[f];
          const [fx, fy, fz] = face.dir;
          if (solid(wx + fx, y + fy, wz + fz)) continue;

          const base = positions.length / 3;
          const [r, g, b] = blockFaceColor(id, f);
          const shade = FACE_SHADE[f];
          const px = wx + fx;
          const py = y + fy;
          const pz = wz + fz;

          for (let i = 0; i < 4; i++) {
            const c = face.corners[i];
            positions.push(wx + c[0], y + c[1], wz + c[2]);
            const l = AO_LEVELS[cornerAO(solid, px, py, pz, f, c)] * shade;
            colors.push(r * l, g * l, b * l);
          }
          indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }

  if (indices.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}
