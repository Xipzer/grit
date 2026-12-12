/**
 * Player-run shops on the dedicated server.
 *
 * A trade post is a placed structure owned by one player. The owner escrows
 * items into listings at a scrap price; anyone in reach can browse and buy.
 * The server owns the listing, the payment (held until the owner collects)
 * and the transfer, and answers every action with a private receipt.
 */
import { ITEMS } from '../../game/items.ts';
import { packBag, unpackBag } from './bag.ts';
import type { SimPlayer } from './SimPlayer.ts';
import type { SimWorld } from './SimWorld.ts';

/** Same interaction reach as containers and furnaces. */
export const SHOP_REACH = 6;
/** What a founder pays to raise a trade post. */
export const SHOP_COST: Record<string, number> = { wood: 100 };

export interface ShopListing {
  id: number;
  item: string;
  count: number;
  price: number;
}

export interface Shop {
  postId: number;
  ownerId: number;
  listings: Map<number, ShopListing>;
  /** Scrap paid by buyers, held until the owner collects it. */
  pendingScrap: number;
  nextListing: number;
}

export interface ShopSave {
  postId: number;
  ownerId: number;
  pendingScrap: number;
  nextListing: number;
  listings: ShopListing[];
}

export interface ShopResult {
  op: string;
  reason: string | null;
  postId: number | null;
  listings: ShopListing[];
  pendingScrap: number;
  moved: [string, number][];
  price?: number;
}

export function listingView(shop: Shop): ShopListing[] {
  return [...shop.listings.values()].map((l) => ({ ...l }));
}

export function shopSave(shop: Shop): ShopSave {
  return { postId: shop.postId, ownerId: shop.ownerId, pendingScrap: shop.pendingScrap,
    nextListing: shop.nextListing, listings: listingView(shop) };
}

export function shopFromSave(s: ShopSave): Shop {
  const listings = new Map<number, ShopListing>();
  for (const l of s.listings ?? []) {
    if (!ITEMS[l.item] || !Number.isSafeInteger(l.count) || l.count < 1 ||
        !Number.isSafeInteger(l.price) || l.price < 1) continue;
    listings.set(l.id, { id: l.id, item: l.item, count: l.count, price: l.price });
  }
  return { postId: s.postId, ownerId: s.ownerId, pendingScrap: Math.max(0, s.pendingScrap | 0),
    nextListing: Math.max(1, s.nextListing | 0), listings };
}

/**
 * Run one trading op against a live post. Returns a receipt-shaped result;
 * every mutation is committed only after the whole check passes.
 */
export function runShop(
  p: SimPlayer,
  world: SimWorld,
  shops: Map<number, Shop>,
  op: string,
  payload: Record<string, unknown>,
): ShopResult {
  const fail = (reason: string, shop?: Shop): ShopResult => ({
    op, reason, postId: shop?.postId ?? null,
    listings: shop ? listingView(shop) : [], pendingScrap: shop?.pendingScrap ?? 0, moved: [],
  });
  const ok = (shop: Shop, moved: [string, number][] = [], price?: number): ShopResult => ({
    op, reason: null, postId: shop.postId, listings: listingView(shop),
    pendingScrap: shop.pendingScrap, moved, price,
  });

  const postId = Number(payload.postId);
  if (!Number.isSafeInteger(postId)) return fail('Choose a trade post');
  if (p.dead) return fail('Cannot trade while dead');
  const post = world.placedById(postId);
  if (!post || post.type !== 'trade_post') return fail('No trade post here');
  if (Math.hypot(post.x + 0.5 - p.ms.x, post.z + 0.5 - p.ms.z) > SHOP_REACH) {
    return fail('Stand next to the trade post');
  }
  const shop = shops.get(postId);
  if (!shop) return fail('Trade post is not trading');
  const owner = post.ownerId === p.id;

  if (op === 'browse') return ok(shop);

  if (op === 'list') {
    if (!owner) return fail('Only the owner can list', shop);
    const item = String(payload.item ?? '');
    const count = Number(payload.count);
    const price = Number(payload.price);
    if (!ITEMS[item]) return fail('Unknown item', shop);
    if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) return fail('Invalid count', shop);
    if (!Number.isSafeInteger(price) || price < 1 || price > 100_000) return fail('Invalid price', shop);
    // Same slot maths as the buyer's bag: a listing that could never be
    // delivered (count over the item's stack limit) is refused up front.
    if (!packBag({ [item]: count })) return fail('Invalid count', shop);
    if ((p.inventory[item] ?? 0) < count) return fail(`Not enough ${ITEMS[item].name}`, shop);
    // Escrow: the owner's bag pays now, the listing holds the items.
    p.inventory[item] -= count;
    if (p.inventory[item] <= 0) delete p.inventory[item];
    p.inventoryRevision++;
    const listing: ShopListing = { id: shop.nextListing++, item, count, price };
    shop.listings.set(listing.id, listing);
    return ok(shop, [[item, count]], price);
  }

  if (op === 'cancel') {
    if (!owner) return fail('Only the owner can cancel', shop);
    const listing = shop.listings.get(Number(payload.listingId));
    if (!listing) return fail('No such listing', shop);
    const bag = packBag(p.inventory);
    if (!bag || bag.add(listing.item, listing.count) !== 0) return fail('Inventory full', shop);
    p.inventory = unpackBag(bag.serialize());
    p.inventoryRevision++;
    shop.listings.delete(listing.id);
    return ok(shop, [[listing.item, listing.count]]);
  }

  if (op === 'buy') {
    const listing = shop.listings.get(Number(payload.listingId));
    if (!listing) return fail('Listing sold or gone', shop);
    if (owner) return fail('Cannot buy your own listing', shop);
    if ((p.inventory.scrap ?? 0) < listing.price) return fail('Not enough scrap', shop);
    // Stage delivery before payment: a full bag refuses the whole purchase.
    const bag = packBag(p.inventory);
    if (!bag) return fail('Inventory full', shop);
    if (bag.add(listing.item, listing.count) !== 0) return fail('Inventory full', shop);
    if (bag.remove('scrap', listing.price) !== listing.price) return fail('Not enough scrap', shop);
    p.inventory = unpackBag(bag.serialize());
    p.inventoryRevision++;
    shop.listings.delete(listing.id);
    shop.pendingScrap += listing.price;
    return ok(shop, [[listing.item, listing.count]], listing.price);
  }

  if (op === 'collect') {
    if (!owner) return fail('Only the owner can collect', shop);
    if (shop.pendingScrap <= 0) return fail('Nothing to collect', shop);
    const bag = packBag(p.inventory);
    if (!bag || bag.add('scrap', shop.pendingScrap) !== 0) return fail('Inventory full', shop);
    const paid = shop.pendingScrap;
    p.inventory = unpackBag(bag.serialize());
    p.inventoryRevision++;
    shop.pendingScrap = 0;
    return ok(shop, [['scrap', paid]]);
  }

  return fail(`Unknown shop op ${op.slice(0, 24)}`, shop);
}
