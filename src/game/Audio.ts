import type { Biome } from '../world/terrain';
import { defaultAudioSettings, type AudioSettings } from './audioSettings';
import { SPECIES_VOICES, VOICE_GAIN, hasVoice, renderVoice } from './creatureVoices';

/**
 * GRIT audio engine (Web Audio) over CC0 Mixkit samples
 * (public/assets/audio/, see public/assets/audio/LICENSES.md).
 *
 * Design (the standard proven pattern for browser games):
 *  - one AudioContext, created on the first user gesture (browsers block
 *    audio before a gesture; headless tests pass
 *    --autoplay-policy=no-user-gesture-required and call init() directly)
 *  - every SFX is decoded once into an AudioBuffer and played through a
 *    fresh BufferSource + gain node (cheap, no node pooling needed)
 *  - three buses: sfx, music (ambient beds), master, each driven by the
 *    device's saved volume settings
 *  - ambient beds (day birds / night crickets / wind / water / campfire)
 *    are looping sources whose gains are smoothed toward targets every
 *    frame, so day<->night and near-water crossfades are seamless
 *  - footsteps play a random 0.35 s slice of a long footstep loop
 *    (left/right panned, rate jitter) so a 20 s file gives endless variety
 */

const SFX_NAMES = [
  'wood1', 'wood2', 'wood3',
  'stone1', 'stone2',
  'metal1', 'metal2',
  'leaves',
  'pickup1', 'pickup2',
  'place_wood', 'place_metal', 'thud',
  'splash',
  'ui_click', 'ui_open',
  'gun_pistol', 'gun_rifle', 'gun_sniper', 'gun_shotgun',
  'bow_release', 'swing_whoosh',
] as const;

const LOOP_NAMES = [
  'amb_day', 'amb_night', 'amb_wind', 'amb_water', 'fire',
  'step_grass', 'step_dirt', 'step_stone',
  'rain', // synthesized in init(), not fetched
  'amb_forest', 'amb_coast', 'amb_jungle', // synthesized in init(), not fetched
] as const;

/** Loops with no asset file: synthesized in init() before the loops start. */
const SYNTH_LOOPS = new Set<string>(['rain', 'amb_forest', 'amb_coast', 'amb_jungle']);

/**
 * How each gun's shot is voiced. Tier guns share a sample but differ in
 * rate, cutoff and body, so a Luger does not sound like a Pistol and an
 * AK does not sound like an M16. `body` is the gain of the synthesized
 * low thump layered under the sample (0 = none).
 */
interface GunVoice {
  sample: string;
  rate: number;
  gain: number;
  cutoff: number;
  body: number;
}

const GUN_VOICES: Record<string, GunVoice> = {
  pistol: { sample: 'gun_pistol', rate: 1.05, gain: 0.9, cutoff: 7000, body: 1 },
  luger: { sample: 'gun_pistol', rate: 1.12, gain: 0.82, cutoff: 8400, body: 0.8 },
  uzi: { sample: 'gun_pistol', rate: 1.28, gain: 0.66, cutoff: 9200, body: 0.6 },
  suomi: { sample: 'gun_rifle', rate: 1.22, gain: 0.7, cutoff: 8200, body: 0.6 },
  rifle: { sample: 'gun_rifle', rate: 1.0, gain: 0.9, cutoff: 6600, body: 1 },
  m16: { sample: 'gun_rifle', rate: 1.08, gain: 0.9, cutoff: 7400, body: 0.95 },
  ak47: { sample: 'gun_rifle', rate: 0.88, gain: 1.0, cutoff: 5200, body: 1.2 },
  sniper: { sample: 'gun_sniper', rate: 1.0, gain: 1.0, cutoff: 5600, body: 1.3 },
  shotgun: { sample: 'gun_shotgun', rate: 0.88, gain: 1.0, cutoff: 4200, body: 1.6 },
};

/** Order in which a missing gun sample falls back to another class. */
const GUN_FALLBACK = ['gun_rifle', 'gun_pistol', 'gun_shotgun', 'gun_sniper'];

