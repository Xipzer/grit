import * as THREE from 'three';
import { generationVersion, type GenerationVersion } from '../world/generation';
import { Sky } from 'three/addons/objects/Sky.js';
import { makeSkyMaterial } from './sky';
import { World, Placed, ObjType, SHADOW_ONLY_LAYER } from '../world/World';
import { TerrainPrefetch } from '../world/TerrainPrefetch';
import { atmosphereUniforms, setHazeColors, updateCloudShadows } from '../world/atmosphere';
import { Assets } from '../world/assets';
import { makeWaterSurface, seaSwell, WaterUniforms, WATER_SURFACE_OFFSET } from '../world/water';
import { PostFX } from './PostFX';
import { WATER_LEVEL, CHUNK, biomeAt, radiationRateAt } from '../world/terrain';
import { DAY_LENGTH } from '../world/dayCycle';
import { Player } from './Player';
import { diveSite } from '../world/diveSite';
import { STRUCTURE_MATERIAL_LIST } from '../world/structureMaterials';
import { Input } from './Input';
import { TouchControls } from '../ui/TouchControls';
import { Character } from './Character';
import { Interact, type TargetInfo } from './Interact';
import { ThreatOverlay } from '../ui/ThreatOverlay';
import { DeathScreen, formatAlive } from '../ui/DeathScreen';
import { Inventory, type Armour } from './Inventory';
import { planSmelt } from './smelting';
import { COOK_BY_ID } from './cooking';
import { breedOf, mountSpec } from './horses';
import { SPECIES_BY_ID } from './creatures';
import { Survival } from './Survival';
import { Particles, ParticleKind } from './Particles';
import { Audio, HarvestSound } from './Audio';
import { Weather, WEATHER_GLYPH } from './Weather';
import { workbenchLevelAt, furnaceAt, Recipe, SMELT_BATCH_LIMIT, CRAFT_BATCH_LIMIT } from './recipes';
import { item, ITEMS } from './items';
import { isConsumable } from './consumables';
import { Research, BLUEPRINTS, blueprintById, blueprintForTier, bookForItem } from './blueprints';
import { setHeldProtos } from './Tools';
import { Weapon } from './Weapon';
import { Projectiles } from './Projectiles';
import { CreatureManager } from './CreatureManager';
import { NOISE_R } from './creatureBrain';
import { Airdrop } from './Airdrop';
import { Power, BATTERY_CAPACITY } from './power';
import { Upkeep } from './upkeep';
import { Farm } from './farm';
import { Vehicles, type Vehicle } from './Vehicle';
import { HOLD_SLOTS, RAFT_HP, transferCargo, type FleetSave } from './Vehicle';
import { Handcarts, type CartSave } from './Handcarts';
import { CartPushPose } from './fp/CartPushPose';
import { VehicleInput, SKIFF_SERVICE_SPEED, landSpec, isPoweredBoat, boatTank, NET_VEHICLE_KITS, isAircraft, usesFuel, hasPassengerSeat,
  fuelBurnRate, hullHint, hullCondition as conditionOf, HULL_CONDITION_LABEL } from './vehicles';
import { FUEL_PER_WOOD } from './upkeep';
import { buildSandboxDisplay } from './Sandbox';
import { Multiplayer } from './Multiplayer';
import { Hud, hitKind, HitKind } from '../ui/Hud';
import { Menus } from '../ui/Menus';
import { ChatPanel } from '../ui/Chat';
import { ChatLog } from './ChatLog';
import { MapPanel } from '../ui/Map';
import {
  Waypoint, loadWaypoints, normalizeWaypoints, saveWaypoints,
} from './waypoints';
import { monumentSites } from '../world/terrain';
import {
  GraphicsSettings, GRAPHICS_PRESETS, defaultGraphicsSettings, loadGraphicsSettings,
  matchGraphicsPreset, normalizeGraphicsSettings, saveGraphicsSettings,
} from './graphicsSettings';
import {
  KeybindAction, Keybinds, codeFor, isAction, keybinds, setKeybind, resetKeybinds,
} from './keybinds';
import {
  AudioSettings, defaultAudioSettings, loadAudioSettings, normalizeAudioSettings, saveAudioSettings,
} from './audioSettings';
import {
  AccessibilitySettings, applyAccessibilityToDocument, defaultAccessibilitySettings,
  loadAccessibilitySettings, normalizeAccessibilitySettings, saveAccessibilitySettings,
} from './accessibility';
import {
  GamepadSettings, defaultGamepadSettings, defaultPadBindings, loadGamepadSettings,
  normalizeGamepadSettings, saveGamepadSettings, withPadBinding, type PadAction,
} from './gamepadSettings';
import { PadController, type PadMode } from './Gamepad';
import { GroundBags, type GroundBagSave } from './GroundBags';
import type { BagOp, ContainerView } from '../ui/Menus';
import { BOX_SLOTS, boxPreview, sanitizeBoxLabel } from './storageBox';
import { PadNav, type NavDir } from '../ui/PadNav';
import {
  glyph, glyphHtml, inputDevice, onInputDeviceChange, setInputDevice, setPadBindingsSource, watchKeyboardMouse,
} from './glyphs';

const RENDER_DIST_MAX = 4; // chunks (64 m each)
const RENDER_DIST_MIN = 2;
// The water shader's mirror weight is zero beyond 210 m (water.ts, `near`);
// the swell moves the surface at most 0.66 m either way (seaSwell).
const REFLECTION_RANGE = 212;
const SWELL_MAX = 0.7;
/** Coarse sea-floor field: 256 m square, 16 m texels, one row per frame. */
const WATER_FLOOR_N = 16;
const WATER_FLOOR_SIZE = 256;
/** Fine shoreline ring: 96 m square, 2 m texels, one row per frame. */
const WATER_NEAR_N = 48;
const WATER_NEAR_SIZE = 96;
/** Frame-time (ms) thresholds for the adaptive render distance. */
const PERF_DOWN_MS = 22; // below ~45 fps: shrink the view
const PERF_UP_MS = 13.5; // above ~74 fps: grow it back
const PERF_ADAPT_SEC = 1.5; // how long a trend must hold before changing
/** Chunks around the player that render cheap detail (grass, decoration). */
const DETAIL_DIST = 2;
/** Chunks around the player that cast shadows. */
const SHADOW_DIST = 2;/** Milliseconds of chunk generation allowed per frame (at least one chunk). */
const GEN_BUDGET_MS = 6;
/** Terrain chunks queued on the workers at once (see TerrainPrefetch). */
const TERRAIN_PREFETCH_IN_FLIGHT = 4;
const SAVE_KEY = 'grit-save-v1';
const EXIT_VIEW_SECONDS = 0.35;
/** Ground speed multiplier while riding a tamed horse (walk 1.6x,
 *  gallop 1.6x: a canter beats the player's sprint). */

// Sky night-patch + fog stops (night -> day). The daytime sky itself is the
// Preetham scattering model from the three.js Sky addon.
const NIGHT_ZEN = new THREE.Color(0.010, 0.020, 0.055);
const DAY_HOR = new THREE.Color(0.66, 0.79, 0.89);
const DAY_ZEN = new THREE.Color(0.02, 0.08, 0.36);
const DAWN_HOR = new THREE.Color(0.95, 0.46, 0.20);
const SUBMERGED_HOR = new THREE.Color(0x206477);
const NIGHT_HOR = new THREE.Color(0.030, 0.050, 0.100);
// Weather greys the horizon/fog (cloud cover) and a lightning strike
// briefly brightens it.
const GREY_HOR = new THREE.Color(0.42, 0.45, 0.50);
const FLASH_HOR = new THREE.Color(0.72, 0.78, 0.95);
// Jungle canopy shade: greenish horizon + dimmer light (roadmap 1.7).
const JUNGLE_HOR = new THREE.Color(0.10, 0.20, 0.12);

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface SaveData {
  seed: number;
  generationVersion?: GenerationVersion;
  vehicles?: FleetSave;
  carts?: CartSave[];
  inventory: ReturnType<Inventory['serialize']>;
  stats: Parameters<Survival['load']>[0];
  time: number;
  placed: Placed[];
  objHp: Record<string, number>;
  containerRemainders?: World['containerRemainders'];
  extra: { x: number; y: number; z: number; scale: number; rot: number }[];
  /** Blueprint research state (roadmap 1.1). */
  research?: import('./blueprints').ResearchSave;
  /** Power grid wire links (roadmap 1.3). Battery charge rides on the
   *  placed structures' extra state. */
  power?: { links: [string, string][] };
  /** Dropped stacks lying on the ground (solo). */
  groundBags?: GroundBagSave;
  /** Tamed horses (mounts). */
  mounts?: import('./CreatureManager').TamedSave[];
}

/**
 * One queued craft: the recipe, whether it is the furnace batch, and how
 * long the job takes. The queue is session state, not saved.
 */
interface CraftJob {
  recipe: Recipe;
  batch: boolean;
  duration: number;
}

/**
 * GRIT — survival game.
 * Owns the renderer/scene, streams chunks around the player, runs the
 * day/night cycle, survival stats, crafting and saving.
 */
/** Seconds of fuel left at the current burn that triggers the warning. */
const LOW_FUEL_SECONDS = 20;

export class Game {
  private renderer: THREE.WebGLRenderer;
  /** Visual-only post stack (HDR MSAA, AO, bloom, ACES, grade). */
  readonly post: PostFX;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private vmCamera: THREE.PerspectiveCamera;
  /** Recoil punch already applied to the aim (pitch, yaw). */
  private lastPunch = new THREE.Vector3();
  /** Take-off feet height and airborne flag (vault detection, presentation only). */
  private lastFeetY = 0;
  private airborne = false;
  /** Fastest fall speed of the current airborne spell (landing roll). */
  private fallV = 0;
  /** Aim recoil queued by Weapon this frame (pitch, yaw), applied at frame end. */
  private pendingKick = new THREE.Vector2();
  /** PiP scope overlay: a clip-space fullscreen quad drawn as a third pass on
   *  top of the world + viewmodel when a scoped weapon is at full ADS. */
  private scopeScene: THREE.Scene;
  private scopeMat: THREE.ShaderMaterial;
  private scopeCam: THREE.Camera;
  private sun: THREE.DirectionalLight;
  private moon: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private water: THREE.Mesh;
  private waterUniforms: WaterUniforms;
  /** Coarse sea-floor height field for depth absorption, sampled lazily. */
  private waterFloor = new THREE.DataTexture(new Uint8Array(WATER_FLOOR_N * WATER_FLOOR_N), WATER_FLOOR_N, WATER_FLOOR_N, THREE.RedFormat);
  private waterFloorOrigin = new THREE.Vector2(1e9, 1e9);
  private waterFloorRow = WATER_FLOOR_N;
  /** Fine shoreline ring for foam, same lazy row-by-row refresh. */
  private waterNear = new THREE.DataTexture(new Uint8Array(WATER_NEAR_N * WATER_NEAR_N), WATER_NEAR_N, WATER_NEAR_N, THREE.RedFormat);
  private waterNearOrigin = new THREE.Vector2(1e9, 1e9);
  private waterNearRow = WATER_NEAR_N;
  /** Planar water reflection: a mirrored camera into a quarter-size target. */
  private reflectionTarget: THREE.WebGLRenderTarget | null = null;
  private reflectionCam = new THREE.PerspectiveCamera();
  private reflectionMirror = new THREE.Matrix4();
  private reflectionClip = new THREE.Plane();
  private reflectionQ = new THREE.Vector4();
  private reflectionPlane = new THREE.Vector4();
  private waterReflection = true;
  /** Atmosphere-driven light: drifting cloud shadows + dawn/dusk shafts. */
  private sunDir = new THREE.Vector3(0, 1, 0);
  private atmoLight = true;
  private eyeWave = { h: 0, dx: 0, dz: 0 };
  private torchLight: THREE.PointLight;
  private lightning: THREE.DirectionalLight;
  private rainField: THREE.LineSegments;
  private lastYaw = 0;
  private lastPitch = 0;
  private tmpColor = new THREE.Color();
  private tmpColor2 = new THREE.Color();

  readonly world: World;
  readonly assets: Assets;
  readonly player: Player;
  readonly input: Input;
  readonly inventory: Inventory;
  readonly survival = new Survival();
  /** Sandbox mode: full kit, frozen stats, item display around spawn. */
  readonly sandbox: boolean;
  readonly character: Character;
  readonly interact: Interact;
  readonly weapon: Weapon;
  readonly projectiles: Projectiles;
  /** Fauna layer (roadmap 1.6): streamed, chunk-scoped creatures. */
  readonly creatures: CreatureManager;
  readonly hud: Hud;
  readonly menus: Menus;
  readonly particles: Particles;
  readonly audio = new Audio();
  readonly weather: Weather;
  /** Blueprint research tree (roadmap 1.1): pages, books, active research. */
  readonly research = new Research();
  /** Airdrop supply drops (roadmap 1.5). */
  readonly airdrop: Airdrop;
  /** Power grid (roadmap 1.3): nodes, wire links and battery charge. */
  readonly power = new Power();
  /** Base upkeep & decay (roadmap 1.2). */
  readonly upkeep: Upkeep;
  /** Livestock & farming (roadmap 1.4). */
  readonly farm: Farm;
  /** Vehicles (Naval Update): rafts, boarding and the paddle sim. */
  readonly vehicles: Vehicles;
  readonly carts: Handcarts;
  private cartPose: CartPushPose;
  /** Multiplayer session when launched with ?server=ws://... . */
  multiplayer: Multiplayer | null = null;
  /** A menu opened from the pause screen returns to it when closed; one
   *  opened while playing returns straight to play. */
  private menuFromPause = false;

