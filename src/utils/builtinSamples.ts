import { HexaSampleItem, SampleCategory } from '../types/daw';

export interface BuiltinSampleSpec {
  id: string;
  name: string;
  category: Exclude<SampleCategory, 'User'>;
  durationSec: number;
  bpm?: number;
  render: (sampleRate: number) => Float32Array;
}

function makeSeededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function createBufferFromGenerator(
  durationSec: number,
  sampleRate: number,
  fn: (t: number, i: number, rand: () => number) => number,
  seed = 1337
): Float32Array {
  const len = Math.max(128, Math.floor(durationSec * sampleRate));
  const out = new Float32Array(len);
  const rand = makeSeededNoise(seed);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const raw = fn(t, i, rand);
    const v = Number.isFinite(raw) ? raw : 0;
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 0.92) {
    const scale = 0.88 / peak;
    for (let i = 0; i < len; i++) out[i] *= scale;
  }
  return out;
}

// Reusable drum synth builders for crisp, distinct kit voicings
function makeKick(
  id: string,
  name: string,
  opts: {
    dur: number;
    endHz: number;
    sweepHz: number;
    sweepRate: number;
    decayRate: number;
    clickAmt: number;
    clickRate: number;
    drive: number;
    seed?: number;
  }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) => {
      let phase = 0;
      return createBufferFromGenerator(
        opts.dur,
        sr,
        (t) => {
          const freq = opts.endHz + opts.sweepHz * Math.exp(-t * opts.sweepRate);
          phase += (2 * Math.PI * freq) / sr;
          const click = Math.exp(-t * opts.clickRate) * opts.clickAmt;
          const env = Math.min(1, t * 400) * Math.exp(-t * opts.decayRate);
          return Math.tanh((Math.sin(phase) * 0.95 + click) * env * opts.drive);
        },
        opts.seed ?? 1337
      );
    },
  };
}

function makeSnare(
  id: string,
  name: string,
  opts: {
    dur: number;
    bodyHz: number;
    sweepHz: number;
    bodyDecay: number;
    noiseDecay: number;
    bodyAmt: number;
    noiseAmt: number;
    hpAlpha?: number;
    drive?: number;
    seed: number;
  }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) => {
      let phase = 0;
      let prev = 0;
      const alpha = opts.hpAlpha ?? 0.35;
      const drive = opts.drive ?? 1.1;
      return createBufferFromGenerator(
        opts.dur,
        sr,
        (t, _i, rand) => {
          const f = opts.bodyHz + opts.sweepHz * Math.exp(-t * 48);
          phase += (2 * Math.PI * f) / sr;
          const body = Math.sin(phase) * Math.exp(-t * opts.bodyDecay) * opts.bodyAmt;
          const n = rand();
          const filt = n - prev * alpha;
          prev = n;
          const noise = filt * Math.exp(-t * opts.noiseDecay) * opts.noiseAmt;
          return Math.tanh((body + noise) * drive);
        },
        opts.seed
      );
    },
  };
}

function makeHat(
  id: string,
  name: string,
  opts: {
    dur: number;
    decay: number;
    hpAlpha: number;
    tones: number[];
    metalAmt: number;
    noiseAmt: number;
    seed: number;
  }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) => {
      let prev = 0;
      return createBufferFromGenerator(
        opts.dur,
        sr,
        (t, _i, rand) => {
          const n = rand();
          const hp = n - prev * opts.hpAlpha;
          prev = n;
          let metal = 0;
          for (let k = 0; k < opts.tones.length; k++) {
            metal += Math.sin(2 * Math.PI * opts.tones[k] * t);
          }
          metal = (metal / Math.max(1, opts.tones.length)) * opts.metalAmt;
          const fadeIn = Math.min(1, t * 900);
          return (hp * opts.noiseAmt + metal) * fadeIn * Math.exp(-t * opts.decay);
        },
        opts.seed
      );
    },
  };
}

function makeClap(
  id: string,
  name: string,
  opts: { dur: number; spread: number; tailDecay: number; hpAlpha: number; seed: number }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) => {
      let prev = 0;
      const s = opts.spread;
      return createBufferFromGenerator(
        opts.dur,
        sr,
        (t, _i, rand) => {
          const n = rand();
          const bp = n - prev * opts.hpAlpha;
          prev = n;
          const burst =
            (t < s ? 0.92 : 0) +
            (t >= s * 1.25 && t < s * 2.15 ? 0.85 : 0) +
            (t >= s * 2.55 && t < s * 3.55 ? 0.96 : 0);
          const tail = t >= s * 3.55 ? Math.exp(-(t - s * 3.55) * opts.tailDecay) : 0;
          return Math.tanh(bp * (burst * 0.55 + tail * 0.72) * 1.15);
        },
        opts.seed
      );
    },
  };
}

