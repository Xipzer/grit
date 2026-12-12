import { WATER_LEVEL } from './terrain';

/**
 * Fortnite-style placement anchors with a Rust building economy
 * (BUILDING.md / WORLD.md).
 *
 * A structure lives at `(cell, level)`, plus an `edge` for walls/doors:
 *
 *   level 0  ── foundation on the ground, wall on a cell edge
 *   level 1  ── foundation stacked on a level-0 foundation, roof over walls
 *   level 2  ── the next storey, and so on
 *
 * One level is one storey (`STOREY` metres), so a foundation at level N+1
 * sits exactly on top of the level-N foundation and a roof sits on top of
 * the walls below it. The Rust economy is untouched: one item per place,
 * `PLACED_HP`, decay (`upkeep.ts`), tier gating and the 8 m build range.
 */

/** Vertical distance between levels (metres). A wall is 1.8 m tall. */
export const STOREY = 2.0;
/** Maximum placement distance from the player (metres). */
export const BUILD_RANGE = 8;
/** How far a first foundation may be raised above the cell's centre ground
 *  by aiming up, within one piece height. */
export const MAX_FOUNDATION_RAISE = 1.5;
/** A base this far above the highest ground under its footprint counts as
 *  floating (detached) rather than grounded. */
const GROUND_EPS = 0.05;

export const FOUNDATION_H = 0.15;
export const WALL_H = 1.8;
export const ROOF_H = 0.12;

/** Building types that use the anchor model. Everything else (campfire,
 *  workbench, crop plot...) is a simple ground cell. */
export type BuildKind = 'foundation' | 'wall' | 'roof' | 'door';

const BUILD_KINDS: ReadonlySet<string> = new Set(['foundation', 'wall', 'roof', 'door']);

/** Anchor pieces in build-bar order (digits 1-4 while build mode is on). */
export const BUILD_PIECE_LIST: readonly BuildKind[] = ['foundation', 'wall', 'roof', 'door'];

export function isBuildKind(type: string): type is BuildKind {
  return BUILD_KINDS.has(type);
}

/** Anything the anchor resolver needs to know about a placed structure. */
export interface PlacedLike {
  type: string;
  x: number;
  z: number;
  level?: number;
  edge?: number;
  y: number;
}

/** Raycast hit subset (matches World.Hit). */
export interface BuildHit {
  kind: 'terrain' | 'object' | 'placed' | 'creature' | 'obstacle';
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  placed?: PlacedLike;
}

/** The placement grid, implemented by World (and by test harnesses). */
export interface BuildGrid {
  heightAt(x: number, z: number): number;
  hasFoundation(x: number, z: number, level: number): boolean;
  hasWall(x: number, z: number, level: number, edge?: number): boolean;
  hasRoof(x: number, z: number, level: number): boolean;
  hasAny(x: number, z: number, level: number): boolean;
  /** Base Y of the placed foundation at (x, z, level), when the grid knows.
   *  This is the structure's floor Y: every piece on that floor snaps to it
   *  instead of re-deriving a height from local terrain. */
  foundationY?(x: number, z: number, level: number): number | null;
}

export interface Anchor {
  x: number;
  z: number;
  level: number;
  /** Wall/door edge 0..3 (N, E, S, W); -1 for full-cell pieces. */
  edge: number;
  /** Base world height of the piece. */
  y: number;
  /** Level-0 foundation snapped to an existing structure floor. */
  snapped?: boolean;
}

export interface Validation {
  ok: boolean;
  reason?: string;
}

/** Edge offsets: 0 = -z (N), 1 = +x (E), 2 = +z (S), 3 = -x (W). */
export const EDGE_DX = [0, 1, 0, -1];
export const EDGE_DZ = [-1, 0, 1, 0];

/** Base height of a level: the ground at the cell plus whole storeys. */
export function levelY(grid: BuildGrid, x: number, z: number, level: number): number {
  return grid.heightAt(x + 0.5, z + 0.5) + level * STOREY;
}