  private seed: number;
  private spawnPoint: { x: number; y: number; z: number };
  private time: number;
  private timeOfDay: number;
  private saveKey: string;
  private saveTimer = 0;
  private powerVisT = 0;
  private cableVersion = -1;
  private stepAcc = 0;
  private wasInWater = false;
  private inRadiation = false;
  /** Adaptive render distance: chunk radius scaled by measured frame time. */
  private renderDist = RENDER_DIST_MAX;
  /** Ceiling for the adaptive render distance, from the graphics choice. */
  private renderDistCap = RENDER_DIST_MAX;
  /** A saved or player-chosen setting stops the automatic Low fallback. */
  private autoQualityLocked = false;
  /** Graphics options (resolution, effects, view distance) for this device. */
  graphics: GraphicsSettings;
  /** Rebindable keys for this device (the live map Input reads). */
  readonly keybinds: Keybinds;
  /** Volume options for this device. */
  audioSettings: AudioSettings;
  /** Accessibility options for this device (scale, palette, captions). */
  accessibility: AccessibilitySettings;
  /** Controller options and bindings for this device. */
  gamepadSettings: GamepadSettings;
  /** Gamepad API poller and the menu focus navigator it drives. */
  readonly pad: PadController;
  readonly padNav = new PadNav();
  private padConnected: string | null = null;
  private padLegendKey = '';
  /** Dropped stacks on the ground (solo; the server has its own bags). */
  groundBags!: GroundBags;
  /** Creature awareness markers and damage-direction arcs. */
  threats!: ThreatOverlay;
  /** Death screen (online) and recap card (solo). */
  deathScreen!: DeathScreen;
  /** Seconds of play in this life (since the last spawn). */
  lifeT = 0;
  /** The last creature that hurt us, for the death cause. */
  private lastHurt: { name: string; at: number } | null = null;
  /** Where we last died, on the compass and map until reached or expired. */
  deathMark: { x: number; z: number; label: string; ttl: number; bag: boolean } | null = null;
  private deathLabel = '';
  private threatV = new THREE.Vector3();
  /** The storage box open beside the bag: a solo placed box or a server id. */
  container: { solo?: Placed; netId?: number } | null = null;
  /** Online inventory intents waiting for their receipt, by action id. */
  private pendingBag = new Map<number, (p: Record<string, unknown>) => void>();
  /** The low-health caption fired; re-arms once health recovers. */
  private lowHpCaptioned = false;
  /** Craft jobs waiting to run, oldest first; the first one is in progress. */
  private craftQueue: CraftJob[] = [];
  /** Seconds spent on the first queued job. */
  private craftProgress = 0;
  /** In-game chat log (persisted per browser session) and its HUD panel. */
  readonly chat = new ChatLog();
  private chatPanel: ChatPanel | null = null;
  /** The pointer was locked when the chat line opened: re-lock on close. */
  private chatFromLock = false;
  /** Player waypoints (per device) and the world map panel that edits them. */
  waypoints: Waypoint[] = [];
  readonly worldMap: MapPanel;
  /** The hull whose low-fuel warning has been shown (once per dip). */
  private lowFuelWarned: Vehicle | null = null;
  /** The map was opened from the pause screen: closing returns there. */
  private mapFromPause = false;
  private frameEma = 1 / 60;
  private adaptTimer = 0;
  private eye = new THREE.Vector3();
  // Residual deck-to-swimmer translation, applied only to the drawn eye.
  private exitViewOffset = new THREE.Vector3();
  private exitViewRemaining = 0;
  /** Scratch vectors: raft seat / exit point and paddle intent. */
  private seat = new THREE.Vector3();
  private paddle: VehicleInput = { throttle: 0, steer: 0 };
  private frustum = new THREE.Frustum();
  /** Smoothed cost of one chunk build (ms), for the streaming budget. */
  private chunkBuildMs = 8;
  private shadowFrustum = new THREE.Frustum();
  private shadowViewProj = new THREE.Matrix4();
  private viewProj = new THREE.Matrix4();
  private overlay: HTMLElement;
  /** On-screen touch controls on iOS/iPadOS; null on pointer devices. */
  private touch: TouchControls | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    seed: number,
    startT: number,
    gender: 'm' | 'f',
    assets: Assets,
    opts: { sandbox?: boolean } = {},
  ) {
    this.seed = seed;
    this.weather = new Weather(seed);
    this.assets = assets;
    this.sandbox = !!opts.sandbox;
    this.saveKey = this.sandbox ? 'grit-save-v1-sandbox' : SAVE_KEY;
    this.inventory = new Inventory(this.sandbox ? 64 : 24);
    this.time = DAY_LENGTH * startT;
    this.timeOfDay = startT;

    // Graphics options load before anything is built: the renderer's pixel
    // ratio, shadows, post effects and the initial view distance all follow
    // the saved (or default High) choice. A saved choice also opts out of
    // the automatic Low fallback; a fresh device can still be dropped to Low
    // by adaptQuality when the measured frame time stays over budget.
    const savedGraphics = loadGraphicsSettings();
    this.graphics = savedGraphics ?? defaultGraphicsSettings();
    this.autoQualityLocked = !!savedGraphics;
    this.renderDistCap = this.graphics.renderDistance;
    this.renderDist = Math.min(RENDER_DIST_MAX, this.renderDistCap);

    // Keys and volumes are per device too. The keybind map is live (Input
    // reads it every frame); Audio keeps the volumes until its context
    // exists, then init uses them for the bus gains.
    this.keybinds = keybinds();
    this.audioSettings = loadAudioSettings() ?? defaultAudioSettings();
    this.audio.applyVolumes(this.audioSettings);
    // Accessibility applies to the document before the HUD is built, so the
    // first frame already has the right scale and palette.
    this.accessibility = loadAccessibilitySettings() ?? defaultAccessibilitySettings();
    applyAccessibilityToDocument(this.accessibility);
    // Controller bindings feed the prompt glyphs; real keyboard / mouse use
    // switches the prompts back.
    this.gamepadSettings = loadGamepadSettings() ?? defaultGamepadSettings();
    setPadBindingsSource(() => this.gamepadSettings.bindings);
    watchKeyboardMouse();
    document.body.dataset.input = inputDevice();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.graphics.resolutionScale);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = this.graphics.shadows;
    // three r187 removed PCFSoftShadowMap and swaps in PCFShadowMap on the
    // first shadow render. Ask for it directly: same image, and shaders
    // compiled before that first render (the load warm-up) get the right key.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.post = new PostFX(this.renderer);
    this.post.set('ao', this.graphics.ssao);
    this.post.set('bloom', this.graphics.bloom);
    this.post.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 900);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    // Viewmodel pass: the first-person weapon is drawn with a narrower FOV
    // and a much closer near plane (AAA convention: ~54 deg gun FOV, 1 cm
    // near), so it can sit close to the body without clipping. The character
    // group lives on layer 1; the world camera only sees layer 0.
    this.vmCamera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.01, 10);
    this.vmCamera.rotation.order = 'YXZ';
    this.vmCamera.layers.set(1); // viewmodel only

    // PiP scope overlay (sniper): a clip-space fullscreen quad in its own
    // scene, drawn last. The lens is transparent (the zoomed world shows
    // through), the housing is opaque black, and a reticle + eyebox shadow
    // are composited inside the lens.
    this.scopeScene = new THREE.Scene();
    this.scopeMat = new THREE.ShaderMaterial({
      uniforms: {
        uScope: { value: 0 },
        // Lens radius in screen-height units (p.y spans the full height).
        // 0.34 -> lens ~68% of height ~ 38% of width (ref: 28-40% of width).
        uRadius: { value: 0.34 },
        uEye: { value: new THREE.Vector2() },
        uShadow: { value: 0.55 },
        uAspect: { value: 1 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uScope;
        uniform float uRadius;
        uniform vec2 uEye;
        uniform float uShadow;
        uniform float uAspect;
        varying vec2 vUv;
        void main() {
          if (uScope < 0.002) discard;
          // p in screen-height units (p.y spans the full height); x scaled by
          // aspect so the lens is a true circle on any window.
          vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
          float d = length(p);
          float lens = 1.0 - smoothstep(uRadius - 0.012, uRadius, d);
          float h = 1.0 - lens; // housing (outside the lens)
          // Reticle: thin crosshair with a centre gap + centre dot.
          float lw = 0.0035;
          float gap = 0.02;
          float inLens = step(d, uRadius);
          float rx = smoothstep(lw, lw * 0.4, abs(p.x)) * step(gap, abs(p.y)) * inLens;
          float ry = smoothstep(lw, lw * 0.4, abs(p.y)) * step(gap, abs(p.x)) * inLens;
          float dot = smoothstep(0.005, 0.0025, d);
          float ret = clamp(max(max(rx, ry), dot), 0.0, 1.0);
          // Scope shadow: darkens toward the lens edge; stronger and shifted
          // opposite the eye as it leaves the box (turning the head).
          vec2 e = uEye * 0.6;
          float eyeMag = clamp(length(uEye) * 2.5, 0.0, 1.0);
          float sh = uShadow * (0.2 + 0.8 * eyeMag)
                   * smoothstep(uRadius * 0.45, uRadius * 0.98, length(p + e * 0.4))
                   * lens;
          // Composite: opaque black housing outside, shadow + reticle inside.
          vec3 col = vec3(0.015, 0.015, 0.02);
          float a = h;
          col = mix(col, vec3(0.0), sh);
          a = max(a, sh);
          col = mix(col, vec3(0.92, 0.94, 0.96), ret);
          a = max(a, ret);
          gl_FragColor = vec4(col, a * uScope);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const scopeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.scopeMat);
    scopeQuad.frustumCulled = false;
    this.scopeScene.add(scopeQuad);
    this.scopeCam = new THREE.Camera();

    // Sky: a layered GRIT shader on the Sky addon's camera-following dome:
    // horizon-to-zenith gradient, sun disc/glow, drifting cloud banks and the
    // existing night gradient + moon disc blend.
    this.sky = new Sky();
    // A sphere keeps the gradient and cloud interpolation seam-free; the
    // addon's box shows face edges across a smooth sky.
    this.sky.geometry.dispose();
    this.sky.geometry = new THREE.SphereGeometry(1, 32, 16);
    this.sky.scale.setScalar(450000);
    this.sky.material = makeSkyMaterial();
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);

    // Starfield: fixed world-space directions on a sphere just inside the
    // camera's far plane; opacity follows the night factor.
    const N_STARS = 1000;
    const starPos = new Float32Array(N_STARS * 3);
    for (let i = 0; i < N_STARS; i++) {
      let y = Math.random() * 2 - 1;
      if (y < -0.1 && Math.random() < 0.9) y = Math.random() * 0.5; // keep most above the horizon
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      starPos[i * 3] = Math.cos(a) * r * 850;
      starPos[i * 3 + 1] = y * 850;
      starPos[i * 3 + 2] = Math.sin(a) * r * 850;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starCanvas = document.createElement('canvas');
    starCanvas.width = starCanvas.height = 32;
    const sg = starCanvas.getContext('2d')!;
    const grad = sg.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.7)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    sg.fillStyle = grad;
    sg.fillRect(0, 0, 32, 32);
    const starMat = new THREE.PointsMaterial({
      color: 0xcdd8ff,
      size: 1.6,
      sizeAttenuation: false,
      map: new THREE.CanvasTexture(starCanvas),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.stars = new THREE.Points(starGeo, starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1;
    this.scene.add(this.stars);

    // Pooled harvest/impact particles.
    this.particles = new Particles();
    this.scene.add(this.particles.points);

    this.scene.background = new THREE.Color();
    // Fog fully closes at the render boundary so chunk edges never show.
    this.scene.fog = new THREE.Fog(0x87c7eb, 100, this.renderDist * CHUNK - 8);

    // Hemisphere light (sky/ground bounce) reads more natural than a flat ambient.
    this.hemi = new THREE.HemisphereLight(0x87c7eb, 0x5a4a3a, 0.5);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.castShadow = this.graphics.shadows;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -80; sc.right = 80; sc.top = 80; sc.bottom = -80;
    sc.near = 10; sc.far = 500;
    this.sun.shadow.bias = -0.0004;
    // The shadow camera also sees the shadow-only layer: off-screen near
    // trees cast shadows into view without a main-pass draw.
    this.sun.shadow.camera.layers.enable(0);
    this.sun.shadow.camera.layers.enable(SHADOW_ONLY_LAYER);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.moon = new THREE.DirectionalLight(0x8899cc, 0);
    this.scene.add(this.moon);
    this.scene.add(this.moon.target);

    // Ocean: an animated swell surface that follows the player. It reaches
    // well past the fog so the sea reads as open water from any shore; the
    // island world itself is finite (src/world/worldgen.ts).
    const water = makeWaterSurface(900, 160);
    this.water = water.mesh;
    this.waterUniforms = water.uniforms;
    this.water.position.y = WATER_LEVEL + WATER_SURFACE_OFFSET;
    this.scene.add(this.water);
    this.waterUniforms.uFloorTex.value = this.waterFloor;
    this.waterFloor.minFilter = this.waterFloor.magFilter = THREE.LinearFilter;
    this.waterUniforms.uFloorSize.value = WATER_FLOOR_SIZE;
    this.waterUniforms.uNearTex.value = this.waterNear;
    this.waterNear.minFilter = this.waterNear.magFilter = THREE.LinearFilter;
    this.waterUniforms.uNearSize.value = WATER_NEAR_SIZE;
    this.waterUniforms.uWaterY.value = this.water.position.y;
    this.setWaterReflection(true);

    // Rain: a 70 m box of short streaks that follows the player (like the
    // water plane). CPU-updated wraparound; opacity and tilt follow the
    // weather profile, so it fades in/out with the rain blend.
    this.rainField = this.buildRainField();
    this.scene.add(this.rainField);

    // Lightning: a dedicated flash light (the sun stays put so shadows do
    // not strobe). Intensity is driven by the weather's flash envelope.
    this.lightning = new THREE.DirectionalLight(0xbfd4ff, 0);
    this.lightning.position.set(60, 120, 40);
    this.scene.add(this.lightning);
    this.scene.add(this.lightning.target);

    this.world = new World(seed, assets, this.scene);
    this.world.terrainPrefetch = new TerrainPrefetch(seed);
    this.player = new Player(this.world);
    this.player.eyeHeight = gender === 'f' ? 1.55 : 1.62;
    this.spawnPoint = this.world.findSpawn();
    this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);

    this.overlay = document.getElementById('overlay')!;
    this.input = new Input(canvas);
    this.hud = new Hud();
    this.threats = new ThreatOverlay();
    this.deathScreen = new DeathScreen();
    this.deathScreen.onWakeNow = () => { this.multiplayer?.net.sendAction('respawn', {}); };
    this.hud.captionsEnabled = this.accessibility.captions;
    this.pad = new PadController(this.input, {
      mode: () => this.padMode(),
      settings: () => this.gamepadSettings,
      onActivity: () => setInputDevice('pad'),
      tap: (code) => this.tapKey(code),
      pause: () => this.padPause(),
      resume: () => this.padResume(),
      back: () => (this.padMode() === 'pause' ? this.padResume() : this.tapKey('Escape')),
      navMove: (dir) => this.padNavMove(dir),
      navConfirm: () => this.padNavConfirm(),
      menuExtra: (kind) => {
        if (this.menus.padInvAction(kind, this.padNav.current)) this.audio.uiClick();
      },
      mapPan: (dx, dy) => this.worldMap.panBy(-dx, -dy),
      mapZoom: (f) => this.worldMap.zoomAt(320, 320, f),
      mapToggleWaypoint: () => this.worldMap.toggleAt(320, 320),
      side: (dir) => this.padSide(dir),
      capture: (button) => this.menus.capturePadButton(button),
    });
    this.menus = new Menus(this.inventory, {
      craftLevel: () => this.multiplayer
        ? this.multiplayer.net.workbenchLevel()
        : workbenchLevelAt(this.world.placedList(), this.player.pos.x, this.player.pos.z),
      nearFurnace: () => this.multiplayer ? this.multiplayer.net.nearFurnace() : furnaceAt(this.world.placedList(), this.player.pos.x, this.player.pos.z),
      smeltCounts: () => this.multiplayer?.net.inventory,
      onCraft: (r, batch) => this.craft(r, batch),
      craftQueue: () => this.craftQueueView(),
      onQueueCraft: (r, batch) => this.queueCraft(r, batch),
      onQueueCancel: (i) => this.cancelCraft(i),
      onQueueClear: () => this.clearCraftQueue(),
      research: this.research,
      nearWorkbench: () =>
        (this.multiplayer ? this.multiplayer.net.workbenchLevel() : workbenchLevelAt(this.world.placedList(), this.player.pos.x, this.player.pos.z)) >= 1,
      onResearch: (bpId) => this.researchPage(bpId),
      onCancelResearch: () => this.research.cancel(),
      clan: () => this.multiplayer ? this.multiplayer.clan() : null,
      nearby: () => this.multiplayer?.nearbyPlayers() ?? [],
      onClanAction: (op, payload) => this.multiplayer?.clanAction(op, payload),
      shop: () => this.multiplayer ? this.multiplayer.shop() : null,
      nearShop: () => this.multiplayer?.nearTradePost() ?? null,
      shopCounts: () => this.multiplayer?.net.inventory,
      onShopAction: (op, payload) => this.multiplayer?.shopAction(op, payload),
      door: () => this.multiplayer ? this.multiplayer.door() : null,
      nearDoor: () => this.multiplayer?.nearDoor(this.player.yaw) ?? null,
      onDoorAction: (op, payload) => this.multiplayer?.doorAction(op, payload),
      onInventoryIntent: (op, payload) => {
        if (!this.multiplayer) return false;
        this.multiplayer.net.inventoryIntent(op, payload);
        return true;
      },
      onBagOp: (op) => this.bagOp(op),
      container: () => this.containerView(),
      graphics: () => this.graphics,
      onGraphics: (patch) => this.applyGraphics(patch),
      keybinds: () => this.keybinds,
      onKeybind: (action, code) => this.applyKeybind(action, code),
      resetKeybinds: () => {
        resetKeybinds();
        this.touch?.refreshKeyLabels();
        this.hud.refreshKeyHints();
      },
      audio: () => this.audioSettings,
      onAudio: (patch) => this.applyAudio(patch),
      onCook: (id) => this.cook(id),
      fireLit: () => this.multiplayer
        ? !!this.multiplayer.net.nearCampfire(3)?.lit
        : this.world.nearLitFire(this.player.pos.x, this.player.pos.z, 3),
      accessibility: () => this.accessibility,
      onAccessibility: (patch) => this.applyAccessibility(patch),
      gamepad: () => ({ settings: this.gamepadSettings, connected: this.pad.connected }),
      onGamepad: (patch) => this.applyGamepad(patch),
      onPadBind: (action, button) => this.applyPadBinding(action, button),
      resetPadBinds: () => this.applyGamepad({ bindings: defaultPadBindings() }),
    });
    this.research.onChange = () => {
      if (this.menus.open === 'craft') this.menus.refresh();
    };

    // Social HUD: chat log + line, kill feed and online list. The log
    // restores this browser session's conversation; the player list stays
    // hidden until a server roster arrives.
    this.chat.loadSaved();
    // Prompts that are not part of the HUD follow the device too.
    onInputDeviceChange((d) => {
      const hint = this.overlay.querySelector('.resume-hint');
      if (hint) hint.textContent = d === 'pad' ? `Press ${glyph('confirm', 'pad')} to resume` : 'Click to resume';
    });
    this.chatPanel = new ChatPanel(this.chat, {
      onSend: (text, channel) => this.sendChat(text, channel),
      onOpenChange: (open) => this.onChatOpen(open),
    });
    this.chatPanel.setPlayers([]);

    // World map (M): the island silhouette plus monuments, base, clan
    // mates, the player and this device's waypoints. Waypoint edits go
    // through setWaypoints, which persists them and moves the compass pips.
    this.waypoints = loadWaypoints();
    this.worldMap = new MapPanel({
      seed: () => this.seed,
      player: () => ({ x: this.player.pos.x, z: this.player.pos.z, yaw: this.input.yaw }),
      monuments: () => monumentSites(this.seed),
      base: () => this.baseMarker(),
      mates: () => this.multiplayer?.mateMarkers() ?? [],
      waypoints: () => this.waypoints,
      death: () => this.deathMark,
      setWaypoints: (list) => this.setWaypoints(list),
      vehicles: () => this.multiplayer ? this.multiplayer.vehicleMarkers()
        : this.vehicles.list.map((v) => ({ id: v.id, kind: v.kind, name: v.name, x: v.state.x, z: v.state.z,
          heading: v.state.heading,
          state: v === this.vehicles.boarded ? 'aboard' as const : v.wrecked ? 'wreck' as const : 'parked' as const,
          // Solo: every kit-built hull is yours; the world's rafts are not.
          owned: v.kind !== 'raft', condition: v.condition === 'intact' ? undefined : v.conditionLabel, upkeep: v.upkeepNote || undefined })),
    }, document.getElementById('map-panel')!);
    this.hud.setWaypoints(this.waypoints);

    // Airdrops (roadmap 1.5): periodic supply drops with a beacon.
    this.airdrop = new Airdrop(this.world, this.scene, assets);
    this.airdrop.onSpawn = () => {
      this.hud.toast('Airdrop incoming nearby');
      this.audio.uiOpen();
    };
    this.airdrop.onExpire = () => this.hud.toast('Airdrop despawned');
    this.airdrop.onLooted = () => this.hud.toast('Airdrop looted');

    // Base upkeep (roadmap 1.2): placed structures decay, scaled by base
    // size; generators slow it, recyclers turn scrap into fragments.
    this.upkeep = new Upkeep(this.world, this.inventory, () => this.player.pos);
    // Power grid (roadmap 1.3): a powered recycler runs on the grid.
    this.upkeep.powerAt = (p) => this.power.fractionOf(p);
    this.upkeep.onDestroyed = (p) => this.hud.toast(`${item(p.type).name} decayed`);
    this.upkeep.onProduce = (id, n) => {
      const left = this.inventory.add(id, n);
      if (n - left > 0) {
        this.hud.pickup(id, n - left);
        this.audio.pickup();
      }
    };

    // Livestock & farming (roadmap 1.4): crops grow, pens produce while
    // fed. State lives in Placed.extra, so farms save with the base.
    this.farm = new Farm(this.world, this.inventory);
    this.farm.onProduce = (id, n) => {
      this.hud.pickup(id, n);
      this.audio.pickup();
    };
    this.farm.onMessage = (text) => this.hud.toast(text);

    // First-person held prototypes (realistic GLBs from the catalog):
    // firearms + melee weapons share the grip-origin convention.
    setHeldProtos(assets.displayProtos);

    this.character = new Character(gender, assets.fp);
    this.cartPose = new CartPushPose(assets.fp?.body, gender === 'f' ? 0.95 : 1);
    this.camera.add(this.character.group);
    this.character.group.traverse((o) => o.layers.set(1));
    // The muzzle light is the one exception: it also has to reach the world
    // (layer 0), or a shot at night lights nothing but the gun.
    this.character.flashLight.layers.set(0);
    this.character.flashLight.layers.enable(1);
    this.torchLight = new THREE.PointLight(0xff9030, 0, 18, 1.6);
    this.torchLight.position.set(0.3, -0.1, -0.5);
    this.camera.add(this.torchLight);
    // The viewmodel pass needs the same lights; lights are per-layer too.
    for (const l of [this.hemi, this.sun, this.moon, this.lightning, this.torchLight]) {
      l.layers.enable(1);
    }

    this.interact = new Interact(
      this.world, this.player, this.input,
      this.inventory, this.survival,
      (t, opts) => this.hud.toast(t, opts),
    );
    this.interact.power = this.power;
    // Dedicated sessions: containers are rolled and committed by the server.
    this.interact.onRemoteContainer = (o, openedWithE) => {
      if (!this.multiplayer) return false;
      this.multiplayer.net.sendAction('openContainer', { id: o.id, openedWithE });
      return true;
    };
    this.scene.add(this.interact.ghost);
    // Rust-style storage and dropping (solo): E on a box opens it beside the
    // bag; a box that is destroyed spills its contents as a ground bag.
    this.groundBags = new GroundBags(this.scene);
    this.interact.onStorage = (p) => this.openStorage({ solo: p });
    this.world.onPlacedRemoved = (p) => {
      if (p.type !== 'storage_box') return;
      if (this.container?.solo?.id === p.id) this.closeStorage();
      const items: Record<string, number> = {};
      const box = p.extra?.box;
      box?.slots.forEach((id, i) => { if (id) items[id] = (items[id] ?? 0) + (box.counts[i] ?? 0); });
      if (Object.keys(items).length) this.groundBags.dropAll(items, p.x + 0.5, p.y, p.z + 0.5);
    };
    this.interact.onBuildPreview = (name, valid, reason) => this.hud.setBuildTag(name, valid, reason);

    // Harvest/impact feedback: material-colored particle bursts at the hit
    // point, a crosshair pickup label for routine drops, dust/sparks on
    // placement and campfire relight.
    this.interact.onHit = (o, x, y, z) => {
      const kind = this.harvestKind(o.type);
      this.particles.burst(x, y, z, kind);
      // Particle kinds 'leaf'/'spark' have no sound of their own: leaf reads
      // as wood, spark as metal.
      this.audio.harvest(kind === 'leaf' ? 'wood' : kind === 'spark' ? 'metal' : kind as HarvestSound);
      // Chopping and mining carry: nearby fauna hear the work.
      this.creatures.noise(x, y, z, NOISE_R.harvest, 'harvest');
      if (o.type === 'tree_oak' || o.type === 'tree_pine') {
        this.particles.burst(x, y + 0.5, z, 'leaf');
      }
    };
    this.interact.onPickup = (id, n) => {
      this.hud.pickup(id, n);
      this.audio.pickup();
      // Real gathering (a drop from a harvested tree/rock) completes the
      // first objective; loot from containers does not.
      if (id === 'wood' || id === 'stone') this.hud.onboarding.event('harvest');
    };
    this.interact.onBuilt = () => this.hud.onboarding.event('build');
    this.interact.onConsume = (what) => this.hud.onboarding.event(what);
    // A hit on a placed structure had no sound at all (melee or bullet): route
    // the material through the same impact palette as harvesting, at the hit
    // point so the dust/spark burst matches the sound.
    this.interact.onPlacedHit = (material, kind, x, y, z) => {
      const burst = material === 'metal' ? 'spark' : material === 'stone' ? 'dust' : 'wood';
      this.particles.burst(x, y, z, burst);
      this.audio.harvest(material === 'metal' ? 'metal' : material === 'stone' ? 'stone' : 'wood');
      if (kind === 'melee') this.audio.meleeImpact(false);
    };
    this.interact.onPlace = (x, y, z, kind) => {
      this.particles.burst(x, y, z, kind);
      if (kind === 'splash') this.audio.splash();
      else this.audio.place(kind === 'spark' ? 'metal' : 'dust');
    };
    this.interact.onOpen = (x, y, z) => {
      this.particles.burst(x, y, z, 'dust');
      this.audio.pickup();
    };
    this.interact.onCraftStation = () => {
      // Mirror the KeyQ path: open the craft menu above the resume overlay.
      this.menus.toggle('craft');
      this.audio[this.menus.open ? 'uiOpen' : 'uiClick']();
      this.overlay.classList.toggle('hidden', !!this.menus.open);
      this.syncPointer();
    };
    this.interact.onCookFire = () => {
      // Same overlay handling as the craft station: the campfire panel is a
      // normal menu over the resume screen.
      this.menus.toggle('cook');
      this.audio[this.menus.open ? 'uiOpen' : 'uiClick']();
      this.overlay.classList.toggle('hidden', !!this.menus.open);
      this.syncPointer();
    };
    // Blueprint book looted (roadmap 1.1 skip-ahead): grant the permanent
    // unlock so the tier is craftable even without researching it.
    this.interact.onBlueprintLoot = (bookId) => {
      const bp = bookForItem(bookId);
      if (bp && this.research.grantBook(bp, this.inventory)) {
        this.hud.toast(`${item(bookId).name} found — tier unlocked`, { item: bookId });
      }
    };

    // Vehicles (Naval Update): rafts on the sea near the shore. Boarding
    // snaps the camera body onto the raft's deck; exiting drops the player
    // into the water beside the hull. Deterministic sites from the seed.
    this.vehicles = new Vehicles(this.world, this.assets, this.seed);
    this.carts = new Handcarts(this.world,this.scene,this.inventory);
    this.vehicles.onLocalBoard = (v) => {
      this.carts.pushing = null;
      this.player.vel.set(0, 0, 0);
      this.player.sprinting = false;
      if (landSpec(v.kind) || isAircraft(v.kind)) return;
      this.audio.splash();
      this.particles.burst(v.state.x, v.state.y + 0.15, v.state.z, 'splash');
    };
    this.vehicles.onLocalExit = (v) => {
      // Drop over the side into the swim state, carrying the boat's
      // momentum so the exit does not stop dead. The buggy sets the
      // driver down on the ground beside it.
      v.exitPosition(this.seat);
      this.player.pos.copy(this.seat);
      this.player.eyePosition(this.eye);
      this.exitViewOffset.subVectors(this.camera.position, this.eye);
      this.exitViewRemaining = EXIT_VIEW_SECONDS;
      if (landSpec(v.kind)) {
        this.player.vel.set(0, 0, 0);
        this.player.inWater = false;
        this.player.onGround = true;
        return;
      }
      if (isAircraft(v.kind)) {
        // Off the skids; in the air that is a jump with the aircraft's drift.
        const ground = this.world.heightAt(this.seat.x, this.seat.z);
        this.player.vel.set(v.state.vx, Math.min(0, v.state.vy), v.state.vz);
        this.player.inWater = false;
        this.player.onGround = this.seat.y <= ground + 0.05;
        return;
      }
      this.player.vel.set(v.state.vx, 0, v.state.vz);
      this.player.inWater = true;
      this.player.onGround = false;
      this.audio.splash();
      this.particles.burst(this.seat.x, v.state.y + 0.1, this.seat.z, 'splash');
    };
    this.vehicles.onWrecked = (v, wasAboard) => {
      this.hud.toast(v.state.ditched ? `${v.name} flooded and is sinking`
        : wasAboard ? `Your ${v.name.toLowerCase()} was wrecked. A Repair Kit (E) patches it.` : `${v.name} wrecked`, { kind: 'damage' });
    };
    this.vehicles.onCleared = (v) => this.hud.toast(`${v.name} wreck was cleared away`, { kind: 'damage' });
    this.vehicles.onDestroyed = (v, wasAboard) => {
      if (v.state.sunk) this.hud.toast(`${v.name} sank`, { kind: 'damage' });
      if (!wasAboard) return;
      this.player.pos.set(v.state.x, v.state.y - 0.3, v.state.z);
      this.player.vel.set(0, 0, 0);
      this.player.inWater = true;
      this.hud.toast(`Your ${v.name.toLowerCase()} was destroyed`);
    };

    // Weapon state machine + pooled projectiles. Ammo is owned by the
    // inventory; the weapon borrows it through getAmmo/spendAmmo so a
    // future server can take authority over it.
    this.weapon = new Weapon();
    this.projectiles = new Projectiles(this.world, this.scene);
    this.weapon.getAmmo = () => {
      const id = this.weapon.ammoId();
      return id ? this.inventory.count(id) : 0;
    };
    this.weapon.spendAmmo = (n) => {
      const id = this.weapon.ammoId();
      if (id) this.inventory.remove(id, n);
    };
    this.weapon.muzzleWorld = (out) => {
      if (this.weapon.id === 'bow') return this.character.bowNockWorld(out, this.weapon.drawT);
      if (this.weapon.id === 'blowpipe') {
        this.player.eyePosition(out);
        return true;
      }
      return this.character.muzzleWorld(out);
    };
    this.weapon.viewDir = (out) => {
      this.input.viewDirection(out);
      return out;
    };
    this.weapon.onShot = (shots) => {
      this.exitViewRemaining = 0;
      for (const s of shots) this.projectiles.fire(s);
      this.audio.gunshot(this.weapon.id);
      this.particles.burst(shots[0].origin.x, shots[0].origin.y, shots[0].origin.z, 'spark');
      this.character.playFire();
      if (this.weapon.kind === 'gun') this.character.playMuzzleFlash();
      // Gunshots are loud: fauna hear them across NOISE_R.shot (scaled by
      // each species' hearing). A bow string only carries a few metres and
      // the blowpipe is silent, so it never spooks the jungle (roadmap 1.7).
      if (this.weapon.id !== 'blowpipe') {
        const gun = this.weapon.kind === 'gun';
        this.creatures.noise(shots[0].origin.x, shots[0].origin.y, shots[0].origin.z,
          gun ? NOISE_R.shot : NOISE_R.melee, gun ? 'shot' : 'other');
      }
    };
    this.weapon.onDryClick = () => this.audio.emptyClick();
    this.weapon.aimPitch = () => this.input.pitch;
    this.weapon.onKick = (pitch, yaw) => {
      // Aim recoil (pattern climb + recovery) moves the real aim, but it is
      // queued and applied at the END of the frame with the punch, so a shot
      // fired this frame leaves exactly along the camera axis the player sees.
      this.pendingKick.x += pitch;
      this.pendingKick.y += yaw;
    };
    this.weapon.onReloadStart = (duration) => {
      this.audio.reload();
      this.character.playReload(duration);
    };
    this.weapon.onBowRelease = () => { this.audio.bowRelease(); this.character.playBowRelease(); };
    this.weapon.onBowDrawStart = () => this.audio.bowDraw();
    this.weapon.onSwing = () => this.audio.swingWhoosh();
    this.projectiles.onImpact = (hit, shot) => {
      // Distance falloff (creatures only): full damage out to the weapon's
      // fullRange, then linear down to a 40% floor at max range (bullets and
      // arrows alike). Objects and placed structures keep full damage at any
      // distance — ranged harvesting is not weakened (review high 7).
      let dmg = shot.damage;
      if (hit.creature && shot.range > 0) {
        const full = shot.fullRange > 0 ? shot.fullRange : shot.range * 0.4;
        if (shot.dist > full) {
          const f = Math.min(1, (shot.dist - full) / (shot.range - full));
          dmg *= 1.0 - f * 0.6; // 1.0 at fullRange, 0.4 at range
        }
      }
      // Headshot: a hit in the creature's head region deals the weapon's
      // per-class multiplier (pistol 1.3, SMG 1.4, rifle 1.5, shotgun 1.2,
      // sniper 2.0). Where the head reads depends on the body plan: for
      // humanoids/birds it is the top of the silhouette, but for quadrupeds
      // (and fish) the top of the box is the BACK, so the head is the front-top
      // and the hit must be forward of centre too (review follow-up v0.33).
      let headshot = false;
      if (hit.creature) {
        const c = hit.creature;
        if (c.head === 'front') {
          const fwd = (hit.x - c.x) * c.fwdX + (hit.z - c.z) * c.fwdZ;
          headshot = fwd > c.radius * 0.35 && hit.y > c.y + c.height * 0.1;
        } else if (c.head === 'top') {
          headshot = hit.y > c.y + c.height * 0.25;
        }
      }
      if (headshot) dmg *= item(shot.gun).weapon?.headshot ?? 1;
      if (hit.creature) {
        const res = this.creatures.damage(hit.creature.id, dmg, hit.x, hit.y, hit.z);
        if (res) {
          this.creatures.onCreatureHit(hit.x, hit.y, hit.z);
          const kind = hitKind(headshot, res === 'kill');
          this.hud.hitmarker(kind);
          this.audio.hitmarker(kind);
          this.showDamageNumber(hit.x, hit.y + 0.35, hit.z, dmg, kind);
          if (headshot) this.particles.burst(hit.x, hit.y, hit.z, 'blood');
        }
        return;
      }
      if (hit.obj) {
        this.interact.damageObject(hit.obj, dmg, hit.x, hit.y, hit.z);
      } else if (hit.placed) {
        this.interact.damagePlaced(hit.placed, dmg, hit.x, hit.y, hit.z);
      } else {
        this.particles.burst(hit.x, hit.y, hit.z, 'dust');
      }
    };
    this.weapon.set(this.inventory.selectedId());

    // Fauna layer: streamed creatures around the player (protos load
    // asynchronously; they appear as each GLB finishes).
    this.creatures = new CreatureManager(this.scene, this.world, this.seed);
    this.interact.weapon = this.weapon;
    this.interact.farm = this.farm;
    this.interact.mounts = {
      mounted: () => this.mountedId,
      isTamed: (id) => this.creatures.isTamed(id),
      tameable: (species) => { const spec = mountSpec(species); return spec ? { feed: spec.feed } : null; },
      state: (id) => this.creatures.mountState(id),
      feedWild: (id) => (this.multiplayer ? null : this.creatures.feedWild(id)),
      feedTamed: (id) => (this.multiplayer ? null : this.creatures.feedTamed(id)),
      toggle: (id) => this.toggleMount(id),
    };
    this.interact.onDoor = () => this.character.playDoor();
    this.interact.onCreatureHit = (id, dmg, x, y, z) => {
      const res = this.creatures.damage(id, dmg, x, y, z);
      if (!res) return;
      const kind = hitKind(false, res === 'kill');
      this.hud.hitmarker(kind);
      this.audio.hitmarker(kind);
      this.showDamageNumber(x, y + 0.35, z, dmg, kind);
      // Melee contact also lands a wet thump under the marker tick.
      this.audio.meleeImpact(res === 'kill');
      this.creatures.noise(x, y, z, NOISE_R.melee, 'melee');
      if (res === 'kill') this.particles.burst(x, y, z, 'blood');
    };
    this.creatures.onCreatureHit = (x, y, z) => {
      this.particles.burst(x, y, z, 'blood');
    };
    // Caption cue: a hostile creature noticed the player.
    this.creatures.onAlert = (name, x, z) => this.captionAt(`alert:${name}`, `${name} alerted`, x, z, 80);
    // Detection indicator: every change in how a creature regards the
    // player (noticing, alerted, hunting, calm again).
    this.creatures.onAlertState = (e) => {
      this.threats.edge(e);
      if (this.accessibility.threatCues) this.hud.creatureAlert(e.id, e.level, e.prev);
    };
    // Growls, barks, howls and snarls, placed where the creature is.
    this.creatures.onVoice = (cue, species, id, x, y, z) => this.audio.creatureVoice(cue, species, id, x, y, z);
    this.creatures.onDrops = (items, x, y, z) => {
      for (const [it, n] of items) {
        const left = this.inventory.add(it, n);
        const got = n - left;
        if (got <= 0) continue;
        this.hud.pickup(it, got);
        this.audio.pickup();
      }
      this.particles.burst(x, y, z, 'dust');
    };
    this.creatures.onPlayerHit = (dmg, x, y, z) => {
      if (this.sandbox) return;
      const taken = this.survival.damage(dmg, this.inventory.equippedArmour);
      this.lastHurt = { name: this.creatureNameNear(x, z), at: this.lifeT };
      this.character.playHurt(x < this.player.pos.x ? -1 : 1);
      this.hud.damageFlash();
      this.threats.damageFrom(x, z, taken);
      this.particles.burst(x, y, z, 'blood');
      this.hud.toast(`-${taken} HP`, { kind: 'damage' });
    };

    // Browsers block audio before a user gesture: start the engine on the
    // first click (the "click to resume" overlay) or pointer-lock acquire.
    const startAudio = (): void => {
      if (!this.audio.ready) void this.audio.init().then(() => this.audio.applyVolumes(this.audioSettings));
    };
    window.addEventListener('pointerdown', startAudio);
    this.input.onLockChange = (locked) => {
      if (locked) {
        this.overlay.classList.add('hidden');
        startAudio();
        // A lock requested on closing one menu can land after the next one
        // opened (Q then Tab): hand the cursor back to that panel.
        this.syncPointer();
      } else if (!this.menus.open && !this.chatPanel?.active && !this.worldMap?.active) this.overlay.classList.remove('hidden');
    };

    this.inventory.onChange = () => {
      this.hud.renderHotbar(this.inventory);
      this.hud.renderBuild(this.interact.buildMode, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
      this.character.setHeld(this.inventory.selectedId());
      this.weapon.set(this.inventory.selectedId());
      this.updateTorch();
      if (this.menus.open) this.menus.refresh();
    };

    const params = new URLSearchParams(location.search);
    const serverUrl = params.get('server');
    // A network session has no local fleet. Its autosave must never replace
    // a solo world's fleet with an empty one.
    if (serverUrl) this.saveKey += generationVersion === 1 ? '-network' : `-network-g${generationVersion}`;
    // First-steps progress is per save; the sandbox starts with a full kit
    // and never shows it.
    this.hud.onboarding.configure(this.saveKey);
    this.hud.onboarding.setEnabled(!this.sandbox);
    const fleet = this.load();
    if (this.sandbox) this.setupSandbox();
    else if (this.inventory.count('rock') === 0) this.inventory.add('rock', 1);
    this.hud.renderHotbar(this.inventory);
    this.hud.renderBuild(this.interact.buildMode, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
    this.character.setHeld(this.inventory.selectedId());

    // Resume: the overlay used to swallow the click (only the canvas
    // re-requested pointer lock), so Escape stranded the game paused.
    // Now the overlay itself asks for the lock; onLockChange hides it.
    this.overlay.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest?.('#settings-btn')) {
        this.toggleMenu('settings');
        return;
      }
      if ((e.target as HTMLElement).closest?.('#map-btn')) {
        this.toggleMap();
        return;
      }
      if (this.menus.open || this.worldMap.active) return; // menu backdrops handle themselves
      startAudio();
      void this.input.lock();
    });

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.post.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());
    });

    window.addEventListener('keydown', (e) => {
      // Escape peels one layer at a time: an inventory selection, then the
      // open panel, then build mode, and only then the pause screen.
      if (e.code === 'Escape') {
        // The chat line is the topmost layer while it is open.
        if (this.chatPanel?.active) {
          e.preventDefault();
          this.chatPanel.close();
          return;
        }
        if (this.worldMap.active) {
          e.preventDefault();
          this.closeMap();
          return;
        }
        if (this.menus.cancelSelection()) {
          e.preventDefault();
          this.audio.uiClick();
          return;
        }
        if (this.menus.open) {
          e.preventDefault();
          (document.activeElement as HTMLElement | null)?.blur?.();
          this.closeMenu();
          return;
        }
        if (this.interact.buildMode) {
          e.preventDefault();
          this.interact.setBuildMode(false);
          this.hud.renderBuild(false, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
          this.hud.toast('Build mode off');
          this.audio.uiClick();
          return;
        }
        // Already paused: Escape resumes (a no-op while playing, where the
        // browser itself releases the pointer lock and shows the pause).
        if (!this.overlay.classList.contains('hidden') && !this.input.locked) {
          e.preventDefault();
          void this.input.lock();
        }
        return;
      }
      // Text fields own their keys (clan name input); shortcuts resume after.
      // A slider or button keeps focus without owning letters, so only real
      // text entry blocks the shortcuts.
      const field = e.target as HTMLInputElement | null;
      const tag = field?.tagName;
      const typing = tag === 'TEXTAREA' || tag === 'SELECT'
        || (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'submit'].includes(field!.type));
      if (typing) return;
      if (e.repeat && (e.code === 'KeyQ' || e.code === 'Tab' || e.code === 'KeyC' || e.code === 'KeyB' || e.code === 'KeyO' || e.code === 'KeyP' || e.code === 'KeyM')) return;
      if (e.code === 'KeyM') {
        this.toggleMap();
        return;
      }
      // Any other panel replaces the map.
      if (this.worldMap.active && ['KeyP', 'KeyO', 'KeyB', 'KeyC', 'KeyQ', 'Tab'].includes(e.code)) {
        this.worldMap.close();
      }
      if (e.code === 'KeyP') {
        this.toggleMenu('settings');
        return;
      }
      if (e.code === 'KeyO') {
        this.toggleMenu('door');
        return;
      }
      if (e.code === 'KeyB') {
        this.toggleMenu('shop');
        const net = this.multiplayer;
        if (this.menus.open === 'shop' && net && net.nearTradePost() !== null) net.shopAction('browse');
        return;
      }
      if (e.code === 'KeyC') {
        this.toggleMenu('clan');
        if (this.menus.open === 'clan' && this.multiplayer?.clan().clan) this.multiplayer.clanAction('storage');
        return;
      }
      if (e.code === 'KeyQ') {
        this.toggleMenu('craft');
        return;
      }
      if (e.code === 'Tab') {
        // Tab is the inventory shortcut here: stop the browser moving focus
        // behind the open menu.
        e.preventDefault();
        this.toggleMenu('inv');
        return;
      }
      // L in the inventory with a box open: Loot all (the panel says so).
      if (e.code === 'KeyL' && this.menus.open === 'inv' && this.container && !e.repeat) {
        e.preventDefault();
        this.bagOp({ kind: 'takeAll' });
        this.menus.refresh();
        this.audio.uiClick();
        return;
      }
      if (this.menus.open) return;
      if (this.worldMap.active) return;
      if (!this.input.locked) return;
      // Enter opens the chat line; while it has focus its own handler owns
      // the keys (the `typing` guard above returns first).
      if (e.code === 'Enter' && !e.repeat) {
        e.preventDefault();
        this.chatPanel?.open();
        return;
      }
      if (!this.multiplayer && !this.vehicles.boarded && (e.code === 'KeyG' || e.code === 'KeyH')) {
        const cart = this.carts.target(this.player,this.input.yaw);
        if (cart) {
          if (!e.repeat) {
            this.hud.toast(this.carts.use(cart,e.code));
            if (e.code === 'KeyH') {
              this.input.discardHandActions();
              if (this.carts.pushing) this.weapon.cancelHandAction();
            }
          }
          return;
        }
      }
      if (e.code === 'KeyG' && !e.repeat && this.multiplayer) {
        const hull = this.multiplayer.net.boardedHull();
        if (hull && usesFuel(hull.kind)) {
          if (this.input.keys.has('KeyW') || this.input.keys.has('KeyS')) this.hud.toast('Release the throttle and stop to refuel');
          else this.multiplayer.net.refuelVehicle();
        }
      }
      if (e.code === 'KeyG' && !e.repeat && this.vehicles.boarded && usesFuel(this.vehicles.boarded.kind)) {
        const boat = this.vehicles.boarded;
        const s = boat.state;
        const tank = boatTank(boat.kind);
        if (isAircraft(boat.kind) && !s.grounded) {
          this.hud.toast('Land to refuel');
        } else if (Math.hypot(s.vx, s.vz) > SKIFF_SERVICE_SPEED || this.input.keys.has('KeyW') || this.input.keys.has('KeyS')) {
          this.hud.toast('Release the throttle and stop to refuel');
        } else if (s.fuel! >= tank) this.hud.toast('Tank full');
        else if (this.inventory.remove('wood', 1) === 1) {
          s.fuel = Math.min(tank, s.fuel! + FUEL_PER_WOOD);
          this.hud.toast(`Loaded 1 Wood · ${Math.ceil(s.fuel)}s fuel`);
        } else this.hud.toast(`Need 1 Wood for the ${boat.kind === 'motorboat' ? 'engine' : 'boiler'}`);
      }
      // T stows the selected supply stack in the skiff's hold; Shift+T
      // takes the oldest hold stack back. Only the pilot touches the hold.
      if (e.code === 'KeyT' && !e.repeat && !this.multiplayer && this.vehicles.boarded?.kind === 'skiff') {
        const v = this.vehicles.boarded;
        if (v.state.occupants.length !== 1) this.hud.toast('Only the pilot can reach the hold');
        else this.hud.toast(transferCargo(v, this.inventory, e.shiftKey ? 'bag' : 'hold'));
      }
      // Fly is a sandbox-only dev tool: it must not leak into survival runs.
      if (e.code === 'KeyF' && this.sandbox && !this.multiplayer && !this.carts.pushing) {
        this.player.flying = !this.player.flying;
        this.hud.toast(this.player.flying ? 'Flight: on' : 'Flight: off');
      }
      // V toggles build mode: a build bar and ghost instead of holding a
      // building item. Digits 1-4 pick the piece, the wheel steps it, and
      // right-click places it from materials on the spot.
      if (isAction(e.code, 'build') && !e.repeat && !this.carts.pushing) {
        const on = !this.interact.buildMode;
        this.interact.setBuildMode(on);
        this.hud.renderBuild(on, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
        this.hud.toast(on
          ? `Build mode · ${this.interact.buildLabel()} · ${inputDevice() === 'pad'
            ? `${glyph('hotbarPrev')}/${glyph('hotbarNext')} piece · D-pad material · ${glyph('place')} place`
            : `1-4 piece · 5-7 material · ${glyph('place')} / Place`}`
          : 'Build mode off');
      }
      if (isAction(e.code, 'interact')) {
        if (this.carts.pushing) return;
        if (e.repeat && item(this.inventory.selectedId() ?? '').kind === 'armour') return;
        if (this.multiplayer) {
          const net = this.multiplayer.net;
          if (!e.repeat) {
            // A selected Repair Kit patches the damaged hull you ride or
            // stand beside (wrecks too); otherwise E keeps its meaning.
            const fix = this.inventory.selectedId() === 'repair_kit' ? (net.boardedHull() ?? net.nearestRaft()) : undefined;
            if (fix && fix.hp < RAFT_HP) net.repairVehicle(fix.id);
            else if (net.raftId) net.useRaft(); // exit wins even with a bandage selected
            else if (!this.consumeRemote() && !net.useRaft()) {
              // Containers and wearables are server-owned; other targets harvest.
              if (!this.interact.remoteInteract() && !this.useWearableRemote() && !this.interact.useArmour()
                && !this.openRemoteCampfire()) {
                // A storage box or door within reach takes E; the O panel
                // keeps the lock code. Nothing under the crosshair first.
                const boxId = this.interact.target ? null : this.multiplayer.nearStorageBox(this.player.yaw);
                const doorId = this.interact.target || boxId !== null ? null : this.multiplayer.nearDoor(this.player.yaw);
                if (boxId !== null) {
                  this.openStorage({ netId: boxId });
                } else if (doorId !== null) {
                  const view = this.multiplayer.door();
                  const open = view.placedId === doorId && view.open;
                  this.character.playDoor();
                  this.multiplayer.doorAction(open ? 'close' : 'open', { placedId: doorId });
                } else net.sendAction('harvest', {});
              }
            }
          }
        }
        else if (this.interact.target || !this.pickUpGroundBag()) this.interact.interact();
      }
      // KeyR is consumed in the update loop: reload with a gun, drink otherwise.
      // In build mode the digit keys pick the piece (1-4) or its material
      // (5-7) instead of a hotbar slot.
      if (this.interact.buildMode) {
        const b = /^Digit([1-4])$/.exec(e.code);
        if (b) {
          this.interact.setBuildKind(Interact.BUILD_PIECES[parseInt(b[1], 10) - 1]);
          this.hud.renderBuild(true, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
          return;
        }
        const mm = /^Digit([5-7])$/.exec(e.code);
        if (mm) {
          this.interact.setBuildMaterial(STRUCTURE_MATERIAL_LIST[parseInt(mm[1], 10) - 5]);
          this.hud.renderBuild(true, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
          return;
        }
      }
      const m = /^Digit([1-6])$/.exec(e.code);
      if (m && !isAction(e.code, 'interact') && !isAction(e.code, 'build')) this.selectHotbar(parseInt(m[1], 10) - 1);
    });

    // Menu backdrops close the menu. Listen for a real pointerdown, not the
    // compatibility click after a touch: a tap that opens a menu would
    // otherwise land its synthesized click on the backdrop and close it.
    const mapPanel = document.getElementById('map-panel');
    mapPanel?.addEventListener('pointerdown', (e) => {
      if (e.target === mapPanel) this.closeMap();
    });
    for (const el of [document.getElementById('menu-craft'), document.getElementById('menu-inv'), document.getElementById('menu-clan'), document.getElementById('menu-shop'), document.getElementById('menu-door'), document.getElementById('menu-settings')]) {
      el?.addEventListener('pointerdown', (e) => {
        if (e.target === el) this.closeMenu();
      });
    }

    window.addEventListener('beforeunload', () => this.save());

    // Multiplayer: ?server=ws://host:port[&name=...] joins a dedicated
    // server. Movement becomes server-authoritative with client prediction;
    // the rest of the single-player systems keep running locally for now.
    if (serverUrl) {
      // Dedicated sessions: the server owns fauna; this client renders it.
      this.creatures.setRemote(true);
      this.multiplayer = new Multiplayer({
        assets: this.assets,
        url: serverUrl,
        identity: { seed: this.seed, generationVersion },
        name: params.get('name') ?? `player-${Math.floor(Math.random() * 900 + 100)}`,
        world: this.world,
        scene: this.scene,
        hooks: {
          onInventory: () => this.onNetInventory(),
          onStationSnapshot: () => { this.menus.refreshFurnaceReach(); this.menus.refreshShopReach(); this.menus.refreshDoorReach(); },
          onClan: () => { if (this.menus.open === 'clan') this.menus.refresh(); },
          onShop: () => { if (this.menus.open === 'shop') this.menus.refresh(); },
          onDoor: () => { if (this.menus.open === 'door') this.menus.refresh(); },
          onContainer: (p) => this.onContainerReceipt(p),
          onBagReceipt: (p) => this.onBagReceipt(p),
          onCreatures: (list, dt) => this.creatures.syncRemote(list, dt),
          onChat: (from, name, text, channel) => this.receiveChat(from, name, text, channel),
          onDeath: (name, byName) => this.reportDeath(name, byName),
          onRespawn: () => this.onNetRespawn(),
          onLocalDeath: (d) => this.onNetDeath(d),
          onContainerRespawn: (id) => this.world.restoreObject(id),
          onObjectDepleted: (id) => this.world.depleteById(id),
          onDepletedSync: (ids) => this.world.syncDepleted(ids),
          onRoster: () => this.refreshPlayers(),
          onShot: (x, z) => this.captionAt('shot', 'Gunshot', x, z, 250),
          toast: (t, o) => this.hud.toast(t, o),
          onLocalDamage: (dmg, from) => {
            if (from) this.lastHurt = { name: this.creatureNameNear(from.x, from.z), at: this.lifeT };
            this.character.playHurt();
            this.hud.damageFlash();
            if (from) this.threats.damageFrom(from.x, from.z, dmg);
          },
        },
      });
    }

    // The salvage cache is deterministic world content on both sides: the
    // dedicated server owns its loot, the browser still draws and targets it.
    this.world.diveSite = diveSite(seed);
    if (!serverUrl) {
      // Network hulls and seats come from snapshots, never the solo save.
      this.vehicles.restore(fleet);
      const aboard = this.vehicles.boarded;
      if (aboard) {
        aboard.seatPosition(this.player.pos);
        this.player.yaw = this.input.yaw = aboard.state.heading;
      }
      this.interact.vehicles = this.vehicles;
      this.interact.carts = this.carts;
    }

    // Touch devices get on-screen controls. iOS/iPadOS Safari has no
    // Pointer Lock, so Input runs lock-free there; the buttons press the
    // same keys and edges as the keyboard.
    const touchCapable = navigator.maxTouchPoints > 0
      || window.matchMedia?.('(pointer: coarse)').matches
      || params.get('touch') === '1';
    if (touchCapable) {
      this.touch = new TouchControls(this.input, {
        selectHotbar: (i) => this.selectHotbar(i),
        pressKey: (code) => this.tapKey(code),
      });
    }
    this.warmupGpu();
    this.start();
  }

  /**
   * Compile every streamed world material and upload its textures before the
   * first frame, so the first chunk that brings a new model does not stall a
   * frame on a shader compile or a texture upload (see World.warmupObjects).
   * Cost lands once at load; `warmupMs` is kept for the profilers.
   */
  warmupMs = 0;
  /** Resolves once every warm-up program is linked (profilers, tests). */
  warmupDone: Promise<void> = Promise.resolve();
  private warmupGpu(): void {
    const t0 = performance.now();
    const { group, textures } = this.world.warmupObjects();
    for (const t of textures) this.renderer.initTexture(t);
    // Compile against the target the world really renders into, so the
    // programs carry its colour space; with KHR_parallel_shader_compile the
    // driver links them in the background and the first frames do not wait.
    this.camera.updateMatrixWorld();
    const prev = this.renderer.getRenderTarget();
    // Geometry buffers upload on first draw, not on compile: draw the
    // stand-ins once with one cheap override material into a 1x1 target so
    // every vertex/index buffer is on the GPU before a chunk needs it.
    const uploadScene = new THREE.Scene();
    uploadScene.overrideMaterial = new THREE.MeshBasicMaterial();
    uploadScene.add(group);
    const tiny = new THREE.WebGLRenderTarget(1, 1);
    this.renderer.setRenderTarget(tiny);
    this.renderer.render(uploadScene, this.camera);
    uploadScene.remove(group);
    tiny.dispose();
    uploadScene.overrideMaterial.dispose();
    this.renderer.setRenderTarget(this.post.sceneTarget);
    // compileAsync issues every compile and link up front, so with
    // KHR_parallel_shader_compile the driver works on them in parallel.
    this.warmupDone = this.renderer.compileAsync(group, this.camera, this.scene).then(() => {});
    this.renderer.setRenderTarget(prev);
    // Then one real frame with the stand-ins, still at load: ANGLE does
    // per-program, per-vertex-layout work on a program's first draw, which
    // a compile alone does not trigger (the monument camp still cost ~50 ms
    // without it). Doing it here, not when the link promise settles, keeps
    // that cost out of play at a load-dependent moment.
    this.warmDraw = group;
    this.render();
    this.warmupMs = performance.now() - t0;
  }
  /** Stand-ins drawn by the next render() (see warmupGpu), then disposed. */
  private warmDraw: THREE.Group | null = null;

  /** Select a hotbar slot (digit key or a tap on the hotbar). */
  selectHotbar(i: number): void {
    this.inventory.setSelected(i);
    this.hud.renderHotbar(this.inventory);
    this.character.setHeld(this.inventory.selectedId());
    this.updateTorch();
  }

  /** Run one keyboard shortcut from a touch button through the same
   *  window handler, so touch and keyboard never diverge. */
  private tapKey(code: string): void {
    const key = code.startsWith('Key') ? code.slice(3).toLowerCase() : code;
    window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
  }

  private syncPointer(): void {
    if (this.menus.open && document.pointerLockElement) document.exitPointerLock();
  }

  /** Route an incoming chat line into the log and the HUD feed. */
  private receiveChat(_from: number, name: string, text: string, channel: 'global' | 'local'): void {
    this.chatPanel?.append(this.chat.add(channel, name, text));
  }

  /** A death from the server: kill-feed line plus a system entry. */
  private reportDeath(name: string, byName: string): void {
    this.chatPanel?.killFeed(name, byName);
    this.chatPanel?.append(this.chat.add('system', '', `${name} ${name === 'You' ? 'were' : 'was'} killed by ${byName}`));
  }

  /** Send a chat line typed in the input; solo worlds only note the fact. */
  private sendChat(text: string, channel: 'global' | 'local'): void {
    if (this.multiplayer) {
      this.multiplayer.chat(text, channel);
      return;
    }
    this.chatPanel?.append(this.chat.add('system', '', 'Chat is for online worlds'));
  }

  /** Re-render the online list from the roster and clan tags. */
  private refreshPlayers(): void {
    this.chatPanel?.setPlayers(this.multiplayer?.players() ?? []);
  }

  /** Replace the waypoints: persist them, repin the compass, redraw the map. */
  setWaypoints(list: Waypoint[]): void {
    this.waypoints = normalizeWaypoints(list);
    saveWaypoints(this.waypoints);
    this.hud.setWaypoints(this.waypoints);
    if (this.worldMap?.active) this.worldMap.draw();
  }

  /**
   * The base marker: the centre of the largest cluster of the player's
   * placed structures (solo), so a lone campfire far away never drags it.
   * Dedicated sessions have no local placed list, so no marker.
   */
  private baseMarker(): { x: number; z: number } | null {
    if (this.multiplayer) return null;
    const placed = this.world.placedList();
    if (!placed.length) return null;
    let best: { x: number; z: number } | null = null;
    let bestN = 0;
    for (const p of placed) {
      let n = 0, sx = 0, sz = 0;
      for (const q of placed) {
        if (Math.abs(q.x - p.x) > 40 || Math.abs(q.z - p.z) > 40) continue;
        n++; sx += q.x; sz += q.z;
      }
      if (n > bestN) { bestN = n; best = { x: sx / n, z: sz / n }; }
    }
    return best;
  }

  /** Open or close the world map, like a panel (M, or the pause menu). */
  toggleMap(): void {
    if (this.worldMap.active) {
      this.closeMap();
      return;
    }
    if (this.menus.open) this.menus.close();
    this.mapFromPause = !this.overlay.classList.contains('hidden');
    this.worldMap.open();
    this.audio.uiOpen();
    this.overlay.classList.add('hidden');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Close the map and return to where it was opened from. */
  private closeMap(): void {
    this.worldMap.close();
    this.audio.uiClick();
    if (this.mapFromPause) {
      this.overlay.classList.remove('hidden');
      return;
    }
    if (!this.input.locked) {
      void this.input.lock().then((ok) => {
        if (!ok && !this.menus.open && !this.worldMap.active) this.overlay.classList.remove('hidden');
      });
    }
  }

  /**
   * The chat line opened or closed. While typing, the keyboard belongs to
   * the input (no movement) and the pointer is released; closing hands
   * both back if the player had them.
   */
  private onChatOpen(open: boolean): void {
    this.input.textMode = open;
    if (open) {
      this.input.clearKeys();
      this.chatFromLock = this.input.locked;
      if (document.pointerLockElement) document.exitPointerLock();
      this.overlay.classList.add('hidden');
    } else {
      const relock = this.chatFromLock;
      this.chatFromLock = false;
      if (relock && !this.input.locked && !this.menus.open) void this.input.lock();
    }
  }

  /** Toggle a panel, remembering where it was opened from. */
  private toggleMenu(which: 'craft' | 'inv' | 'clan' | 'shop' | 'door' | 'settings'): void {
    if (this.menus.open === which) {
      this.closeMenu();
      return;
    }
    // Online the panel shows the local slot layout: bring its counts in
    // line with the server first (stacks keep their slots).
    if ((which === 'inv' || which === 'clan') && this.multiplayer?.net.inventory) this.inventory.applyCounts(this.multiplayer.net.inventory);
    if (which !== 'inv') this.container = null;
    if (!this.menus.open) this.menuFromPause = !this.overlay.classList.contains('hidden');
    this.menus.toggle(which);
    this.audio.uiOpen();
    this.overlay.classList.add('hidden');
    this.syncPointer();
  }

  /** Close the top panel and return to where it was opened from: the pause
   *  screen when it was opened there, otherwise straight back into play. */
  private closeMenu(): void {
    this.menus.close();
    this.container = null;
    this.audio.uiClick();
    if (this.menuFromPause) {
      this.overlay.classList.remove('hidden');
      return;
    }
    this.overlay.classList.add('hidden');
    if (!this.input.locked) {
      void this.input.lock().then((ok) => {
        // Chrome refuses a lock right after an Escape release: the overlay
        // is the documented retry path.
        if (!ok && !this.menus.open) this.overlay.classList.remove('hidden');
      });
    }
  }

  private updateTorch(): void {
    const on = this.inventory.selectedId() === 'torch';
    this.torchLight.intensity = on ? 8 : 0;
  }

  /** Mirror a server container receipt: presentation only, never a roll. */
  private onContainerReceipt(p: Record<string, unknown>): void {
    const id = typeof p.containerId === 'string' ? p.containerId : '';
    const produced = Array.isArray(p.produced) ? p.produced as [string, number][] : [];
    const remaining = Array.isArray(p.remaining) ? p.remaining as [string, number][] : [];
    if (id) {
      if (remaining.length) this.world.containerRemainders[id] = remaining;
      else delete this.world.containerRemainders[id];
      if (p.depleted) {
        const o = this.world.objectById(id);
        if (o) {
          o.hp = 0;
          this.world.deplete(o);
          this.world.objHp[id] = 0;
        }
      }
    }
    const books = Array.isArray(p.books) ? p.books as string[] : [];
    for (const b of books) this.interact.onBlueprintLoot?.(b);
    if (!p.ok) {
      this.hud.toast(String(p.reason ?? 'Container failed'), { kind: 'damage' });
      return;
    }
    if (p.recovered) {
      const summary = produced.map(([it, n]) => `${n} ${item(it).name}`).join(', ');
      this.hud.toast(`Last loot: ${summary || 'no items'}`, { kind: 'good' });
      return;
    }
    for (const [it, n] of produced) this.hud.toast(`+${n} ${item(it).name}`, { item: it });
    if (remaining.length) this.hud.toast('Bag full · loot remains here', { kind: 'item' });
  }

  /**
   * The server pushed new inventory counts. They reach the local bag from
   * craft/inventory receipts, not eagerly: replacing the starter bag
   * mid-frame would change the held item and start a holster the player
   * never asked for. With a bag view open (the inventory, or the clan
   * panel's "Your bag" and its deposit buttons) the player is in a menu,
   * not mid-swing, so the bag is brought in line and redrawn now.
   */
  onNetInventory(): void {
    const open = this.menus.open;
    const bagView = open === 'inv' || open === 'clan';
    const counts = this.multiplayer?.net.inventory;
    if (bagView && counts) this.inventory.applyCounts(counts);
    if (bagView || open === 'craft') this.menus.refresh();
  }

  /** Mirror a craft/inventory receipt: the server already committed. */
  private onBagReceipt(p: Record<string, unknown>): void {
    const net = this.multiplayer?.net;
    if (!net) return;
    // A pending layout op or drop applies to the local slots first, so the
    // right stack moves; the count reconcile below then changes nothing.
    const actionId = Number(p.actionId);
    const pending = this.pendingBag.get(actionId);
    if (pending) {
      this.pendingBag.delete(actionId);
      if (p.ok && !p.recovered) pending(p);
    }
    // Loot taken from a box lands in the backpack, as it does solo.
    const fromBox = p.op === 'boxTake' || p.op === 'boxTakeAll';
    this.inventory.applyCounts(net.inventory, fromBox);
    const worn = p.equippedArmour;
    if (typeof worn === 'string') this.inventory.setWorn(worn as Armour);
    else if (worn === null) this.inventory.setWorn(null);
    this.menus.inventoryAck(p);
    if (this.menus.open === 'inv' || this.menus.open === 'craft') this.menus.refresh();
    // The server committed a craft: that counts as the first craft too.
    if (p.ok && !p.recovered && p.action === 'craft') this.hud.onboarding.event('craft');
    if (p.ok && !p.recovered && p.action === 'consume') {
      this.hud.onboarding.event(p.item === 'water' || p.item === 'milk' ? 'drink' : 'eat');
    }
  }

  // ------------------------------------------------------------ storage

  /** Open a storage box beside the bag (solo placed box or a server id). */
  openStorage(target: { solo?: Placed; netId?: number }): void {
    this.container = target;
    // Controller focus starts on the box's first slot, not where it was.
    this.padNav.clear();
    if (target.netId !== undefined) {
      this.multiplayer?.inventoryIntent('boxView', { box: target.netId });
    }
    if (this.menus.open !== 'inv') this.toggleMenu('inv');
    else this.menus.refresh();
  }

  closeStorage(): void {
    if (!this.container) return;
    this.container = null;
    if (this.menus.open === 'inv') this.menus.refresh();
  }

  /** The solo box behind the open container, as an 18-slot Inventory. */
  private soloBox(): Inventory | null {
    const p = this.container?.solo;
    if (!p) return null;
    const inv = new Inventory(BOX_SLOTS);
    const save = p.extra?.box;
    if (save && save.slots.length === BOX_SLOTS) inv.load({ slots: save.slots, counts: save.counts, selected: 0 });
    return inv;
  }

  private saveSoloBox(inv: Inventory): void {
    const p = this.container?.solo;
    if (!p) return;
    p.extra = { ...p.extra, box: { slots: [...inv.slots], counts: [...inv.counts] } };
  }

  /** What the panel draws for the open container. */
  containerView(): ContainerView | null {
    if (!this.container || this.menus.open !== 'inv') return null;
    const kind = item('storage_box').name;
    if (this.container.solo) {
      const inv = this.soloBox()!;
      const label = this.container.solo.extra?.label ?? '';
      return { title: label || kind, kind, label, size: BOX_SLOTS, slots: inv.slots, counts: inv.counts };
    }
    const view = this.multiplayer?.boxView;
    const inv = new Inventory(BOX_SLOTS);
    const mine = view && view.id === this.container.netId ? view : null;
    if (mine) for (const [id, n] of Object.entries(mine.items)) inv.add(id, n);
    const label = mine?.label ?? '';
    return { title: label || kind, kind, label, size: BOX_SLOTS, slots: inv.slots, counts: inv.counts };
  }

  /**
   * Crosshair readout for a server box: its name and contents from the
   * last server answer, refreshed by a quiet look while the crosshair
   * rests on it. Older than 4 s reads as "last seen".
   */
  netBoxTarget(boxId: number, now = performance.now()): TargetInfo {
    const mp = this.multiplayer!;
    mp.peekBox(boxId, now);
    const seen = mp.boxSeen.get(boxId);
    const name = seen?.label || item('storage_box').name;
    if (!seen) return { name, hp: 0, maxHp: 0, kind: 'station', hint: 'E · Open' };
    return {
      name, hp: 0, maxHp: 0, kind: 'station', hint: 'E · Open',
      preview: { ...boxPreview(seen.items), stale: now - seen.at > 4000 },
    };
  }

  /** The box ran out of room: say what stayed in the bag. */
  private boxFullToast(left: Record<string, number> = {}): void {
    const parts = Object.entries(left).map(([id, n]) => `${n} ${item(id).name}`);
    const what = parts.length > 2 ? `${parts.slice(0, 2).join(', ')} +${parts.length - 2} more` : parts.join(', ');
    this.hud.toast(what ? `Box full · ${what} stayed in your bag` : 'Box full', { kind: 'warn' });
  }

  /** Where a drop lands: just in front of the player, on the ground. */
  private dropPoint(): { x: number; y: number; z: number } {
    const x = this.player.pos.x - Math.sin(this.player.yaw) * 1.1;
    const z = this.player.pos.z - Math.cos(this.player.yaw) * 1.1;
    return { x, y: this.world.heightAt(x, z), z };
  }

  /** E with nothing under the crosshair: pick up a ground bag in reach. */
  private pickUpGroundBag(): boolean {
    const p = this.player.pos;
    const bag = this.groundBags.nearest(p.x, p.y, p.z);
    if (!bag) return false;
    const taken = this.groundBags.pickUp(bag, this.inventory);
    if (!taken.length) this.hud.toast('Inventory full', { kind: 'warn' });
    for (const [id, n] of taken) this.hud.toast(`+${n} ${item(id).name}`, { item: id });
    this.audio.pickup();
    return true;
  }

  /**
   * Carry out one inventory-panel operation. Solo: on the local bag, box
   * and ground. Online: anything that changes what the player owns (box
   * moves, drops) is an intent the server checks; slot layout (moves,
   * merges, splits, quick-moves) is validated by the server first and
   * applied locally on its receipt.
   */
  bagOp(op: BagOp): void {
    const inv = this.inventory;
    const net = this.multiplayer;
    const intent = (name: string, payload: Record<string, unknown>, after?: (p: Record<string, unknown>) => void): void => {
      if (!net) return;
      const id = net.inventoryIntent(name, payload);
      if (after) this.pendingBag.set(id, after);
    };
    const boxId = this.container?.netId;
    const stack = (i: number): { id: string; count: number } | null =>
      inv.slots[i] ? { id: inv.slots[i]!, count: inv.counts[i] } : null;

    switch (op.kind) {
      case 'sort':
        inv.sortBag();
        return;
      case 'label': {
        const label = sanitizeBoxLabel(op.label);
        if (label === null || !this.container) return;
        if (!net) {
          const p = this.container.solo!;
          const extra: NonNullable<Placed['extra']> = { ...p.extra, label };
          if (!label) delete extra.label;
          p.extra = extra;
          this.hud.toast(label ? `Box renamed: ${label}` : 'Box name cleared', { kind: 'good' });
          return;
        }
        intent('boxLabel', { box: boxId, label });
        return;
      }
      case 'move': {
        const s = stack(op.from);
        if (!s) return;
        if (!net) { inv.moveStack(op.from, op.to, op.n); return; }
        const dst = inv.slots[op.to];
        const n = op.n ?? s.count;
        const apply = (): void => { inv.moveStack(op.from, op.to, op.n); };
        if (dst === s.id) intent('merge', { from: op.from, to: op.to, item: s.id }, apply);
        else if (dst === null && n < s.count) intent('split', { item: s.id, count: n }, apply);
        else intent('move', { from: op.from, to: op.to }, apply);
        return;
      }
      case 'split': {
        const s = stack(op.from);
        if (!s || op.n < 1 || op.n >= s.count) return;
        if (!inv.slots.some((x) => x === null)) { this.hud.toast('No free slot to split into', { kind: 'warn' }); return; }
        if (!net) { inv.splitStack(op.from, op.n); return; }
        intent('split', { item: s.id, count: op.n }, () => { inv.splitStack(op.from, op.n); });
        return;
      }
      case 'quick': {
        if (this.container) { this.bagOp({ kind: 'put', from: op.from }); return; }
        if (!stack(op.from)) return;
        if (!net) { if (!inv.quickMove(op.from)) this.hud.toast('No room there', { kind: 'warn' }); return; }
        intent('move', { from: op.from, to: op.from < inv.hotbar ? inv.hotbar : 0 }, () => { inv.quickMove(op.from); });
        return;
      }
      case 'drop': {
        const s = stack(op.from);
        if (!s) return;
        const n = Math.min(op.n ?? s.count, s.count);
        if (!net) {
          inv.takeFromSlot(op.from, n);
          const at = this.dropPoint();
          this.groundBags.drop(s.id, n, at.x, at.y, at.z);
          this.hud.toast(`Dropped ${n} ${item(s.id).name}`, { item: s.id });
          return;
        }
        intent('drop', { item: s.id, count: n }, () => { inv.takeFromSlot(op.from, n); });
        return;
      }
      case 'put': {
        const s = stack(op.from);
        if (!s || !this.container) return;
        const want = Math.min(op.n ?? s.count, s.count);
        if (!net) {
          const box = this.soloBox()!;
          const n = Math.min(want, box.roomFor(s.id));
          if (n <= 0) { this.boxFullToast(); return; }
          inv.takeFromSlot(op.from, n);
          box.add(s.id, n);
          this.saveSoloBox(box);
          if (n < want) this.boxFullToast({ [s.id]: want - n });
          return;
        }
        // The server says how much went in; take it from this very slot.
        intent('boxPut', { box: boxId, item: s.id, count: want }, (p) => {
          const moved = (p.moved as [string, number][] | undefined)?.[0]?.[1] ?? 0;
          if (moved > 0) inv.takeFromSlot(op.from, moved);
          if (moved < want) this.boxFullToast({ [s.id]: want - moved });
        });
        return;
      }
      case 'take': {
        if (!this.container) return;
        const view = this.containerView();
        const id = view?.slots[op.slot];
        if (!view || !id) return;
        const want = Math.min(op.n ?? view.counts[op.slot], view.counts[op.slot]);
        if (!net) {
          const box = this.soloBox()!;
          const n = Math.min(want, inv.roomFor(id));
          if (n <= 0) { this.hud.toast('Inventory full', { kind: 'warn' }); return; }
          box.takeFromSlot(op.slot, n);
          inv.add(id, n, true);
          this.saveSoloBox(box);
          return;
        }
        intent('boxTake', { box: boxId, item: id, count: want });
        return;
      }
      case 'takeAll': {
        if (!this.container) return;
        if (!net) {
          const box = this.soloBox()!;
          let full = false;
          for (let i = 0; i < box.size; i++) {
            const id = box.slots[i];
            if (!id) continue;
            const n = Math.min(box.counts[i], inv.roomFor(id));
            if (n < box.counts[i]) full = true;
            if (n <= 0) continue;
            box.takeFromSlot(i, n);
            inv.add(id, n, true);
          }
          this.saveSoloBox(box);
          if (full) this.hud.toast('Inventory full · some loot stays in the box', { kind: 'warn' });
          return;
        }
        intent('boxTakeAll', { box: boxId });
        return;
      }
      case 'putAll': {
        if (!this.container) return;
        // Deposit all = the backpack; the hotbar is the player's kit.
        const backpack: number[] = [];
        for (let i = inv.hotbar; i < inv.size; i++) if (inv.slots[i]) backpack.push(i);
        if (!backpack.length) { this.hud.toast('Backpack is empty'); return; }
        if (!net) {
          const box = this.soloBox()!;
          const left: Record<string, number> = {};
          for (const i of backpack) {
            const id = inv.slots[i]!;
            const n = Math.min(inv.counts[i], box.roomFor(id));
            if (n < inv.counts[i]) left[id] = (left[id] ?? 0) + inv.counts[i] - n;
            if (n <= 0) continue;
            inv.takeFromSlot(i, n);
            box.add(id, n);
          }
          this.saveSoloBox(box);
          if (Object.keys(left).length) this.boxFullToast(left);
          return;
        }
        const items: Record<string, number> = {};
        for (const i of backpack) items[inv.slots[i]!] = (items[inv.slots[i]!] ?? 0) + inv.counts[i];
        intent('boxPutAll', { box: boxId, items }, (p) => {
          const left: Record<string, number> = { ...items };
          for (const [id, n] of (p.moved as [string, number][] | undefined) ?? []) left[id] -= n;
          for (const id of Object.keys(left)) if (left[id] <= 0) delete left[id];
          if (Object.keys(left).length) this.boxFullToast(left);
          // Take the deposited counts out of the backpack, last slots first.
          for (const [id, n] of (p.moved as [string, number][] | undefined) ?? []) {
            let left = n;
            for (let i = inv.size - 1; i >= inv.hotbar && left > 0; i--) {
              if (inv.slots[i] !== id) continue;
              left -= inv.takeFromSlot(i, Math.min(left, inv.counts[i]))?.count ?? 0;
            }
          }
        });
        return;
      }
    }
  }

  /** E on a wearable in a dedicated session: the server decides the equip. */
  private useWearableRemote(): boolean {
    const sel = this.inventory.selectedId();
    if (!this.multiplayer || !sel || item(sel).kind !== 'armour') return false;
    this.multiplayer.net.inventoryIntent('equip', { item: sel });
    return true;
  }

  /** The newest placed sleeping bag still standing (placement order is kept
   *  through saves), or null to wake at the world spawn. */
  private respawnBag(): Placed | null {
    const bags = this.world.placedList().filter((p) => p.type === 'sleeping_bag');
    return bags[bags.length - 1] ?? null;
  }

  /**
   * E next to a server campfire opens the cooking panel (the server checks
   * the fire again on every cook).
   */
  private openRemoteCampfire(): boolean {
    if (!this.multiplayer?.net.nearCampfire(3)) return false;
    this.menus.toggle('cook');
    this.audio[this.menus.open ? 'uiOpen' : 'uiClick']();
    this.overlay.classList.toggle('hidden', !!this.menus.open);
    this.syncPointer();
    return true;
  }

  /**
   * E with a consumable selected in a dedicated session: the server checks the
   * bag, the wound and the water, applies the effect and sends the receipt.
   */
  private consumeRemote(): boolean {
    const sel = this.inventory.selectedId();
    if (!this.multiplayer || !sel || !isConsumable(sel)) return false;
    this.multiplayer.net.consume(sel);
    return true;
  }

  /**
   * Cook one campfire recipe: needs a lit fire in reach, pays the raw
   * ingredients and adds the meal. All or nothing, like crafting.
   */
  cook(id: string): boolean {
    const r = COOK_BY_ID.get(id);
    if (!r) return false;
    if (this.multiplayer) {
      // The server checks the fire, pays the ingredients and sends the meal.
      if (!this.multiplayer.net.campfire('cook', { recipeId: id })) {
        this.hud.toast('Not connected');
        return false;
      }
      return true;
    }
    if (!this.world.nearLitFire(this.player.pos.x, this.player.pos.z, 3)) {
      this.hud.toast('Stand near a lit campfire');
      return false;
    }
    const before = this.inventory.serialize();
    if (!this.inventory.pay(r.cost)) {
      this.hud.toast('Not enough ingredients');
      return false;
    }
    if (this.inventory.add(id, 1) > 0) {
      this.inventory.load(before);
      this.hud.toast('Inventory full');
      return false;
    }
    this.hud.toast(`${item(id).name} ready`, { item: id });
    return true;
  }

  private craft(r: Recipe, batch = false): boolean {
    if (this.multiplayer && r.id === 'handcart_kit') {
      this.hud.toast('Handcarts are available in solo worlds'); return false;
    }
    if (r.smelt && this.multiplayer) {
      if (!this.multiplayer.net.smelt(r.id, batch ? SMELT_BATCH_LIMIT : 1)) {
        this.hud.toast('Not connected');
        return false;
      }
      return true;
    }
    if (this.multiplayer && r.id === 'skiff_kit') {
      this.hud.toast(`${item(r.id).name.replace(' Kit', '')}s are available in solo worlds`);
      return false;
    }
    const placed = this.world.placedList();
    const x = this.player.pos.x;
    const z = this.player.pos.z;
    // Dedicated sessions have no placed structures locally: the server's
    // snapshot of workbenches is the gate the player actually stands in.
    const craftLevel = this.multiplayer
      ? this.multiplayer.net.workbenchLevel()
      : workbenchLevelAt(placed, x, z);
    if (craftLevel < r.level) {
      this.hud.toast(`Needs Workbench ${r.level}`);
      return false;
    }
    if (r.smelt && !furnaceAt(placed, x, z)) {
      this.hud.toast('Stand next to a furnace');
      return false;
    }
    // Blueprint books (roadmap 1.1): assembling a full page set also grants
    // the permanent unlock, so route through Research rather than a plain
    // inventory add (a lost book item would otherwise re-lock the tier).
    const bp = BLUEPRINTS.find((b) => b.book === r.id);
    if (!bp) {
      // Blueprint gate: a tier-N recipe (level >= 1) requires the tier-N
      // book. Loot can skip ahead (find the book), crafting cannot — the
      // book is always the gate. Book recipes and hands/smelt are exempt.
      const gate = blueprintForTier(r.level);
      if (gate && !this.research.hasBook(gate.id)) {
        this.hud.toast(`Requires the ${gate.name} (research or loot)`);
        return false;
      }
    }
    if (bp) {
      if (this.research.hasBook(bp.id)) {
        this.hud.toast('Book already researched');
        return false;
      }
      if (!this.research.craftBook(bp, this.inventory)) {
        this.hud.toast('Not enough pages');
        return false;
      }
      this.hud.toast(`Assembled ${item(r.id).name} — tier unlocked`, { item: r.id });
      return true;
    }
    if (r.smelt) {
      const yieldPerUnit = this.poweredStationNear(['furnace'], x, z) ? 2 : 1;
      const plan = planSmelt(this.inventory.serialize(), r, batch ? SMELT_BATCH_LIMIT : 1, yieldPerUnit);
      if (plan.reason !== null) { this.hud.toast(plan.reason); return false; }
      this.inventory.load(plan.nextBag);
      const name = item(r.id).name;
      const text = batch ? `Smelted ${plan.produced} ${name}` : `Crafted ${name}`;
      this.hud.toast(text + (yieldPerUnit === 2 ? (batch ? ' (powered furnace)' : ' ×2 (powered furnace)') : ''));
      return true;
    }
    // Dedicated sessions: the server validates the gate, cost and space and
    // commits the bag itself. The local bag updates only from its receipt.
    if (this.multiplayer) {
      if (!this.multiplayer.net.craft(r.id, batch ? CRAFT_BATCH_LIMIT : 1)) {
        this.hud.toast('Not connected');
        return false;
      }
      return true;
    }
    // Payment can free the last slot. If the result still doesn't fit,
    // restore the inputs rather than spending cloth on a missing bandage.
    const before = this.inventory.serialize();
    if (!this.inventory.pay(r.cost)) {
      this.hud.toast('Not enough materials');
      return false;
    }
    const made = r.count ?? 1;
    if (this.inventory.add(r.id, made) > 0) {
      this.inventory.load(before);
      this.hud.toast('Inventory full');
      return false;
    }
    this.hud.toast(made > 1 ? `Crafted ${made} ${item(r.id).name}` : `Crafted ${item(r.id).name}`);
    this.hud.onboarding.event('craft');
    return true;
  }

  /**
   * Project a world hit point to screen pixels and pop a floating damage
   * number there. Behind-camera hits are skipped.
   */
  private showDamageNumber(x: number, y: number, z: number, dmg: number, kind: HitKind): void {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    if (v.z > 1) return;
    this.hud.damageNumber(
      (v.x * 0.5 + 0.5) * window.innerWidth,
      (-v.y * 0.5 + 0.5) * window.innerHeight,
      dmg,
      kind,
    );
  }

  /**
   * Queue one craft (solo only): the Q menu shows the queue and its bar,
   * and jobs run while the menu is closed. Each job re-validates when it
   * runs, so a stack spent elsewhere fails with the usual toast.
   */
  queueCraft(r: Recipe, batch = false): void {
    if (this.multiplayer) return;
    if (this.craftQueue.length >= 12) {
      this.hud.toast('Queue full');
      return;
    }
    this.craftQueue.push({ recipe: r, batch, duration: batch ? 2 : 0.8 });
    this.hud.toast(`Queued ${item(r.id).name}`);
    if (this.menus.open === 'craft') this.menus.refresh();
  }

  /** Queue view for the craft panel; null in dedicated sessions. */
  craftQueueView(): { jobs: CraftJob[]; progress: number; duration: number } | null {
    if (this.multiplayer) return null;
    const job = this.craftQueue[0];
    return { jobs: this.craftQueue, progress: this.craftProgress, duration: job?.duration ?? 0 };
  }

  /** Drop one queued job (the running one loses its progress). */
  cancelCraft(i: number): void {
    if (i < 0 || i >= this.craftQueue.length) return;
    const [job] = this.craftQueue.splice(i, 1);
    if (i === 0) this.craftProgress = 0;
    this.hud.toast(`Cancelled ${item(job.recipe.id).name}`);
    if (this.menus.open === 'craft') this.menus.refresh();
  }

  /** Drop every queued job. */
  clearCraftQueue(): void {
    if (!this.craftQueue.length) return;
    this.craftQueue.length = 0;
    this.craftProgress = 0;
    if (this.menus.open === 'craft') this.menus.refresh();
  }

  /** Advance the queue by dt; the first job crafts when its bar fills. */
  private updateCraftQueue(dt: number): void {
    const job = this.craftQueue[0];
    if (!job) return;
    this.craftProgress += dt;
    if (this.craftProgress < job.duration) {
      if (this.menus.open === 'craft') this.menus.updateQueueProgress(this.craftProgress / job.duration);
      return;
    }
    this.craftQueue.shift();
    this.craftProgress = 0;
    const ok = this.craft(job.recipe, job.batch);
    // A success refreshes the menu through inventory.onChange; a failure
    // (materials gone, bag full) leaves the bag untouched, so refresh here.
    if (!ok && this.menus.open === 'craft') this.menus.refresh();
  }

  /** True when the nearest station of one of `types` within reach is powered. */
  private poweredStationNear(types: string[], x: number, z: number): boolean {
    let best: Placed | null = null;
    let bestD = 8;
    for (const p of this.world.placedList()) {
      if (!types.includes(p.type)) continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d <= bestD) { best = p; bestD = d; }
    }
    return best !== null && this.power.powered(best);
  }

  /** Start researching the next page of a blueprint (from the craft menu). */
  private researchPage(bpId: string): void {
    const bp = blueprintById(bpId);
    if (!bp) return;
    if (workbenchLevelAt(this.world.placedList(), this.player.pos.x, this.player.pos.z) < 1) {
      this.hud.toast('Stand next to a workbench to research');
      return;
    }
    if (!this.research.startResearch(bp, this.inventory)) {
      const c = this.research.canResearch(bp, this.inventory);
      this.hud.toast(c.reason || 'Cannot research');
      return;
    }
    this.hud.toast(`Researching ${bp.name} page (${Math.round(bp.pageTime)}s)`);
  }

  /** Sandbox: grant the full kit (first entry only) and build the
   *  item display ring + building cluster around spawn. */
  private setupSandbox(): void {
    if (this.inventory.count('pistol') > 0) return; // kit already granted
    const kit: [string, number][] = [
      // hotbar 0-5: weapons, first-person inspectable
      ['pistol', 1], ['rifle', 1], ['sniper', 1], ['shotgun', 1], ['spear', 1], ['bow', 1],
      // jungle tools (roadmap 1.7)
      ['boomerang', 1], ['blowpipe', 1], ['dart', 100],
      // tier weapons + melee
      ['ak47', 1], ['suomi', 1], ['luger', 1],
      ['knife', 1], ['fireaxe', 1], ['katana', 1], ['sledge', 1], ['battleaxe', 1],
      // tools
      ['rock', 1], ['stone_hatchet', 1], ['metal_hatchet', 1],
      ['stone_pickaxe', 1], ['metal_pickaxe', 1], ['machete', 1], ['torch', 10],
      // resources
      ['wood', 500], ['stone', 500], ['metal_ore', 200], ['metal_fragment', 200],
      ['scrap', 100], ['cloth', 200], ['sulfur_ore', 100], ['sulfur', 100],
      ['ammo_9', 500], ['ammo_556', 500], ['ammo_12', 500], ['ammo_762', 500], ['arrow', 100],
      // buildings
      ['campfire', 5], ['workbench1', 3], ['workbench2', 3], ['workbench3', 3],
      ['furnace', 5], ['foundation', 50], ['wall', 50], ['roof', 50],
      ['door', 10], ['sapling', 20], ['sleeping_bag', 1],
      // base upkeep (roadmap 1.2)
      ['generator', 3], ['recycler', 3],
      // livestock & farming (roadmap 1.4)
      ['crop_plot', 10], ['cow_pen', 3], ['sheep_pen', 3],
      ['wheat_seed', 50], ['hemp_seed', 50], ['wheat', 100], ['milk', 20], ['wool', 50],
      // consumable
      ['food', 10],
      // blueprint research (roadmap 1.1): pages + fragments; books are
      // granted as permanent unlocks below so every tier is craftable.
      ['fragment', 200], ['page_1', 2], ['page_2', 3], ['page_3', 4],
    ];
    // One stack per item: the kit has ~50 distinct items and the sandbox bag
    // is 64 slots, so granting more than a stack each spills the tail of the
    // kit (foundation, food, pages) out of the bag. Cap at the item's max.
    for (const [id, n] of kit) this.inventory.add(id, Math.min(n, item(id).max));
    for (const bp of BLUEPRINTS) this.research.grantBook(bp, this.inventory);
    buildSandboxDisplay(this.world, this.assets, this.scene, this.spawnPoint);
    this.hud.toast('Sandbox: full kit granted, all items on display around spawn.');
  }

  private start(): void {
    const clock = new THREE.Clock();
    const frame = (): void => {
      requestAnimationFrame(frame);
      const dt = Math.min(clock.getDelta(), 0.05);
      this.update(dt);
      this.render();
    };
    frame();
  }

  /** Draw the world, then the viewmodel pass on top of it (the gun renders
   *  with its own FOV and near plane). Public so headless harnesses capture
   *  exactly what the player sees. */
  /** Runtime water-reflection toggle (visual only, never saved). */
  setWaterReflection(on: boolean): void {
    this.waterReflection = on;
    this.waterUniforms.uReflect.value = on ? 1 : 0;
  }

  /** Runtime toggle for atmosphere-driven light: drifting cloud shadows on
   *  the ground and gentle sun shafts at dawn/dusk. Visual only, never saved. */
  setAtmosphereLight(on: boolean): void {
    this.atmoLight = on;
    this.post.set('shafts', on);
    if (!on) atmosphereUniforms.uCloudShadow.value = 0;
  }

  /** Whether the last frame drew the reflection pass (profilers, tests). */
  reflectionRendered = false;
  private reflectionFrustum = new THREE.Frustum();
  private reflectionViewProj = new THREE.Matrix4();
  /** Render the world mirrored across the sea surface for the water shader.
   *  Quarter resolution, no grass detail, no shadow-map update: a cheap
   *  planar reflection rather than a second full-quality frame. */
  private renderReflection(): void {
    this.reflectionRendered = false;
    if (!this.waterReflection) return;
    // The water shader blends the mirror in only within REFLECTION_RANGE of
    // the camera and not at all from below the surface. When no water within
    // that range is in view (inland, facing away from the shore) or the eye
    // is underwater, no reflected pixel can reach the screen and the second
    // scene pass is skipped. The frame water comes into view draws it
    // again, so the mirror is never stale on screen.
    if (this.waterUniforms.uSubmerged.value) return;
    this.camera.updateMatrixWorld();
    this.reflectionViewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.reflectionFrustum.setFromProjectionMatrix(this.reflectionViewProj);
    const sea = this.water.position.y, eye = this.camera.position;
    if (!this.world.waterMayShow(this.reflectionFrustum, eye.x, eye.z, REFLECTION_RANGE,
      sea - SWELL_MAX, sea + SWELL_MAX)) return;
    this.reflectionRendered = true;
    const w = Math.max(192, Math.floor(window.innerWidth * this.renderer.getPixelRatio() * 0.4));
    const h = Math.max(128, Math.floor(window.innerHeight * this.renderer.getPixelRatio() * 0.4));
    if (!this.reflectionTarget || this.reflectionTarget.width !== w || this.reflectionTarget.height !== h) {
      this.reflectionTarget?.dispose();
      this.reflectionTarget = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true });
      this.reflectionTarget.texture.minFilter = THREE.LinearFilter;
      this.reflectionTarget.texture.magFilter = THREE.LinearFilter;
    }
    const planeY = this.water.position.y;
    this.reflectionMirror.set(1, 0, 0, 0, 0, -1, 0, 2 * planeY, 0, 0, 1, 0, 0, 0, 0, 1);
    const cam = this.reflectionCam;
    cam.matrixWorldAutoUpdate = false;
    cam.matrixWorldInverse.multiplyMatrices(this.camera.matrixWorldInverse, this.reflectionMirror);
    cam.matrixWorld.copy(cam.matrixWorldInverse).invert();
    cam.projectionMatrix.copy(this.camera.projectionMatrix);
    cam.projectionMatrixInverse.copy(this.camera.projectionMatrixInverse);
    // Clip everything under the mirror with an oblique near plane: no extra
    // material variants and no seabed ghosting in the reflection.
    this.reflectionClip.set(new THREE.Vector3(0, 1, 0), -(planeY + 0.15));
    this.reflectionClip.applyMatrix4(cam.matrixWorldInverse);
    const proj = cam.projectionMatrix.elements;
    this.reflectionQ.set(
      (Math.sign(this.reflectionClip.normal.x) + proj[8]) / proj[0],
      (Math.sign(this.reflectionClip.normal.y) + proj[9]) / proj[5],
      -1,
      (1 + proj[10]) / proj[14],
    );
    this.reflectionPlane.set(this.reflectionClip.normal.x, this.reflectionClip.normal.y, this.reflectionClip.normal.z, this.reflectionClip.constant);
    this.reflectionPlane.multiplyScalar(2 / this.reflectionPlane.dot(this.reflectionQ));
    proj[2] = this.reflectionPlane.x;
    proj[6] = this.reflectionPlane.y;
    proj[10] = this.reflectionPlane.z + 1;
    proj[14] = this.reflectionPlane.w;
    // Sample with the same skewed projection that rendered the mirror.
    this.waterUniforms.uReflMatrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      const kind = (o as THREE.Mesh).userData.kind;
      if (o !== this.water && (kind === 'grass' || kind === 'decor' || kind === 'shell') && o.visible) {
        hidden.push(o); o.visible = false;
      }
    });
    const waterVisible = this.water.visible;
    const shadows = this.renderer.shadowMap.autoUpdate;
    this.water.visible = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.waterUniforms.tReflection.value = this.reflectionTarget.texture;
    // The mirror flips triangle winding, so the sky's back faces become front
    // faces and would be culled; draw it double-sided for this pass only.
    const skyMat = this.sky.material as THREE.Material;
    const skySide = skyMat.side;
    skyMat.side = THREE.DoubleSide;
    this.renderer.setRenderTarget(this.reflectionTarget);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    this.renderer.setRenderTarget(null);
    skyMat.side = skySide;
    this.renderer.shadowMap.autoUpdate = shadows;
    this.water.visible = waterVisible;
    for (const o of hidden) o.visible = true;
  }

  render(): void {
    // The sky writes linear colour into the post target and sRGB directly.
    (this.sky.material as THREE.ShaderMaterial).uniforms.uLinear.value =
      this.post.available && this.post.enabled ? 1 : 0;
    this.cartPose.bind(this.carts.pushing?.model, this.camera.position);
    if (this.character.held && !this.character.paddle.root.visible) {
      this.character.held.visible = !this.carts.pushing && !this.character.switching && !this.character.inDoorAction;
    }
    const warm = this.warmDraw;
    if (warm) this.scene.add(warm);
    // The scene is drawn up to three times a frame (mirror, world,
    // viewmodel) and nothing moves in between, so its ~2000 world matrices
    // are updated once here instead of once per pass.
    this.scene.updateMatrixWorld();
    this.scene.matrixWorldAutoUpdate = false;
    try {
      this.renderScenePasses(warm);
    } finally {
      this.scene.matrixWorldAutoUpdate = true;
    }
  }

  private renderScenePasses(warm: THREE.Group | null): void {
    this.renderReflection();
    // Post draws the world; unsupported contexts keep the direct path.
    if (!this.post.render(this.scene, this.camera)) this.renderer.render(this.scene, this.camera);
    if (warm) {
      this.scene.remove(warm);
      for (const o of warm.children) (o as THREE.InstancedMesh).dispose();
      this.warmDraw = null;
    }
    // While pushing, hands have already rendered with the cart. The normal
    // item stays up to date so parking/switching needs no re-equip snapshot.
    if (this.carts.pushing) return;
    const scopeAmt = this.character.scopeAmount;
    this.renderer.autoClear = false;
    if (scopeAmt < 0.999) {
      this.vmCamera.position.copy(this.camera.position);
      this.vmCamera.quaternion.copy(this.camera.quaternion);
      this.renderer.clearDepth();
      // three force-clears when scene.background is a Color, even with
      // autoClear off; hide it so the viewmodel pass draws over the world.
      const bg = this.scene.background;
      this.scene.background = null;
      this.renderer.render(this.scene, this.vmCamera);
      this.scene.background = bg;
    }
    // PiP scope: drawn last, on top of the world + viewmodel, only while a
    // scoped weapon is fading in (sniper at full ADS). At full scope the
    // viewmodel pass is skipped (the rig is fully faded out).
    if (scopeAmt > 0.001) {
      const u = this.scopeMat.uniforms;
      u.uScope.value = scopeAmt;
      u.uAspect.value = window.innerWidth / Math.max(1, window.innerHeight);
      const e = this.character.scopeEye;
      (u.uEye.value as THREE.Vector2).set(e.x, e.y);
      this.renderer.render(this.scopeScene, this.scopeCam);
    }
    this.renderer.autoClear = true;
  }

  private update(dt: number): void {
    this.time += dt;
    // Controller first: it feeds this frame's movement, look and edges.
    this.pad.update(dt);
    this.updatePadUi();
    this.adaptQuality(dt);
    // Look deltas drive the viewmodel sway spring.
    const dYaw = this.input.yaw - this.lastYaw;
    const dPitch = this.input.pitch - this.lastPitch;
    this.lastYaw = this.input.yaw;
    this.lastPitch = this.input.pitch;
    this.weather.update(this.time);
    this.particles.update(dt);

    // Weather: vegetation sway, rain field, thunder on flash onset.
    this.assets.swayUniforms.uTime.value = this.time;
    this.assets.swayUniforms.uSway.value = this.weather.profile.wind;
    this.updateRain(dt);
    if (this.weather.lightningEdge) {
      this.audio.thunder();
      this.hud.caption('thunder', 'Thunder', { kind: 'info' });
    }

    const playing = this.input.locked && !this.menus.open;
    this.touch?.setMenuOpen(this.menus.open !== null);
    if (this.carts.pushing) this.input.discardHandActions();

    // Vehicles (Naval Update): step the rafts on the world clock (they
    // drift while menus are open), then ride the boarded one. Aboard, the
    // player body IS the raft's deck: W/S paddle, A/D steer, and the
    // camera follows the boat this frame (no teleport pop).
    const ridingRaft = !!(this.vehicles.boarded || this.multiplayer?.net.raftId);
    const driverSeat = !!this.vehicles.boarded || (!!this.multiplayer?.net.raftId && !this.multiplayer.net.passengerSeat);
    const flying = isAircraft(this.vehicles.boarded?.kind ?? this.multiplayer?.net.boardedHull()?.kind ?? 'raft');
    if (ridingRaft && playing) {
      this.paddle.throttle = this.input.moveForward();
      this.paddle.steer = this.input.moveStrafe();
      if (flying) {
        // The nose follows the view: the arrow keys turn the view (the
        // mouse and the right stick already do).
        const turn = (this.input.keys.has('ArrowLeft') ? 1 : 0) - (this.input.keys.has('ArrowRight') ? 1 : 0);
        this.input.yaw += turn * 1.6 * dt;
        this.paddle.lift = this.input.lift();
        this.paddle.aimYaw = this.input.yaw;
      }
    }
    this.vehicles.sea.ox = this.water.position.x;
    this.vehicles.sea.oz = this.water.position.z;
    this.vehicles.sea.t = this.time;
    // A menu/blur must stop the paddle without freezing snapshots or leaving
    // a held input on the server. Network hulls never run the local raft step.
    if (!playing && this.multiplayer) {
      this.multiplayer.net.setInput({ forward: 0, strafe: 0, jump: false, sprint: false, fire: false, aim: false, place: false });
      this.multiplayer.update(dt, this.vehicles.sea);
      const state = this.multiplayer.net.predictor?.state;
      if (state) this.player.pos.set(state.x, state.y, state.z);
    }
    this.vehicles.update(dt, this.paddle);
    const raftThrottle = this.paddle.throttle;
    this.paddle.throttle = 0;
    this.paddle.steer = 0;
    this.paddle.lift = 0;
    this.paddle.aimYaw = undefined;
    if (this.vehicles.boarded) {
      const v = this.vehicles.boarded;
      this.vehicles.occupantFeet(this.seat);
      this.player.pos.copy(this.seat);
      this.player.vel.set(v.state.vx, 0, v.state.vz);
      this.player.inWater = false;
      this.player.onGround = false;
      // Mouse look keeps working aboard (player.update is skipped below).
      this.player.yaw = this.input.yaw;
      this.player.pitch = this.input.pitch;
    }

    // Camera follows the eye. This runs before the weapon update so the
    // muzzle/nock world transforms see this frame's view.
    this.player.eyePosition(this.eye);
    this.camera.position.copy(this.eye);
    // The camera looks exactly along the aim (input yaw/pitch, which already
    // carries the recoil punch, see below), so the crosshair, the ADS sight,
    // the scope reticle and the bullets always agree. Only the punch's ROLL is
    // presentation: a roll about the view axis never moves the centre.
    this.camera.rotation.set(this.input.pitch, this.input.yaw, this.character.punch.x.z);
    this.camera.updateMatrixWorld(true);

    // ADS: zoom the FOV toward the weapon's zoom factor (75 when idle).
    const targetFov = 75 / (1 + this.weapon.ads * (this.weapon.zoom - 1));
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 14);
      this.camera.updateProjectionMatrix();
    }

    if (playing) {
      const sprinting =
        (this.input.keys.has('ShiftLeft') || this.input.keys.has('ShiftRight')) &&
        !this.player.inWater && !this.player.flying;
      // Aiming or pulling the trigger with a gun / bow cancels the sprint
      // (the weapon then takes its sprint-out time before the first shot).
      const ranged = this.weapon.kind === 'gun' || this.weapon.kind === 'bow';
      this.player.noSprint = ranged && (this.input.aimHeld || this.input.harvestHeld);
      if (this.vehicles.boarded) {
        // Aboard a raft: the vehicle sim drives the body (handled above).
      } else if (this.multiplayer?.net.predictor) {
        // Server-authoritative movement with client prediction: feed the
        // local intent, then copy the predicted state into the camera body.
        const f = this.input.moveForward();
        const s = this.input.moveStrafe();
        this.multiplayer.net.setInput({
          forward: f,
          strafe: s,
          yaw: this.input.yaw,
          pitch: this.input.pitch,
          jump: this.input.keys.has(codeFor('jump')) || (flying && this.input.lift() > 0.3),
          descend: flying && this.input.lift() < -0.3,
          sprint: sprinting && !this.player.noSprint,
          fire: this.input.harvestHeld && !driverSeat,
          aim: this.input.aimHeld,
        });
        this.multiplayer.update(dt, this.vehicles.sea);
        const st = this.multiplayer.net.predictor.state;
        this.player.pos.set(st.x, st.y, st.z);
        const hull = this.multiplayer.hulls.get(this.multiplayer.net.raftId);
        if (hull) hull.seatPosition(this.player.pos); // swell is cosmetic
        this.player.vel.set(st.vx, st.vy, st.vz);
        this.player.onGround = st.onGround;
        this.player.flying = false;
        this.player.inWater = st.inWater;
        this.player.yaw = this.input.yaw;
        this.player.pitch = this.input.pitch;
      } else {
        if (this.carts.pushing) this.carts.walk(dt,this.player,this.input,this.survival.stats.stamina);
        else {
          const mount = this.mountedId ? this.creatures.mountState(this.mountedId) : null;
          const spec = mount ? mountSpec(mount.species) : null;
          const gallop = !!spec && sprinting && this.creatures.canGallop(this.mountedId!);
          // A blown mount cannot gallop until its meter recovers.
          if (spec && sprinting && !gallop) this.player.noSprint = true;
          this.player.update(dt, this.input, this.survival.stats.stamina, false,
            spec ? spec.speed * breedOf(this.creatures.breedOf(this.mountedId!)).speed : 1,
            spec?.slopeWall);
        }
      }
      this.interact.update(dt);
      if (this.input.consumePlace()) {
        // Fresh RMB intent wants a true sight picture immediately; an ADS
        // hold carried over from the deck can ride the visual step-down.
        this.exitViewRemaining = 0;
        if (this.multiplayer) {
          const type = this.interact.buildMode ? this.interact.buildKind : this.inventory.selectedId();
          const kit = !!type && !this.interact.buildMode && !!NET_VEHICLE_KITS[type];
          // A non-building item in hand services the nearest server structure
          // (the snapshot is the only placed list this client has).
          const target = !kit && !this.interact.buildMode && !(type ? ITEMS[type]?.placeable : false)
            ? this.multiplayer.net.nearestPlaced()
            : null;
          if (kit && type) {
            // Vehicle kits deploy a server-owned hull ahead of the player.
            this.multiplayer.net.deployVehicle(type, this.input.yaw);
          } else if (target?.type === 'campfire') {
            // Right-click a fire with wood: relight it (the server pays 5 wood).
            this.multiplayer.net.campfire('relight', { placedId: target.id });
          } else if (target) {
            this.multiplayer.net.sendAction('repair', { placedId: target.id });
          } else if (type) {
            this.multiplayer.net.sendAction('place', {
              type,
              material: this.interact.buildMode ? this.interact.buildMaterial : 'wood',
              x: Math.floor(this.player.pos.x - Math.sin(this.player.yaw) * 2),
              z: Math.floor(this.player.pos.z - Math.cos(this.player.yaw) * 2),
            });
          }
        } else {
          this.interact.place();
        }
      }
      const wheel = this.input.consumeWheel();
      if (wheel !== 0) {
        if (this.interact.buildMode) {
          const kind = this.interact.cycleBuildKind(wheel);
          this.hud.renderBuild(true, kind, this.interact.buildMaterial, this.inventory);
        } else {
          const n = this.inventory.hotbar;
          this.inventory.setSelected((((this.inventory.selected + wheel) % n) + n) % n);
        }
      }
      const moving = Math.hypot(this.player.vel.x, this.player.vel.z) > 1;
      // Weapon: fire / reload / draw / swing + viewmodel state.
      // A driver's hands are on the controls: only a passenger (the shooter
      // seat) or someone on foot fires the held weapon.
      const triggerEdge = this.input.consumeTriggerEdge() && !driverSeat;
      if (this.input.harvestHeld || triggerEdge) this.exitViewRemaining = 0;
      this.weapon.update(dt, {
        triggerHeld: this.input.harvestHeld && !driverSeat,
        triggerEdge,
        aiming: this.input.aimHeld,
        moving,
        sprinting: sprinting && this.player.sprinting,
      });
      if (this.input.consumeReload()) {
        if (this.weapon.kind === 'gun') this.weapon.startReload();
        else if (this.multiplayer) this.multiplayer.net.consume('water');
        else this.interact.drink();
      }
      const threat = this.creatures.threat(this.player.pos.x, this.player.pos.z, this.input.yaw);
      // Landing well above the take-off height (a jump onto a ledge, crate
      // or slab) reads as a vault: both hands plant and push.
      // A hard landing from a real drop tucks and rolls the viewmodel.
      if (this.player.onGround) {
        if (this.airborne && this.player.pos.y - this.lastFeetY > 0.35) this.character.playVault(this.player.pos.y - this.lastFeetY);
        // A flat jump lands at JUMP_SPEED (8.4 m/s); only real drops roll.
        else if (this.airborne && this.fallV < -11) this.character.playLand((-this.fallV - 11) / 8 + 0.35);
        this.airborne = false;
        this.fallV = 0;
        this.lastFeetY = this.player.pos.y;
      } else if (!this.player.inWater) {
        this.airborne = true;
        this.fallV = Math.min(this.fallV, this.player.vel.y);
      } else {
        this.airborne = false;
        this.fallV = 0;
      }
      this.character.update(dt, moving, this.interact.harvesting, this.weapon, {
        speed: Math.hypot(this.player.vel.x, this.player.vel.z), dYaw, dPitch,
        sprinting: sprinting && this.player.sprinting,
        // Network rafts have no local hull: they paddle too.
        raftThrottle: ridingRaft && (this.vehicles.boarded?.kind
          ?? this.multiplayer?.net.boardedHull()?.kind ?? 'raft') === 'raft' ? raftThrottle : undefined,
        swimming: this.player.inWater && !ridingRaft,
        climbReach: !this.player.onGround && !this.player.inWater && !ridingRaft
          ? Math.min(1, Math.max(0, this.player.vel.y / 4)) : 0,
        threat: threat.k, threatSide: threat.side,
        threatBearing: threat.bearing, threatAhead: threat.ahead, threatHeavy: threat.heavy,
        usingItem: this.input.aimHeld || this.input.harvestHeld,
        aspect: this.camera.aspect,
      });
      // Recoil punch is folded INTO the aim (review B2): the spring's
      // per-frame change in pitch/yaw is applied to the real aim, so it kicks
      // up and settles back while bullets, crosshair and sight stay in step.
      {
        const pu = this.character.punch.x;
        this.input.pitch = Math.max(-1.55, Math.min(1.55, this.input.pitch + pu.x - this.lastPunch.x + this.pendingKick.x));
        this.input.yaw += pu.y - this.lastPunch.y + this.pendingKick.y;
        this.lastPunch.copy(pu);
        this.pendingKick.set(0, 0);
      }
      this.projectiles.update(dt);
      // Fauna: stream + simulate around the player (paused while the menu
      // is open, like everything else in the playing gate).
      this.creatures.update(
        dt,
        this.player.pos.x, this.player.pos.y, this.player.pos.z,
        this.timeOfDay > 0.5,
        sprinting && this.player.sprinting,
        this.player.inWater,
        moving,
        this.survival.dead,
        this.inventory.selectedId() === 'torch',
      );
      // A ridden horse follows the rider; a dead one drops the mount.
      if (this.mountedId) {
        if (!this.creatures.isTamed(this.mountedId)) {
          this.mountedId = null;
          this.creatures.riding = null;
        } else {
          const canter = Math.hypot(this.player.vel.x, this.player.vel.z) > 0.5;
          const gallop = canter && (this.input.keys.has('ShiftLeft') || this.input.keys.has('ShiftRight'));
          this.creatures.presentTamed(
            this.mountedId, dt,
            this.player.pos.x, this.player.pos.y, this.player.pos.z,
            this.player.yaw + Math.PI, canter, gallop,
          );
        }
      }
      this.audio.setListener(this.camera);
      this.audio.trackVoices((id) => this.creatures.voicePos(id));

      // Footsteps: accumulate ground distance, fire a biome-appropriate
      // slice every ~2.2 m (louder when sprinting, quiet on snow).
      const hSpeed = Math.hypot(this.player.vel.x, this.player.vel.z);
      if (this.player.onGround && !this.player.inWater && !this.player.flying && hSpeed > 1) {
        this.stepAcc += hSpeed * dt;
        if (this.stepAcc >= 2.2) {
          this.stepAcc = 0;
          const biome = biomeAt(this.player.pos.x, this.player.pos.z, this.seed);
          const surface: 'grass' | 'dirt' | 'stone' =
            biome === 'forest' || biome === 'jungle' ? 'dirt' : biome === 'desert' || biome === 'rock' ? 'stone' : 'grass';
          this.audio.footstep(surface, (biome === 'snow' ? 0.45 : 1) * (hSpeed > 7 ? 1.3 : 1));
          // Footfalls carry: a sprint is heard three times as far as a walk,
          // snow muffles both.
          const loud = hSpeed > 7 ? NOISE_R.sprint : NOISE_R.step;
          this.creatures.noise(this.player.pos.x, this.player.pos.y, this.player.pos.z,
            loud * (biome === 'snow' ? 0.6 : 1), hSpeed > 7 ? 'sprint' : 'step');
        }
      } else {
        this.stepAcc = 0;
      }
      if (this.player.inWater && !this.wasInWater) this.audio.splash();
      this.wasInWater = this.player.inWater;

      // Sandbox: stats are frozen at 100, no death.
      if (!this.sandbox) {
        const { x, y, z } = this.player.pos;
        const dose = radiationRateAt(x, y, z, this.seed);
        const irradiated = dose > 0;
        if (irradiated && !this.inRadiation) {
          this.hud.toast('Radiation: leave the hot zone to recover stamina');
        }
        this.inRadiation = irradiated;
        const serverStats = this.multiplayer?.net.serverStats;
        if (serverStats) {
          // Dedicated session: the server runs the same model and sends its
          // stats once a second; the browser only displays them.
          Object.assign(this.survival.stats, serverStats);
        } else {
          this.survival.update(dt, {
            radiation: dose,
            inWater: this.player.inWater,
            nearFire: this.world.nearLitFire(this.player.pos.x, this.player.pos.z),
            // The horse does the galloping: riding never drains stamina.
            sprinting: sprinting && !this.mountedId,
            moving,
            timeOfDay: this.timeOfDay,
            tempMod: this.weather.profile.tempMod,
          });
        }

        if (this.survival.dead) {
          if (this.multiplayer) {
            // The server owns death and respawn; its `respawn` event resets
            // the local stats (the player entity follows the snapshot).
          } else {
            const deathCause = this.deathCause();
            this.survival.respawn();
            this.vehicles.release();
            this.carts.pushing = null;
            // What happened, read before anything resets.
            const fell = { x: this.player.pos.x, z: this.player.pos.z };
            const alive = this.lifeT;
            const bag = this.respawnBag();
            if (bag) this.player.spawn(bag.x + 0.5, bag.y + this.world.placedHeight(bag.type), bag.z + 0.5);
            else this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
            const dist = Math.hypot(this.player.pos.x - fell.x, this.player.pos.z - fell.z);
            this.deathScreen.recap({ cause: deathCause, alive, woke: { at: bag ? 'bag' : 'spawn', dist } });
            this.markDeath(fell.x, fell.z, false);
            this.lifeT = 0;
            this.lastHurt = null;
            this.hud.toast(bag ? 'You died. Waking at your sleeping bag.' : 'You died. Respawning at spawn.');
            this.reportDeath('You', deathCause.startsWith('Killed by ') ? deathCause.slice(10) : 'the wild');
          }
        }
      }
    }

    this.world.updatePlaced(dt);
    if (this.menus.open === 'cook') this.menus.refreshFireReach();
    // Snare traps spring on small animals (solo: the server owns creatures).
    if (!this.multiplayer) this.updateTraps(dt);
    // Power grid (roadmap 1.3): rebuild grids and move energy before the
    // consumers (upkeep, farm) read their powered state this tick.
    this.power.update(dt, this.world.placedList());
    if (this.power.version !== this.cableVersion) {
      this.cableVersion = this.power.version;
      this.world.setPowerCables(this.power.links);
    }
    this.powerVisT += dt;
    if (this.powerVisT >= 1) {
      this.powerVisT = 0;
      this.world.refreshPowerVisuals(BATTERY_CAPACITY);
    }
    // Base decay (roadmap 1.2) runs even with a menu open, like the rest of
    // the world clock. Sandbox freezes it so inspection never erodes.
    if (!this.sandbox) this.upkeep.update(dt);
    this.farm.update(dt);

    // Blueprint research (roadmap 1.1): progresses while the player stands
    // at a workbench; pauses (no refund) when they walk away or open a menu.
    {
      const nearWb =
        workbenchLevelAt(this.world.placedList(), this.player.pos.x, this.player.pos.z) >= 1;
      // Power grid (roadmap 1.3): a powered workbench researches twice as fast.
      const speed = this.poweredStationNear(
        ['workbench1', 'workbench2', 'workbench3'], this.player.pos.x, this.player.pos.z,
      ) ? 2 : 1;
      const done = this.research.update(dt * speed, nearWb, this.inventory);
      if (done) {
        this.hud.toast(`Research complete: ${item(done.page).name}`, { item: done.page });
      }
    }

    // Craft queue: runs whether or not the Q menu is open (that is the
    // point of queuing), solo only.
    if (!this.multiplayer) this.updateCraftQueue(dt);

    // Ground bags rot away; an open box closes when its panel does or when
    // the player walks out of reach.
    this.groundBags.update(dt);
    if (this.container) {
      const p = this.container.solo;
      const far = p && Math.hypot(p.x + 0.5 - this.player.pos.x, p.z + 0.5 - this.player.pos.z) > 4;
      if (this.menus.open !== 'inv' || far) this.closeStorage();
    }

    // Low-health caption: once per drop below 25 HP, re-armed above 30.
    {
      const hp = this.survival.stats.health;
      if (hp > 0 && hp < 25 && !this.lowHpCaptioned) {
        this.lowHpCaptioned = true;
        this.hud.caption('lowhp', 'Low health · heartbeat', { kind: 'threat', ttl: 5 });
      } else if (hp >= 30) this.lowHpCaptioned = false;
    }

    // Airdrops (roadmap 1.5): periodic supply drops + beacon pulse.
    this.airdrop.update(dt, this.player.pos.x, this.player.pos.z);

    // Void safety.
    if (this.player.pos.y < -12) {
      this.vehicles.release();
      this.carts.pushing = null;
      this.player.spawn(this.spawnPoint.x, this.spawnPoint.y, this.spawnPoint.z);
    }

    // Respawn can release the mount late. Menus can change the held item
    // while aboard; let a paused stroke settle or yield before rendering.
    const atHelm = !!(this.vehicles.boarded || this.multiplayer?.net.raftId);
    if (this.character.paddle.root.visible && (!playing || !atHelm)) {
      this.character.update(playing ? 0 : dt, false, false, this.weapon, {
        speed: 0, dYaw: 0, dPitch: 0, raftThrottle: atHelm ? 0 : undefined,
        aspect: this.camera.aspect,
      });
    }

    // Water plane follows the player so its edges are never visible.
    this.water.position.x = Math.round(this.player.pos.x);
    this.water.position.z = Math.round(this.player.pos.z);
    this.updateDayNight();

    this.updateChunks();
    const helm = playing && atHelm && !this.survival.dead;
    const netDriver = this.multiplayer ? this.multiplayer.hulls.get(this.multiplayer.net.raftId) ?? null : null;
    const driver = this.vehicles.boarded ?? netDriver;
    // Hull condition only when it matters (damaged), with the repair hint
    // when a kit is selected.
    let hullCondition: string | undefined;
    if (driver) {
      const { hp, max } = driver === netDriver ? { hp: driver.netHp, max: RAFT_HP } : this.vehicles.hullHp(driver);
      if (hp < max) hullCondition = `Hull ${hp}/${max} · ${HULL_CONDITION_LABEL[conditionOf(hp, max)]}${this.inventory.selectedId() === 'repair_kit' ? ' · E Repair' : ''}`;
    }
    // Fuel drawn per second right now (the sim's own fuelBurnRate): the
    // solo hull measured it in its step; a network helm computes it from
    // this client's input and the hull's wire state.
    let burn: number | undefined;
    if (driver && usesFuel(driver.kind) && (driver.state.fuel ?? 0) > 0 && !(driver === netDriver && this.multiplayer?.net.passengerSeat)) {
      burn = driver === netDriver
        ? fuelBurnRate(driver.state, { throttle: this.input.moveForward(), steer: 0, lift: this.input.lift(), hull: driver.netHp / RAFT_HP })
        : driver.burnRate;
      const left = burn > 0 ? (driver.state.fuel ?? 0) / burn : Infinity;
      if (left < LOW_FUEL_SECONDS && this.lowFuelWarned !== driver) {
        this.lowFuelWarned = driver;
        this.hud.toast(`Low fuel · about ${Math.ceil(left)} s left at this rate · stop and press G to load wood`, { kind: 'damage' });
      } else if (left > LOW_FUEL_SECONDS * 2 && this.lowFuelWarned === driver) this.lowFuelWarned = null;
    }
    const boat = driver && isPoweredBoat(driver.kind) ? driver : null;
    const air = driver && isAircraft(driver.kind) ? {
      fuel: driver.state.fuel ?? 0,
      altitude: driver.state.y - Math.max(WATER_LEVEL, this.world.heightAt(driver.state.x, driver.state.z)),
      speed: Math.hypot(driver.state.vx, driver.state.vz),
      passenger: driver === netDriver && !!this.multiplayer?.net.passengerSeat,
      ditched: !!driver.state.ditched,
    } : undefined;
    const passengerOf = driver && driver === netDriver && this.multiplayer?.net.passengerSeat && !isAircraft(driver.kind)
      ? { name: driver.name, speed: Math.hypot(driver.state.vx, driver.state.vz) } : undefined;
    this.hud.setRaftHelm(helm, boat?.state.fuel,
      boat?.kind === 'skiff' ? `Hold ${boat.cargo.length}/${HOLD_SLOTS}` : undefined,
      driver && landSpec(driver.kind) ? Math.hypot(driver.state.vx, driver.state.vz) : undefined,
      driver?.kind === 'motorcycle' ? 'Motorcycle' : 'Dune Buggy',
      hullCondition,
      boat?.kind === 'motorboat' ? 'Motorboat' : 'Steam Skiff',
      air, passengerOf, burn);
    // The spar stays after collection. Identify it on approach; once down
    // the line, the cache's own open/remaining-loot prompt takes over.
    const site = this.world.diveSite;
    let surveyNote = '';
    if (site && playing && !this.multiplayer && !this.survival.dead && (helm || this.player.inWater) &&
        Math.hypot(this.player.pos.x - site.x, this.player.pos.z - site.z) <= 16) {
      if (this.world.objHp[site.id] === 0) surveyNote = 'Survey buoy · Cache emptied';
      else if (this.player.pos.y > site.y + 5) surveyNote = this.world.containerRemainders[site.id]
        ? 'Survey buoy · Loot remains below the line'
        : 'Survey buoy · Follow the line down to the cache';
    }
    this.hud.setSurveyNote(surveyNote);
    // Underwater at a site: depth below the surface and which way the cache
    // lies. Deck/helm frames keep the survey note instead.
    let diveAid = '';
    if (site && playing && !this.multiplayer && !this.survival.dead && this.player.inWater &&
        !this.vehicles.boarded && this.player.pos.y < WATER_LEVEL - 0.5) {
      const d = Math.hypot(this.player.pos.x - site.x, this.player.pos.z - site.z);
      if (d <= 30) {
        const depth = Math.max(0, WATER_LEVEL - this.player.pos.y);
        const toX = site.x - this.player.pos.x, toZ = site.z - this.player.pos.z;
        const rel = ((Math.atan2(-toX, -toZ) - this.player.yaw) * 180 / Math.PI + 360) % 360;
        const arrow = rel < 22.5 || rel >= 337.5 ? '▲' : rel < 67.5 ? '◤' : rel < 112.5 ? '◀' :
          rel < 157.5 ? '◣' : rel < 202.5 ? '▼' : rel < 247.5 ? '◢' : rel < 292.5 ? '▶' : '◥';
        const bed = Math.max(0, WATER_LEVEL - site.y);
        diveAid = `DEPTH ${depth.toFixed(1)} M · CACHE ${d.toFixed(0)} M ${arrow} · BED ${bed.toFixed(0)} M`;
      }
    }
    this.hud.setDiveAid(diveAid);
    let target = this.interact.target;
    const cart = playing && !atHelm && !this.multiplayer && this.carts.target(this.player,this.input.yaw);
    if (cart) target = { name:'Handcart', kind:'vehicle', hp:0, maxHp:0, hint:this.carts.hint(cart) };
    if (playing && !atHelm && !this.survival.dead && this.inventory.selectedId() !== 'bandage') {
      const networkHull = this.multiplayer?.net.nearestRaft();
      if (networkHull) {
        target = { name: this.multiplayer?.hulls.get(networkHull.id)?.name ?? 'Raft',
          hp: networkHull.hp < RAFT_HP ? networkHull.hp : 0, maxHp: networkHull.hp < RAFT_HP ? RAFT_HP : 0, kind: 'vehicle',
          hint: hullHint(networkHull.hp, RAFT_HP, { free: !networkHull.driver, kit: this.inventory.selectedId() === 'repair_kit',
            passengerSeat: hasPassengerSeat(networkHull.kind) && !networkHull.passenger,
            upkeep: this.multiplayer?.ownedHulls.get(networkHull.id)?.upkeep || undefined }) };
      }
    }
    if (!target && playing && !this.survival.dead && this.multiplayer) {
      const boxId = this.multiplayer.nearStorageBox(this.player.yaw);
      const doorId = boxId === null ? this.multiplayer.nearDoor(this.player.yaw) : null;
      if (boxId !== null) {
        target = this.netBoxTarget(boxId);
      } else if (doorId !== null) {
        const view = this.multiplayer.door();
        const known = view.placedId === doorId && view.open !== null;
        const state = known ? (view.open ? 'E · Close' : 'E · Open') : 'E · Use';
        target = { name: 'Door', hp: 0, maxHp: 0, kind: 'object', hint: `${state} · O controls` };
      }
    }
    // Solo: a dropped bag at your feet answers E.
    if (!target && playing && !this.survival.dead && !this.multiplayer) {
      const p = this.player.pos;
      const bag = this.groundBags.nearest(p.x, p.y, p.z);
      if (bag) {
        const n = Object.values(bag.items).reduce((a, b) => a + b, 0);
        target = { name: 'Dropped bag', hp: 0, maxHp: 0, kind: 'object', hint: `${n} items · E · Pick up` };
      }
    }
    this.hud.updateAmmo(this.weapon);
    this.hud.update(
      dt,
      this.player.pos,
      this.player.yaw,
      this.timeOfDay,
      this.seed,
      // Riding shows the mount's gallop meter in the stamina row.
      this.mountedId
        ? { ...this.survival.stats, stamina: this.creatures.mountStamina(this.mountedId) }
        : this.survival.stats,
      !playing || (helm && target?.hint?.startsWith('Press E')) ? null : target,
      this.interact.harvestProgress,
      WEATHER_GLYPH[this.weather.state],
      this.carts.pushing ? 0 : this.character.scopeAmount,
      this.inRadiation,
    );
    this.updateThreats(dt, playing);
    this.updateDeath(dt, playing);
    this.hud.updateResearch(this.research);
    // First-steps tips only advance while the player is actually playing,
    // so a paused menu does not burn through them.
    if (playing) {
      const s = this.survival.stats;
      this.hud.onboarding.update(dt, {
        hunger: s.hunger, thirst: s.thirst, inWater: this.player.inWater,
        hasFood: this.inventory.count('food') + this.inventory.count('meat')
          + this.inventory.count('cooked_meat') + this.inventory.count('milk') > 0,
      });
    }

    // Aim, interaction and projectiles above always sampled the swimmer's
    // real transform. Only the view sent to render crosses the gunwale.
    if (this.exitViewRemaining > 0) {
      this.exitViewRemaining = Math.max(0, this.exitViewRemaining - dt);
      const u = this.exitViewRemaining / EXIT_VIEW_SECONDS;
      this.camera.position.addScaledVector(this.exitViewOffset, u * u * (3 - 2 * u));
      this.camera.updateMatrixWorld(true);
    }
    // Classify the water surface against the rendered eye, including the
    // short deck-to-swimmer camera transition.
    this.updateDayNight();

    this.saveTimer += dt;
    if (this.saveTimer > 5) {
      this.saveTimer = 0;
      this.save();
    }
  }

  /** Harvest impact particle kind per object type. */
  private harvestKind(t: ObjType): ParticleKind {
    switch (t) {
      case 'tree_oak': case 'tree_pine': case 'stump':
      case 'barrel': case 'crate': return 'wood';
      case 'stone': case 'boulder': return 'stone';
      case 'metal': case 'milcrate': case 'ammo': return 'metal';
      case 'sulfur': return 'sulfur';
      case 'hemp': return 'cloth';
      case 'bush': return 'berry';
      default: return 'dust';
    }
  }

  private updateDayNight(): void {
    // A dedicated session shows the server's clock, not this tab's.
    const serverTime = this.multiplayer?.net.serverTimeOfDay;
    if (serverTime !== null && serverTime !== undefined) {
      this.timeOfDay = serverTime;
      this.time = DAY_LENGTH * serverTime;
    } else {
      this.timeOfDay = (this.time / DAY_LENGTH) % 1;
    }
    const t = this.timeOfDay;
    const angle = t * Math.PI * 2;
    const sunY = Math.sin(angle);
    const dir = new THREE.Vector3(Math.cos(angle), sunY, 0.35).normalize();
    this.sunDir.copy(dir);

    this.sun.position.copy(this.player.pos).addScaledVector(dir, 150);
    this.sun.target.position.copy(this.player.pos);
    // Moon sits opposite the sun, so it is up whenever the sun is down.
    this.moon.position.copy(this.player.pos).addScaledVector(dir, -150);
    this.moon.target.position.copy(this.player.pos);

    const day = smoothstep(-0.12, 0.2, sunY);
    const night = 1 - day;
    const wp = this.weather.profile;

    // Audio beds: day/night crossfade, water proximity, campfire crackle
    // (20 m earshot, vs 5 m for the survival warmth bonus), rain.
    const px = this.player.pos.x;
    const pz = this.player.pos.z;
    const biome = biomeAt(px, pz, this.seed);
    this.audio.setFire(this.world.nearLitFire(px, pz, 20));
    this.audio.update(night, this.world.heightAt(px, pz) < WATER_LEVEL + 1.5, wp.rain, wp.wind, biome);

    // Jungle (roadmap 1.7): the canopy dims the light and closes the fog in.
    const inJungle = biome === 'jungle';
    const shade = inJungle ? 0.6 : 1;

    // Cloud cover dims the sun and the sky/ground bounce.
    this.sun.intensity = 1.7 * day * (1 - wp.darken * 0.7) * shade;
    const warmth = 1 - Math.max(0, Math.min(1, sunY * 3));
    this.sun.color.setRGB(1, 1 - 0.45 * warmth, 1 - 0.75 * warmth);
    this.moon.intensity = 0.4 * night * shade;
    this.hemi.intensity = (0.16 + 0.5 * day) * (1 - wp.darken * 0.5) * (inJungle ? 0.75 : 1);
    // Lightning flash: the dedicated light, aimed at the player.
    this.lightning.intensity = this.weather.lightning * 2.5;
    this.lightning.position.set(px + 60, 120, pz + 40);
    this.lightning.target.position.set(px, 0, pz);

    // Sky: Preetham scattering by day, blended into the GRIT night gradient
    // (uNightMix) as the sun sets; the moon disc rides the same patch.
    const su = (this.sky.material as THREE.ShaderMaterial).uniforms;
    (su.sunPosition.value as THREE.Vector3).copy(dir).multiplyScalar(450000);
    su.uNightMix.value = night;
    (su.uSunColor.value as THREE.Color).copy(this.sun.color).multiplyScalar(0.55 + 1.1 * day);
    su.uDarken.value = wp.darken;
    (su.uMoonDir.value as THREE.Vector3).copy(dir).negate();
    su.uMoonI.value = night;
    su.time.value = this.time; // procedural cloud drift
    su.cloudCoverage.value = wp.cloudCover;
    su.cloudDensity.value = wp.cloudDensity;

    // Atmosphere-driven light, from the same sky/weather state: soft cloud
    // shadows crossing the ground and gentle shafts when the sun sits low.
    updateCloudShadows(this.time, day, wp.cloudCover, wp.darken, wp.wind, this.atmoLight);
    const lowSun = (1 - smoothstep(0.04, 0.32, Math.abs(sunY))) * smoothstep(-0.06, 0.04, sunY);
    this.post.shaftStrength = this.atmoLight
      ? lowSun * (1 - wp.darken * 0.65) * (0.35 + 0.65 * (1 - wp.cloudCover))
      : 0;
    this.post.sunDir.copy(dir);
    this.post.sunColor.copy(this.sun.color).multiplyScalar(0.5 + day * 0.8);

    // Fog + background: match the sky's horizon so the 248 m render edge
    // dissolves into the sky instead of showing a seam. The Preetham horizon
    // only brightens once the sun is actually up, so the fog follows a
    // delayed curve (sunY 0.02 -> 0.35) instead of `day` — otherwise a pale
    // band sits on the horizon at sunset/sunrise while the sky is still dark.
    const fogDay = smoothstep(0.02, 0.35, sunY);
    const hor = this.tmpColor.copy(NIGHT_HOR).lerp(DAY_HOR, fogDay);
    const zen = this.tmpColor2.copy(NIGHT_ZEN).lerp(DAY_ZEN, fogDay);
    // Dawn/dusk warms the low sky without touching the zenith.
    const dawn = smoothstep(-0.06, 0.04, sunY) * (1 - smoothstep(0.12, 0.32, sunY));
    hor.lerp(DAWN_HOR, dawn * 0.5);
    // Weather: cloud cover greys the horizon, a strike brightens it.
    if (wp.darken > 0) hor.lerp(GREY_HOR, wp.darken * 0.7);
    if (inJungle) hor.lerp(JUNGLE_HOR, 0.2);
    if (this.weather.lightning > 0.01) hor.lerp(FLASH_HOR, this.weather.lightning * 0.5);
    (su.uHorizon.value as THREE.Color).copy(hor);
    (su.uZenith.value as THREE.Color).copy(zen);
    // A level ray can miss both finite meshes. Underwater it must end in
    // the same water colour as distant terrain, rather than hit the sky dome.
    const eye = this.camera.position, sea = this.water.position;
    const submerged = eye.y < sea.y + seaSwell(eye.x-sea.x, eye.z-sea.z, this.time, this.eyeWave).h;
    this.sky.visible = this.stars.visible = !submerged;
    if (submerged) hor.copy(SUBMERGED_HOR).multiplyScalar(0.18 + 0.82 * day);
    // Far terrain hazes toward the same gradient the sky draws, so islands
    // dissolve into it instead of ending as flat fog-coloured cutouts.
    setHazeColors(hor, zen);
    (this.scene.background as THREE.Color).copy(hor);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(hor);
    const viewFar = this.renderDist * CHUNK - 8;
    fog.near = inJungle ? 40 : Math.min(100, viewFar * 0.45);
    fog.far = inJungle ? Math.min(170, viewFar) : viewFar;
    if (submerged) { fog.near = 1; fog.far = 38; }
    (this.stars.material as THREE.PointsMaterial).opacity = Math.pow(night, 1.5);

    // Ocean surface follows the same light: fresnel sky tint, sun glint.
    const wu = this.waterUniforms;
    wu.uSubmerged.value = submerged;
    wu.uTime.value = this.time;
    wu.uSunDir.value.copy(dir);
    wu.uDay.value = day;
    wu.uSky.value.copy(hor);
    wu.uCamPos.value.copy(this.camera.position);
    this.updateWaterFloor();
    wu.uFloorOrigin.value.copy(this.waterFloorOrigin);
    this.updateWaterNear();
    wu.uNearOrigin.value.copy(this.waterNearOrigin);

    // Sky dome and stars follow the camera so they always surround the view.
    this.sky.position.copy(this.camera.position);
    this.stars.position.copy(this.camera.position);
  }

  /** 650 rain streaks in a 70 m box, local-space (the mesh follows the
   *  player, so the box never runs out of drops). */
  private buildRainField(): THREE.LineSegments {
    const N = 650;
    const pos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * 70;
      const y = Math.random() * 40;
      const z = (Math.random() - 0.5) * 70;
      pos[i * 6 + 0] = x;
      pos[i * 6 + 1] = y;
      pos[i * 6 + 2] = z;
      pos[i * 6 + 3] = x;
      pos[i * 6 + 4] = y - 0.5;
      pos[i * 6 + 5] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x9fb4c8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    return lines;
  }

  /** Advance the rain field: fall + wind tilt, wrap at the box edges. */
  private updateRain(dt: number): void {
    const p = this.weather.profile;
    const mat = this.rainField.material as THREE.LineBasicMaterial;
    mat.opacity = 0.3 * p.rain;
    this.rainField.visible = p.rain > 0.02;
    if (!this.rainField.visible) return;
    this.rainField.position.set(
      Math.round(this.player.pos.x), 0, Math.round(this.player.pos.z),
    );
    const attr = this.rainField.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const fall = 22 * dt;
    const tilt = p.wind * 0.35;
    for (let i = 0; i < arr.length; i += 6) {
      let y = arr[i + 1] - fall;
      if (y < 0) y += 40;
      let x = arr[i + 0] + tilt * fall;
      let z = arr[i + 2] + tilt * fall * 0.4;
      if (x > 35) x -= 70; else if (x < -35) x += 70;
      if (z > 35) z -= 70; else if (z < -35) z += 70;
      arr[i + 0] = x;
      arr[i + 1] = y;
      arr[i + 2] = z;
      arr[i + 3] = x;
      arr[i + 4] = y - 0.5;
      arr[i + 5] = z;
    }
    attr.needsUpdate = true;
  }

  /**
   * Scale the chunk radius to the measured frame time, so a weak GPU holds
   * the frame budget instead of rendering a fixed 256 m view. Hysteresis:
   * a trend must hold for PERF_ADAPT_SEC, and each change adds a cooldown.
   * Growth stops at the player's render-distance cap; when the view is
   * already at its floor and frames still miss the budget, the remaining
   * cost is resolution/effects, so drop to the Low preset once.
   */
  private adaptQuality(dt: number): void {
    const ms = Math.min(dt, 0.1) * 1000;
    this.frameEma = this.frameEma * 0.9 + ms * 0.1;
    this.adaptTimer += dt;
    if (this.adaptTimer < PERF_ADAPT_SEC) return;
    if (this.frameEma > PERF_DOWN_MS && this.renderDist > RENDER_DIST_MIN) {
      this.renderDist--;
      this.adaptTimer = -PERF_ADAPT_SEC;
    } else if (this.frameEma < PERF_UP_MS && this.renderDist < this.renderDistCap) {
      this.renderDist++;
      this.adaptTimer = -PERF_ADAPT_SEC;
    } else {
      if (this.frameEma > PERF_DOWN_MS && this.renderDist <= RENDER_DIST_MIN && !this.autoQualityLocked) {
        this.applyGraphics({ preset: 'low' }, { auto: true });
      }
      this.adaptTimer = 0;
    }
  }

  /**
   * Apply a graphics change live (settings panel, preset or the automatic
   * Low fallback): renderer pixel ratio, shadows, post effects and the
   * adaptive view-distance ceiling. The choice persists unless `auto`.
   */
  applyGraphics(patch: Partial<GraphicsSettings>, opts: { auto?: boolean } = {}): void {
    const preset = patch.preset;
    if (preset === 'low' || preset === 'medium' || preset === 'high') {
      this.graphics = { ...GRAPHICS_PRESETS[preset] };
    } else {
      this.graphics = normalizeGraphicsSettings({ ...this.graphics, ...patch });
      this.graphics = { ...this.graphics, preset: matchGraphicsPreset(this.graphics) };
    }
    this.autoQualityLocked = true;
    if (!opts.auto) saveGraphicsSettings(this.graphics);

    const capChanged = patch.renderDistance !== undefined || preset !== undefined;
    this.renderDistCap = this.graphics.renderDistance;
    this.renderDist = capChanged
      ? this.renderDistCap
      : Math.min(this.renderDist, this.renderDistCap);

    const ratio = Math.min(window.devicePixelRatio, 2) * this.graphics.resolutionScale;
    if (Math.abs(this.renderer.getPixelRatio() - ratio) > 1e-3) {
      this.renderer.setPixelRatio(ratio);
      this.post.setSize(window.innerWidth, window.innerHeight, ratio);
    }
    if (this.renderer.shadowMap.enabled !== this.graphics.shadows) {
      this.renderer.shadowMap.enabled = this.graphics.shadows;
      this.sun.castShadow = this.graphics.shadows;
      // Materials compiled with shadows need a recompile when the maps
      // turn off/on; one hitch on a deliberate toggle is acceptable.
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (!m) return;
        for (const mat of Array.isArray(m) ? m : [m]) mat.needsUpdate = true;
      });
    }
    this.post.set('ao', this.graphics.ssao);
    this.post.set('bloom', this.graphics.bloom);
    if (this.menus?.open === 'settings') this.menus.refresh();
  }

  /** Rebind a key: the shared map updates live, and the choice persists. */
  applyKeybind(action: KeybindAction, code: string): void {
    setKeybind(action, code);
    this.touch?.refreshKeyLabels();
    this.hud.refreshKeyHints();
  }

  /** Apply a volume change live and persist it for this device. */
  applyAudio(patch: Partial<AudioSettings>): void {
    this.audioSettings = normalizeAudioSettings({ ...this.audioSettings, ...patch });
    saveAudioSettings(this.audioSettings);
    this.audio.applyVolumes(this.audioSettings);
  }

  /** The server killed us: hold the death screen until it wakes us. */
  onNetDeath(d: { byName: string; bag: number | null; dropped: Record<string, number>; x?: number; z?: number; respawnIn?: number }): void {
    const fell = { x: d.x ?? this.player.pos.x, z: d.z ?? this.player.pos.z };
    const hasBag = d.bag !== null && Object.values(d.dropped).some((n) => n > 0);
    this.deathScreen.show({
      cause: d.byName && d.byName !== 'the wild' ? `Killed by ${d.byName}` : this.deathCause(),
      alive: this.lifeT,
      respawnIn: d.respawnIn ?? 3,
      bag: hasBag ? { dist: Math.hypot(fell.x - this.player.pos.x, fell.z - this.player.pos.z), ttl: 300 } : null,
    });
    this.markDeath(fell.x, fell.z, hasBag);
  }

  /** The server woke us. */
  onNetRespawn(): void {
    this.survival.respawn();
    this.deathScreen.hide();
    this.lifeT = 0;
    this.lastHurt = null;
  }

  /** Name of the creature nearest a hit point ('' when none is close). */
  private creatureNameNear(x: number, z: number): string {
    let best = '', bestD = 4;
    for (const c of this.world.creatures.values()) {
      const d = Math.hypot(c.x - x, c.z - z);
      if (d < bestD) { best = c.name; bestD = d; }
    }
    return best;
  }

  /** Why the player died, from the last hurt and the stats at death. */
  deathCause(): string {
    const s = this.survival.stats;
    if (this.lastHurt && this.lastHurt.name && this.lifeT - this.lastHurt.at < 10) return `Killed by ${this.lastHurt.name}`;
    if (s.bleeding) return 'Bled out';
    if (s.thirst <= 0) return 'Died of thirst';
    if (s.hunger <= 0) return 'Starved';
    if (s.temp < 20) return 'Froze to death';
    return 'Died in the wild';
  }

  /** Pin where we fell: online the dropped bag (5 min), solo 10 min. */
  private markDeath(x: number, z: number, bag: boolean): void {
    this.deathMark = { x, z, label: bag ? 'Your bag' : 'Death', ttl: bag ? 300 : 600, bag };
    this.deathLabel = '';
  }

  /** Death screen countdown, life timer and the death marker. */
  private updateDeath(dt: number, playing: boolean): void {
    this.deathScreen.update(dt);
    if (playing && !this.survival.dead && !this.sandbox) this.lifeT += dt;
    const m = this.deathMark;
    if (m) {
      m.ttl -= dt;
      const back = !this.survival.dead && Math.hypot(m.x - this.player.pos.x, m.z - this.player.pos.z) < 4;
      if (m.ttl <= 0 || (back && !this.deathScreen.active)) this.deathMark = null;
      else m.label = m.bag ? `Your bag · ${formatAlive(m.ttl)}` : 'Death';
    }
    const label = this.deathMark ? this.deathMark.label : '';
    if (label !== this.deathLabel) {
      this.deathLabel = label;
      this.hud.setDeathMarker(this.deathMark ? { x: this.deathMark.x, z: this.deathMark.z, label } : null);
    }
  }

  /** Awareness eyes / edge pings and damage arcs, for this frame. */
  private updateThreats(dt: number, playing: boolean): void {
    this.threats.enabled = this.accessibility.threatCues && playing && !this.survival.dead;
    this.camera.updateMatrixWorld();
    const cam = this.camera;
    const v = this.threatV;
    const w = window.innerWidth, h = window.innerHeight;
    const project = (x: number, y: number, z: number) => {
      v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
      const cx = v.x, cy = v.y, behind = v.z > -0.1;
      v.applyMatrix4(cam.projectionMatrix);
      return { sx: (v.x * 0.5 + 0.5) * w, sy: (-v.y * 0.5 + 0.5) * h, cx, cy, behind };
    };
    // Who has noticed the player, from the creature AI (most serious first).
    const list = this.threats.enabled
      ? this.creatures.detection(this.player.pos.x, this.player.pos.z, this.input.yaw, 6)
      : [];
    const locate = (id: string) => {
      const ref = this.world.creatures.get(id);
      return ref ? { x: ref.x, y: ref.y, z: ref.z, headY: ref.y + ref.height / 2 } : undefined;
    };
    this.threats.update(dt, list, project, { w, h }, this.player.pos, this.input.yaw, locate);
  }

  /** Apply an accessibility change live and persist it for this device. */
  applyAccessibility(patch: Partial<AccessibilitySettings>): void {
    this.accessibility = normalizeAccessibilitySettings({ ...this.accessibility, ...patch });
    saveAccessibilitySettings(this.accessibility);
    applyAccessibilityToDocument(this.accessibility);
    this.hud.relayout();
    this.hud.captionsEnabled = this.accessibility.captions;
    if (!this.accessibility.captions) this.hud.clearCaptions();
  }

  /** Caption a sound that has a world position, if it is within earshot. */
  captionAt(key: string, text: string, x: number, z: number, range: number, kind: 'threat' | 'info' = 'threat'): void {
    if (Math.hypot(x - this.player.pos.x, z - this.player.pos.z) > range) return;
    this.hud.caption(key, text, { x, z, kind });
  }

  // ------------------------------------------------------------ controller

  /** Apply a controller option change and persist it for this device. */
  applyGamepad(patch: Partial<GamepadSettings>): void {
    this.gamepadSettings = normalizeGamepadSettings({ ...this.gamepadSettings, ...patch });
    saveGamepadSettings(this.gamepadSettings);
    this.hud.refreshKeyHints();
  }

  /** Bind (or swap) one controller action's button. */
  applyPadBinding(action: PadAction, button: number): void {
    this.applyGamepad(withPadBinding(this.gamepadSettings, action, button));
  }

  /** What the controller drives right now. */
  padMode(): PadMode {
    if (this.menus.padCaptureActive) return 'capture';
    if (this.deathScreen?.active) return 'menu';
    if (this.menus.open || this.chatPanel?.active) return 'menu';
    if (this.worldMap?.active) return 'map';
    if (!this.input.locked) return 'pause';
    return 'play';
  }

  /** The panel the D-pad moves focus in: the open menu, or the pause screen. */
  private padNavRoot(): HTMLElement | null {
    if (this.deathScreen?.active) return this.deathScreen.el;
    if (this.menus.open) return document.querySelector<HTMLElement>('.menu:not(.hidden)');
    if (!this.input.locked) return this.overlay.classList.contains('hidden') ? null : this.overlay;
    return null;
  }

  private padNavMove(dir: NavDir): void {
    if (this.padNav.move(this.padNavRoot(), dir)) this.audio.uiClick();
  }

  /** A on the pause screen resumes unless a pause-screen button has focus. */
  private padNavConfirm(): void {
    if (this.padMode() === 'pause') {
      const el = this.padNavRoot() ? this.padNav.ensure(this.padNavRoot()) : null;
      if (!el || el.classList.contains('resume-hint')) this.padResume();
      else el.click();
      return;
    }
    if (this.padNav.confirm(this.padNavRoot())) this.audio.uiClick();
  }

  /** Menu (Start) in play: pause. Closes the chat line first. */
  private padPause(): void {
    if (this.chatPanel?.active) { this.chatPanel.close(); return; }
    this.pad.releaseHeld();
    this.input.disengage();
  }

  /** Resume from the pause screen (no pointer lock needed for a pad). */
  private padResume(): void {
    this.padNav.clear();
    this.input.engage();
    this.overlay.classList.add('hidden');
  }

  /** D-pad left / right in play: cycle the build material in build mode. */
  private padSide(dir: -1 | 1): void {
    if (!this.interact.buildMode) return;
    const list = STRUCTURE_MATERIAL_LIST;
    const i = list.indexOf(this.interact.buildMaterial);
    this.interact.setBuildMaterial(list[(i + dir + list.length) % list.length]);
    this.hud.renderBuild(true, this.interact.buildKind, this.interact.buildMaterial, this.inventory);
  }

  /**
   * Per-frame controller presentation: the focus ring in menus, the map
   * reticle, the button legend, the resume prompt and connection notices.
   */
  private updatePadUi(): void {
    const connected = this.pad.connected;
    if (connected !== this.padConnected) {
      if (connected) this.hud.toast(`Controller connected`, { kind: 'good' });
      else if (this.padConnected) {
        this.hud.toast('Controller disconnected');
        // Unplugged mid-game: pause rather than run on with no input.
        if (this.input.controllerEngaged) this.input.disengage();
      }
      this.padConnected = connected;
      this.menus.refreshControllerStatus();
    }
    const pad = inputDevice() === 'pad';
    const mode = this.padMode();
    if (pad && (mode === 'menu' || mode === 'pause')) this.padNav.ensure(this.padNavRoot());
    else if (this.padNav.current) this.padNav.clear();
    if (this.worldMap?.active && this.worldMap.reticle !== pad) {
      this.worldMap.reticle = pad;
      this.worldMap.draw();
    }
    const legendKey = !pad || mode === 'play' ? ''
      : mode === 'menu' && this.menus.open === 'inv' ? (this.container ? 'inv-box' : 'inv')
      : mode;
    if (legendKey !== this.padLegendKey) {
      this.padLegendKey = legendKey;
      const el = document.getElementById('pad-legend');
      if (el) {
        const g = (a: Parameters<typeof glyphHtml>[0]): string => glyphHtml(a, 'pad');
        const k = (t: string): string => `<kbd class="glyph pad">${t}</kbd>`;
        el.innerHTML = legendKey === 'menu' ? `<span>${g('confirm')} Select</span><span>${g('back')} Back</span><span>${k('D-pad')} Move</span>`
          : legendKey === 'inv' || legendKey === 'inv-box'
            ? `<span>${g('confirm')} Select</span><span>${k('X')} Quick move</span><span>${k('Y')} Split</span><span>${k('RB')} Drop</span>`
              + (legendKey === 'inv-box' ? `<span>${k('RT')} Loot all</span><span>${k('LT')} Deposit all</span>` : '')
              + `<span>${g('back')} Back</span>`
          : legendKey === 'map' ? `<span>${k('L-stick')} Pan</span><span>${k('RT')}${k('LT')} Zoom</span><span>${g('confirm')} Waypoint</span><span>${g('back')} Back</span>`
          : legendKey === 'pause' ? `<span>${g('confirm')} Resume / select</span><span>${k('D-pad')} Move</span>`
          : legendKey === 'capture' ? '<span>Press the new button &middot; Esc cancels</span>'
          : '';
        el.classList.toggle('hidden', !legendKey);
      }
    }
  }

  /** Current chunk radius (adaptive); exposed for tooling and HUD. */
  get renderDistance(): number {
    return this.renderDist;
  }

  /**
   * Refresh the coarse sea-floor field around the player, one texture row
   * per frame after a 24 m move, so depth absorption costs no streaming
   * hitch. Reads the same authoritative heightAt as collision.
   */
  private updateWaterFloor(): void {
    const x = this.player.pos.x, z = this.player.pos.z;
    if (Math.abs(x - this.waterFloorOrigin.x - WATER_FLOOR_SIZE / 2) > 24 ||
        Math.abs(z - this.waterFloorOrigin.y - WATER_FLOOR_SIZE / 2) > 24) {
      this.waterFloorOrigin.set(x - WATER_FLOOR_SIZE / 2, z - WATER_FLOOR_SIZE / 2);
      this.waterFloorRow = 0;
    }
    if (this.waterFloorRow >= WATER_FLOOR_N) return;
    const data = this.waterFloor.image.data as Uint8Array;
    const cell = WATER_FLOOR_SIZE / WATER_FLOOR_N;
    for (let i = 0; i < WATER_FLOOR_N; i++) {
      const wx = this.waterFloorOrigin.x + (i + 0.5) * cell;
      const wz = this.waterFloorOrigin.y + (this.waterFloorRow + 0.5) * cell;
      const h = this.world.heightAt(wx, wz);
      data[this.waterFloorRow * WATER_FLOOR_N + i] = Math.max(0, Math.min(255, Math.round((h / 64) * 255)));
    }
    this.waterFloorRow++;
    this.waterFloor.needsUpdate = true;
  }

  /**
   * Fine shoreline ring for foam. It only restarts once the previous ring is
   * complete, so a moving player gets a consistent (at most ~1 s stale)
   * coastline instead of a permanently half-written one.
   */
  private updateWaterNear(): void {
    const x = this.player.pos.x, z = this.player.pos.z;
    const moved = Math.abs(x - this.waterNearOrigin.x - WATER_NEAR_SIZE / 2) > 8 ||
                  Math.abs(z - this.waterNearOrigin.y - WATER_NEAR_SIZE / 2) > 8;
    if (this.waterNearRow >= WATER_NEAR_N && moved) {
      this.waterNearOrigin.set(x - WATER_NEAR_SIZE / 2, z - WATER_NEAR_SIZE / 2);
      this.waterNearRow = 0;
    }
    if (this.waterNearRow >= WATER_NEAR_N) return;
    const data = this.waterNear.image.data as Uint8Array;
    const cell = WATER_NEAR_SIZE / WATER_NEAR_N;
    for (let i = 0; i < WATER_NEAR_N; i++) {
      const wx = this.waterNearOrigin.x + (i + 0.5) * cell;
      const wz = this.waterNearOrigin.y + (this.waterNearRow + 0.5) * cell;
      const h = this.world.heightAt(wx, wz);
      data[this.waterNearRow * WATER_NEAR_N + i] = Math.max(0, Math.min(255, Math.round((h / 64) * 255)));
    }
    this.waterNearRow++;
    this.waterNear.needsUpdate = true;
  }

  /** Stream chunks around the player; unload far ones. */
  private updateChunks(): void {    const pcx = Math.floor(this.player.pos.x / CHUNK);
    const pcz = Math.floor(this.player.pos.z / CHUNK);
    const R = this.renderDist;

    const genQueue: { cx: number; cz: number; d: number }[] = [];
    for (let dx = -R; dx <= R; dx++) {
      for (let dz = -R; dz <= R; dz++) {
        const d = dx * dx + dz * dz;
        if (d > R * R) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (!this.world.getChunk(cx, cz)) genQueue.push({ cx, cz, d });
      }
    }
    genQueue.sort((a, b) => a.d - b.d);
    // Time-budget the build: always build at least one, then only start
    // another if the measured cost of a build still fits in the budget. With
    // terrain prefetched a build is ~5 ms, so a plain "stop once over" check
    // let two in and pushed the frame past its vsync slot.
    const budgetStart = performance.now();
    for (let i = 0; i < genQueue.length; i++) {
      if (i > 0 && performance.now() - budgetStart + this.chunkBuildMs > GEN_BUDGET_MS) break;
      const t0 = performance.now();
      this.world.ensureChunk(genQueue[i].cx, genQueue[i].cz, this.scene);
      this.chunkBuildMs = this.chunkBuildMs * 0.8 + (performance.now() - t0) * 0.2;
    }
    // Prefetch terrain one ring further out on the workers, so a chunk's
    // heightfield is ready before the ring reaches it. Nearest first, a few
    // at a time, so a fast boat never queues a backlog of stale chunks.
    const pf = this.world.terrainPrefetch;
    if (pf?.enabled) {
      const RP = R + 1;
      const want: { cx: number; cz: number; d: number }[] = [];
      for (let dx = -RP; dx <= RP; dx++) {
        for (let dz = -RP; dz <= RP; dz++) {
          const d = dx * dx + dz * dz;
          if (d > RP * RP) continue;
          if (!this.world.getChunk(pcx + dx, pcz + dz)) want.push({ cx: pcx + dx, cz: pcz + dz, d });
        }
      }
      want.sort((a, b) => a.d - b.d);
      for (const c of want) {
        if (pf.inFlight >= TERRAIN_PREFETCH_IN_FLIGHT) break;
        pf.request(c.cx, c.cz);
      }
      const keep = (RP + 1) * (RP + 1);
      pf.retain((cx, cz) => (cx - pcx) ** 2 + (cz - pcz) ** 2 <= keep);
    }

    const maxD = (R + 1) * (R + 1);
    for (const c of [...this.world.entries()]) {
      const dx = c.cx - pcx;
      const dz = c.cz - pcz;
      if (dx * dx + dz * dz > maxD) this.world.removeChunk(c.cx, c.cz, this.scene);
    }
    // Cross-chunk batches for this frame's view: detail near the camera,
    // shadow casters near the player, far solids frustum-culled.
    this.camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj);
    // Quantised view token: the detail batch re-culls its instances when the
    // eye or aim moves by a step (~1 m, ~6 degrees). The cull margin is wider
    // than one step, so an instance can never pop in between rebuilds.
    const eye = this.camera.position;
    const token = `${Math.round(eye.x)},${Math.round(eye.y)},${Math.round(eye.z)},`
      + `${Math.round(this.input.yaw * 10)},${Math.round(this.input.pitch * 10)}`;
    // Sun shadow camera, so solid instances outside both it and the view can
    // be dropped. Its matrix is a frame stale at worst (the shadow pass
    // refreshes it during render); the cull margin covers that.
    const sc = this.sun.shadow.camera;
    sc.updateMatrixWorld();
    this.shadowFrustum.setFromProjectionMatrix(
      this.shadowViewProj.multiplyMatrices(sc.projectionMatrix, sc.matrixWorldInverse));
    this.world.updateBatches(pcx, pcz, DETAIL_DIST, Math.min(SHADOW_DIST, this.renderDist), this.frustum,
      this.player.pos.x, this.player.pos.z, { eye, token, shadowFrustum: this.shadowFrustum });
  }

  // ------------------------------------------------------------ save

  private trapAcc = 0;
  /** Tamed horse being ridden (null on foot). */
  private mountedId: string | null = null;

  /** Mount a tamed horse, or step off the one being ridden. */
  private toggleMount(id: string): boolean {
    if (this.multiplayer) return false;
    if (this.mountedId) {
      this.mountedId = null;
      this.creatures.riding = null;
      this.hud.toast('Dismounted');
      return true;
    }
    if (!this.creatures.isTamed(id)) return false;
    const st = this.creatures.mountState(id);
    const spec = st ? mountSpec(st.species) : null;
    if (!st || !spec) return false;
    // Upkeep: a starving animal will not carry a rider.
    if (st.fed <= 0) {
      const name = (SPECIES_BY_ID[st.species]?.name ?? 'animal').toLowerCase();
      this.hud.toast(`The ${name} is too weak · feed it ${item(spec.feed).name.toLowerCase()}`, { kind: 'warn' });
      return false;
    }
    // A saddle is fitted once, from the bag, and stays on that animal.
    if (spec.saddle && !st.saddle) {
      if (!this.inventory.has('saddle', 1)) {
        this.hud.toast('Craft a saddle to ride', { kind: 'warn' });
        return false;
      }
      this.inventory.remove('saddle', 1);
      this.creatures.setSaddle(id);
      this.hud.toast('Saddled the horse');
    }
    this.mountedId = id;
    this.creatures.riding = id;
    this.hud.toast('Mounted · Shift to gallop');
    return true;
  }

  /** Check armed snares a few times a second for a catch. */
  private updateTraps(dt: number): void {
    this.trapAcc += dt;
    if (this.trapAcc < 0.25) return;
    this.trapAcc = 0;
    for (const p of this.world.placedList()) {
      if (p.type !== 'snare_trap' || !p.extra?.armed) continue;
      const caught = this.creatures.snare(p.x + 0.5, p.z + 0.5, 1.6);
      if (!caught) continue;
      p.extra = { ...p.extra, armed: 0, catch: caught.species, loot: caught.drops };
      this.particles.burst(p.x + 0.5, p.y + 0.15, p.z + 0.5, 'blood');
      this.audio.place('wood');
    }
  }

  private save(): void {
    const data: SaveData = {
      generationVersion,
      seed: this.seed,
      inventory: this.inventory.serialize(),
      stats: this.survival.serialize(),
      time: this.time,
      placed: this.world.savePlaced(),
      objHp: this.world.objHp,
      containerRemainders: this.world.containerRemainders,
      extra: this.world.saveExtra(),
      research: this.research.serialize(),
      power: this.power.serialize(),
      groundBags: this.multiplayer ? undefined : this.groundBags.serialize(),
      mounts: this.creatures.serializeTamed(),
      vehicles: this.multiplayer ? undefined : this.vehicles.serialize(),
      carts: this.multiplayer ? undefined : this.carts.serialize(),
    };
    try {
      localStorage.setItem(this.saveKey, JSON.stringify(data));
    } catch {
      // storage full/unavailable: play on without saving
    }
  }

  private load(): FleetSave | undefined {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(this.saveKey);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const data = JSON.parse(raw) as SaveData;
      if (data.seed !== this.seed) return; // different world
      if ((data.generationVersion ?? 1) !== generationVersion) return;
      this.world.objHp = data.objHp ?? {};
      this.world.containerRemainders = data.containerRemainders ?? {};
      this.world.loadPlaced(data.placed ?? []);
      this.world.loadExtra(data.extra ?? []);
      this.inventory.load(data.inventory);
      this.survival.load(data.stats);
      if (typeof data.time === 'number') this.time = data.time;
      if (data.research) this.research.load(data.research);
      this.power.load(data.power);
      if (!new URLSearchParams(location.search).get('server')) this.groundBags.load(data.groundBags);
      this.creatures.restoreTamed(data.mounts);
      if (!new URLSearchParams(location.search).get('server')) this.carts.restore(data.carts);
      return data.vehicles;
    } catch {
      // corrupted save: start fresh
    }
  }
}
