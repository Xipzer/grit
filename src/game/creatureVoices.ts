/**
 * Creature voices, synthesized (no sample files): growls, snarls, howls,
 * barks, yelps, hisses and rattles built from a pitched harmonic source,
 * breath noise, amplitude roughness and two or three formant resonators.
 * Each sound is rendered once into an AudioBuffer the first time it is
 * needed, then played through a positional chain (see Audio.creatureVoice).
 */

/** Which sound each species makes for each cue, and its pitch. */
export interface SpeciesVoice {
  alert?: string;
  /** Low warning while watching or stalking. */
  growl?: string;
  hostile?: string;
  /** Backing off from fire. */
  deterred?: string;
  howl?: string;
  windup?: string;
  hurt?: string;
  death?: string;
  /** Playback rate: small animals higher, big ones lower. */
  rate: number;
}

export const SPECIES_VOICES: Record<string, SpeciesVoice> = {
  wolf: { alert: 'woof', growl: 'growl', hostile: 'snarl', howl: 'howl', windup: 'snarl', hurt: 'yelp', deterred: 'whine', death: 'whine', rate: 1 },
  dog: { alert: 'bark2', growl: 'growl', hostile: 'bark3', howl: 'bark3', windup: 'growl', hurt: 'yelp', deterred: 'whine', death: 'whine', rate: 1.12 },
  redfox: { alert: 'yip', growl: 'growl', hostile: 'yip', windup: 'snarl', hurt: 'yelp', deterred: 'yelp', death: 'whine', rate: 1.3 },
  cat: { alert: 'hiss', growl: 'hiss', hostile: 'yowl', windup: 'hiss', hurt: 'yowl', deterred: 'hiss', death: 'yowl', rate: 1 },
  skeleton: { alert: 'rattle', hostile: 'rattle', windup: 'rattle', hurt: 'rattle', death: 'rattle', rate: 1 },
  slime: { alert: 'gurgle', hostile: 'gurgle', windup: 'gurgle', hurt: 'gurgle', death: 'gurgle', rate: 1 },
  dartfrog: { alert: 'gurgle', hostile: 'gurgle', windup: 'gurgle', hurt: 'gurgle', death: 'gurgle', rate: 1.8 },
  bat: { alert: 'screech', hostile: 'screech', windup: 'screech', hurt: 'screech', death: 'screech', rate: 1.25 },
  eagle: { alert: 'screech', hostile: 'screech', windup: 'screech', hurt: 'screech', death: 'screech', rate: 0.8 },
  dragon: { alert: 'growl', hostile: 'snarl', windup: 'snarl', hurt: 'growl', death: 'growl', rate: 0.45 },
};

/** How loud each sound is relative to the others. */
export const VOICE_GAIN: Record<string, number> = {
  growl: 0.9, woof: 0.95, snarl: 0.85, howl: 0.75, bark2: 0.85, bark3: 0.85, yelp: 0.6, whine: 0.5,
  yip: 0.6, hiss: 0.55, yowl: 0.6, rattle: 0.7, gurgle: 0.6, screech: 0.55,
};

interface VoiceSpec {
  dur: number;
  /** Pitch contour [normalised time, Hz]; per pulse when pulses are set. */
  f0: [number, number][];
  /** 0 pure tone .. 1 buzzy (harmonic count and roll-off). */
  harm: number;
  noise: number;
  /** Amplitude roughness [Hz, depth]. */
  am?: [number, number];
  /** Pitch vibrato [Hz, depth as a fraction]. */
  vib?: [number, number];
  /** Formants [Hz, Q, gain]. */
  formants: [number, number, number][];
  attack: number;
  release: number;
  /** Gated bursts [start s, length s] (barks, rattles). */
  pulses?: [number, number][];
  /** Random pitch wander as a fraction. */
  jitter?: number;
}