export type HarvestSound =
  | 'wood' | 'stone' | 'metal' | 'sulfur' | 'cloth' | 'berry' | 'dust';

/** The listener (camera) pose: position plus the world matrix it looks along. */
export interface ListenerPose {
  position: { x: number; y: number; z: number };
  matrixWorld: { elements: ArrayLike<number> };
}

/** One positional creature voice still playing. */
interface LiveVoice {
  panner: PannerNode;
  air: BiquadFilterNode;
  end: number;
}

/** Air absorption: far voices lose their top end (Hz at distance d m). */
function airCutoff(d: number): number {
  return Math.max(1200, 18000 * Math.exp(-d / 38));
}

/**
 * Build the positional chain for one voice: source -> gain -> air lowpass ->
 * HRTF panner (inverse distance) -> dest. Shared by live play and the
 * offline render the tests measure, so the measured chain is the real one.
 */
function voiceChain(
  ctx: BaseAudioContext, dest: AudioNode, buf: AudioBuffer, rate: number, gain: number,
  x: number, y: number, z: number, dist: number,
): { src: AudioBufferSourceNode; panner: PannerNode; air: BiquadFilterNode; out: GainNode } {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const out = ctx.createGain();
  out.gain.value = gain;
  const air = ctx.createBiquadFilter();
  air.type = 'lowpass';
  air.frequency.value = airCutoff(dist);
  const panner = ctx.createPanner();
  panner.panningModel = 'HRTF';
  panner.distanceModel = 'inverse';
  panner.refDistance = 3;
  panner.maxDistance = 150;
  panner.rolloffFactor = 1.1;
  panner.positionX.value = x;
  panner.positionY.value = y;
  panner.positionZ.value = z;
  src.connect(out);
  out.connect(air);
  air.connect(panner);
  panner.connect(dest);
  return { src, panner, air, out };
}