function makeTom(
  id: string,
  name: string,
  opts: { dur: number; startHz: number; endHz: number; decay: number; clickAmt: number; seed: number }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) => {
      let phase = 0;
      return createBufferFromGenerator(
        opts.dur,
        sr,
        (t, _i, rand) => {
          const freq = opts.endHz + (opts.startHz - opts.endHz) * Math.exp(-t * 24);
          phase += (2 * Math.PI * freq) / sr;
          const env = Math.min(1, t * 350) * Math.exp(-t * opts.decay);
          const click = rand() * Math.exp(-t * 110) * opts.clickAmt;
          return Math.tanh((Math.sin(phase) * 0.9 + click) * env * 1.1);
        },
        opts.seed
      );
    },
  };
}

function makePercTone(
  id: string,
  name: string,
  opts: { dur: number; freqs: number[]; decay: number; noiseAmt?: number; seed: number }
): BuiltinSampleSpec {
  return {
    id,
    name,
    category: 'Drums',
    durationSec: opts.dur,
    render: (sr) =>
      createBufferFromGenerator(
        opts.dur,
        sr,
        (t, _i, rand) => {
          let sum = 0;
          for (let k = 0; k < opts.freqs.length; k++) {
            const weight = 1 / (k + 1);
            sum += Math.sin(2 * Math.PI * opts.freqs[k] * t) * weight;
          }
          const n = (opts.noiseAmt ?? 0) * rand() * Math.exp(-t * opts.decay * 2.2);
          const env = Math.min(1, t * 650) * Math.exp(-t * opts.decay);
          return Math.tanh((sum * 0.55 + n) * env * 1.15);
        },
        opts.seed
      ),
  };
}

