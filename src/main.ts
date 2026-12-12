// xipzer · GRIT
import * as THREE from 'three';
import { generationForSave, selectGeneration } from './world/generation';
import { Game } from './game/Game';
import { MenuScene } from './game/MenuScene';
import { loadAssets, Assets, DISPLAY_MODELS, PH_STATS } from './world/assets';
import { renderItemIcon } from './game/icons';
import { ITEMS } from './game/items';
import { BLUEPRINTS } from './game/blueprints';
import { COOK_RECIPES } from './game/cooking';
import { LOOT, RARE, monumentLootTable } from './game/Interact';
import { SPECIES, spawnForChunk } from './game/creatures';
import {
  monumentSites, monumentSiteAt, monumentTier, biomeAt, themeWeightAt, jungleZoneAt, jungleZoneAngle,
} from './world/terrain';
import { monumentLayout } from './world/monuments';
import {
  resolveAnchor, validateAnchor, nearestEdge, edgeFromNormal, groundUnder, STOREY, BUILD_RANGE, MAX_FOUNDATION_RAISE,
} from './world/building';
import {
  generateWorld, worldFor, landMaskAt, isLand, WORLD_EXTENT, MAIN_ISLAND_RADIUS,
} from './world/worldgen';
import { wetness, riverStrength, lakeMask } from './world/hydro';
import { decayScale, decayPerSecond, repairCost, repairAmount } from './game/upkeep';
import { diveSite, siteGuard } from './world/diveSite';import { CROPS, PENS, cropGrowth, PEN_CAP, MAX_FEED } from './game/farm';
import * as vehicleSim from './game/vehicles';
import { WATER_LEVEL } from './world/terrain';
import { discoverServerWorld } from './net/worldIdentity';
import { setInputDevice, inputDevice, glyph, localizePrompt } from './game/glyphs';

// Debug hook for headless tooling (marker meshes, Vector3, ...).
(window as unknown as Record<string, unknown>).__THREE = THREE;
(window as unknown as Record<string, unknown>).__phStats = PH_STATS;

const app = document.getElementById('app')!;

const params = new URLSearchParams(location.search);

// ?fresh=1 wipes the saves before the game reads them.
if (params.get('fresh') === '1') {
  try {
    const suffix = params.get('server') ? '-network' : '';
    localStorage.removeItem('grit-save-v1' + suffix);
    localStorage.removeItem('grit-save-v1-sandbox' + suffix);
    // First-steps progress belongs to the save it was earned in.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith('grit-onboarding-v1:')) localStorage.removeItem(k);
    }
    if (suffix) {
      localStorage.removeItem('grit-save-v1-network-g2');
      localStorage.removeItem('grit-save-v1-sandbox-network-g2');
    }
  } catch {
    // ignore
  }
}

// ?seed=123 for a reproducible world; random otherwise.
const seedParam = params.get('seed');
const seed =
  seedParam !== null && seedParam !== ''
    ? parseInt(seedParam, 10) || 0
    : (Math.random() * 0x7fffffff) | 0;

// ?sandbox=1 starts in sandbox mode (full kit, item display at spawn).
let mode: 'survival' | 'sandbox' = params.get('sandbox') === '1' ? 'sandbox' : 'survival';

// ?time=21 starts at 21:00 (0-24). t=0 is 06:00 sunrise, t=0.25 is noon.
// Sandbox defaults to noon for best inspection light.
let startT = mode === 'sandbox' ? 0.25 : 0.2;
const timeParam = params.get('time');
if (timeParam !== null && timeParam !== '') {
  const hours = parseFloat(timeParam);
  if (!Number.isNaN(hours)) startT = ((hours + 18) % 24) / 24;
}

// ?gender=m|f (default male).
let gender: 'm' | 'f' = params.get('gender') === 'f' ? 'f' : 'm';

const overlay = document.getElementById('overlay')!;
const hud = document.getElementById('hud')!;
const loadBar = document.getElementById('load-bar')!;
const loadText = document.getElementById('load-text')!;

// The menu may change save slot. Re-select after its world stops, before
// constructing any gameplay terrain, spawn, fauna or fleet.
function selectSoloWorld(): void {
  if (params.get('server')) return;
  let raw: string | null = null;
  try { raw = localStorage.getItem(mode === 'sandbox' ? 'grit-save-v1-sandbox' : 'grit-save-v1'); }
  catch { /* Storage unavailable: a transient world. */ }
  selectGeneration(generationForSave(raw, seed));
}

