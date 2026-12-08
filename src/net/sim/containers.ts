/**
 * Authoritative loot-container transactions on the dedicated server.
 *
 * The server picks the object by id, validates reach, owns the roll and the
 * remaining-stacks state, and commits the bag once. The requester gets a
 * private receipt; other players never see the loot.
 */
import { bookForItem } from '../../game/blueprints.ts';
import { LOOT_ONLY, containerRolls, planContainerLoot, rollMonumentLoot } from '../../game/containers.ts';
import type { LootStack } from '../../game/containers.ts';
import { monumentSiteAt, monumentTier } from '../../world/terrain.ts';
import { radTown } from '../../world/radTown.ts';
import { packBag, unpackBag } from './bag.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

/** Matches the browser's interaction reach. */
const CONTAINER_REACH = 6;

export interface ContainerResult {
  reason: string | null;
  containerId: string;
  type: string;
  x: number;
  y: number;
  z: number;
  /** Everything this opening was entitled to (including books). */
  loot: LootStack[];
  /** Stacks accepted by the bag. */
  produced: LootStack[];
  /** Stacks left in the container for a later attempt. */
  remaining: LootStack[];
  /** Blueprint books in a fresh roll; the client owns research unlocks. */
  books: string[];
  depleted: boolean;
}

function empty(containerId: string, depleted: boolean): ContainerResult {
  return { reason: null, containerId, type: '', x: 0, y: 0, z: 0,
    loot: [], produced: [], remaining: [], books: [], depleted };
}

/**
 * Open one container for `p`. `openedWithE` only selects the monument bonus
 * (the same rule as solo); every inventory effect is derived here.
 */
export function openContainer(p: SimPlayer, world: SimWorld, id: unknown, openedWithE: boolean): ContainerResult {
  const fail = (reason: string, containerId = '', depleted = false): ContainerResult =>
    ({ ...empty(containerId, depleted), reason });
  if (p.dead) return fail('Cannot loot while dead');
  if (typeof id !== 'string' || !id || id.length > 128) return fail('Nothing to open');

  const o = world.objectsNear(p.ms.x, p.ms.z, CONTAINER_REACH).find((obj) => obj.id === id);
  if (!o) return fail('Nothing to open', id);
  if (!LOOT_ONLY.has(o.type)) return fail('Not a container', id);
  if (world.isDepleted(id)) return fail('Already looted', id, true);

  const dive = world.diveSite;
  const isDive = !!dive && dive.id === id;
  if (isDive && (!p.ms.inWater ||
      Math.hypot(o.x - p.ms.x, o.y - p.ms.y, o.z - p.ms.z) > CONTAINER_REACH)) {
    return fail('Dive to reach the salvage cache', id);
  }

  let loot = world.containerRemainder(id);
  let fresh = false;
  if (!loot) {
    const socket = radTown(world.seed)?.sockets.find((s) => s.type === o.type && s.x === o.x && s.z === o.z);
    loot = containerRolls(o.type, { dive: isDive, manifest: socket?.manifest });
    // Same bonus as solo: only opening with E (not smashing) pays the site.
    if (openedWithE) {
      const site = monumentSiteAt(o.x, o.z, world.seed);
      if (site) loot.push(...rollMonumentLoot(monumentTier(site)));
    }
    fresh = true;
  }
  const books = fresh ? loot.filter(([it]) => bookForItem(it)).map(([it]) => it) : [];
  const grants = loot.filter(([it]) => !bookForItem(it));
  const base = { containerId: id, type: o.type, x: o.x, y: o.y, z: o.z, loot, books };

  const bag = packBag(p.inventory);
  if (!bag) {
    // Keep the roll in the container rather than dropping it on the floor.
    world.setContainerRemainder(id, grants);
    return { ...empty(id, false), ...base, reason: 'Inventory full', remaining: grants };
  }

  const plan = planContainerLoot(bag.serialize(), grants);
  p.inventory = unpackBag(plan.nextBag);
  p.inventoryRevision++;
  if (plan.remaining.length) world.setContainerRemainder(id, plan.remaining);
  else {
    world.clearContainerRemainder(id);
    world.depleteResource(id);
  }
  return { reason: null, ...base, produced: plan.produced, remaining: plan.remaining,
    depleted: plan.remaining.length === 0 };
}