/** Terrain heights under a 1x1 cell: centre plus four inset corners. */
export function groundUnder(grid: BuildGrid, x: number, z: number): { min: number; max: number; center: number } {
  const center = grid.heightAt(x + 0.5, z + 0.5);
  let min = center, max = center;
  for (const [dx, dz] of [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const) {
    const h = grid.heightAt(x + dx, z + dz);
    if (h < min) min = h;
    if (h > max) max = h;
  }
  return { min, max, center };
}

/** The cell edge nearest a point (used when aiming at a foundation top). */
export function nearestEdge(px: number, pz: number, cx: number, cz: number): number {
  const dx = px - (cx + 0.5);
  const dz = pz - (cz + 0.5);
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? 1 : 3;
  return dz > 0 ? 2 : 0;
}

/** The edge a face normal points at (a side hit on a foundation/wall). */
export function edgeFromNormal(nx: number, nz: number): number {
  if (Math.abs(nx) > Math.abs(nz)) return nx > 0 ? 1 : 3;
  return nz > 0 ? 2 : 0;
}

/**
 * Resolve the anchor a hit implies for a building type. Null when the hit
 * cannot support that type (e.g. a roof with nothing under it).
 */
export function resolveAnchor(
  kind: BuildKind,
  hit: BuildHit,
  player: { x: number; z: number },
  grid: BuildGrid,
): Anchor | null {
  if (!hit || (hit.kind !== 'terrain' && hit.kind !== 'placed')) return null;

  if (hit.kind === 'terrain') {
    const x = Math.floor(hit.x);
    const z = Math.floor(hit.z);
    if (kind === 'foundation') {
      // The first foundation of a floor sets the floor Y. Aiming up can
      // raise it within one piece height, but the base may never rise above
      // the ground under it: clamp to the highest point of the footprint.
      const gr = groundUnder(grid, x, z);
      const raised = Math.max(gr.center, Math.min(hit.y, gr.center + MAX_FOUNDATION_RAISE));
      return { x, z, level: 0, edge: -1, y: Math.min(raised, gr.max) };
    }
    if (kind === 'wall' || kind === 'door') {
      return {
        x, z, level: 0,
        edge: nearestEdge(player.x, player.z, x, z),
        y: grid.heightAt(x + 0.5, z + 0.5),
      };
    }
    return null; // a roof needs a structure under it
  }

  const p = hit.placed;
  if (!p) return null;
  const level = p.level ?? 0;
  const edge = p.edge ?? -1;
  const top = hit.ny > 0.5;

  if (kind === 'foundation') {
    if (p.type === 'foundation' && top) {
      // The storey above shares the floor's Y plus one storey.
      return { x: p.x, z: p.z, level: level + 1, edge: -1, y: p.y + STOREY };
    }
    // Side of anything: build a ground foundation in the adjacent cell.
    if (!top) {
      const x = p.x + Math.round(hit.nx);
      const z = p.z + Math.round(hit.nz);
      if (p.type === 'foundation') {
        // Snap to the structure's floor Y, not this cell's terrain.
        return { x, z, level: 0, edge: -1, y: p.y, snapped: true };
      }
      return { x, z, level: 0, edge: -1, y: grid.heightAt(x + 0.5, z + 0.5) };
    }
    return null;
  }

  if (kind === 'wall' || kind === 'door') {
    if (p.type === 'foundation') {
      // From outside, the edge facing the player. From inside the cell the
      // player is nearest no edge in particular: the aimed spot picks it.
      const inside = player.x >= p.x && player.x < p.x + 1 && player.z >= p.z && player.z < p.z + 1;
      const e = !top ? edgeFromNormal(hit.nx, hit.nz)
        : inside ? nearestEdge(hit.x, hit.z, p.x, p.z) : nearestEdge(player.x, player.z, p.x, p.z);
      return { x: p.x, z: p.z, level, edge: e, y: p.y };
    }
    if (p.type === 'wall' || p.type === 'door') {
      // Another edge of the same cell at the same level.
      const e = (edge + 2) % 4;
      return { x: p.x, z: p.z, level, edge: e, y: p.y };
    }
    return null;
  }

  // Roof: on top of walls, or over a foundation that already has walls.
  if (kind === 'roof') {
    if (p.type === 'wall' || p.type === 'door') {
      return { x: p.x, z: p.z, level: level + 1, edge: -1, y: p.y + STOREY };
    }
    if (p.type === 'foundation' && top && grid.hasWall(p.x, p.z, level)) {
      return { x: p.x, z: p.z, level: level + 1, edge: -1, y: p.y + STOREY };
    }
    return null;
  }
  return null;
}

/** Whether an anchor is legal to build on, independent of inventory. */
export function validateAnchor(kind: BuildKind, a: Anchor, grid: BuildGrid): Validation {
  if (kind === 'foundation') {
    if (grid.hasAny(a.x, a.z, a.level)) return { ok: false, reason: 'Cell occupied' };
    if (a.level === 0) {
      const gr = groundUnder(grid, a.x, a.z);
      if (gr.center < WATER_LEVEL + 0.5) {
        return { ok: false, reason: 'Cannot build in water' };
      }
      // No floating pieces: the base must touch the ground somewhere under
      // its footprint, and a first foundation may only rise one piece
      // height above the cell's centre ground.
      if (a.y > gr.max + GROUND_EPS) return { ok: false, reason: 'Would float' };
      if (a.y - gr.center > MAX_FOUNDATION_RAISE + GROUND_EPS) {
        return { ok: false, reason: 'Too high' };
      }
    } else if (!grid.hasFoundation(a.x, a.z, a.level - 1)) {
      return { ok: false, reason: 'No foundation below' };
    }
    return { ok: true };
  }

  if (kind === 'wall' || kind === 'door') {
    if (a.edge < 0) return { ok: false, reason: 'No edge' };
    if (grid.hasWall(a.x, a.z, a.level, a.edge)) return { ok: false, reason: 'Cell occupied' };
    if (grid.hasRoof(a.x, a.z, a.level)) return { ok: false, reason: 'Cell occupied' };
    if (a.level > 0) {
      const nx = a.x + EDGE_DX[a.edge];
      const nz = a.z + EDGE_DZ[a.edge];
      const supported =
        grid.hasFoundation(a.x, a.z, a.level) || grid.hasFoundation(nx, nz, a.level);
      if (!supported) return { ok: false, reason: 'No foundation' };
    }
    return { ok: true };
  }

  // Roof.
  if (grid.hasRoof(a.x, a.z, a.level) || grid.hasAny(a.x, a.z, a.level)) {
    return { ok: false, reason: 'Cell occupied' };
  }
  if (!grid.hasWall(a.x, a.z, a.level - 1) && !grid.hasFoundation(a.x, a.z, a.level - 1)) {
    return { ok: false, reason: 'No support' };
  }
  return { ok: true };
}