async function launch(assets: Assets): Promise<void> {
  if (mode === 'sandbox') {
    overlay.classList.remove('hidden');
    loadText.textContent = 'Loading sandbox display…';
    try { await Promise.all(DISPLAY_MODELS.map(assets.loadDisplay)); }
    catch (error) {
      loadText.textContent = `Cannot load sandbox display: ${String(error)}. Reload to retry.`;
      return;
    }
  }
  const server = params.get('server');
  if (!server) {
    selectSoloWorld();
    return build(assets, seed);
  }
  try {
    const world = await discoverServerWorld(server);
    selectGeneration(world.generationVersion);
    build(assets, world.seed);
  } catch (error) {
    overlay.classList.remove('hidden');
    loadText.textContent = `Cannot join: ${error instanceof Error ? error.message : 'server discovery failed'}. Reload to retry.`;
  }
}

function build(assets: Assets, seed: number): void {
  // Pin a randomly generated solo world (and the menu's selected mode) in
  // this play URL. Reload then selects the same save slot and island chain.
  if (!params.get('server')) {
    const url = new URL(location.href);
    url.searchParams.set('seed', String(seed));
    if (mode === 'sandbox') url.searchParams.set('sandbox', '1');
    else url.searchParams.delete('sandbox');
    url.searchParams.delete('fresh'); // a reset is a one-off launch action
    history.replaceState(null, '', url);
  }
  overlay.classList.add('hidden');
  hud.style.display = '';
  const canvas = document.createElement('canvas');
  app.appendChild(canvas);
  const game = new Game(canvas, seed, startT, gender, assets, { sandbox: mode === 'sandbox' });
  (window as unknown as Record<string, unknown>).__game = game;
  // Post-effect toggles for matched visual comparisons (not saved).
  (window as unknown as Record<string, unknown>).__post = game.post;
  (window as unknown as Record<string, unknown>).__waterReflection = (on: boolean): void => game.setWaterReflection(on);
  (window as unknown as Record<string, unknown>).__atmoLight = (on: boolean): void => game.setAtmosphereLight(on);
  // Icon tooling: render any item's 3D model to a PNG data URL (used by
  // tools/gen-icons.cjs to bake public/assets/icons/<id>.png).
  (window as unknown as Record<string, unknown>).__renderIcon = async (id: string, size = 512): Promise<string> => {
    await assets.loadDisplay(id);
    return renderItemIcon(id, assets, size);
  };
  (window as unknown as Record<string, unknown>).__iconList = Object.keys(ITEMS);
  // Blueprint research (roadmap 1.1): expose the tree for headless tooling.
  (window as unknown as Record<string, unknown>).__blueprints = BLUEPRINTS;
  // Campfire recipes, so batteries follow the table instead of a fixed count.
  (window as unknown as Record<string, unknown>).__cookRecipes = COOK_RECIPES;
  // Loot + creature drop tables (roadmap 1.1 verification).
  (window as unknown as Record<string, unknown>).__lootTables = { LOOT, RARE };
  (window as unknown as Record<string, unknown>).__species = SPECIES;
  // The pure spawn table, so headless checks can prove a species spawns in
  // its biome without waiting for the streamer to roll it.
  (window as unknown as Record<string, unknown>).__spawnForChunk = spawnForChunk;
  // Monuments (roadmap 1.5) for headless verification.
  (window as unknown as Record<string, unknown>).__monuments = {
    sites: monumentSites, at: monumentSiteAt, tier: monumentTier,
    layout: monumentLayout, lootTable: monumentLootTable,
  };
  // World generation (finite island world) for headless verification.
  (window as unknown as Record<string, unknown>).__worldgen = {
    generateWorld, worldFor, landMaskAt, isLand, wetness, riverStrength, lakeMask, biomeAt, themeWeightAt,
    extent: WORLD_EXTENT, mainRadius: MAIN_ISLAND_RADIUS,
  };
  // Anchor-model building (Part B) for headless verification.
  (window as unknown as Record<string, unknown>).__building = {
    resolveAnchor, validateAnchor, nearestEdge, edgeFromNormal, groundUnder,
    storey: STOREY, range: BUILD_RANGE, maxRaise: MAX_FOUNDATION_RAISE,
  };
  // Base upkeep (roadmap 1.2) for headless verification.
  (window as unknown as Record<string, unknown>).__upkeep = {
    decayScale, decayPerSecond, repairCost, repairAmount,
  };
  // Livestock & farming (roadmap 1.4) for headless verification.
  (window as unknown as Record<string, unknown>).__farm = {
    crops: CROPS, pens: PENS, cropGrowth, penCap: PEN_CAP, maxFeed: MAX_FEED,
  };
  // Jungle biome (roadmap 1.7) for headless verification.
  (window as unknown as Record<string, unknown>).__terrain = {
    biomeAt, jungleZoneAt, jungleZoneAngle, mainRadius: MAIN_ISLAND_RADIUS,
  };
  // Deep-water survey site + its guard (generation 2 only) for tooling.
  (window as unknown as Record<string, unknown>).__dive = { site: diveSite, guard: siteGuard };
  // Vehicles (Naval Update) for headless verification: the isomorphic sim
  // (stepVehicle, raftSites, tuning) and the sea surface height.
  (window as unknown as Record<string, unknown>).__vehicles = { ...vehicleSim, WATER_LEVEL };
  // Prompt device switching for headless verification.
  (window as unknown as Record<string, unknown>).__glyphs = { setInputDevice, inputDevice, glyph, localizePrompt };
  // After the first play the overlay becomes a plain resume screen: the
  // overlay's own click handler re-locks the pointer (Game wires it).
  const grid = overlay.querySelector('.controls-grid');
  const gridHtml = grid ? grid.outerHTML : '';
  const shell = overlay.querySelector('.menu-shell')!;
  shell.innerHTML = `
    <div class="brand">
      <h1>PAUSED</h1>
      <div class="tagline">GRIT // Survival sandbox</div>
    </div>
    <div class="resume-hint" data-pad-focus>Click to resume</div>
    <button id="settings-btn" type="button">Graphics settings</button>
    <button id="map-btn" type="button">World map (M)</button>
    ${gridHtml}
  `;
}

