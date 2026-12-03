import { Block } from '../game/blocks';
import { hash2 } from './noise';
import { Chunk } from './Chunk';
import { CHUNK, WATER_LEVEL, WORLD_HEIGHT, terrainHeight } from './terrain';

const key = (cx: number, cz: number): string => cx + ',' + cz;

export interface RayHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * The infinite voxel world, stored as generated chunks.
 * All generation is a pure function of (world coords, seed), so any chunk
 * can be generated on demand and neighbouring chunks always agree.
 */
export class World {
  readonly seed: number;
  private chunks = new Map<string, Chunk>();

  constructor(seed: number) {
    this.seed = seed | 0;
  }

  getChunk(cx: number, cz: number): Chunk | undefined {
    return this.chunks.get(key(cx, cz));
  }

  ensureChunk(cx: number, cz: number): Chunk {
    let c = this.chunks.get(key(cx, cz));
    if (!c) {
      c = new Chunk(cx, cz);
      this.chunks.set(key(cx, cz), c);
      this.generate(c);
    }
    return c;
  }

  removeChunk(cx: number, cz: number): void {
    this.chunks.delete(key(cx, cz));
  }

  /** Iterate loaded chunks (safe to delete the current one while iterating). */
  *entries(): IterableIterator<Chunk> {
    yield* this.chunks.values();
  }

  getVoxel(x: number, y: number, z: number): number {
    if (y < 0 || y >= WORLD_HEIGHT) return Block.Air;
    const c = this.chunks.get(key(x >> 4, z >> 4));
    return c ? c.get(x & 15, y, z & 15) : Block.Air;
  }

  isSolid(x: number, y: number, z: number): boolean {
    return this.getVoxel(x, y, z) !== Block.Air;
  }

  setVoxel(x: number, y: number, z: number, b: number): void {
    if (y < 0 || y >= WORLD_HEIGHT) return;
    const cx = x >> 4;
    const cz = z >> 4;
    const c = this.ensureChunk(cx, cz);
    c.set(x & 15, y, z & 15, b);
    c.dirty = true;
    // Faces on chunk borders belong to the neighbour too.
    if ((x & 15) === 0) this.markDirty(cx - 1, cz);
    if ((x & 15) === 15) this.markDirty(cx + 1, cz);
    if ((z & 15) === 0) this.markDirty(cx, cz - 1);
    if ((z & 15) === 15) this.markDirty(cx, cz + 1);
  }

  private markDirty(cx: number, cz: number): void {
    const c = this.chunks.get(key(cx, cz));
    if (c) c.dirty = true;
  }

  /** Surface height of a column (air above), used for spawning. */
  surfaceHeight(x: number, z: number): number {
    for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
      if (this.isSolid(x, y, z)) return y;
    }
    return 0;
  }

  private generate(c: Chunk): void {
    const x0 = c.cx * CHUNK;
    const z0 = c.cz * CHUNK;

    for (let x = 0; x < CHUNK; x++) {
      for (let z = 0; z < CHUNK; z++) {
        const h = terrainHeight(x0 + x, z0 + z, this.seed);
        const beach = h <= WATER_LEVEL + 1;
        for (let y = 0; y <= h; y++) {
          let b: number;
          if (y === h) b = beach ? Block.Sand : Block.Grass;
          else if (y >= h - 3) b = beach ? Block.Sand : Block.Dirt;
          else b = Block.Stone;
          c.set(x, y, z, b);
        }
      }
    }

    // Trees are decided from world column coords, so every chunk agrees.
    // We scan a 3-block margin so trees straddling the border are written
    // into whichever chunk owns their voxels.
    for (let tx = x0 - 3; tx < x0 + CHUNK + 3; tx++) {
      for (let tz = z0 - 3; tz < z0 + CHUNK + 3; tz++) {
        this.maybePlantTree(c, tx, tz);
      }
    }
  }

  private maybePlantTree(c: Chunk, wx: number, wz: number): void {
    if (hash2(wx, wz, (this.seed ^ 0x51ab) | 0) > 0.006) return;
    const h = terrainHeight(wx, wz, this.seed);
    if (h <= WATER_LEVEL + 1 || h >= WORLD_HEIGHT - 8) return;

    const trunkH = 4 + (hash2(wx, wz, (this.seed ^ 0x77) | 0) > 0.5 ? 1 : 0);

    const setIf = (x: number, y: number, z: number, b: number, onlyAir: boolean): void => {
      const lx = x - c.cx * CHUNK;
      const lz = z - c.cz * CHUNK;
      if (lx < 0 || lx >= CHUNK || lz < 0 || lz >= CHUNK || y < 0 || y >= WORLD_HEIGHT) return;
      if (onlyAir && c.get(lx, y, lz) !== Block.Air) return;
      c.set(lx, y, lz, b);
    };

    // Leaf canopy: two 5x5 layers (corners trimmed), a 3x3, then a cap.
    for (let dy = trunkH - 1; dy <= trunkH + 2; dy++) {
      const radius = dy <= trunkH ? 2 : dy === trunkH + 1 ? 1 : 0;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (radius === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
          setIf(wx + dx, h + 1 + dy, wz + dz, Block.Leaves, true);
        }
      }
    }
    // Trunk (written last so it overwrites canopy where they overlap).
    for (let dy = 1; dy <= trunkH; dy++) {
      setIf(wx, h + dy, wz, Block.Log, false);
    }
  }

  /**
   * Voxel raycast (Amanatides & Woo DDA) from an origin along a direction.
   * Returns the first solid voxel and the face normal that was hit.
   */
  raycast(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): RayHit | null {
    let x = Math.floor(ox);
    let y = Math.floor(oy);
    let z = Math.floor(oz);

    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;

    const tdx = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tdy = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    const tdz = dz !== 0 ? Math.abs(1 / dz) : Infinity;

    let tmx = dx !== 0 ? (dx > 0 ? x + 1 - ox : ox - x) * tdx : Infinity;
    let tmy = dy !== 0 ? (dy > 0 ? y + 1 - oy : oy - y) * tdy : Infinity;
    let tmz = dz !== 0 ? (dz > 0 ? z + 1 - oz : oz - z) * tdz : Infinity;

    let nx = 0, ny = 0, nz = 0;
    let t = 0;

    for (let i = 0; i < 512; i++) {
      if (tmx < tmy && tmx < tmz) {
        x += stepX; t = tmx; tmx += tdx;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tmy < tmz) {
        y += stepY; t = tmy; tmy += tdy;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        z += stepZ; t = tmz; tmz += tdz;
        nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > maxDist) return null;
      if (this.isSolid(x, y, z)) return { x, y, z, nx, ny, nz };
    }
    return null;
  }
}
