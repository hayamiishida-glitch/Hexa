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
    const v = fn(t, i, rand);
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

export const BUILTIN_SAMPLE_SPECS: BuiltinSampleSpec[] = [
  // Drums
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
      return createBufferFromGenerator(0.34, sr, (t, _i, rand) => {
        const bodyFreq = 185 + 90 * Math.exp(-t * 45);
        phase += (2 * Math.PI * bodyFreq) / sr;
        const body = Math.sin(phase) * Math.exp(-t * 18) * 0.55;
        const snap = rand() * Math.exp(-t * 14) * 0.72;
        return Math.tanh((body + snap) * 1.1);
      }, 4242);
    },
  },
  {
    id: 'builtin_drum_hihat',
    name: 'Crispy Open Hat',
    category: 'Drums',
    durationSec: 0.32,
    render: (sr) => {
      let prev = 0;
      return createBufferFromGenerator(0.32, sr, (t, _i, rand) => {
        const n = rand();
        const hp = n - prev * 0.85;
        prev = n;
        const metallic =
          Math.sin(2 * Math.PI * 5420 * t) * 0.14 +
          Math.sin(2 * Math.PI * 8110 * t) * 0.12;
        return (hp * 0.65 + metallic) * Math.exp(-t * 11.5);
      }, 9001);
    },
  },
  {
    id: 'builtin_drum_clap',
    name: 'Layered Studio Clap',
    category: 'Drums',
    durationSec: 0.36,
    render: (sr) =>
      createBufferFromGenerator(0.36, sr, (t, _i, rand) => {
        const burst =
          (t < 0.011 ? 0.9 : 0) +
          (t >= 0.014 && t < 0.024 ? 0.85 : 0) +
          (t >= 0.028 && t < 0.039 ? 0.95 : 0);
        const tail = t >= 0.039 ? Math.exp(-(t - 0.039) * 13) : 0;
        return rand() * (burst * 0.55 + tail * 0.7);
      }, 777),
  },

  // Sound Effects
  {
    id: 'builtin_sfx_riser',
    name: 'Air Sweep Riser',
    category: 'SFX',
    durationSec: 2.0,
    render: (sr) => {
      let lp = 0;
      let phase = 0;
      return createBufferFromGenerator(2.0, sr, (t, _i, rand) => {
        const p = t / 2.0;
        const cutoff = 0.02 + p * 0.55;
        lp = lp + cutoff * (rand() - lp);
        const toneFreq = 140 + p * p * 1100;
        phase += (2 * Math.PI * toneFreq) / sr;
        const env = Math.pow(p, 1.45) * (1 - Math.max(0, (p - 0.94) / 0.06));
        return (lp * 0.6 + Math.sin(phase) * 0.25) * env;
      }, 3030);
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
      return createBufferFromGenerator(2.0, sr, (t, _i, rand) => {
        hiss = hiss * 0.8 + rand() * 0.2;
        const popTrigger = Math.abs(rand()) > 0.996 ? rand() * 0.85 : 0;
        const fade = Math.min(1, t * 12) * Math.min(1, (2.0 - t) * 12);
        return (hiss * 0.08 + popTrigger * 0.5) * fade;
      }, 5150);
    },
  },

  // Guitar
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

  // Beats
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
      // 4 beats in 2.0 sec (0, 0.5, 1.0, 1.5)
      for (let b = 0; b < 4; b++) {
        const startIdx = Math.floor(b * 0.5 * sr);
        let phase = 0;
        for (let j = 0; j < Math.floor(0.32 * sr) && startIdx + j < len; j++) {
          const lt = j / sr;
          const freq = 48 + 125 * Math.exp(-lt * 42);
          phase += (2 * Math.PI * freq) / sr;
          out[startIdx + j] += Math.sin(phase) * Math.exp(-lt * 10) * 0.65;
        }
        // Off-beat open hat (+0.25s)
        const hatIdx = Math.floor((b * 0.5 + 0.25) * sr);
        let prev = 0;
        for (let j = 0; j < Math.floor(0.18 * sr) && hatIdx + j < len; j++) {
          const lt = j / sr;
          const n = rand();
          const hp = n - prev * 0.84;
          prev = n;
          out[hatIdx + j] += hp * Math.exp(-lt * 19) * 0.28;
        }
        // Clap on beats 2 & 4 (b === 1 || b === 3)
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
        const s = Math.floor((h * 0.5) * beatSec * sr);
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