export const BUILTIN_SAMPLE_SPECS: BuiltinSampleSpec[] = [
  // =========================================================================
  // Core Starter Drums (preserving existing IDs)
  // =========================================================================
  {
    id: 'builtin_drum_kick',
    name: 'Punchy Kick 808',
    category: 'Drums',
    durationSec: 0.48,
    render: (sr) => {
      let phase = 0;
      return createBufferFromGenerator(0.48, sr, (t) => {
        const freq = 46 + 135 * Math.exp(-t * 36);
        phase += (2 * Math.PI * freq) / sr;
        const click = Math.exp(-t * 160) * 0.42;
        const env = Math.exp(-t * 8.2);
        return Math.tanh((Math.sin(phase) * 0.95 + click) * env * 1.4);
      });
    },
  },
  {
    id: 'builtin_drum_snare',
    name: 'Crisp Acoustic Snare',
    category: 'Drums',
    durationSec: 0.34,
    render: (sr) => {
      let phase = 0;
      return createBufferFromGenerator(
        0.34,
        sr,
        (t, _i, rand) => {
          const bodyFreq = 185 + 90 * Math.exp(-t * 45);
          phase += (2 * Math.PI * bodyFreq) / sr;
          const body = Math.sin(phase) * Math.exp(-t * 18) * 0.55;
          const snap = rand() * Math.exp(-t * 14) * 0.72;
          return Math.tanh((body + snap) * 1.1);
        },
        4242
      );
    },
  },
  {
    id: 'builtin_drum_hihat',
    name: 'Crispy Open Hat',
    category: 'Drums',
    durationSec: 0.32,
    render: (sr) => {
      let prev = 0;
      return createBufferFromGenerator(
        0.32,
        sr,
        (t, _i, rand) => {
          const n = rand();
          const hp = n - prev * 0.85;
          prev = n;
          const metallic =
            Math.sin(2 * Math.PI * 5420 * t) * 0.14 +
            Math.sin(2 * Math.PI * 8110 * t) * 0.12;
          return (hp * 0.65 + metallic) * Math.exp(-t * 11.5);
        },
        9001
      );
    },
  },
  {
    id: 'builtin_drum_clap',
    name: 'Layered Studio Clap',
    category: 'Drums',
    durationSec: 0.36,
    render: (sr) =>
      createBufferFromGenerator(
        0.36,
        sr,
        (t, _i, rand) => {
          const burst =
            (t < 0.011 ? 0.9 : 0) +
            (t >= 0.014 && t < 0.024 ? 0.85 : 0) +
            (t >= 0.028 && t < 0.039 ? 0.95 : 0);
          const tail = t >= 0.039 ? Math.exp(-(t - 0.039) * 13) : 0;
          return rand() * (burst * 0.55 + tail * 0.7);
        },
        777
      ),
  },

  // =========================================================================
  // Kit 1: 808 Trap Kit
  // =========================================================================
  makeKick('builtin_kit_808_sub', '808 Trap · Sub Boom Kick', {
    dur: 0.95, endHz: 34, sweepHz: 110, sweepRate: 30, decayRate: 3.1, clickAmt: 0.3, clickRate: 210, drive: 1.5, seed: 101,
  }),
  makeKick('builtin_kit_808_dist', '808 Trap · Distorted Kick', {
    dur: 0.72, endHz: 42, sweepHz: 145, sweepRate: 38, decayRate: 4.5, clickAmt: 0.45, clickRate: 180, drive: 2.35, seed: 102,
  }),
  makeSnare('builtin_kit_808_snare', '808 Trap · Tight Snare', {
    dur: 0.24, bodyHz: 210, sweepHz: 110, bodyDecay: 24, noiseDecay: 19, bodyAmt: 0.52, noiseAmt: 0.8, hpAlpha: 0.65, drive: 1.35, seed: 103,
  }),
  makePercTone('builtin_kit_808_rim', '808 Trap · Crisp Rimshot', {
    dur: 0.14, freqs: [460, 1680, 2940], decay: 38, noiseAmt: 0.25, seed: 104,
  }),
  makeClap('builtin_kit_808_clap', '808 Trap · Sharp Clap', {
    dur: 0.28, spread: 0.009, tailDecay: 16, hpAlpha: 0.62, seed: 105,
  }),
  makeHat('builtin_kit_808_chh', '808 Trap · Closed Hat', {
    dur: 0.09, decay: 46, hpAlpha: 0.9, tones: [6120, 8450, 10200], metalAmt: 0.22, noiseAmt: 0.72, seed: 106,
  }),
  makeHat('builtin_kit_808_tick', '808 Trap · Triplet Tick Hat', {
    dur: 0.06, decay: 68, hpAlpha: 0.92, tones: [7300, 9900], metalAmt: 0.18, noiseAmt: 0.78, seed: 107,
  }),
  makeHat('builtin_kit_808_ohh', '808 Trap · Open Hat', {
    dur: 0.42, decay: 8.5, hpAlpha: 0.88, tones: [5800, 7950, 10400], metalAmt: 0.26, noiseAmt: 0.65, seed: 108,
  }),
  makePercTone('builtin_kit_808_cowbell', '808 Trap · Classic Cowbell', {
    dur: 0.36, freqs: [560, 845], decay: 9.5, noiseAmt: 0.05, seed: 109,
  }),

  // =========================================================================
  // Kit 2: Boom Bap Kit
  // =========================================================================
  makeKick('builtin_kit_bb_punch', 'Boom Bap · Punch Kick', {
    dur: 0.38, endHz: 54, sweepHz: 115, sweepRate: 44, decayRate: 10.5, clickAmt: 0.48, clickRate: 160, drive: 1.45, seed: 201,
  }),
  makeKick('builtin_kit_bb_thump', 'Boom Bap · Warm Thump', {
    dur: 0.44, endHz: 48, sweepHz: 88, sweepRate: 28, decayRate: 8.2, clickAmt: 0.22, clickRate: 120, drive: 1.25, seed: 202,
  }),
  makeSnare('builtin_kit_bb_dusty', 'Boom Bap · Dusty Snare', {
    dur: 0.32, bodyHz: 168, sweepHz: 75, bodyDecay: 16, noiseDecay: 11.5, bodyAmt: 0.62, noiseAmt: 0.68, hpAlpha: 0.28, drive: 1.25, seed: 203,
  }),
  makeSnare('builtin_kit_bb_fat', 'Boom Bap · Fat Vinyl Snare', {
    dur: 0.36, bodyHz: 152, sweepHz: 65, bodyDecay: 14, noiseDecay: 10, bodyAmt: 0.72, noiseAmt: 0.62, hpAlpha: 0.22, drive: 1.38, seed: 204,
  }),
  makeHat('builtin_kit_bb_chh', 'Boom Bap · Vinyl Hat', {
    dur: 0.11, decay: 38, hpAlpha: 0.76, tones: [4400, 6200], metalAmt: 0.16, noiseAmt: 0.66, seed: 205,
  }),
  makeHat('builtin_kit_bb_ohh', 'Boom Bap · Loose Open Hat', {
    dur: 0.38, decay: 10, hpAlpha: 0.74, tones: [4100, 6400, 8100], metalAmt: 0.2, noiseAmt: 0.6, seed: 206,
  }),
  makeClap('builtin_kit_bb_clap', 'Boom Bap · Vintage Clap', {
    dur: 0.34, spread: 0.013, tailDecay: 12.5, hpAlpha: 0.36, seed: 207,
  }),
  makeHat('builtin_kit_bb_shaker', 'Boom Bap · Dusty Shaker', {
    dur: 0.18, decay: 21, hpAlpha: 0.82, tones: [], metalAmt: 0, noiseAmt: 0.72, seed: 208,
  }),

  // =========================================================================
  // Kit 3: Acoustic Studio Kit
  // =========================================================================
  makeKick('builtin_kit_ac_rock', 'Acoustic · Rock Kick', {
    dur: 0.42, endHz: 58, sweepHz: 140, sweepRate: 52, decayRate: 11, clickAmt: 0.6, clickRate: 220, drive: 1.3, seed: 301,
  }),
  makeKick('builtin_kit_ac_jazz', 'Acoustic · Warm Jazz Kick', {
    dur: 0.5, endHz: 62, sweepHz: 70, sweepRate: 30, decayRate: 7.5, clickAmt: 0.18, clickRate: 140, drive: 1.05, seed: 302,
  }),
  makeSnare('builtin_kit_ac_snare', 'Acoustic · Studio Snare', {
    dur: 0.36, bodyHz: 196, sweepHz: 95, bodyDecay: 15, noiseDecay: 11, bodyAmt: 0.56, noiseAmt: 0.75, hpAlpha: 0.48, drive: 1.15, seed: 303,
  }),
  makePercTone('builtin_kit_ac_xstick', 'Acoustic · Cross Stick', {
    dur: 0.12, freqs: [820, 1520, 2680], decay: 46, noiseAmt: 0.22, seed: 304,
  }),
  makeHat('builtin_kit_ac_chh', 'Acoustic · Tight Closed Hat', {
    dur: 0.1, decay: 42, hpAlpha: 0.86, tones: [5200, 7400, 9600], metalAmt: 0.24, noiseAmt: 0.65, seed: 305,
  }),
  makeHat('builtin_kit_ac_ohh', 'Acoustic · Natural Open Hat', {
    dur: 0.58, decay: 6.2, hpAlpha: 0.84, tones: [4900, 7100, 9300, 11800], metalAmt: 0.3, noiseAmt: 0.58, seed: 306,
  }),
  makeHat('builtin_kit_ac_ride', 'Acoustic · Ride Bell', {
    dur: 1.15, decay: 3.1, hpAlpha: 0.78, tones: [2850, 4120, 5680, 7920], metalAmt: 0.52, noiseAmt: 0.24, seed: 307,
  }),
  makeTom('builtin_kit_ac_htom', 'Acoustic · High Tom', {
    dur: 0.45, startHz: 240, endHz: 155, decay: 7.2, clickAmt: 0.3, seed: 308,
  }),
  makeTom('builtin_kit_ac_ltom', 'Acoustic · Floor Tom', {
    dur: 0.62, startHz: 150, endHz: 84, decay: 5.2, clickAmt: 0.25, seed: 309,
  }),
  makeHat('builtin_kit_ac_crash', 'Acoustic · Crash Cymbal', {
    dur: 1.65, decay: 2.3, hpAlpha: 0.82, tones: [3400, 5100, 7400, 9800], metalAmt: 0.34, noiseAmt: 0.68, seed: 310,
  }),

  // =========================================================================
  // Kit 4: Analog 909 Kit
  // =========================================================================
  makeKick('builtin_kit_909_kick', 'Analog 909 · Punch Kick', {
    dur: 0.46, endHz: 50, sweepHz: 175, sweepRate: 46, decayRate: 8.6, clickAmt: 0.55, clickRate: 240, drive: 1.55, seed: 401,
  }),
  makeSnare('builtin_kit_909_snare', 'Analog 909 · Snap Snare', {
    dur: 0.28, bodyHz: 192, sweepHz: 130, bodyDecay: 20, noiseDecay: 14, bodyAmt: 0.62, noiseAmt: 0.72, hpAlpha: 0.58, drive: 1.32, seed: 402,
  }),
  makeClap('builtin_kit_909_clap', 'Analog 909 · Wide Clap', {
    dur: 0.38, spread: 0.011, tailDecay: 11, hpAlpha: 0.55, seed: 403,
  }),
  makeHat('builtin_kit_909_chh', 'Analog 909 · Metallic Hat', {
    dur: 0.09, decay: 50, hpAlpha: 0.91, tones: [6400, 8900, 11100], metalAmt: 0.35, noiseAmt: 0.62, seed: 404,
  }),
  makeHat('builtin_kit_909_ohh', 'Analog 909 · Open Hat', {
    dur: 0.48, decay: 7.4, hpAlpha: 0.9, tones: [6200, 8600, 10900], metalAmt: 0.36, noiseAmt: 0.58, seed: 405,
  }),
  makeHat('builtin_kit_909_ride', 'Analog 909 · Ride Cymbal', {
    dur: 1.1, decay: 3.4, hpAlpha: 0.85, tones: [3650, 5200, 7800, 10100], metalAmt: 0.45, noiseAmt: 0.38, seed: 406,
  }),
  makeHat('builtin_kit_909_crash', 'Analog 909 · Crash', {
    dur: 1.4, decay: 2.8, hpAlpha: 0.86, tones: [3900, 5800, 8200, 10800], metalAmt: 0.36, noiseAmt: 0.66, seed: 407,
  }),
  makeTom('builtin_kit_909_tom', 'Analog 909 · Low Tom', {
    dur: 0.48, startHz: 185, endHz: 92, decay: 6.4, clickAmt: 0.22, seed: 408,
  }),

  // =========================================================================
  // Kit 5: Lo-Fi Vinyl Kit
  // =========================================================================
  makeKick('builtin_kit_lofi_kick', 'Lo-Fi · Muted Tape Kick', {
    dur: 0.42, endHz: 49, sweepHz: 75, sweepRate: 26, decayRate: 9.2, clickAmt: 0.14, clickRate: 110, drive: 1.18, seed: 501,
  }),
  makeSnare('builtin_kit_lofi_snare', 'Lo-Fi · Warm Paper Snare', {
    dur: 0.3, bodyHz: 162, sweepHz: 55, bodyDecay: 16, noiseDecay: 13, bodyAmt: 0.65, noiseAmt: 0.52, hpAlpha: 0.2, drive: 1.15, seed: 502,
  }),
  makeSnare('builtin_kit_lofi_brush', 'Lo-Fi · Soft Brush Snare', {
    dur: 0.44, bodyHz: 150, sweepHz: 30, bodyDecay: 18, noiseDecay: 6.8, bodyAmt: 0.22, noiseAmt: 0.65, hpAlpha: 0.4, drive: 1.0, seed: 503,
  }),
  makeHat('builtin_kit_lofi_hat', 'Lo-Fi · Soft Closed Hat', {
    dur: 0.1, decay: 42, hpAlpha: 0.72, tones: [3900, 5600], metalAmt: 0.14, noiseAmt: 0.58, seed: 504,
  }),
  makeClap('builtin_kit_lofi_clap', 'Lo-Fi · Muted Clap', {
    dur: 0.32, spread: 0.015, tailDecay: 13.5, hpAlpha: 0.28, seed: 505,
  }),
  makeHat('builtin_kit_lofi_tamb', 'Lo-Fi · Tambourine Hit', {
    dur: 0.34, decay: 11.5, hpAlpha: 0.88, tones: [5900, 8100, 11400], metalAmt: 0.3, noiseAmt: 0.62, seed: 506,
  }),
  makePercTone('builtin_kit_lofi_snap', 'Lo-Fi · Finger Snap', {
    dur: 0.16, freqs: [1450, 2240, 3180], decay: 34, noiseAmt: 0.5, seed: 507,
  }),

  // =========================================================================
  // Kit 6: House / EDM Kit
  // =========================================================================
  makeKick('builtin_kit_edm_club', 'House · Club Punch Kick', {
    dur: 0.4, endHz: 50, sweepHz: 160, sweepRate: 48, decayRate: 9.8, clickAmt: 0.58, clickRate: 260, drive: 1.6, seed: 601,
  }),
  makeKick('builtin_kit_edm_top', 'House · Tight Top Kick', {
    dur: 0.22, endHz: 85, sweepHz: 190, sweepRate: 62, decayRate: 18, clickAmt: 0.72, clickRate: 280, drive: 1.4, seed: 602,
  }),
  makeClap('builtin_kit_edm_clap', 'House · Stereo Big Clap', {
    dur: 0.4, spread: 0.01, tailDecay: 9.5, hpAlpha: 0.62, seed: 603,
  }),
  makeHat('builtin_kit_edm_offhat', 'House · Off-Beat Hat', {
    dur: 0.28, decay: 13.5, hpAlpha: 0.9, tones: [6100, 8400, 10800], metalAmt: 0.28, noiseAmt: 0.68, seed: 604,
  }),
  makeSnare('builtin_kit_edm_build', 'House · Build-Up Snare', {
    dur: 0.24, bodyHz: 225, sweepHz: 120, bodyDecay: 22, noiseDecay: 17, bodyAmt: 0.52, noiseAmt: 0.78, hpAlpha: 0.65, drive: 1.32, seed: 605,
  }),
  makeTom('builtin_kit_edm_tom', 'House · Sub Groove Tom', {
    dur: 0.36, startHz: 190, endHz: 104, decay: 8.5, clickAmt: 0.26, seed: 606,
  }),

  // =========================================================================
  // Kit 7: Percussion & Foley Kit
  // =========================================================================
  makePercTone('builtin_kit_perc_wood', 'Percussion · Woodblock', {
    dur: 0.14, freqs: [780, 1180], decay: 38, noiseAmt: 0.08, seed: 701,
  }),
  makeTom('builtin_kit_perc_bongo_hi', 'Percussion · Bongo High', {
    dur: 0.26, startHz: 390, endHz: 295, decay: 13, clickAmt: 0.35, seed: 702,
  }),
  makeTom('builtin_kit_perc_bongo_lo', 'Percussion · Bongo Low', {
    dur: 0.32, startHz: 265, endHz: 192, decay: 10.5, clickAmt: 0.3, seed: 703,
  }),
  makeTom('builtin_kit_perc_conga', 'Percussion · Conga Slap', {
    dur: 0.36, startHz: 310, endHz: 198, decay: 9, clickAmt: 0.45, seed: 704,
  }),
  makeHat('builtin_kit_perc_cabasa', 'Percussion · Cabasa', {
    dur: 0.22, decay: 18, hpAlpha: 0.85, tones: [], metalAmt: 0, noiseAmt: 0.76, seed: 705,
  }),
  makePercTone('builtin_kit_perc_tri', 'Percussion · Triangle', {
    dur: 0.95, freqs: [2640, 4180, 6240, 8820], decay: 4.1, noiseAmt: 0.05, seed: 706,
  }),
  makePercTone('builtin_kit_perc_ping', 'Percussion · Metallic Ping', {
    dur: 0.48, freqs: [1320, 2790, 4410], decay: 9.2, noiseAmt: 0.06, seed: 707,
  }),
  makePercTone('builtin_kit_perc_knock', 'Percussion · Rim Knock', {
    dur: 0.13, freqs: [520, 990, 1840], decay: 42, noiseAmt: 0.18, seed: 708,
  }),

  // =========================================================================
  // Sound Effects (preserving existing IDs)
  // =========================================================================
  {
    id: 'builtin_sfx_riser',
    name: 'Air Sweep Riser',
    category: 'SFX',
    durationSec: 2.0,
    render: (sr) => {
      let lp = 0;
      let phase = 0;
      return createBufferFromGenerator(
        2.0,
        sr,
        (t, _i, rand) => {
          const p = t / 2.0;
          const cutoff = 0.02 + p * 0.55;
          lp = lp + cutoff * (rand() - lp);
          const toneFreq = 140 + p * p * 1100;
          phase += (2 * Math.PI * toneFreq) / sr;
          const env = Math.pow(p, 1.45) * (1 - Math.max(0, (p - 0.94) / 0.06));
          return (lp * 0.6 + Math.sin(phase) * 0.25) * env;
        },
        3030
      );
    },
  },
  {
    id: 'builtin_sfx_subdrop',
    name: 'Cinema Sub Drop',
    category: 'SFX',
    durationSec: 1.4,
    render: (sr) => {
      let phase = 0;
      return createBufferFromGenerator(1.4, sr, (t) => {
        const freq = 105 * Math.exp(-t * 1.45) + 28;
        phase += (2 * Math.PI * freq) / sr;
        const env = Math.min(1, t * 40) * Math.exp(-t * 2.1);
        return Math.tanh(Math.sin(phase) * 1.3) * env * 0.9;
      });
    },
  },
  {
    id: 'builtin_sfx_vinyl',
    name: 'Warm Vinyl Crackle',
    category: 'SFX',
    durationSec: 2.0,
    render: (sr) => {
      let hiss = 0;
      return createBufferFromGenerator(
        2.0,
        sr,
        (t, _i, rand) => {
          hiss = hiss * 0.8 + rand() * 0.2;
          const popTrigger = Math.abs(rand()) > 0.996 ? rand() * 0.85 : 0;
          const fade = Math.min(1, t * 12) * Math.min(1, (2.0 - t) * 12);
          return (hiss * 0.08 + popTrigger * 0.5) * fade;
        },
        5150
      );
    },
  },

  // =========================================================================
  // Guitar (preserving existing IDs)
  // =========================================================================
  {
    id: 'builtin_guitar_chord',
    name: 'Clean Am7 Strum',
    category: 'Guitar',
    durationSec: 2.0,
    render: (sr) => {
      const freqs = [110, 164.81, 220, 261.63, 329.63, 392.0];
      return createBufferFromGenerator(2.0, sr, (t) => {
        let sum = 0;
        for (let s = 0; s < freqs.length; s++) {
          const delay = s * 0.026;
          if (t < delay) continue;
          const lt = t - delay;
          const f = freqs[s];
          const body =
            Math.sin(2 * Math.PI * f * lt) * 0.5 +
            Math.sin(2 * Math.PI * f * 2 * lt) * Math.exp(-lt * 3.5) * 0.28 +
            Math.sin(2 * Math.PI * f * 3 * lt) * Math.exp(-lt * 6.0) * 0.14;
          const env = Math.min(1, lt * 95) * Math.exp(-lt * 1.45);
          sum += body * env * 0.24;
        }
        return sum;
      });
    },
  },
  {
    id: 'builtin_guitar_pluck',
    name: 'Warm Acoustic Pluck',
    category: 'Guitar',
    durationSec: 1.25,
    render: (sr) =>
      createBufferFromGenerator(1.25, sr, (t) => {
        const f = 293.66; // D4
        const harm =
          Math.sin(2 * Math.PI * f * t) * 0.55 +
          Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-t * 5) * 0.35 +
          Math.sin(2 * Math.PI * f * 3 * t) * Math.exp(-t * 9) * 0.2 +
          Math.sin(2 * Math.PI * f * 4 * t) * Math.exp(-t * 14) * 0.12;
        return harm * Math.min(1, t * 140) * Math.exp(-t * 2.6) * 0.85;
      }),
  },

  // =========================================================================
  // Beats / Drum Loops (preserving existing IDs + 3 new genre loops)
  // =========================================================================
  {
    id: 'builtin_beat_house',
    name: '120 BPM House Beat',
    category: 'Beats',
    durationSec: 2.0,
    bpm: 120,
    render: (sr) => {
      const len = Math.floor(2.0 * sr);
      const out = new Float32Array(len);
      const rand = makeSeededNoise(808);
      for (let b = 0; b < 4; b++) {
        const startIdx = Math.floor(b * 0.5 * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.32 * sr) && startIdx + j < len; j++) {
          const lt = j / sr;
          const freq = 48 + 125 * Math.exp(-lt * 42);
          phase += (2 * Math.PI * freq) / sr;
          out[startIdx + j] += Math.sin(phase) * Math.exp(-lt * 10) * 0.65;
        }
        const hatIdx = Math.floor((b * 0.5 + 0.25) * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.18 * sr) && hatIdx + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.84;
          prev = n;
          out[hatIdx + j] += hp * Math.exp(-lt * 19) * 0.28;
        }
        if (b === 1 || b === 3) {
          for (let j = 0; j < Math.floor(0.22 * sr) && startIdx + j < len; j++) {
            const lt = j / sr;
            out[startIdx + j] += rand() * Math.exp(-lt * 16) * 0.42;
          }
        }
      }
      return out;
    },
  },
  {
    id: 'builtin_beat_boombap',
    name: '90 BPM Dusty Groove',
    category: 'Beats',
    durationSec: 2.6667,
    bpm: 90,
    render: (sr) => {
      const len = Math.floor(2.6667 * sr);
      const out = new Float32Array(len);
      const rand = makeSeededNoise(909);
      const beatSec = 60 / 90;
      const kickBeats = [0, 0.75, 1.5, 2.75];
      for (const kb of kickBeats) {
        const s = Math.floor(kb * beatSec * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.28 * sr) && s + j < len; j++) {
          const lt = j / sr;
          phase += (2 * Math.PI * (52 + 110 * Math.exp(-lt * 38))) / sr;
          out[s + j] += Math.tanh(Math.sin(phase) * 1.4) * Math.exp(-lt * 9.5) * 0.62;
        }
      }
      for (const sb of [1, 3]) {
        const s = Math.floor(sb * beatSec * sr);
        for (let j = 0; j < Math.floor(0.24 * sr) && s + j < len; j++) {
          const lt = j / sr;
          const body = Math.sin(2 * Math.PI * 190 * lt) * Math.exp(-lt * 20) * 0.4;
          const noise = rand() * Math.exp(-lt * 13) * 0.48;
          out[s + j] += body + noise;
        }
      }
      for (let h = 0; h < 8; h++) {
        const s = Math.floor(h * 0.5 * beatSec * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.08 * sr) && s + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.85;
          prev = n;
          out[s + j] += hp * Math.exp(-lt * 34) * (h % 2 === 0 ? 0.24 : 0.14);
        }
      }
      return out;
    },
  },
  {
    id: 'builtin_beat_trap140',
    name: '140 BPM Trap Groove',
    category: 'Beats',
    durationSec: 1.7143,
    bpm: 140,
    render: (sr) => {
      const len = Math.floor(1.7143 * sr);
      const out = new Float32Array(len);
      const rand = makeSeededNoise(1400);
      const beatSec = 60 / 140;
      for (const kb of [0, 1.5, 2.75]) {
        const s = Math.floor(kb * beatSec * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.45 * sr) && s + j < len; j++) {
          const lt = j / sr;
          phase += (2 * Math.PI * (38 + 115 * Math.exp(-lt * 34))) / sr;
          out[s + j] += Math.tanh(Math.sin(phase) * 1.6) * Math.exp(-lt * 5.2) * 0.65;
        }
      }
      const snarePos = Math.floor(2 * beatSec * sr);
      for (let j = 0; j < Math.floor(0.2 * sr) && snarePos + j < len; j++) {
        const lt = j / sr;
        out[snarePos + j] +=
          Math.sin(2 * Math.PI * 210 * lt) * Math.exp(-lt * 22) * 0.36 +
          rand() * Math.exp(-lt * 17) * 0.52;
      }
      for (let h = 0; h < 16; h++) {
        const s = Math.floor(h * 0.25 * beatSec * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.05 * sr) && s + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.9;
          prev = n;
          out[s + j] += hp * Math.exp(-lt * 55) * (h % 4 === 0 ? 0.22 : 0.13);
        }
      }
      return out;
    },
  },
  {
    id: 'builtin_beat_tech128',
    name: '128 BPM Tech House',
    category: 'Beats',
    durationSec: 1.875,
    bpm: 128,
    render: (sr) => {
      const len = Math.floor(1.875 * sr);
      const out = new Float32Array(len);
      const rand = makeSeededNoise(1280);
      const beatSec = 60 / 128;
      for (let b = 0; b < 4; b++) {
        const s = Math.floor(b * beatSec * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.28 * sr) && s + j < len; j++) {
          const lt = j / sr;
          phase += (2 * Math.PI * (50 + 160 * Math.exp(-lt * 50))) / sr;
          out[s + j] += Math.tanh(Math.sin(phase) * 1.45) * Math.exp(-lt * 11) * 0.66;
        }
        const oh = Math.floor((b + 0.5) * beatSec * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.16 * sr) && oh + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.9;
          prev = n;
          out[oh + j] += hp * Math.exp(-lt * 18) * 0.3;
        }
        if (b === 1 || b === 3) {
          for (let j = 0; j < Math.floor(0.22 * sr) && s + j < len; j++) {
            const lt = j / sr;
            out[s + j] += rand() * Math.exp(-lt * 14) * 0.4;
          }
        }
      }
      return out;
    },
  },
  {
    id: 'builtin_beat_lofi82',
    name: '82 BPM Lo-Fi Beat',
    category: 'Beats',
    durationSec: 2.9268,
    bpm: 82,
    render: (sr) => {
      const len = Math.floor(2.9268 * sr);
      const out = new Float32Array(len);
      const rand = makeSeededNoise(820);
      const beatSec = 60 / 82;
      for (const kb of [0, 1.5, 2.5]) {
        const s = Math.floor(kb * beatSec * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.32 * sr) && s + j < len; j++) {
          const lt = j / sr;
          phase += (2 * Math.PI * (48 + 75 * Math.exp(-lt * 28))) / sr;
          out[s + j] += Math.sin(phase) * Math.exp(-lt * 9.5) * 0.6;
        }
      }
      for (const sb of [1, 3]) {
        const s = Math.floor(sb * beatSec * sr);
        for (let j = 0; j < Math.floor(0.26 * sr) && s + j < len; j++) {
          const lt = j / sr;
          out[s + j] +=
            Math.sin(2 * Math.PI * 162 * lt) * Math.exp(-lt * 18) * 0.42 +
            rand() * Math.exp(-lt * 14) * 0.34;
        }
      }
      for (let h = 0; h < 8; h++) {
        const swing = h % 2 === 1 ? 0.04 : 0;
        const s = Math.floor((h * 0.5 + swing) * beatSec * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.08 * sr) && s + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.72;
          prev = n;
          out[s + j] += hp * Math.exp(-lt * 32) * (h % 2 === 0 ? 0.2 : 0.12);
        }
      }
      return out;
    },
  },
];

export function getBuiltinSampleCatalog(): HexaSampleItem[] {
  return BUILTIN_SAMPLE_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    category: spec.category,
    source: 'builtin',
    audioId: spec.id,
    durationSec: spec.durationSec,
    bpm: spec.bpm,
    missing: false,
  }));
}
