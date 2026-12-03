import * as THREE from 'three';
import { Block } from '../game/blocks';
import { CHUNK, WORLD_HEIGHT } from './terrain';

/**
 * A 16 x WORLD_HEIGHT x 16 column of voxels plus its rendered mesh.
 * Voxel index layout: (y * CHUNK + z) * CHUNK + x
 */
export class Chunk {
  readonly cx: number;
  readonly cz: number;
  readonly data: Uint8Array;
  mesh: THREE.Mesh | null = null;
  dirty = true;

  constructor(cx: number, cz: number) {
    this.cx = cx;
    this.cz = cz;
    this.data = new Uint8Array(CHUNK * WORLD_HEIGHT * CHUNK);
  }

  get(x: number, y: number, z: number): number {
    if (y < 0 || y >= WORLD_HEIGHT) return Block.Air;
    return this.data[(y * CHUNK + z) * CHUNK + x];
  }

  set(x: number, y: number, z: number, b: number): void {
    if (y < 0 || y >= WORLD_HEIGHT) return;
    this.data[(y * CHUNK + z) * CHUNK + x] = b;
  }
}