// Assets load immediately (the 51 MB set takes a moment); the character
// select is shown on top of the progress.
const assetsPromise = loadAssets((done, total) => {
  loadBar.style.width = `${Math.round((done / total) * 100)}%`;
  loadText.textContent = `Loading assets ${done}/${total}`;
});
assetsPromise.catch((e: Error) => {
  loadText.textContent = `Failed to load assets: ${e.message}`;
});

if (params.get('menu') === '0') {
  // Headless / direct start: no character select, no overlay.
  overlay.classList.add('hidden');
  assetsPromise.then(launch);
} else {
  const btnM = document.getElementById('gender-m')!;
  const btnF = document.getElementById('gender-f')!;
  const modeS = document.getElementById('mode-survival')!;
  const modeX = document.getElementById('mode-sandbox')!;
  const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
  playBtn.disabled = true;

  const setGender = (g: 'm' | 'f'): void => {
    gender = g;
    btnM.classList.toggle('selected', g === 'm');
    btnF.classList.toggle('selected', g === 'f');
  };
  setGender(gender);
  btnM.addEventListener('click', () => setGender('m'));
  btnF.addEventListener('click', () => setGender('f'));

  const setMode = (m: 'survival' | 'sandbox'): void => {
    mode = m;
    modeS.classList.toggle('selected', m === 'survival');
    modeX.classList.toggle('selected', m === 'sandbox');
  };
  setMode(mode);
  modeS.addEventListener('click', () => setMode('survival'));
  modeX.addEventListener('click', () => setMode('sandbox'));

  assetsPromise.then((assets) => {
    // Live 3D backdrop: the camera pans over the real world with weather
    // and day/night advancing while the menu is open.
    hud.style.display = 'none';
    const menuCanvas = document.createElement('canvas');
    app.appendChild(menuCanvas);
    selectSoloWorld();
    // A network menu has no local world identity until the player joins.
    const menu = params.get('server') ? null : new MenuScene(menuCanvas, seed, assets, startT);
    menu?.start();
    playBtn.disabled = false;
    playBtn.addEventListener('click', () => {
      playBtn.disabled = true;
      for (const button of [btnM, btnF, modeS, modeX]) (button as HTMLButtonElement).disabled = true;
      menu?.stop();
      menuCanvas.remove();
      void launch(assets);
    }, { once: true });
  });
}