const SPECS: Record<string, VoiceSpec> = {
  growl: { dur: 1.15, f0: [[0, 72], [0.3, 96], [1, 74]], harm: 1, noise: 0.35, am: [27, 0.7], formants: [[450, 2, 1], [1100, 3, 0.5]], attack: 0.09, release: 0.3, jitter: 0.08 },
  snarl: { dur: 0.6, f0: [[0, 125], [0.45, 170], [1, 110]], harm: 1, noise: 0.55, am: [38, 0.8], formants: [[900, 2, 1], [2200, 3, 0.6]], attack: 0.03, release: 0.16, jitter: 0.1 },
  howl: { dur: 2.4, f0: [[0, 330], [0.18, 560], [0.75, 540], [1, 380]], harm: 0.3, noise: 0.08, vib: [5, 0.02], formants: [[700, 1.5, 1], [1500, 3, 0.3]], attack: 0.25, release: 0.6 },
  // A wolf's warning bark: one deep, short, rough huff.
  woof: { dur: 0.42, f0: [[0, 240], [0.25, 290], [1, 170]], harm: 1, noise: 0.4, am: [30, 0.35], formants: [[550, 2, 1], [1300, 3, 0.5]], attack: 0.006, release: 0.08, pulses: [[0, 0.3]] },
  bark2: { dur: 0.55, f0: [[0, 520], [0.3, 620], [1, 330]], harm: 1, noise: 0.3, formants: [[800, 2, 1], [1800, 3, 0.6]], attack: 0.004, release: 0.05, pulses: [[0, 0.16], [0.3, 0.17]] },
  bark3: { dur: 0.8, f0: [[0, 540], [0.3, 640], [1, 340]], harm: 1, noise: 0.3, formants: [[800, 2, 1], [1800, 3, 0.6]], attack: 0.004, release: 0.05, pulses: [[0, 0.15], [0.24, 0.15], [0.5, 0.18]] },
  yelp: { dur: 0.32, f0: [[0, 800], [0.3, 1300], [1, 700]], harm: 0.6, noise: 0.1, formants: [[1200, 2, 1], [2600, 3, 0.4]], attack: 0.01, release: 0.12 },
  whine: { dur: 0.9, f0: [[0, 900], [1, 520]], harm: 0.4, noise: 0.05, vib: [7, 0.03], formants: [[1000, 2, 1]], attack: 0.05, release: 0.3 },
  yip: { dur: 0.3, f0: [[0, 1100], [1, 800]], harm: 0.6, noise: 0.15, formants: [[1300, 2, 1], [2800, 3, 0.4]], attack: 0.004, release: 0.03, pulses: [[0, 0.11], [0.15, 0.1]] },
  hiss: { dur: 0.7, f0: [[0, 100], [1, 100]], harm: 0, noise: 1, formants: [[5000, 1.2, 1], [3000, 2, 0.4]], attack: 0.02, release: 0.3 },
  yowl: { dur: 1, f0: [[0, 420], [0.4, 700], [1, 480]], harm: 0.7, noise: 0.15, vib: [6, 0.04], formants: [[900, 2, 1], [2400, 3, 0.4]], attack: 0.06, release: 0.3 },
  rattle: { dur: 0.6, f0: [[0, 100], [1, 100]], harm: 0, noise: 1, formants: [[2200, 3, 1], [900, 2, 0.5]], attack: 0.001, release: 0.006,
    pulses: Array.from({ length: 14 }, (_, i) => [i * 0.04 + ((i * 7919) % 13) * 0.0015, 0.012] as [number, number]) },
  gurgle: { dur: 0.7, f0: [[0, 140], [1, 90]], harm: 0.8, noise: 0.5, am: [11, 0.9], formants: [[300, 2, 1], [700, 3, 0.6]], attack: 0.04, release: 0.2 },
  screech: { dur: 0.6, f0: [[0, 1800], [0.3, 2400], [1, 1500]], harm: 0.7, noise: 0.3, formants: [[2500, 2, 1], [4000, 3, 0.5]], attack: 0.02, release: 0.2 },
};

export function hasVoice(name: string): boolean {
  return name in SPECS;
}

function contour(pts: [number, number][], u: number): number {
  if (u <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (u <= pts[i][0]) {
      const [t0, f0] = pts[i - 1], [t1, f1] = pts[i];
      return f0 + (f1 - f0) * ((u - t0) / Math.max(1e-6, t1 - t0));
    }
  }
  return pts[pts.length - 1][1];
}

/** RBJ band-pass biquad (constant 0 dB peak), applied in place. */
function bandpass(x: Float32Array, sr: number, f: number, q: number): Float32Array {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

/** Render one voice into a mono sample array (deterministic per name). */
export function renderVoice(name: string, sr: number): Float32Array {
  const v = SPECS[name];
  const n = Math.floor(v.dur * sr);
  const src = new Float32Array(n);
  let seed = 0;
  for (let i = 0; i < name.length; i++) seed = (seed * 31 + name.charCodeAt(i)) | 0;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  const harmonics = v.harm <= 0 ? 0 : Math.max(1, Math.round(2 + v.harm * 22));
  const roll = 2.2 - v.harm * 1.4;
  let phase = 0;
  let wander = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Gate and the time the pitch contour runs on.
    let gate = 1, u = t / v.dur;
    if (v.pulses) {
      gate = 0;
      for (const [s0, len] of v.pulses) {
        if (t >= s0 && t < s0 + len) {
          const a = Math.min(1, (t - s0) / Math.max(1e-4, v.attack));
          const r = Math.min(1, (s0 + len - t) / Math.max(1e-4, v.release));
          gate = Math.min(a, r);
          u = (t - s0) / len;
          break;
        }
      }
    } else {
      gate = Math.min(1, t / v.attack, (v.dur - t) / v.release);
    }
    if (gate <= 0) { src[i] = 0; continue; }
    wander += (rnd() * (v.jitter ?? 0.02) - wander) * 0.002;
    let f = contour(v.f0, u) * (1 + wander);
    if (v.vib) f *= 1 + v.vib[1] * Math.sin(2 * Math.PI * v.vib[0] * t);
    phase += (2 * Math.PI * f) / sr;
    let tone = 0;
    for (let k = 1; k <= harmonics; k++) {
      if (k * f > sr * 0.45) break;
      tone += Math.sin(k * phase) / Math.pow(k, roll);
    }
    let s = tone * (1 - v.noise) + rnd() * v.noise;
    if (v.am) s *= 1 - v.am[1] * (0.5 + 0.5 * Math.sin(2 * Math.PI * v.am[0] * t + Math.sin(t * 9)));
    src[i] = s * gate;
  }
  const out = new Float32Array(n);
  for (const [f, q, g] of v.formants) {
    const y = bandpass(src, sr, f, q);
    for (let i = 0; i < n; i++) out[i] += y[i] * g;
  }
  // A little dry source keeps the body; normalise to a fixed peak.
  let peak = 0;
  for (let i = 0; i < n; i++) {
    out[i] += src[i] * 0.12;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const k = peak > 0 ? 0.8 / peak : 0;
  for (let i = 0; i < n; i++) out[i] *= k;
  return out;
}
