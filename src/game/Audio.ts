import type { Biome } from '../world/terrain';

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
 *  - three buses: sfx, ambient, master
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
] as const;

export type HarvestSound =
  | 'wood' | 'stone' | 'metal' | 'sulfur' | 'cloth' | 'berry' | 'dust';

interface Loop {
  src: AudioBufferSourceNode;
  gain: GainNode;
}

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambBus: GainNode | null = null;
  private buffers: Record<string, AudioBuffer> = {};
  private loops: Record<string, Loop> = {};
  private fireOn = false;
  private stepAlt = 0;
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
    this.master.gain.value = 0.8;
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.9;
    this.sfxBus.connect(this.master);
    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = 1.0;
    this.ambBus.connect(this.master);

    await Promise.all(
      [...SFX_NAMES, ...LOOP_NAMES.filter((n) => n !== 'rain')].map(async (n) => {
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

    for (const n of LOOP_NAMES) this.startLoop(n);
    this.ready = true;
    if (ctx.state === 'suspended') void ctx.resume();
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
    src.connect(gain);
    gain.connect(this.ambBus!);
    src.start(Math.random() * this.buffers[name].duration * 0.5);
    this.loops[name] = { src, gain };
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
      step_grass: 0, step_dirt: 0, step_stone: 0, // slices, not beds
    };
    for (const n in targets) {
      const l = this.loops[n];
      if (l) l.gain.gain.setTargetAtTime(targets[n], t, 0.9);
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

  /** Gunshot: the sample through a lowpass + decay envelope so all four
   *  guns read as one family. */
  gunshot(weapon: string): void {
    // Tier guns share their class's sample (roadmap 1.1: uzi/m16, and the
    // previously silent ak47/suomi/luger).
    const name =
      weapon === 'pistol' || weapon === 'luger' || weapon === 'uzi' ? 'gun_pistol'
      : weapon === 'rifle' || weapon === 'ak47' || weapon === 'suomi' || weapon === 'm16' ? 'gun_rifle'
      : weapon === 'sniper' ? 'gun_sniper'
      : weapon === 'shotgun' ? 'gun_shotgun'
      : null;
    if (!name) return;
    const ctx = this.ctx;
    const buf = ctx && this.buffers[name];
    if (!ctx || !buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.95 + Math.random() * 0.1;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 7000;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0.85, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + buf.duration * 0.9);
    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.sfxBus!);
    src.start();
    src.onended = () => gain.disconnect();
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

  /** True once the context exists (headless verification hook). */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /** Number of decoded buffers (headless verification hook). */
  get bufferCount(): number {
    return Object.keys(this.buffers).length;
  }
}