function placeListener(ctx: BaseAudioContext, px: number, py: number, pz: number,
  fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void {
  const l = ctx.listener;
  if (l.positionX) {
    l.positionX.value = px; l.positionY.value = py; l.positionZ.value = pz;
    l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz;
    l.upX.value = ux; l.upY.value = uy; l.upZ.value = uz;
  } else {
    l.setPosition(px, py, pz);
    l.setOrientation(fx, fy, fz, ux, uy, uz);
  }
}

interface Loop {
  src: AudioBufferSourceNode;
  gain: GainNode;
  /** Wind only: brightness follows the weather strength. */
  filter?: BiquadFilterNode;
}

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  /** Volume targets, kept even before the context exists. */
  private volumes: AudioSettings = defaultAudioSettings();
  private buffers: Record<string, AudioBuffer> = {};
  private shotBodyBuf: AudioBuffer | null = null;
  private hitNoiseBuf: AudioBuffer | null = null;
  private loops: Record<string, Loop> = {};
  private fireOn = false;
  private stepAlt = 0;
  private voiceBufs: Record<string, AudioBuffer> = {};
  private liveVoices = new Map<string, LiveVoice>();
  private listener = { x: 0, y: 0, z: 0 };
  /** Last creature voices played (headless verification hook). */
  readonly voiceLog: { cue: string; species: string; sound: string; x: number; y: number; z: number; gain: number }[] = [];
  ready = false;

  /** Create the context, decode every sample, start the ambient loops. */
  async init(): Promise<void> {
    if (this.ctx) return;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new Ctor();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = this.volumes.master;
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.volumes.sfx;
    this.sfxBus.connect(this.master);
    // Music bus: the looping beds (day birds, night crickets, wind, water,
    // campfire, rain). One slider rides all of them.
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.volumes.music;
    this.musicBus.connect(this.master);
    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = 1.0;
    this.ambBus.connect(this.musicBus);

    await Promise.all(
      [...SFX_NAMES, ...LOOP_NAMES.filter((n) => !SYNTH_LOOPS.has(n))].map(async (n) => {
        const res = await fetch(`assets/audio/${n}.ogg`);
        if (!res.ok) throw new Error(`audio ${n}: HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        this.buffers[n] = await ctx.decodeAudioData(data);
      }),
    );

    // Synthesized weather buffers (no asset files): rain is 2 s of white
    // noise through a one-pole lowpass (~1400 Hz); thunder is 1.8 s of
    // noise * exp(-t*3.5) through a ~120 Hz lowpass.
    const sr = ctx.sampleRate;
    {
      const n = sr * 2;
      const buf = ctx.createBuffer(1, n, sr);
      const d = buf.getChannelData(0);
      let lp = 0;
      const a = Math.exp((-2 * Math.PI * 1400) / sr);
      for (let i = 0; i < n; i++) {
        lp = a * lp + (1 - a) * (Math.random() * 2 - 1);
        d[i] = lp * 1.8;
      }
      this.buffers.rain = buf;
    }
    {
      const n = Math.floor(sr * 1.8);
      const buf = ctx.createBuffer(1, n, sr);
      const d = buf.getChannelData(0);
      let lp = 0;
      const a = Math.exp((-2 * Math.PI * 120) / sr);
      const a2 = a * a;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        lp = a2 * lp + (1 - a2) * (Math.random() * 2 - 1);
        d[i] = lp * Math.exp(-t * 3.5) * 2.2;
      }
      this.buffers.thunder = buf;
    }
    // Bow draw: the release buffer reversed (string pulled back).
    {
      const rel = this.buffers.bow_release;
      const n = rel.length;
      const buf = ctx.createBuffer(1, n, rel.sampleRate);
      const d = rel.getChannelData(0);
      const rd = buf.getChannelData(0);
      for (let i = 0; i < n; i++) rd[i] = d[n - 1 - i];
      this.buffers.bow_draw = buf;
    }

    // Biome beds: three synthesized loops layered over the day/night beds,
    // crossfaded by biome (see update). No asset files, so every biome has a
    // voice even where the sample set is generic.
    // - forest: canopy rustle, band-limited noise with slow swells and leaf
    //   flutters
    // - coast: surf, a low wash swelling on an 8 s period
    // - jungle: insect chorus, high noise gated by two chirp rhythms plus a
    //   faint low hum
    this.buffers.amb_forest = this.synthLoop(6, (d, sr, n) => {
      let lp = 0, hp = 0;
      const a = Math.exp((-2 * Math.PI * 1600) / sr);
      const ah = Math.exp((-2 * Math.PI * 250) / sr);
      for (let i = 0; i < n; i++) {
        const t = i / sr, w = Math.random() * 2 - 1;
        lp = a * lp + (1 - a) * w;
        hp = ah * hp + (1 - ah) * lp;
        const band = lp - hp; // 250-1600 Hz rustle
        const swell = 0.5 + 0.5 * Math.sin(t * 1.1 + Math.sin(t * 0.37) * 2);
        const flutter = Math.pow(Math.max(0, Math.sin(t * 7.3 + Math.sin(t * 2.1))), 8) * 0.6;
        d[i] = band * (0.25 + 0.5 * swell + flutter) * 1.6;
      }
    });
    this.buffers.amb_coast = this.synthLoop(8, (d, sr, n) => {
      let lp = 0, lp2 = 0;
      const a = Math.exp((-2 * Math.PI * 600) / sr);
      for (let i = 0; i < n; i++) {
        const t = i / sr, w = Math.random() * 2 - 1;
        lp = a * lp + (1 - a) * w;
        lp2 = 0.995 * lp2 + 0.005 * lp;
        const swell = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 8), 2);
        d[i] = (lp * 0.8 + lp2 * 2.5) * swell * 1.4;
      }
    });
    this.buffers.amb_jungle = this.synthLoop(6, (d, sr, n) => {
      let lp = 0, hp = 0;
      const a = Math.exp((-2 * Math.PI * 2600) / sr);
      for (let i = 0; i < n; i++) {
        const t = i / sr, w = Math.random() * 2 - 1;
        lp = a * lp + (1 - a) * w;
        hp = 0.6 * hp + 0.4 * (w - lp);
        const chirp = Math.pow(0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 7.3 + Math.sin(t * 1.7) * 3), 6);
        const chirp2 = Math.pow(0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 9.1 + 1.3), 10);
        const hum = Math.sin(t * 2 * Math.PI * 180) * 0.02 * (0.5 + 0.5 * Math.sin(t * 0.7));
        d[i] = hp * (0.12 + chirp * 0.5 + chirp2 * 0.25) + hum;
      }
    });

    for (const n of LOOP_NAMES) this.startLoop(n);
    this.ready = true;
    if (ctx.state === 'suspended') void ctx.resume();
  }

  /**
   * Build a seamless looping buffer of `seconds` length: the generator fills
   * `seconds + 0.25` of audio, then the extra tail is crossfaded into the
   * head so the loop point has no click.
   */
  private synthLoop(seconds: number, fill: (d: Float32Array, sr: number, n: number) => void): AudioBuffer {
    const ctx = this.ctx!;
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const fade = Math.floor(sr * 0.25);
    const raw = new Float32Array(n + fade);
    fill(raw, sr, n + fade);
    const buf = ctx.createBuffer(1, n, sr);
    const out = buf.getChannelData(0);
    out.set(raw.subarray(0, n));
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      out[i] = raw[i] * k + raw[n + i] * (1 - k);
    }
    return buf;
  }

  private startLoop(name: string): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.buffers[name];
    src.loop = true;
    // Desync loop starts and add a little rate variation so beds never
    // phase-lock with each other.
    src.playbackRate.value = 0.92 + Math.random() * 0.16;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    // The wind bed gets a lowpass whose cutoff follows the weather strength,
    // so a gale is brighter as well as louder, not just the same hiss at
    // higher gain.
    let filter: BiquadFilterNode | undefined;
    if (name === 'amb_wind') {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 900;
      filter.Q.value = 0.6;
      src.connect(filter);
      filter.connect(gain);
    } else {
      src.connect(gain);
    }
    gain.connect(this.ambBus!);
    src.start(Math.random() * this.buffers[name].duration * 0.5);
    this.loops[name] = { src, gain, filter };
  }

  /**
   * Smooth the ambient beds toward their targets. Called every frame.
   * night in [0,1] (1 = full night), nearWater enables the water bed,
   * rain in [0,1] drives the synthesized rain bed.
   */
  update(night: number, nearWater: boolean, rain: number, wind: number, biome: Biome): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // Wind follows the same blended weather strength as the treetops.
    // A canopy shelters the listener; keep the loop running and use the
    // bed's existing gain fade rather than restarting it at biome edges.
    const exposure = biome === 'jungle' ? 0.62 : biome === 'forest' ? 0.78 : 1;
    const targets: Record<string, number> = {
      amb_day: 0.5 * (1 - night),
      amb_night: 0.55 * night,
      amb_wind: (0.12 + 0.28 * wind) * exposure,
      amb_water: nearWater ? 0.5 : 0,
      fire: this.fireOn ? 0.55 : 0,
      rain: 0.55 * rain,
      // Biome beds ride on top of the day/night pair; the coast bed follows
      // the shoreline (there is no coast biome, water is the cue).
      amb_forest: biome === 'forest' ? 0.36 : 0,
      amb_jungle: biome === 'jungle' ? 0.38 : 0,
      amb_coast: nearWater ? 0.32 : 0,
      step_grass: 0, step_dirt: 0, step_stone: 0, // slices, not beds
    };
    for (const n in targets) {
      const l = this.loops[n];
      if (l) l.gain.gain.setTargetAtTime(targets[n], t, 0.9);
    }
    const windLoop = this.loops.amb_wind;
    if (windLoop?.filter) {
      windLoop.filter.frequency.setTargetAtTime(500 + 2600 * Math.min(1, wind), t, 0.9);
    }
  }

  /** A lit campfire within earshot? */
  setFire(on: boolean): void {
    this.fireOn = on;
  }

  /** One-shot SFX with optional rate/gain/slice. */
  play(
    name: string,
    opts: { rate?: number; gain?: number; slice?: [number, number] } = {},
  ): void {
    const ctx = this.ctx;
    const buf = ctx && this.buffers[name];
    if (!ctx || !buf) return;
    const [off, dur] = opts.slice ?? [0, buf.duration];
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    const gain = ctx.createGain();
    gain.gain.value = opts.gain ?? 0.6;
    src.connect(gain);
    gain.connect(this.sfxBus!);
    src.start(ctx.currentTime, off, Math.min(dur, buf.duration - off));
    src.onended = () => gain.disconnect();
  }

  private pick(names: string[]): string {
    return names[Math.floor(Math.random() * names.length)];
  }

  /** Harvest impact, material-coloured to match the particle burst. */
  harvest(kind: HarvestSound): void {
    const j = () => 0.9 + Math.random() * 0.2;
    switch (kind) {
      case 'wood':
        this.play(this.pick(['wood1', 'wood2', 'wood3']), { rate: j(), gain: 0.75 });
        break;
      case 'stone':
        this.play(this.pick(['stone1', 'stone2']), { rate: j(), gain: 0.7 });
        break;
      case 'metal':
        this.play(this.pick(['metal1', 'metal2']), { rate: j(), gain: 0.65 });
        break;
      case 'sulfur':
        // pitched-up stone reads as a brittle mineral crack
        this.play(this.pick(['stone1', 'stone2']), { rate: 1.3 + Math.random() * 0.15, gain: 0.6 });
        break;
      case 'cloth':
        this.play('leaves', { slice: [Math.random() * 28, 0.45], rate: 1.1, gain: 0.5 });
        break;
      case 'berry':
        this.play('leaves', { slice: [Math.random() * 28, 0.35], rate: 1.25, gain: 0.45 });
        break;
      case 'dust':
        this.play('thud', { rate: 0.85, gain: 0.3 });
        break;
    }
  }

  pickup(): void {
    this.play(this.pick(['pickup1', 'pickup2']), { rate: 1.05, gain: 0.4 });
  }

  place(kind: 'wood' | 'metal' | 'dust'): void {
    if (kind === 'wood') this.play('place_wood', { rate: 0.95, gain: 0.6 });
    else if (kind === 'metal') this.play('place_metal', { rate: 0.95, gain: 0.55 });
    else this.play('thud', { rate: 1, gain: 0.4 });
  }

  splash(): void {
    this.play('splash', { rate: 0.95, gain: 0.55 });
  }

  /** Thunder rumble on a lightning flash. */
  thunder(): void {
    this.play('thunder', { rate: 0.9 + Math.random() * 0.2, gain: 0.9 });
  }

  /** The shot voice for a weapon (shared record, never mutated). */
  gunVoice(weapon: string): GunVoice {
    return GUN_VOICES[weapon] ?? GUN_VOICES.rifle;
  }

  /** Sample a gun's shot uses right now, after the fallback chain. `synth`
   *  means no gun sample is loaded and the shot is fully synthesized. */
  gunSample(weapon: string): string {
    const want = this.gunVoice(weapon).sample;
    if (this.buffers[want]) return want;
    return GUN_FALLBACK.find((n) => this.buffers[n]) ?? 'synth';
  }

  /** Gunshot: per-weapon voice (rate, cutoff, gain) plus a synthesized low
   *  body, so every gun is distinguishable and a missing sample still
   *  makes a shot. */
  gunshot(weapon: string): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return;
    const v = this.gunVoice(weapon);
    const buf = this.buffers[this.gunSample(weapon)];
    const t = ctx.currentTime;
    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = v.rate * (0.95 + Math.random() * 0.1);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = v.cutoff;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(v.gain, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + buf.duration * 0.9);
      src.connect(lp);
      lp.connect(gain);
      gain.connect(bus);
      src.start();
      src.onended = () => gain.disconnect();
    }
    this.shotBody(v.body, t);
  }

  /** Synthesized low thump + crack under a gunshot, so a shot has weight even
   *  when no sample is available. The noise buffer is built once. */
  private shotBody(level: number, t: number): void {
    const ctx = this.ctx;
    if (!ctx || level <= 0) return;
    if (!this.shotBodyBuf) {
      const n = Math.floor(ctx.sampleRate * 0.12);
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) {
        const k = i / n;
        d[i] = (Math.random() * 2 - 1) * Math.exp(-k * 18) * 0.7
          + Math.sin(i * 0.9) * Math.exp(-k * 10) * 0.6;
      }
      this.shotBodyBuf = buf;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.shotBodyBuf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const gain = ctx.createGain();
    gain.gain.value = 0.5 * level;
    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.sfxBus!);
    src.start(t);
    src.onended = () => gain.disconnect();
  }

  /** Shared short noise transient for hit feedback (built once). */
  private hitNoise(): AudioBuffer {
    const ctx = this.ctx!;
    if (!this.hitNoiseBuf) {
      const n = Math.floor(ctx.sampleRate * 0.06);
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-(i / n) * 22);
      this.hitNoiseBuf = buf;
    }
    return this.hitNoiseBuf;
  }

  /**
   * Hit marker feedback: a punchy tick for a body hit, a sharper and brighter
   * crack for a headshot, and a low boom layered on top for a kill. The noise
   * buffer is built once and shared, so a hit costs no buffer allocation.
   */
  hitmarker(kind: string = 'body'): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return;
    const head = kind === 'head' || kind === 'head-kill';
    const kill = kind === 'kill' || kind === 'head-kill';
    const t = ctx.currentTime;
    // Crack: the noise transient, brighter for a headshot.
    const src = ctx.createBufferSource();
    src.buffer = this.hitNoise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = head ? 3600 : 1900;
    bp.Q.value = 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(head ? 0.85 : 0.6, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    src.connect(bp);
    bp.connect(g);
    g.connect(bus);
    src.start(t);
    src.onended = () => g.disconnect();
    // Tone: a short pitched thump under the crack; kills drop it an octave.
    const tone = (freq: number, gain: number, dur: number): void => {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      o.frequency.exponentialRampToValueAtTime(freq * 0.55, t + dur);
      const og = ctx.createGain();
      og.gain.setValueAtTime(gain, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(og);
      og.connect(bus);
      o.start(t);
      o.stop(t + dur + 0.01);
      o.onended = () => og.disconnect();
    };
    tone(head ? 920 : 330, head ? 0.3 : 0.42, 0.08);
    if (kill) tone(110, 0.5, 0.18);
  }

  /**
   * Melee contact on a creature: a wet thump under the hit marker tick. A
   * killing blow drops the pitch and rings longer. Uses the shared noise
   * buffer, so no per-hit allocation beyond the Web Audio nodes.
   */
  meleeImpact(kill = false): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.hitNoise();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.7, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    src.connect(lp);
    lp.connect(g);
    g.connect(bus);
    src.start(t);
    src.onended = () => g.disconnect();
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(kill ? 130 : 95, t);
    o.frequency.exponentialRampToValueAtTime(40, t + (kill ? 0.22 : 0.12));
    const og = ctx.createGain();
    og.gain.setValueAtTime(kill ? 0.9 : 0.6, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + (kill ? 0.24 : 0.13));
    o.connect(og);
    og.connect(bus);
    o.start(t);
    o.stop(t + 0.25);
    o.onended = () => og.disconnect();
  }

  /** Synthesized mechanical click: decaying noise burst through a bandpass. */
  private click(gain: number, freq: number, when = 0): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const n = Math.floor(ctx.sampleRate * 0.03);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-(i / n) * 18);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = 1.2;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfxBus!);
    src.start(ctx.currentTime + when);
  }

  /** Empty chamber: a single dry click. */
  emptyClick(): void {
    this.click(0.5, 2400);
  }

  /** Reload: mag out, pause, mag in, bolt. */
  reload(): void {
    this.click(0.45, 1800);
    this.click(0.5, 2200, 0.35);
    this.click(0.6, 1500, 0.7);
  }

  /** Bow string release. */
  bowRelease(): void {
    this.play('bow_release', { gain: 0.7 });
  }

  /** Bow string draw (reversed release, stretched to the draw time). */
  bowDraw(): void {
    this.play('bow_draw', { rate: 0.3, gain: 0.25 });
  }

  /** Melee swing whoosh. */
  swingWhoosh(): void {
    this.play('swing_whoosh', { rate: 0.9 + Math.random() * 0.2, gain: 0.5 });
  }

  uiOpen(): void {
    this.play('ui_open', { gain: 0.3 });
  }

  uiClick(): void {
    this.play('ui_click', { gain: 0.3 });
  }

  /**
   * One footstep: a random 0.35 s slice of the surface's loop, panned
   * left/right alternately with rate jitter.
   */
  footstep(surface: 'grass' | 'dirt' | 'stone', gainScale = 1): void {
    const ctx = this.ctx;
    const name =
      surface === 'grass' ? 'step_grass' : surface === 'dirt' ? 'step_dirt' : 'step_stone';
    const buf = ctx && this.buffers[name];
    if (!ctx || !buf) return;
    const off = Math.random() * (buf.duration - 0.6);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.92 + Math.random() * 0.16;
    const gain = ctx.createGain();
    gain.gain.value = 0.5 * gainScale;
    const pan = ctx.createStereoPanner();
    pan.pan.value = this.stepAlt === 0 ? -0.3 : 0.3;
    this.stepAlt = 1 - this.stepAlt;
    src.connect(gain);
    gain.connect(pan);
    pan.connect(this.sfxBus!);
    src.start(ctx.currentTime, off, 0.35);
    src.onended = () => gain.disconnect();
  }

  // ------------------------------------------------------------ creatures

  /** Rendered voice buffer, built the first time it is needed. */
  private voiceBuffer(ctx: BaseAudioContext, sound: string): AudioBuffer {
    const key = `${sound}@${ctx.sampleRate}`;
    let buf = this.voiceBufs[key];
    if (!buf) {
      const data = renderVoice(sound, ctx.sampleRate);
      buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
      buf.getChannelData(0).set(data);
      this.voiceBufs[key] = buf;
    }
    return buf;
  }

  /** The sound a species makes for a cue, or null when it is silent. */
  voiceFor(cue: string, species: string): string | null {
    const v = SPECIES_VOICES[species];
    const sound = v ? (v as unknown as Record<string, string | undefined>)[cue] : undefined;
    return sound && hasVoice(sound) ? sound : null;
  }

  /** Move the listener to the camera, every frame. */
  setListener(cam: ListenerPose): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const e = cam.matrixWorld.elements;
    const p = cam.position;
    this.listener.x = p.x; this.listener.y = p.y; this.listener.z = p.z;
    // Camera looks down its local -Z; local +Y is up.
    placeListener(ctx, p.x, p.y, p.z, -e[8], -e[9], -e[10], e[4], e[5], e[6]);
  }

  /**
   * A creature growls, barks, howls, snarls or yelps at (x, y, z): an HRTF
   * panner places it, distance attenuates it and air absorption darkens it,
   * so a howl across the valley reads far and a snarl behind you reads
   * behind. `id` lets trackVoices keep the sound on the moving body.
   */
  creatureVoice(cue: string, species: string, id: string, x: number, y: number, z: number): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const sound = this.voiceFor(cue, species);
    if (!ctx || !bus || !sound) return;
    const rate = (SPECIES_VOICES[species]?.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const gain = VOICE_GAIN[sound] ?? 0.7;
    const d = Math.hypot(x - this.listener.x, y - this.listener.y, z - this.listener.z);
    const buf = this.voiceBuffer(ctx, sound);
    const v = voiceChain(ctx, bus, buf, rate, gain, x, y, z, d);
    v.src.start();
    v.src.onended = () => {
      v.panner.disconnect();
      if (this.liveVoices.get(id)?.panner === v.panner) this.liveVoices.delete(id);
    };
    this.liveVoices.set(id, { panner: v.panner, air: v.air, end: ctx.currentTime + buf.duration / rate });
    this.voiceLog.push({ cue, species, sound, x, y, z, gain });
    if (this.voiceLog.length > 32) this.voiceLog.shift();
  }

  /** Keep playing voices on their creatures as they move. */
  trackVoices(pos: (id: string) => { x: number; y: number; z: number } | null): void {
    const ctx = this.ctx;
    if (!ctx || this.liveVoices.size === 0) return;
    const t = ctx.currentTime;
    for (const [id, v] of this.liveVoices) {
      if (t > v.end) { this.liveVoices.delete(id); continue; }
      const p = pos(id);
      if (!p) continue;
      v.panner.positionX.setTargetAtTime(p.x, t, 0.03);
      v.panner.positionY.setTargetAtTime(p.y, t, 0.03);
      v.panner.positionZ.setTargetAtTime(p.z, t, 0.03);
      const d = Math.hypot(p.x - this.listener.x, p.y - this.listener.y, p.z - this.listener.z);
      v.air.frequency.setTargetAtTime(airCutoff(d), t, 0.05);
    }
  }

  /**
   * Render one creature sound through the real positional chain offline and
   * measure it (headless verification hook): the listener stands at `at`
   * looking along `fwd` with +Y up.
   */
  async measureVoice(
    sound: string, src: { x: number; y: number; z: number },
    at: { x: number; y: number; z: number }, fwd: { x: number; y: number; z: number },
  ): Promise<{ left: number; right: number; peak: number }> {
    const sr = 44100;
    const data = renderVoice(sound, sr);
    const ctx = new OfflineAudioContext(2, data.length + sr / 4, sr);
    placeListener(ctx, at.x, at.y, at.z, fwd.x, fwd.y, fwd.z, 0, 1, 0);
    const buf = ctx.createBuffer(1, data.length, sr);
    buf.getChannelData(0).set(data);
    const d = Math.hypot(src.x - at.x, src.y - at.y, src.z - at.z);
    voiceChain(ctx, ctx.destination, buf, 1, 1, src.x, src.y, src.z, d).src.start();
    const out = await ctx.startRendering();
    const rms = (ch: Float32Array): number => {
      let e = 0;
      for (let i = 0; i < ch.length; i++) e += ch[i] * ch[i];
      return Math.sqrt(e / ch.length);
    };
    const l = out.getChannelData(0), r = out.getChannelData(1);
    let peak = 0;
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    return { left: rms(l), right: rms(r), peak };
  }

  /** True once the context exists (headless verification hook). */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /**
   * Apply the device's volume settings to the buses. Safe before the context
   * exists (the values are kept and used by init), and live afterwards: a
   * short smoothing keeps a slider drag free of zipper noise.
   */
  applyVolumes(s: AudioSettings): void {
    this.volumes = { ...s };
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const set = (gain: GainNode | null, v: number): void => {
      if (!gain) return;
      // Drop pending automation first: a slider drag schedules many targets
      // and an old one must not win over the newest value.
      gain.gain.cancelScheduledValues(t);
      gain.gain.setTargetAtTime(v, t, 0.03);
    };
    set(this.master, s.master);
    set(this.sfxBus, s.sfx);
    set(this.musicBus, s.music);
  }

  /** The volume targets last applied (headless verification hook). */
  get volumeSettings(): AudioSettings {
    return { ...this.volumes };
  }

  /** Number of decoded buffers (headless verification hook). */
  get bufferCount(): number {
    return Object.keys(this.buffers).length;
  }
}
