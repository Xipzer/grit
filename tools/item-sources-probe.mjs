// Recipe dead-end probe (diagnostic, not a battery). Lists every ingredient
// a recipe, campfire meal or blueprint page needs together with where a solo
// player can get it, then the items nothing produces and the resources
// nothing consumes. Exits 1 when an ingredient has no source.
//
//   node --import ./server/resolve-ts.cjs tools/item-sources-probe.mjs
const { RECIPES } = await import('../src/game/recipes.ts');
const { COOK_RECIPES } = await import('../src/game/cooking.ts');
const { LOOT, RARE, monumentLootTable } = await import('../src/game/containers.ts');
const { SPECIES } = await import('../src/game/creatures.ts');
const { BLUEPRINTS } = await import('../src/game/blueprints.ts');
const { CROPS, PENS } = await import('../src/game/farm.ts');
const { ITEMS } = await import('../src/game/items.ts');

const sources = new Map();
const add = (id, why) => { if (!sources.has(id)) sources.set(id, new Set()); sources.get(id).add(why); };
// Mirror of DROPS in src/game/Interact.ts (private there): node -> items.
const NODE_DROPS = {
  tree_oak: ['wood'], tree_pine: ['wood'], stump: ['wood'], stone: ['stone'], boulder: ['stone'],
  metal: ['metal_ore'], sulfur: ['sulfur_ore'], hemp: ['cloth', 'hemp_seed'], bush: ['food', 'wheat_seed'],
};
for (const [node, items] of Object.entries(NODE_DROPS)) for (const id of items) add(id, `node ${node}`);
for (const [type, rows] of Object.entries(LOOT)) for (const r of rows) add(r[1], `loot ${type}`);
for (const [type, rows] of Object.entries(RARE)) for (const r of rows) add(r[1], `rare ${type}`);
for (const tier of [1, 2, 3]) {
  const spec = monumentLootTable(tier);
  for (const g of spec.guaranteed) add(g[0], 'monument');
  for (const c of spec.chances) add(c[0], 'monument');
}
for (const sp of SPECIES) {
  for (const d of sp.drops) add(d.id, `creature ${sp.id}`);
  if (sp.dnaChance) add('dna', `creature ${sp.id}`);
}
for (const r of RECIPES) add(r.id, r.smelt ? 'furnace' : `craft L${r.level}`);
for (const r of COOK_RECIPES) add(r.id, 'campfire');
for (const b of BLUEPRINTS) add(b.page, 'research');
for (const c of Object.values(CROPS)) add(c.yield[0], 'crop plot');
for (const p of Object.values(PENS)) add(p.produce, 'pen');
// Fixed grants in Game/Interact/upkeep: the spawn rock, the snare and
// fishing catch, the dive cache and the recycler.
for (const [id, why] of [['rock', 'spawn'], ['meat', 'snare/fishing'], ['fragment', 'dive'], ['scrap', 'dive'], ['metal_fragment', 'recycler']]) add(id, why);

const needs = new Map();
const need = (id, by) => { if (!needs.has(id)) needs.set(id, []); needs.get(id).push(by); };
for (const r of RECIPES) for (const id of Object.keys(r.cost)) need(id, r.id);
for (const r of COOK_RECIPES) for (const id of Object.keys(r.cost)) need(id, `meal ${r.id}`);
for (const b of BLUEPRINTS) for (const id of Object.keys(b.pageCost)) need(id, `page ${b.id}`);

let missing = 0;
for (const [id, by] of needs) {
  const from = sources.get(id);
  if (!from) missing++;
  console.log(`${from ? 'OK  ' : 'NONE'} ${id.padEnd(15)} from ${from ? [...from].slice(0, 3).join(', ') : '-'}; used by ${by.slice(0, 3).join(', ')}`);
}
// Weapons, ammo, seeds and placeables are used by holding or planting them.
const usedInHand = (id) => ['weapon', 'tool', 'armour', 'consumable', 'building', 'blueprint'].includes(ITEMS[id].kind)
  || /^ammo_|_seed$|^arrow$|^dart$/.test(id);
console.log('no source:', Object.keys(ITEMS).filter((id) => !sources.has(id)).join(', ') || '-');
console.log('produced, never used:', [...sources.keys()].filter((id) => ITEMS[id] && !needs.has(id) && !usedInHand(id)).join(', ') || '-');
process.exit(missing ? 1 : 0);
