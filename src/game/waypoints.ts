/**
 * Player waypoints: named world positions pinned on the map, kept per
 * device in localStorage (like the graphics and key options, they describe
 * how this player navigates, not the world).
 */

import { WORLD_EXTENT } from '../world/worldgen';

export interface Waypoint {
  id: number;
  x: number;
  z: number;
  label: string;
}

export const WAYPOINTS_STORAGE_KEY = 'grit-waypoints-v1';
export const WAYPOINT_CAP = 20;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Coerce anything (a saved entry, a UI value) into a valid list: drop
 * entries without finite coordinates, clamp to the world, keep ids unique
 * and positive, fill missing labels, and cap the length.
 */
export function normalizeWaypoints(raw: unknown): Waypoint[] {
  if (!Array.isArray(raw)) return [];
  const out: Waypoint[] = [];
  const seen = new Set<number>();
  for (const w of raw as Partial<Waypoint>[]) {
    if (!w || !finite(w.x) || !finite(w.z)) continue;
    let id = finite(w.id) && w.id > 0 ? Math.round(w.id) : 1;
    while (seen.has(id)) id++;
    seen.add(id);
    const x = Math.max(-WORLD_EXTENT, Math.min(WORLD_EXTENT, w.x));
    const z = Math.max(-WORLD_EXTENT, Math.min(WORLD_EXTENT, w.z));
    const label = typeof w.label === 'string' && w.label.trim() ? w.label.trim().slice(0, 24) : `WP ${id}`;
    out.push({ id, x, z, label });
    if (out.length >= WAYPOINT_CAP) break;
  }
  return out;
}

/** Saved waypoints for this device (empty when none or unreadable). */
export function loadWaypoints(): Waypoint[] {
  try {
    const raw = localStorage.getItem(WAYPOINTS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeWaypoints(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveWaypoints(list: Waypoint[]): void {
  try {
    localStorage.setItem(WAYPOINTS_STORAGE_KEY, JSON.stringify(normalizeWaypoints(list)));
  } catch {
    // Private mode / storage full: the waypoints live for this session.
  }
}

/** The next free id for a new waypoint. */
export function nextWaypointId(list: Waypoint[]): number {
  return list.reduce((n, w) => Math.max(n, w.id), 0) + 1;
}

/**
 * Shortest signed angle (degrees, -180..180) from a heading to a bearing.
 * Both are clockwise from north, normalized to 0..360.
 */
export function angleDelta(bearing: number, heading: number): number {
  return ((bearing - heading + 540) % 360) - 180;
}

/** Bearing (degrees clockwise from north) from a point to a target. */
export function bearingTo(fromX: number, fromZ: number, toX: number, toZ: number): number {
  const deg = (Math.atan2(toX - fromX, -(toZ - fromZ)) * 180) / Math.PI;
  return (deg % 360 + 360) % 360;
}
