import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Power,
  RotateCcw,
  Shuffle,
  Sliders,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  AutomationParamId,
  EQEffect,
  EQExtraBand,
  EQExtraBandType,
  EffectSlotId,
  InstrumentKind,
  InstrumentParams,
  MAX_EXTRA_EQ_BANDS,
  MasterEffectSlotId,
  MasterEffects,
  ReverbEffect,
  ReverseEffect,
  ReverseMode,
  ReverseSyncDivision,
  Track,
  TrackEffects,
} from '../types/daw';
import {
  createDefaultEffects,
  createDefaultMasterEffects,
  createDefaultReverseEffect,
  INSTRUMENT_LABELS,
  INSTRUMENT_PRESETS,
} from '../data/presets';
import { audioEngine } from '../audio/engine';
import { Knob } from './Knob';
import { UserPresetButton } from './UserPresetButton';
import { InstrumentPanel } from './InstrumentPanel';

interface EffectsRackProps {
  target: 'track' | 'master';
  track: Track | null;
  master: MasterEffects;
  masterWaveform?: number[];
  bpm?: number;
  octave?: number;
  activeNotes?: Set<number>;
  onOctaveChange?: (oct: number) => void;
  onUpdateInstrument?: (trackId: string, patch: Partial<InstrumentParams>) => void;
  onSelectInstrumentKind?: (trackId: string, kind: InstrumentKind) => void;
  onApplyPreset?: (trackId: string, preset: InstrumentParams) => void;
  onNoteOn?: (pitch: number) => void;
  onNoteOff?: (pitch: number) => void;
  onSelectTarget: (t: 'track' | 'master') => void;
  onUpdateTrackEffects: (trackId: string, effects: TrackEffects) => void;
  onUpdateMasterEffects: (patch: Partial<MasterEffects>) => void;
  onToggleExternalVst?: (trackId: string, enabled: boolean) => void;
  onRemoveExternalVst?: (trackId: string) => void;
  onDropExternalPlugin?: (plugin: HexaExternalPlugin, trackId: string) => void;
  onSetExternalVstParam?: (trackId: string, paramId: number, value: number) => void;
  onOpenExternalVstEditor?: (trackId: string) => void;
  onCloseExternalVstEditor?: (trackId: string) => void;
  openingVstEditorTrackIds?: Set<string>;
  openVstEditorTrackIds?: Set<string>;
  onAddAutomation?: (trackId: string, param: AutomationParamId, currentNorm: number) => void;
  onNotify?: (msg: string) => void;
}

type BuiltinBandId = 'low' | 'mid' | 'high';
type EqBandId = string;

const TRACK_FX_MENU: { id: EffectSlotId; label: string; desc: string; color: string }[] = [
  { id: 'eq', label: 'Parametric EQ', desc: 'Up to 8 bands + live spectrum', color: '#32a8c2' },
  { id: 'drive', label: 'Warm Drive', desc: 'Soft tape saturation', color: '#e09f3e' },
  { id: 'compressor', label: 'Compressor', desc: 'Dynamics + live GR meter', color: '#34b37e' },
  { id: 'delay', label: 'Echo Delay', desc: 'Filtered feedback taps', color: '#5b8af0' },
  { id: 'reverb', label: 'Room Reverb', desc: 'Detailed algorithmic space', color: '#8b7be8' },
  { id: 'reverse', label: 'Reverse FX', desc: 'Backward grain & tape swell', color: '#d475a2' },
];

const MASTER_FX_MENU: { id: MasterEffectSlotId; label: string; desc: string; color: string }[] = [
  { id: 'eq', label: 'Master EQ', desc: 'Up to 8 bands + live spectrum', color: '#32a8c2' },
  { id: 'compressor', label: 'Limiter / Glue', desc: 'Bus dynamics + live GR meter', color: '#34b37e' },
  { id: 'reverb', label: 'Bus Reverb', desc: 'Detailed stereo room glue', color: '#8b7be8' },
];

const EXTRA_BAND_COLORS = ['#34b37e', '#e06a5a', '#5b8af0', '#d475a2', '#a3be5b'];
const SMART_FREQ_SPOTS = [250, 2400, 520, 4200, 720, 11500, 180, 1600];

const EXTRA_TYPE_LABELS: { value: EQExtraBandType; label: string }[] = [
  { value: 'peaking', label: 'Peak Bell' },
  { value: 'lowshelf', label: 'Low Shelf' },
  { value: 'highshelf', label: 'High Shelf' },
  { value: 'highpass', label: 'HPF Cut' },
  { value: 'lowpass', label: 'LPF Cut' },
];

const EQ_PRESETS: { name: string; patch: Partial<EQEffect> }[] = [
  {
    name: 'Flat',
    patch: { low: 0, mid: 0, high: 0, lowFreq: 120, lowType: 'lowshelf', midFreq: 1000, midQ: 0.9, highFreq: 6000, highType: 'highshelf', outputGain: 0, presetName: 'Flat', extraBands: [] },
  },
  {
    name: 'Warm Bass',
    patch: { low: 4.5, mid: -1.5, high: -2.0, lowFreq: 95, lowType: 'lowshelf', midFreq: 420, midQ: 1.1, highFreq: 5500, highType: 'highshelf', presetName: 'Warm Bass', extraBands: [] },
  },
  {
    name: 'Vocal Air',
    patch: { low: 0, mid: 2.0, high: 4.0, lowFreq: 85, lowType: 'highpass', midFreq: 2600, midQ: 1.2, highFreq: 8500, highType: 'highshelf', presetName: 'Vocal Air', extraBands: [] },
  },
  {
    name: 'Sub Cut',
    patch: { low: 0, mid: 0, high: 0, lowFreq: 110, lowType: 'highpass', midFreq: 1000, midQ: 0.9, highFreq: 6500, highType: 'highshelf', presetName: 'Sub Cut', extraBands: [] },
  },
  {
    name: 'Bright',
    patch: { low: -1.0, mid: 1.0, high: 4.5, lowFreq: 120, lowType: 'lowshelf', midFreq: 3200, midQ: 0.8, highFreq: 7000, highType: 'highshelf', presetName: 'Bright', extraBands: [] },
  },
  {
    name: 'Lo-Fi Radio',
    patch: { low: 0, mid: 3.5, high: 0, lowFreq: 320, lowType: 'highpass', midFreq: 1450, midQ: 1.6, highFreq: 3200, highType: 'lowpass', presetName: 'Lo-Fi Radio', extraBands: [] },
  },
];

const REVERB_PRESETS: { name: string; patch: Partial<ReverbEffect> }[] = [
  { name: 'Room', patch: { presetName: 'Room', decay: 1.2, preDelay: 12, size: 0.42, damping: 6800, lowCut: 160, earlyLevel: 0.62, width: 0.78, mix: 0.2 } },
  { name: 'Plate', patch: { presetName: 'Plate', decay: 2.2, preDelay: 22, size: 0.58, damping: 9200, lowCut: 220, earlyLevel: 0.48, width: 0.96, mix: 0.26 } },
  { name: 'Chamber', patch: { presetName: 'Chamber', decay: 2.6, preDelay: 28, size: 0.68, damping: 5400, lowCut: 140, earlyLevel: 0.55, width: 0.88, mix: 0.28 } },
  { name: 'Hall', patch: { presetName: 'Hall', decay: 3.8, preDelay: 38, size: 0.85, damping: 4600, lowCut: 120, earlyLevel: 0.35, width: 0.95, mix: 0.32 } },
  { name: 'Cathedral', patch: { presetName: 'Cathedral', decay: 5.4, preDelay: 55, size: 0.98, damping: 3800, lowCut: 180, earlyLevel: 0.28, width: 1.0, mix: 0.38 } },
];

const DRIVE_PRESETS: { name: string; amount: number }[] = [
  { name: 'Subtle', amount: 0.14 },
  { name: 'Tape Warm', amount: 0.32 },
  { name: 'Tube Grit', amount: 0.52 },
  { name: 'Crunch', amount: 0.74 },
  { name: 'Heavy', amount: 0.92 },
];

const COMP_PRESETS: { name: string; threshold: number; ratio: number; makeup: number }[] = [
  { name: 'Gentle', threshold: -14, ratio: 2, makeup: 1 },
  { name: 'Vocal Level', threshold: -20, ratio: 3.5, makeup: 3 },
  { name: 'Drum Punch', threshold: -18, ratio: 4.5, makeup: 2.5 },
  { name: 'Bus Glue', threshold: -12, ratio: 2.5, makeup: 1.5 },
  { name: 'Smash', threshold: -30, ratio: 8, makeup: 6 },
];

const MASTER_COMP_PRESETS: { name: string; threshold: number; ratio: number }[] = [
  { name: 'Transparent', threshold: -8, ratio: 2 },
  { name: 'Bus Glue', threshold: -12, ratio: 2.5 },
  { name: 'Broadcast', threshold: -16, ratio: 4 },
  { name: 'Loud Master', threshold: -10, ratio: 8 },
];

const DELAY_SYNC_OPTIONS: { id: string; label: string; beats: number }[] = [
  { id: '1/16', label: '1/16', beats: 0.25 },
  { id: '1/8', label: '1/8', beats: 0.5 },
  { id: '1/8d', label: '1/8D', beats: 0.75 },
  { id: '1/4', label: '1/4', beats: 1 },
  { id: '1/4d', label: '1/4D', beats: 1.5 },
  { id: '1/2', label: '1/2', beats: 2 },
];

const DELAY_PRESETS: { name: string; time: number; feedback: number; mix: number }[] = [
  { name: 'Slapback', time: 0.11, feedback: 0.16, mix: 0.24 },
  { name: 'Short 1/8', time: 0.25, feedback: 0.3, mix: 0.22 },
  { name: 'Quarter', time: 0.5, feedback: 0.34, mix: 0.24 },
  { name: 'Dub Echo', time: 0.375, feedback: 0.62, mix: 0.36 },
  { name: 'Ambient', time: 0.68, feedback: 0.52, mix: 0.34 },
];

const SLOT_SHORT_LABELS: Record<string, string> = {
  eq: 'EQ',
  drive: 'Drive',
  compressor: 'Comp',
  delay: 'Delay',
  reverb: 'Reverb',
  reverse: 'Reverse',
};

function computeSyncDelaySec(beats: number, bpm: number): number {
  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const raw = (60 / safeBpm) * beats;
  return Math.max(0.05, Math.min(1.0, Math.round(raw * 1000) / 1000));
}

function getMatchingDelaySync(timeSec: number, bpm: number): string | null {
  for (const opt of DELAY_SYNC_OPTIONS) {
    const target = computeSyncDelaySec(opt.beats, bpm);
    if (Math.abs(timeSec - target) < 0.012) return opt.label;
  }
  return null;
}

function mutateInstrumentParams(inst: InstrumentParams): Partial<InstrumentParams> {
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  const jitter = (base: number, span: number, min: number, max: number) =>
    clamp(base + (Math.random() * 2 - 1) * span, min, max);

  if (inst.kind === 'drum-kit') {
    return {
      tone: Number(jitter(inst.tone, 0.25, 0.1, 0.95).toFixed(2)),
      decay: Number(jitter(inst.decay, 0.18, 0.08, 0.72).toFixed(2)),
      cutoff: Math.round(jitter(inst.cutoff, 2600, 1400, 12000) / 100) * 100,
      drive: Number(jitter(inst.drive, 0.22, 0, 0.75).toFixed(2)),
    };
  }
  return {
    cutoff: Math.round(jitter(inst.cutoff, 1800, 260, 9200) / 40) * 40,
    resonance: Number(jitter(inst.resonance, 2.2, 0.6, 8.2).toFixed(1)),
    attack: Number(jitter(inst.attack, 0.09, 0.004, 0.85).toFixed(3)),
    decay: Number(jitter(inst.decay, 0.24, 0.04, 1.3).toFixed(2)),
    sustain: Number(jitter(inst.sustain, 0.28, 0.08, 0.95).toFixed(2)),
    release: Number(jitter(inst.release, 0.35, 0.05, 1.9).toFixed(2)),
    drive: Number(jitter(inst.drive, 0.18, 0, 0.7).toFixed(2)),
    detune: Math.round(jitter(inst.detune, 8, 0, 28)),
    tone: Number(jitter(inst.tone, 0.22, 0.1, 0.95).toFixed(2)),
  };
}

const EQ_MIN_FREQ = 20;
const EQ_MAX_FREQ = 20000;
const EQ_MIN_DB = -12;
const EQ_MAX_DB = 12;

function freqToNorm(freq: number): number {
  const f = Math.max(EQ_MIN_FREQ, Math.min(EQ_MAX_FREQ, freq));
  return (Math.log10(f) - Math.log10(EQ_MIN_FREQ)) / (Math.log10(EQ_MAX_FREQ) - Math.log10(EQ_MIN_FREQ));
}

function normToFreq(norm: number): number {
  const t = Math.max(0, Math.min(1, norm));
  const minLog = Math.log10(EQ_MIN_FREQ);
  const maxLog = Math.log10(EQ_MAX_FREQ);
  return Math.round(Math.pow(10, minLog + t * (maxLog - minLog)));
}

function formatHz(freq: number): string {
  if (freq >= 1000) return `${(freq / 1000).toFixed(freq >= 10000 ? 1 : 2).replace(/\.?0+$/, '')}k`;
  return `${Math.round(freq)}`;
}

// Accurate RBJ biquad magnitude response (in dB) at frequency f for sampleRate 48kHz
function biquadDbAt(
  type: 'lowshelf' | 'highshelf' | 'peaking' | 'highpass' | 'lowpass',
  f: number,
  f0: number,
  dbGain: number,
  q: number,
  sr = 48000
): number {
  const w0 = (2 * Math.PI * f0) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const A = Math.pow(10, dbGain / 40);
  const alpha = sinw0 / (2 * Math.max(0.2, q));

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosw0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const s = 2 * Math.sqrt(A) * (sinw0 / 2) * Math.SQRT2;
    b0 = A * ((A + 1) - (A - 1) * cosw0 + s);
    b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
    b2 = A * ((A + 1) - (A - 1) * cosw0 - s);
    a0 = (A + 1) + (A - 1) * cosw0 + s;
    a1 = -2 * ((A - 1) + (A + 1) * cosw0);
    a2 = (A + 1) + (A - 1) * cosw0 - s;
  } else if (type === 'highshelf') {
    const s = 2 * Math.sqrt(A) * (sinw0 / 2) * Math.SQRT2;
    b0 = A * ((A + 1) + (A - 1) * cosw0 + s);
    b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
    b2 = A * ((A + 1) + (A - 1) * cosw0 - s);
    a0 = (A + 1) - (A - 1) * cosw0 + s;
    a1 = 2 * ((A - 1) - (A + 1) * cosw0);
    a2 = (A + 1) - (A - 1) * cosw0 - s;
  } else if (type === 'highpass') {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else if (type === 'lowpass') {
    b0 = (1 - cosw0) / 2;
    b1 = 1 - cosw0;
    b2 = (1 - cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  }

  const w = (2 * Math.PI * f) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2w = Math.cos(2 * w);
  const s2w = Math.sin(2 * w);

  const numRe = b0 + b1 * cw + b2 * c2w;
  const numIm = -b1 * sw - b2 * s2w;
  const denRe = a0 + a1 * cw + a2 * c2w;
  const denIm = -a1 * sw - a2 * s2w;

  const mag2 = (numRe * numRe + numIm * numIm) / Math.max(1e-12, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-8, mag2));
}

function pickSmartFrequency(existingFreqs: number[]): number {
  let best = SMART_FREQ_SPOTS[0];
  let bestDist = -1;
  for (const candidate of SMART_FREQ_SPOTS) {
    const cNorm = freqToNorm(candidate);
    let minD = Infinity;
    for (const f of existingFreqs) {
      minD = Math.min(minD, Math.abs(cNorm - freqToNorm(f)));
    }
    if (minD > bestDist) {
      bestDist = minD;
      best = candidate;
    }
  }
  return best;
}

function buildEqPaths(
  eq: EQEffect,
  activeBandId: EqBandId,
  width: number,
  height: number,
  samples = 96,
  padY = 6
) {
  const lowFreq = eq.lowFreq ?? 120;
  const lowType = eq.lowType ?? 'lowshelf';
  const midFreq = eq.midFreq ?? 1000;
  const midQ = eq.midQ ?? 0.9;
  const highFreq = eq.highFreq ?? 6000;
  const highType = eq.highType ?? 'highshelf';
  const extras = eq.extraBands ?? [];

  const dbToY = (db: number) => {
    const clamped = Math.max(-16, Math.min(16, db));
    return height / 2 - (clamped / 16) * (height / 2 - padY);
  };

  const linePts: string[] = [];
  const activePts: string[] = [];
  const lowPts: string[] = [];
  const midPts: string[] = [];
  const highPts: string[] = [];
  const extraPtsMap: string[][] = extras.map(() => []);

  const activeExtra = extras.find((b) => b.id === activeBandId) ?? null;

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const f = Math.pow(10, Math.log10(EQ_MIN_FREQ) + t * (Math.log10(EQ_MAX_FREQ) - Math.log10(EQ_MIN_FREQ)));
    const lowDb = biquadDbAt(lowType, f, lowFreq, eq.low, 0.707);
    const midDb = biquadDbAt('peaking', f, midFreq, eq.mid, midQ);
    const highDb = biquadDbAt(highType, f, highFreq, eq.high, 0.707);

    const xStr = (t * width).toFixed(1);
    const prefix = i === 0 ? 'M' : 'L';
    lowPts.push(`${prefix} ${xStr} ${dbToY(lowDb).toFixed(1)}`);
    midPts.push(`${prefix} ${xStr} ${dbToY(midDb).toFixed(1)}`);
    highPts.push(`${prefix} ${xStr} ${dbToY(highDb).toFixed(1)}`);

    let extraSum = 0;
    let activeBandDb = 0;

    if (activeBandId === 'low') activeBandDb = lowDb;
    else if (activeBandId === 'mid') activeBandDb = midDb;
    else if (activeBandId === 'high') activeBandDb = highDb;

    for (let j = 0; j < extras.length; j++) {
      const eb = extras[j];
      const ebDb = eb.enabled ? biquadDbAt(eb.type, f, eb.freq, eb.gain, eb.q) : 0;
      extraPtsMap[j].push(`${prefix} ${xStr} ${dbToY(ebDb).toFixed(1)}`);
      if (!eb.enabled) continue;
      extraSum += ebDb;
      if (activeExtra && eb.id === activeExtra.id) {
        activeBandDb = ebDb;
      }
    }

    const db = lowDb + midDb + highDb + extraSum;
    linePts.push(`${prefix} ${xStr} ${dbToY(db).toFixed(1)}`);
    activePts.push(`${prefix} ${xStr} ${dbToY(activeBandDb).toFixed(1)}`);
  }

  const line = linePts.join(' ');
  const fill = `${line} L ${width} ${height / 2} L 0 ${height / 2} Z`;
  const activeLine = activePts.join(' ');
  const activeFill = `${activeLine} L ${width} ${height / 2} L 0 ${height / 2} Z`;

  const perBandLines: { id: string; d: string; enabled: boolean }[] = [
    { id: 'low', d: lowPts.join(' '), enabled: true },
    { id: 'mid', d: midPts.join(' '), enabled: true },
    { id: 'high', d: highPts.join(' '), enabled: true },
    ...extras.map((eb, idx) => ({ id: eb.id, d: extraPtsMap[idx].join(' '), enabled: eb.enabled })),
  ];

  return {
    line,
    fill,
    activeFill,
    perBandLines,
    lowPos: { x: freqToNorm(lowFreq) * width, y: dbToY(lowType === 'highpass' ? 0 : eq.low) },
    midPos: { x: freqToNorm(midFreq) * width, y: dbToY(eq.mid) },
    highPos: { x: freqToNorm(highFreq) * width, y: dbToY(highType === 'lowpass' ? 0 : eq.high) },
    extraPositions: extras.map((eb) => {
      const isCut = eb.type === 'highpass' || eb.type === 'lowpass';
      return {
        id: eb.id,
        x: freqToNorm(eb.freq) * width,
        y: dbToY(isCut ? 0 : eb.gain),
      };
    }),
  };
}

// Live logarithmic FFT spectrum analyzer rendered behind the Parametric EQ curve
const EqSpectrumCanvas: React.FC<{
  target: 'track' | 'master';
  trackId: string | null;
  accentColor: string;
  expanded?: boolean;
}> = ({ target, trackId, accentColor, expanded = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fftBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(512)));
  const smoothRef = useRef<Float32Array>(new Float32Array(128));

  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.clientWidth || 420;
        const h = canvas.clientHeight || 96;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const { active, sampleRate } = audioEngine.getSpectrumData(target, trackId, fftBufRef.current);
          const bins = fftBufRef.current;
          const binCount = bins.length;
          const cols = expanded ? 128 : 88;
          const smooth = smoothRef.current;
          let maxEnergy = 0;

          const minLog = Math.log10(EQ_MIN_FREQ);
          const maxLog = Math.log10(EQ_MAX_FREQ);
          const nyquist = sampleRate / 2;

          for (let i = 0; i < cols; i++) {
            const t = i / (cols - 1);
            const f = Math.pow(10, minLog + t * (maxLog - minLog));
            const exactBin = (f / nyquist) * binCount;
            let raw = 0;
            if (active) {
              const b0 = Math.max(0, Math.min(binCount - 1, Math.floor(exactBin)));
              const b1 = Math.max(0, Math.min(binCount - 1, b0 + 1));
              const frac = exactBin - Math.floor(exactBin);
              // Interpolate cleanly across low/mid bins
              const v = bins[b0] * (1 - frac) + bins[b1] * frac;
              raw = Math.min(1, (v / 255) * 1.18);
            }
            const prev = smooth[i] || 0;
            smooth[i] = raw > prev ? prev * 0.35 + raw * 0.65 : prev * 0.88;
            if (smooth[i] > maxEnergy) maxEnergy = smooth[i];
          }

          if (maxEnergy > 0.008) {
            const resolvedColor =
              accentColor.startsWith('var(')
                ? getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#32a8c2'
                : accentColor;

            ctx.beginPath();
            ctx.moveTo(0, h);
            for (let i = 0; i < cols; i++) {
              const x = (i / (cols - 1)) * w;
              const y = h - Math.pow(smooth[i], 0.92) * (h - 6);
              if (i === 0) ctx.lineTo(x, y);
              else {
                const prevX = ((i - 1) / (cols - 1)) * w;
                const midX = (prevX + x) * 0.5;
                ctx.quadraticCurveTo(prevX, h - Math.pow(smooth[i - 1], 0.92) * (h - 6), midX, (y + h - Math.pow(smooth[i - 1], 0.92) * (h - 6)) * 0.5);
              }
            }
            ctx.lineTo(w, h - Math.pow(smooth[cols - 1], 0.92) * (h - 6));
            ctx.lineTo(w, h);
            ctx.closePath();

            const grad = ctx.createLinearGradient(0, 0, 0, h);
            grad.addColorStop(0, `${resolvedColor}55`);
            grad.addColorStop(0.55, `${resolvedColor}22`);
            grad.addColorStop(1, `${resolvedColor}05`);
            ctx.fillStyle = grad;
            ctx.fill();

            ctx.beginPath();
            for (let i = 0; i < cols; i++) {
              const x = (i / (cols - 1)) * w;
              const y = h - Math.pow(smooth[i], 0.92) * (h - 6);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = `${resolvedColor}88`;
            ctx.lineWidth = expanded ? 1.4 : 1.05;
            ctx.stroke();
          }
        }
      }
      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [target, trackId, accentColor, expanded]);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 w-full h-full pointer-events-none"
    />
  );
};

interface ParametricEqModuleProps {
  title: string;
  target: 'track' | 'master';
  trackId: string | null;
  eq: EQEffect;
  accentColor: string;
  showTrim?: boolean;
  automatedParams?: Set<AutomationParamId>;
  onAddAutomation?: (param: AutomationParamId, currentNorm: number) => void;
  onChange: (patch: Partial<EQEffect>) => void;
  onRemove: () => void;
}

const ParametricEqModule: React.FC<ParametricEqModuleProps> = ({
  title,
  target,
  trackId,
  eq,
  accentColor,
  showTrim = false,
  automatedParams,
  onAddAutomation,
  onChange,
  onRemove,
}) => {
  const [activeBand, setActiveBand] = useState<EqBandId>('mid');
  const [draggingBand, setDraggingBand] = useState<EqBandId | null>(null);
  const [isBig, setIsBig] = useState(false);
  const [hoverCoord, setHoverCoord] = useState<{ x: number; y: number; freq: number; db: number } | null>(null);
  const compactSvgRef = useRef<SVGSVGElement | null>(null);
  const bigSvgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!isBig) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsBig(false);
        setHoverCoord(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBig]);

  const W = 420;
  const H = 96;
  const BIG_W = 880;
  const BIG_H = 310;
  const lowFreq = eq.lowFreq ?? 120;
  const lowType = eq.lowType ?? 'lowshelf';
  const midFreq = eq.midFreq ?? 1000;
  const midQ = eq.midQ ?? 0.9;
  const highFreq = eq.highFreq ?? 6000;
  const highType = eq.highType ?? 'highshelf';
  const trim = eq.outputGain ?? 0;
  const extras = eq.extraBands ?? [];

  const isBuiltin = (id: string): id is BuiltinBandId => id === 'low' || id === 'mid' || id === 'high';
  const activeExtra = !isBuiltin(activeBand) ? extras.find((b) => b.id === activeBand) ?? null : null;
  const resolvedActiveBand: EqBandId = isBuiltin(activeBand) || activeExtra ? activeBand : 'mid';
  const resolvedExtra = !isBuiltin(resolvedActiveBand) ? activeExtra : null;

  const totalBands = 3 + extras.length;
  const canAddMore = extras.length < MAX_EXTRA_EQ_BANDS;

  const getBandColor = (id: EqBandId): string => {
    if (id === 'low') return '#e8984c';
    if (id === 'mid') return accentColor;
    if (id === 'high') return '#8b7be8';
    const idx = extras.findIndex((b) => b.id === id);
    return EXTRA_BAND_COLORS[(idx >= 0 ? idx : 0) % EXTRA_BAND_COLORS.length];
  };

  const paths = buildEqPaths(eq, resolvedActiveBand, W, H);
  const bigPaths = isBig ? buildEqPaths(eq, resolvedActiveBand, BIG_W, BIG_H, 192, 16) : null;

  const updateExtraBand = (id: string, patch: Partial<EQExtraBand>) => {
    const next = extras.map((b) => (b.id === id ? { ...b, ...patch } : b));
    onChange({ extraBands: next, presetName: 'Custom' });
  };

  const addExtraBand = (freq?: number, gain = 0) => {
    if (!canAddMore) return;
    const usedFreqs = [lowFreq, midFreq, highFreq, ...extras.map((b) => b.freq)];
    const targetFreq = Math.max(25, Math.min(18000, Math.round(freq ?? pickSmartFrequency(usedFreqs))));
    const clampedGain = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, Number(gain.toFixed(1))));
    const newBand: EQExtraBand = {
      id: `eqb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      enabled: true,
      type: 'peaking',
      freq: targetFreq,
      gain: Math.abs(clampedGain) < 0.35 ? 0 : clampedGain,
      q: 1.5,
    };
    onChange({ extraBands: [...extras, newBand], presetName: 'Custom' });
    setActiveBand(newBand.id);
  };

  const removeExtraBand = (id: string) => {
    const next = extras.filter((b) => b.id !== id);
    onChange({ extraBands: next, presetName: 'Custom' });
    if (activeBand === id) setActiveBand('mid');
    if (draggingBand === id) setDraggingBand(null);
  };

  const pointerToFreqGain = (clientX: number, clientY: number, svgEl: SVGSVGElement | null) => {
    if (!svgEl) return null;
    const rect = svgEl.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    const rawFreq = normToFreq(nx);
    const rawDb = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, Number(((0.5 - ny) * 32).toFixed(1))));
    const snappedDb = Math.abs(rawDb) < 0.35 ? 0 : rawDb;
    return { nx, ny, rawFreq, rawDb, snappedDb };
  };

  const applyPointerToBand = (band: EqBandId, clientX: number, clientY: number, svgEl: SVGSVGElement | null) => {
    const pt = pointerToFreqGain(clientX, clientY, svgEl);
    if (!pt) return;
    const { rawFreq, snappedDb } = pt;

    if (band === 'low') {
      const f = Math.max(30, Math.min(450, rawFreq));
      onChange(
        lowType === 'highpass'
          ? { lowFreq: f, presetName: 'Custom' }
          : { lowFreq: f, low: snappedDb, presetName: 'Custom' }
      );
    } else if (band === 'mid') {
      const f = Math.max(180, Math.min(7500, rawFreq));
      onChange({ midFreq: f, mid: snappedDb, presetName: 'Custom' });
    } else if (band === 'high') {
      const f = Math.max(1800, Math.min(16000, rawFreq));
      onChange(
        highType === 'lowpass'
          ? { highFreq: f, presetName: 'Custom' }
          : { highFreq: f, high: snappedDb, presetName: 'Custom' }
      );
    } else {
      const eb = extras.find((b) => b.id === band);
      if (!eb) return;
      const f = Math.max(25, Math.min(18000, rawFreq));
      const isCut = eb.type === 'highpass' || eb.type === 'lowpass';
      updateExtraBand(band, isCut ? { freq: f } : { freq: f, gain: snappedDb });
    }
  };

  const activeFreq = resolvedExtra
    ? resolvedExtra.freq
    : resolvedActiveBand === 'low'
    ? lowFreq
    : resolvedActiveBand === 'mid'
    ? midFreq
    : highFreq;

  const activeGain = resolvedExtra
    ? resolvedExtra.gain
    : resolvedActiveBand === 'low'
    ? eq.low
    : resolvedActiveBand === 'mid'
    ? eq.mid
    : eq.high;

  const activeIsCut = resolvedExtra
    ? resolvedExtra.type === 'highpass' || resolvedExtra.type === 'lowpass'
    : (resolvedActiveBand === 'low' && lowType === 'highpass') ||
      (resolvedActiveBand === 'high' && highType === 'lowpass');

  const activeQ = resolvedExtra ? resolvedExtra.q : midQ;
  const activeColor = getBandColor(resolvedActiveBand);
  const showQKnob = resolvedActiveBand === 'mid' || resolvedExtra !== null;
  const activeGainDisabled = !eq.enabled || activeIsCut || (resolvedExtra !== null && !resolvedExtra.enabled);
  const activeCtrlDisabled = !eq.enabled || (resolvedExtra !== null && !resolvedExtra.enabled);

  const gridFreqs = [50, 100, 250, 500, 1000, 2500, 5000, 10000];
  const bigGridFreqs = [25, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 7000, 10000, 15000, 20000];
  const bigMajorFreqs = new Set([30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);
  const bigDbLevels = [-12, -9, -6, -3, 0, 3, 6, 9, 12];

  const activeMinFreq = resolvedExtra ? 25 : resolvedActiveBand === 'low' ? 30 : resolvedActiveBand === 'mid' ? 180 : 1800;
  const activeMaxFreq = resolvedExtra ? 18000 : resolvedActiveBand === 'low' ? 450 : resolvedActiveBand === 'mid' ? 7500 : 16000;
  const activeStepFreq = resolvedExtra ? 10 : resolvedActiveBand === 'low' ? 5 : resolvedActiveBand === 'mid' ? 10 : 50;
  const activeDefaultFreq = resolvedExtra ? 1000 : resolvedActiveBand === 'low' ? 120 : resolvedActiveBand === 'mid' ? 1000 : 6000;

  const setActiveFreq = (val: number) => {
    const clamped = Math.max(activeMinFreq, Math.min(activeMaxFreq, val));
    if (resolvedExtra) updateExtraBand(resolvedExtra.id, { freq: Math.round(clamped) });
    else {
      onChange(
        resolvedActiveBand === 'low'
          ? { lowFreq: Math.round(clamped), presetName: 'Custom' }
          : resolvedActiveBand === 'mid'
          ? { midFreq: Math.round(clamped), presetName: 'Custom' }
          : { highFreq: Math.round(clamped), presetName: 'Custom' }
      );
    }
  };

  const setActiveGain = (val: number) => {
    const clamped = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, Number(val.toFixed(1))));
    if (resolvedExtra) updateExtraBand(resolvedExtra.id, { gain: clamped });
    else {
      onChange(
        resolvedActiveBand === 'low'
          ? { low: clamped, presetName: 'Custom' }
          : resolvedActiveBand === 'mid'
          ? { mid: clamped, presetName: 'Custom' }
          : { high: clamped, presetName: 'Custom' }
      );
    }
  };

  const setActiveQ = (val: number) => {
    const maxQ = resolvedExtra ? 10.0 : 8.0;
    const clamped = Math.max(0.3, Math.min(maxQ, Number(val.toFixed(2))));
    if (resolvedExtra) updateExtraBand(resolvedExtra.id, { q: clamped });
    else onChange({ midQ: clamped, presetName: 'Custom' });
  };

  const getDragReadout = (id: EqBandId) => {
    if (id === 'low') {
      return `L · ${formatHz(lowFreq)}Hz${lowType === 'highpass' ? ' · HPF' : ` · ${eq.low > 0 ? '+' : ''}${eq.low.toFixed(1)}dB`}`;
    }
    if (id === 'mid') {
      return `M · ${formatHz(midFreq)}Hz · ${eq.mid > 0 ? '+' : ''}${eq.mid.toFixed(1)}dB · Q ${midQ.toFixed(1)}`;
    }
    if (id === 'high') {
      return `H · ${formatHz(highFreq)}Hz${highType === 'lowpass' ? ' · LPF' : ` · ${eq.high > 0 ? '+' : ''}${eq.high.toFixed(1)}dB`}`;
    }
    const idx = extras.findIndex((b) => b.id === id);
    const eb = extras[idx];
    if (!eb) return '';
    const isCut = eb.type === 'highpass' || eb.type === 'lowpass';
    return `${idx + 4} · ${formatHz(eb.freq)}Hz${isCut ? ` · ${eb.type === 'highpass' ? 'HPF' : 'LPF'}` : ` · ${eb.gain > 0 ? '+' : ''}${eb.gain.toFixed(1)}dB`} · Q ${eb.q.toFixed(1)}`;
  };

  const renderEqCanvas = (expanded: boolean) => {
    const width = expanded ? BIG_W : W;
    const height = expanded ? BIG_H : H;
    const padY = expanded ? 16 : 6;
    const curPaths = expanded && bigPaths ? bigPaths : paths;
    const refObj = expanded ? bigSvgRef : compactSvgRef;
    const curGridFreqs = expanded ? bigGridFreqs : gridFreqs;
    const curDbLevels = expanded ? bigDbLevels : [-12, -6, 0, 6, 12];

    const dotItems = [
      { id: 'low' as const, label: 'L', pos: curPaths.lowPos, isExtra: false, enabled: true },
      { id: 'mid' as const, label: 'M', pos: curPaths.midPos, isExtra: false, enabled: true },
      { id: 'high' as const, label: 'H', pos: curPaths.highPos, isExtra: false, enabled: true },
      ...curPaths.extraPositions.map((ep, idx) => ({
        id: ep.id,
        label: `${idx + 4}`,
        pos: { x: ep.x, y: ep.y },
        isExtra: true,
        enabled: extras[idx]?.enabled ?? true,
      })),
    ];

    return (
      <div
        className={`relative rounded-md border overflow-hidden select-none ${expanded ? '' : 'my-1.5'}`}
        style={{
          backgroundColor: 'var(--bg-sunken)',
          borderColor: 'var(--border-subtle)',
          opacity: eq.enabled ? 1 : 0.45,
        }}
      >
        {/* Live FFT spectrum analyzer behind the EQ curve */}
        <EqSpectrumCanvas target={target} trackId={trackId} accentColor={accentColor} expanded={expanded} />

        <svg
          ref={refObj}
          width="100%"
          height={expanded ? undefined : height}
          viewBox={`0 0 ${width} ${height}`}
          className={`relative z-10 block w-full touch-none ${expanded ? 'h-auto max-h-[52vh]' : ''}`}
          style={{ cursor: expanded ? (draggingBand ? 'grabbing' : 'crosshair') : 'zoom-in' }}
          onDoubleClick={() => {
            setHoverCoord(null);
            setIsBig((prev) => !prev);
          }}
          onPointerMove={(e) => {
            if (expanded) {
              const pt = pointerToFreqGain(e.clientX, e.clientY, refObj.current);
              if (pt) {
                setHoverCoord({ x: pt.nx * width, y: pt.ny * height, freq: pt.rawFreq, db: pt.rawDb });
              }
            }
            if (!draggingBand || !eq.enabled) return;
            applyPointerToBand(draggingBand, e.clientX, e.clientY, refObj.current);
          }}
          onPointerLeave={() => {
            if (expanded) setHoverCoord(null);
          }}
          onPointerUp={() => setDraggingBand(null)}
          onPointerCancel={() => setDraggingBand(null)}
          onWheel={(e) => {
            if (!eq.enabled) return;
            if (resolvedActiveBand === 'mid') {
              e.preventDefault();
              const delta = e.deltaY > 0 ? -0.18 : 0.18;
              onChange({ midQ: Math.max(0.3, Math.min(8, Number((midQ + delta).toFixed(2)))), presetName: 'Custom' });
            } else if (resolvedExtra && resolvedExtra.enabled) {
              e.preventDefault();
              const delta = e.deltaY > 0 ? -0.2 : 0.2;
              updateExtraBand(resolvedExtra.id, {
                q: Math.max(0.3, Math.min(10, Number((resolvedExtra.q + delta).toFixed(2)))),
              });
            }
          }}
        >
          {curGridFreqs.map((gf) => {
            const x = freqToNorm(gf) * width;
            const isMajor = !expanded || bigMajorFreqs.has(gf);
            return (
              <g key={gf}>
                <line
                  x1={x}
                  y1={0}
                  x2={x}
                  y2={height}
                  stroke={isMajor ? 'var(--border-strong)' : 'var(--border-subtle)'}
                  strokeWidth={isMajor ? (expanded ? 0.8 : 0.7) : 0.5}
                  opacity={isMajor ? (expanded ? 0.5 : 0.55) : 0.3}
                />
                {isMajor && (
                  <text
                    x={Math.min(width - (expanded ? 22 : 14), x + 3)}
                    y={height - (expanded ? 6 : 3)}
                    fontSize={expanded ? '10' : '7.5'}
                    fontFamily="monospace"
                    fill="var(--text-muted)"
                    opacity={0.85}
                  >
                    {formatHz(gf)}
                  </text>
                )}
              </g>
            );
          })}

          {curDbLevels.map((db) => {
            const y = height / 2 - (db / 16) * (height / 2 - padY);
            const isZero = db === 0;
            const isMajor = Math.abs(db) % 6 === 0;
            return (
              <g key={db}>
                <line
                  x1={0}
                  y1={y}
                  x2={width}
                  y2={y}
                  stroke={isZero ? 'var(--border-strong)' : 'var(--border-subtle)'}
                  strokeWidth={isZero ? (expanded ? 1.2 : 1) : 0.6}
                  strokeDasharray={isZero ? undefined : expanded && isMajor ? '4 4' : '2 3'}
                  opacity={isZero ? 0.85 : isMajor ? 0.55 : 0.3}
                />
                {expanded && isMajor && (
                  <text
                    x={6}
                    y={y - 3}
                    fontSize="9.5"
                    fontFamily="monospace"
                    fill="var(--text-muted)"
                    opacity={isZero ? 0.95 : 0.75}
                  >
                    {db > 0 ? `+${db}` : db} dB
                  </text>
                )}
              </g>
            );
          })}

          {expanded && hoverCoord && !draggingBand && (
            <g pointerEvents="none" opacity={0.45}>
              <line x1={hoverCoord.x} y1={0} x2={hoverCoord.x} y2={height} stroke="var(--text-secondary)" strokeWidth={0.8} strokeDasharray="3 3" />
              <line x1={0} y1={hoverCoord.y} x2={width} y2={hoverCoord.y} stroke="var(--text-secondary)" strokeWidth={0.8} strokeDasharray="3 3" />
            </g>
          )}

          {expanded && eq.enabled && curPaths.perBandLines.map((pl) => {
            if (!pl.enabled) return null;
            const isAct = pl.id === resolvedActiveBand;
            return (
              <path
                key={pl.id}
                d={pl.d}
                fill="none"
                stroke={getBandColor(pl.id)}
                strokeWidth={isAct ? 1.6 : 1}
                opacity={isAct ? 0.85 : 0.35}
                pointerEvents="none"
              />
            );
          })}

          {eq.enabled && (
            <path
              d={curPaths.activeFill}
              fill={`color-mix(in srgb, ${activeColor} ${expanded ? '18%' : '14%'}, transparent)`}
              pointerEvents="none"
            />
          )}

          <path
            d={curPaths.fill}
            fill={eq.enabled ? `color-mix(in srgb, ${accentColor} 10%, transparent)` : 'rgba(150,150,150,0.06)'}
            pointerEvents="none"
          />
          <path
            d={curPaths.line}
            fill="none"
            stroke={eq.enabled ? accentColor : 'var(--text-muted)'}
            strokeWidth={expanded ? 2.6 : 2}
            strokeLinejoin="round"
            pointerEvents="none"
            style={eq.enabled ? { filter: `drop-shadow(0 0 ${expanded ? 7 : 4}px ${accentColor}66)` } : undefined}
          />

          {dotItems.map(({ id, label, pos, isExtra, enabled }) => {
            const isActive = resolvedActiveBand === id;
            const c = getBandColor(id);
            const rHalo = expanded ? 16 : 11;
            const rDot = expanded ? (isActive ? 10.5 : 8.5) : (isActive ? 7.5 : 6.2);
            return (
              <g
                key={id}
                style={{ cursor: eq.enabled ? 'grab' : 'default', opacity: enabled ? 1 : 0.45 }}
                onPointerDown={(e) => {
                  if (!eq.enabled) return;
                  e.stopPropagation();
                  (refObj.current as Element | null)?.setPointerCapture?.(e.pointerId);
                  setActiveBand(id);
                  setDraggingBand(id);
                  applyPointerToBand(id, e.clientX, e.clientY, refObj.current);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!eq.enabled) return;
                  if (id === 'low') onChange({ low: 0, lowFreq: 120, presetName: 'Custom' });
                  else if (id === 'mid') onChange({ mid: 0, midFreq: 1000, midQ: 0.9, presetName: 'Custom' });
                  else if (id === 'high') onChange({ high: 0, highFreq: 6000, presetName: 'Custom' });
                  else removeExtraBand(id);
                }}
                onContextMenu={(e) => {
                  if (!isExtra) return;
                  e.preventDefault();
                  e.stopPropagation();
                  removeExtraBand(id);
                }}
              >
                {isActive && (
                  <circle cx={pos.x} cy={pos.y} r={rHalo} fill={c} opacity={0.22} />
                )}
                <circle
                  cx={pos.x}
                  cy={pos.y}
                  r={rDot}
                  fill="var(--bg-surface)"
                  stroke={c}
                  strokeWidth={expanded ? (isActive ? 2.6 : 2) : (isActive ? 2.2 : 1.7)}
                />
                <text
                  x={pos.x}
                  y={pos.y + (expanded ? 3.5 : 2.7)}
                  textAnchor="middle"
                  fontSize={expanded ? '10' : '7.5'}
                  fontWeight="700"
                  fontFamily="monospace"
                  fill="var(--text-primary)"
                  pointerEvents="none"
                >
                  {label}
                </text>
              </g>
            );
          })}
        </svg>

        {draggingBand ? (
          <div
            className="absolute z-20 top-1.5 right-1.5 px-1.5 py-0.5 rounded font-mono text-[10px] pointer-events-none border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
              borderColor: getBandColor(draggingBand),
              color: 'var(--text-primary)',
            }}
          >
            {getDragReadout(draggingBand)}
          </div>
        ) : expanded && hoverCoord ? (
          <div
            className="absolute z-20 top-2 right-2 px-2 py-0.5 rounded font-mono text-[10.5px] pointer-events-none border tabular-nums"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-surface) 90%, transparent)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {formatHz(hoverCoord.freq)}Hz · {hoverCoord.db > 0 ? '+' : ''}{hoverCoord.db.toFixed(1)}dB
          </div>
        ) : !expanded ? (
          <div
            className="absolute z-20 bottom-1 right-1.5 text-[8.5px] font-mono pointer-events-none opacity-55"
            style={{ color: 'var(--text-muted)' }}
          >
            2× click to expand
          </div>
        ) : null}
      </div>
    );
  };

  const renderHeaderControls = (expanded: boolean) => (
    <div className="flex items-center gap-1.5 shrink-0">
      <select
        value={eq.presetName || 'Custom'}
        onChange={(e) => {
          const found = EQ_PRESETS.find((p) => p.name === e.target.value);
          if (found) {
            onChange(found.patch);
            if (!isBuiltin(activeBand)) setActiveBand('mid');
          }
        }}
        className={`rounded border outline-none cursor-pointer font-mono ${expanded ? 'px-2 py-1 text-[11px]' : 'px-1.5 py-0.5 text-[10px]'}`}
        style={{
          backgroundColor: 'var(--bg-sunken)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
        aria-label="EQ Preset"
      >
        {EQ_PRESETS.map((p) => (
          <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
            {p.name}
          </option>
        ))}
        <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
          Custom
        </option>
      </select>

      <UserPresetButton<Partial<EQEffect>>
        scope="effect"
        category="eq"
        label="Save"
        accent={accentColor}
        compact
        getCurrentData={() => ({ ...eq })}
        onLoadData={(data, name) => onChange({ ...data, presetName: name })}
      />

      <button
        onClick={() => onChange({ enabled: !eq.enabled })}
        className={`flex items-center gap-1 rounded font-semibold transition-colors cursor-pointer ${expanded ? 'px-2 py-1 text-[11px]' : 'px-1.5 py-0.5 text-[10px]'}`}
        style={{
          backgroundColor: eq.enabled ? `color-mix(in srgb, ${accentColor} 18%, transparent)` : 'var(--bg-sunken)',
          color: eq.enabled ? accentColor : 'var(--text-muted)',
        }}
        title={`${eq.enabled ? 'Bypass' : 'Enable'} ${title}`}
      >
        <Power size={expanded ? 12 : 10} />
        <span>{eq.enabled ? 'On' : 'Off'}</span>
      </button>

      {expanded ? (
        <button
          onClick={() => {
            setHoverCoord(null);
            setIsBig(false);
          }}
          className="flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
          title="Exit Big Mode (Esc)"
        >
          <Minimize2 size={12} />
          <span>Done</span>
        </button>
      ) : (
        <button
          onClick={onRemove}
          className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
          title={`Remove ${title}`}
        >
          <X size={12} />
        </button>
      )}
    </div>
  );

  const renderBandStrip = (expanded: boolean) => (
    <div className={`flex flex-col gap-1.5 shrink-0 ${expanded ? 'w-[240px]' : 'w-[196px]'}`}>
      <div className="flex items-center gap-[3px]">
        {(['low', 'mid', 'high'] as BuiltinBandId[]).map((b) => {
          const active = resolvedActiveBand === b;
          const c = getBandColor(b);
          return (
            <button
              key={b}
              onClick={() => setActiveBand(b)}
              className={`${expanded ? 'w-[25px] h-[25px] text-[10.5px]' : 'w-[20px] h-[20px] text-[9px]'} rounded border font-mono font-semibold uppercase cursor-pointer transition-colors`}
              style={{
                backgroundColor: active ? `color-mix(in srgb, ${c} 22%, var(--bg-sunken))` : 'var(--bg-sunken)',
                borderColor: active ? c : 'var(--border-subtle)',
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {b[0]}
            </button>
          );
        })}
        {extras.map((eb, idx) => {
          const active = resolvedActiveBand === eb.id;
          const c = getBandColor(eb.id);
          return (
            <button
              key={eb.id}
              onClick={() => setActiveBand(eb.id)}
              className={`${expanded ? 'w-[25px] h-[25px] text-[10.5px]' : 'w-[20px] h-[20px] text-[9px]'} rounded border font-mono font-semibold cursor-pointer transition-colors`}
              style={{
                backgroundColor: active ? `color-mix(in srgb, ${c} 22%, var(--bg-sunken))` : 'var(--bg-sunken)',
                borderColor: active ? c : 'var(--border-subtle)',
                color: active ? 'var(--text-primary)' : eb.enabled ? 'var(--text-secondary)' : 'var(--text-muted)',
                opacity: eb.enabled ? 1 : 0.5,
              }}
              title={`Band ${idx + 4} (${formatHz(eb.freq)}Hz)`}
            >
              {idx + 4}
            </button>
          );
        })}
        {canAddMore && (
          <button
            onClick={() => addExtraBand()}
            disabled={!eq.enabled}
            className={`${expanded ? 'w-[25px] h-[25px]' : 'w-[20px] h-[20px]'} flex items-center justify-center rounded border border-dashed text-[10px] cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-hover)]`}
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--text-muted)',
              backgroundColor: 'var(--bg-sunken)',
            }}
            title={`Add EQ dot (${totalBands}/${3 + MAX_EXTRA_EQ_BANDS})`}
          >
            <Plus size={expanded ? 12 : 10} />
          </button>
        )}
      </div>

      {resolvedExtra ? (
        <div className="flex items-center gap-1">
          <select
            value={resolvedExtra.type}
            onChange={(e) =>
              updateExtraBand(resolvedExtra.id, { type: e.target.value as EQExtraBandType })
            }
            disabled={!eq.enabled}
            className={`flex-1 min-w-0 rounded border font-mono outline-none cursor-pointer disabled:opacity-40 ${expanded ? 'px-1.5 py-1 text-[10.5px]' : 'px-1 py-0.5 text-[9.5px]'}`}
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: activeColor,
              color: 'var(--text-secondary)',
            }}
            aria-label="Extra band filter type"
          >
            {EXTRA_TYPE_LABELS.map((opt) => (
              <option key={opt.value} value={opt.value} style={{ backgroundColor: 'var(--bg-surface)' }}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            onClick={() => updateExtraBand(resolvedExtra.id, { enabled: !resolvedExtra.enabled })}
            disabled={!eq.enabled}
            className={`${expanded ? 'p-1.5' : 'p-0.5'} rounded border cursor-pointer disabled:opacity-40`}
            style={{
              backgroundColor: resolvedExtra.enabled ? `color-mix(in srgb, ${activeColor} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
              borderColor: resolvedExtra.enabled ? activeColor : 'var(--border-subtle)',
              color: resolvedExtra.enabled ? activeColor : 'var(--text-muted)',
            }}
            title={resolvedExtra.enabled ? 'Bypass this dot' : 'Enable this dot'}
          >
            <Power size={expanded ? 12 : 10} />
          </button>
          <button
            onClick={() => removeExtraBand(resolvedExtra.id)}
            className={`${expanded ? 'p-1.5' : 'p-0.5'} rounded border cursor-pointer hover:text-rose-400 hover:border-rose-500/50`}
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
            title="Remove this EQ dot"
          >
            <Trash2 size={expanded ? 12 : 10} />
          </button>
        </div>
      ) : resolvedActiveBand === 'low' ? (
        <button
          onClick={() =>
            onChange({ lowType: lowType === 'lowshelf' ? 'highpass' : 'lowshelf', presetName: 'Custom' })
          }
          className={`rounded border font-mono cursor-pointer transition-colors ${expanded ? 'py-1 text-[10.5px]' : 'py-0.5 text-[9.5px]'}`}
          style={{
            backgroundColor: lowType === 'highpass' ? 'rgba(232,152,76,0.16)' : 'var(--bg-sunken)',
            borderColor: lowType === 'highpass' ? '#e8984c' : 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          {lowType === 'highpass' ? 'Mode: HPF Cut' : 'Mode: Low Shelf'}
        </button>
      ) : resolvedActiveBand === 'high' ? (
        <button
          onClick={() =>
            onChange({ highType: highType === 'highshelf' ? 'lowpass' : 'highshelf', presetName: 'Custom' })
          }
          className={`rounded border font-mono cursor-pointer transition-colors ${expanded ? 'py-1 text-[10.5px]' : 'py-0.5 text-[9.5px]'}`}
          style={{
            backgroundColor: highType === 'lowpass' ? 'rgba(139,123,232,0.16)' : 'var(--bg-sunken)',
            borderColor: highType === 'lowpass' ? '#8b7be8' : 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          {highType === 'lowpass' ? 'Mode: LPF Cut' : 'Mode: High Shelf'}
        </button>
      ) : (
        <div
          className={`text-center rounded border font-mono ${expanded ? 'py-1 text-[10.5px]' : 'py-0.5 text-[9.5px]'}`}
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)', backgroundColor: 'var(--bg-sunken)' }}
        >
          Peak Bell
        </div>
      )}
    </div>
  );

  const renderKnobs = (expanded: boolean) => {
    const knobSize = expanded ? 46 : 36;
    return (
      <div className={`flex items-center justify-end flex-1 ${expanded ? 'gap-5' : 'gap-2.5'}`}>
        <div className="flex flex-col items-center gap-1">
          <Knob
            label="Freq"
            value={activeFreq}
            min={activeMinFreq}
            max={activeMaxFreq}
            step={activeStepFreq}
            size={knobSize}
            defaultValue={activeDefaultFreq}
            disabled={activeCtrlDisabled}
            color={activeColor}
            formatValue={(v) => `${formatHz(v)}Hz`}
            onChange={setActiveFreq}
            automationParam={
              !resolvedExtra
                ? resolvedActiveBand === 'low'
                  ? 'fx.eq.lowFreq'
                  : resolvedActiveBand === 'mid'
                  ? 'fx.eq.midFreq'
                  : 'fx.eq.highFreq'
                : undefined
            }
            hasAutomation={
              !resolvedExtra &&
              automatedParams?.has(
                resolvedActiveBand === 'low'
                  ? 'fx.eq.lowFreq'
                  : resolvedActiveBand === 'mid'
                  ? 'fx.eq.midFreq'
                  : 'fx.eq.highFreq'
              )
            }
            onAddAutomation={target === 'track' ? onAddAutomation : undefined}
          />
          {expanded && (
            <input
              type="number"
              min={activeMinFreq}
              max={activeMaxFreq}
              step={activeStepFreq}
              value={Math.round(activeFreq)}
              disabled={activeCtrlDisabled}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setActiveFreq(n);
              }}
              className="w-[68px] text-center rounded border px-1 py-0.5 text-[10.5px] font-mono tabular-nums outline-none disabled:opacity-40"
              style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              aria-label="Frequency Hz"
            />
          )}
        </div>

        <div className="flex flex-col items-center gap-1">
          <Knob
            label="Gain"
            value={activeGain}
            min={EQ_MIN_DB}
            max={EQ_MAX_DB}
            step={expanded ? 0.1 : 0.5}
            size={knobSize}
            defaultValue={0}
            bipolar
            disabled={activeGainDisabled}
            color={activeColor}
            formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
            onChange={setActiveGain}
            automationParam={
              !resolvedExtra
                ? resolvedActiveBand === 'low'
                  ? 'fx.eq.low'
                  : resolvedActiveBand === 'mid'
                  ? 'fx.eq.mid'
                  : 'fx.eq.high'
                : undefined
            }
            hasAutomation={
              !resolvedExtra &&
              automatedParams?.has(
                resolvedActiveBand === 'low'
                  ? 'fx.eq.low'
                  : resolvedActiveBand === 'mid'
                  ? 'fx.eq.mid'
                  : 'fx.eq.high'
              )
            }
            onAddAutomation={target === 'track' ? onAddAutomation : undefined}
          />
          {expanded && (
            <input
              type="number"
              min={EQ_MIN_DB}
              max={EQ_MAX_DB}
              step={0.1}
              value={Number(activeGain.toFixed(1))}
              disabled={activeGainDisabled}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setActiveGain(n);
              }}
              className="w-[64px] text-center rounded border px-1 py-0.5 text-[10.5px] font-mono tabular-nums outline-none disabled:opacity-40"
              style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              aria-label="Gain dB"
            />
          )}
        </div>

        {showQKnob && (
          <div className="flex flex-col items-center gap-1">
            <Knob
              label="Q"
              value={activeQ}
              min={0.3}
              max={resolvedExtra ? 10.0 : 8.0}
              step={expanded ? 0.05 : 0.1}
              size={knobSize}
              defaultValue={resolvedExtra ? 1.5 : 0.9}
              disabled={activeCtrlDisabled}
              color={activeColor}
              formatValue={(v) => v.toFixed(expanded ? 2 : 1)}
              onChange={setActiveQ}
              automationParam={!resolvedExtra ? 'fx.eq.midQ' : undefined}
              hasAutomation={!resolvedExtra && automatedParams?.has('fx.eq.midQ')}
              onAddAutomation={target === 'track' ? onAddAutomation : undefined}
            />
            {expanded && (
              <input
                type="number"
                min={0.3}
                max={resolvedExtra ? 10.0 : 8.0}
                step={0.1}
                value={Number(activeQ.toFixed(2))}
                disabled={activeCtrlDisabled}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) setActiveQ(n);
                }}
                className="w-[58px] text-center rounded border px-1 py-0.5 text-[10.5px] font-mono tabular-nums outline-none disabled:opacity-40"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                aria-label="Q factor"
              />
            )}
          </div>
        )}

        {showTrim && (
          <div className="flex flex-col items-center gap-1">
            <Knob
              label="Trim"
              value={trim}
              min={-12}
              max={12}
              step={expanded ? 0.1 : 0.5}
              size={knobSize}
              defaultValue={0}
              bipolar
              disabled={!eq.enabled}
              color="var(--text-secondary)"
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
              onChange={(val) => onChange({ outputGain: val })}
              automationParam="fx.eq.outputGain"
              hasAutomation={automatedParams?.has('fx.eq.outputGain')}
              onAddAutomation={target === 'track' ? onAddAutomation : undefined}
            />
            {expanded && (
              <input
                type="number"
                min={-12}
                max={12}
                step={0.1}
                value={Number(trim.toFixed(1))}
                disabled={!eq.enabled}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) onChange({ outputGain: Math.max(-12, Math.min(12, Number(n.toFixed(1)))) });
                }}
                className="w-[60px] text-center rounded border px-1 py-0.5 text-[10.5px] font-mono tabular-nums outline-none disabled:opacity-40"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                aria-label="Output trim dB"
              />
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div
        className="relative flex flex-col justify-between p-2.5 rounded-lg border w-[488px] shrink-0 overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: eq.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
        }}
      >
        <div
          className="absolute inset-x-0 top-0 h-[2px] transition-opacity"
          style={{ backgroundColor: accentColor, opacity: eq.enabled ? 0.9 : 0.15 }}
        />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor: eq.enabled ? accentColor : 'var(--border-strong)',
                boxShadow: eq.enabled ? `0 0 8px ${accentColor}` : 'none',
              }}
            />
            <span className="text-[11.5px] font-semibold tracking-tight whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
              {title}
            </span>
            <span
              className="text-[9.5px] font-mono tabular-nums px-1 rounded border"
              style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sunken)' }}
            >
              {totalBands}/{3 + MAX_EXTRA_EQ_BANDS}
            </span>
          </div>
          {renderHeaderControls(false)}
        </div>

        {renderEqCanvas(false)}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {renderBandStrip(false)}
          {renderKnobs(false)}
        </div>
      </div>

      {isBig &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
            onClick={() => {
              setHoverCoord(null);
              setIsBig(false);
            }}
          >
            <div
              className="relative flex flex-col gap-3 w-[92vw] max-w-[960px] p-4 rounded-xl border shadow-2xl overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="absolute inset-x-0 top-0 h-[2.5px]"
                style={{ backgroundColor: accentColor, opacity: eq.enabled ? 0.95 : 0.2 }}
              />
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{
                      backgroundColor: eq.enabled ? accentColor : 'var(--border-strong)',
                      boxShadow: eq.enabled ? `0 0 10px ${accentColor}` : 'none',
                    }}
                  />
                  <span className="text-[14px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                    {title}
                  </span>
                  <span
                    className="text-[10.5px] font-mono tabular-nums px-1.5 py-0.5 rounded border"
                    style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sunken)' }}
                  >
                    {totalBands}/{3 + MAX_EXTRA_EQ_BANDS} bands
                  </span>
                  <span className="hidden sm:inline text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    · Double-click graph to exit · Scroll on dot for Q · Right-click extra dot to remove
                  </span>
                </div>
                {renderHeaderControls(true)}
              </div>

              {renderEqCanvas(true)}

              <div
                className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {renderBandStrip(true)}
                {renderKnobs(true)}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

// Drive Waveshaper curve visualizer
const DriveCurveViz: React.FC<{ amount: number; color: string; enabled: boolean }> = ({ amount, color, enabled }) => {
  const k = Math.max(0.01, amount) * 28;
  const pts: string[] = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const x = t * 2 - 1;
    const y = ((1 + k) * x) / (1 + k * Math.abs(x));
    pts.push(`${i === 0 ? 'M' : 'L'} ${(t * 116).toFixed(1)} ${(28 - y * 22).toFixed(1)}`);
  }
  const curveLabel = amount < 0.25 ? 'Soft Clip' : amount < 0.5 ? 'Tape Sat' : amount < 0.78 ? 'Tube Drive' : 'Hard Sat';
  return (
    <div
      className="relative rounded-md border overflow-hidden"
      style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', opacity: enabled ? 1 : 0.4 }}
    >
      <svg width="100%" height={68} viewBox="0 0 116 56" className="block">
        <line x1={0} y1={28} x2={116} y2={28} stroke="var(--border-subtle)" strokeWidth={0.8} strokeDasharray="2 3" />
        <line x1={58} y1={0} x2={58} y2={56} stroke="var(--border-subtle)" strokeWidth={0.8} strokeDasharray="2 3" />
        <line x1={0} y1={50} x2={116} y2={6} stroke="var(--border-strong)" strokeWidth={0.8} opacity={0.45} />
        <path d={pts.join(' ')} fill="none" stroke={enabled ? color : 'var(--text-muted)'} strokeWidth={2} strokeLinecap="round" />
      </svg>
      <div className="absolute top-1 inset-x-1.5 flex items-center justify-between text-[8.5px] font-mono tabular-nums pointer-events-none" style={{ color: 'var(--text-muted)' }}>
        <span>{curveLabel}</span>
        <span>{Math.round(amount * 100)}%</span>
      </div>
    </div>
  );
};

// Live Compressor visualizer: knee curve + scrolling gain-reduction history + live vertical GR bar
const CompLiveViz: React.FC<{
  target: 'track' | 'master';
  trackId: string | null;
  threshold: number;
  ratio: number;
  color: string;
  enabled: boolean;
}> = ({ target, trackId, threshold, ratio, color, enabled }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const grHistoryRef = useRef<Float32Array>(new Float32Array(72));
  const smoothGrRef = useRef(0);
  const [grReadout, setGrReadout] = useState(0);
  const lastReadoutRef = useRef(0);

  useEffect(() => {
    let rafId = 0;
    let tick = 0;
    const render = (now: number) => {
      const rawGr = enabled ? audioEngine.getCompressorReduction(target, trackId) : 0; // <= 0 dB
      const clampedGr = Math.max(-24, Math.min(0, rawGr));
      const absGr = -clampedGr;
      smoothGrRef.current = absGr > smoothGrRef.current
        ? smoothGrRef.current * 0.25 + absGr * 0.75
        : smoothGrRef.current * 0.88 + absGr * 0.12;

      if (tick++ % 2 === 0) {
        const hist = grHistoryRef.current;
        hist.copyWithin(0, 1);
        hist[hist.length - 1] = smoothGrRef.current;
      }

      if (now - lastReadoutRef.current > 80) {
        lastReadoutRef.current = now;
        setGrReadout(smoothGrRef.current);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.clientWidth || 236;
        const h = canvas.clientHeight || 74;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const resolved = color.startsWith('var(')
            ? getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#34b37e'
            : color;

          // Layout: [Knee curve 80px] [gap 8px] [Scrolling GR trace flex] [gap 6px] [GR meter 14px]
          const curveW = 82;
          const meterW = 12;
          const histX = curveW + 8;
          const histW = Math.max(40, w - histX - meterW - 10);
          const meterX = histX + histW + 6;
          const minDb = -48;

          // --- Left: Transfer Knee Curve ---
          const toX = (db: number) => 4 + ((db - minDb) / -minDb) * (curveW - 8);
          const toY = (db: number) => h - 5 - ((db - minDb) / -minDb) * (h - 10);
          const outAt0 = threshold + (0 - threshold) / Math.max(1, ratio);

          ctx.strokeStyle = 'rgba(150,160,175,0.22)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(toX(minDb), toY(minDb));
          ctx.lineTo(toX(0), toY(0));
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.strokeStyle = enabled ? resolved : '#666';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(toX(minDb), toY(minDb));
          ctx.lineTo(toX(threshold), toY(threshold));
          ctx.lineTo(toX(0), toY(outAt0));
          ctx.stroke();

          // Knee anchor
          ctx.fillStyle = '#181c22';
          ctx.strokeStyle = enabled ? resolved : '#666';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(toX(threshold), toY(threshold), 2.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Active compression operating dot riding the curve above threshold
          if (enabled && smoothGrRef.current > 0.15) {
            const inputOver = (smoothGrRef.current * ratio) / Math.max(0.1, ratio - 1);
            const activeIn = Math.min(0, threshold + inputOver);
            const activeOut = Math.min(0, activeIn - smoothGrRef.current);
            const dx = toX(activeIn);
            const dy = toY(activeOut);
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.arc(dx, dy, 4.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1;
            ctx.stroke();
          }

          // Divider
          ctx.strokeStyle = 'rgba(150,160,175,0.18)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(curveW + 3, 5);
          ctx.lineTo(curveW + 3, h - 5);
          ctx.stroke();

          // --- Middle: Scrolling Gain Reduction History ---
          const hist = grHistoryRef.current;
          const grScale = 18; // full scale = -18 dB reduction
          ctx.strokeStyle = 'rgba(150,160,175,0.18)';
          ctx.setLineDash([2, 3]);
          for (const mark of [6, 12]) {
            const my = 6 + (mark / grScale) * (h - 12);
            ctx.beginPath();
            ctx.moveTo(histX, my);
            ctx.lineTo(histX + histW, my);
            ctx.stroke();
          }
          ctx.setLineDash([]);

          ctx.strokeStyle = 'rgba(200,210,220,0.35)';
          ctx.beginPath();
          ctx.moveTo(histX, 6);
          ctx.lineTo(histX + histW, 6);
          ctx.stroke();

          const grad = ctx.createLinearGradient(0, 6, 0, h - 6);
          grad.addColorStop(0, 'rgba(245,158,11,0.55)');
          grad.addColorStop(1, 'rgba(239,68,68,0.15)');

          ctx.beginPath();
          ctx.moveTo(histX, 6);
          for (let i = 0; i < hist.length; i++) {
            const px = histX + (i / (hist.length - 1)) * histW;
            const py = 6 + Math.min(1, hist[i] / grScale) * (h - 12);
            ctx.lineTo(px, py);
          }
          ctx.lineTo(histX + histW, 6);
          ctx.closePath();
          ctx.fillStyle = enabled ? grad : 'rgba(120,120,120,0.1)';
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i < hist.length; i++) {
            const px = histX + (i / (hist.length - 1)) * histW;
            const py = 6 + Math.min(1, hist[i] / grScale) * (h - 12);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.strokeStyle = enabled ? '#f59e0b' : '#666';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.font = '8px monospace';
          ctx.fillStyle = 'rgba(170,180,190,0.65)';
          ctx.fillText('GR', histX + 2, h - 4);

          // --- Right: Live Vertical Gain Reduction Bar ---
          ctx.fillStyle = 'rgba(0,0,0,0.32)';
          ctx.fillRect(meterX, 6, meterW, h - 12);
          const barFrac = Math.min(1, smoothGrRef.current / grScale);
          if (enabled && barFrac > 0.005) {
            const barH = barFrac * (h - 12);
            const mGrad = ctx.createLinearGradient(0, 6, 0, h - 6);
            mGrad.addColorStop(0, '#f59e0b');
            mGrad.addColorStop(1, '#ef4444');
            ctx.fillStyle = mGrad;
            ctx.fillRect(meterX + 1, 6, meterW - 2, barH);
          }
        }
      }

      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [target, trackId, threshold, ratio, color, enabled]);

  return (
    <div
      className="relative rounded-md border overflow-hidden"
      style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', opacity: enabled ? 1 : 0.45 }}
    >
      <canvas ref={canvasRef} className="block w-full h-[74px]" />
      <div
        className="absolute top-1 left-1.5 font-mono text-[8.5px] pointer-events-none"
        style={{ color: 'var(--text-muted)' }}
      >
        Curve
      </div>
      <div
        className="absolute top-1 right-5 font-mono text-[8.5px] tabular-nums pointer-events-none"
        style={{ color: grReadout > 0.2 ? '#f59e0b' : 'var(--text-muted)' }}
      >
        {grReadout > 0.15 ? `-${grReadout.toFixed(1)}dB` : '0.0dB'}
      </div>
    </div>
  );
};

// Delay tap visualizer
const DelayTapsViz: React.FC<{
  time: number;
  feedback: number;
  mix: number;
  color: string;
  enabled: boolean;
  syncLabel?: string | null;
}> = ({ time, feedback, mix, color, enabled, syncLabel }) => {
  const bars = 7;
  return (
    <div
      className="relative flex items-end justify-between gap-1 px-2.5 pt-4 pb-1.5 h-[62px] rounded-md border"
      style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', opacity: enabled ? 1 : 0.4 }}
    >
      <div className="absolute top-1 inset-x-2 flex items-center justify-between text-[8.5px] font-mono tabular-nums pointer-events-none" style={{ color: 'var(--text-muted)' }}>
        <span>{syncLabel ? `Sync ${syncLabel}` : 'Free Time'}</span>
        <span>{Math.round(time * 1000)} ms</span>
      </div>
      {Array.from({ length: bars }).map((_, i) => {
        const hPct = i === 0 ? 100 : Math.max(8, Math.pow(feedback, i) * mix * 125);
        const spacing = Math.min(100, Math.round(time * 100));
        return (
          <div key={i} className="flex-1 flex flex-col items-center justify-end h-full" style={{ opacity: i === 0 ? 0.95 : Math.max(0.2, 1 - i * 0.12) }}>
            <div
              className="w-full rounded-t-[2px] transition-all duration-150"
              style={{
                height: `${Math.min(100, hPct)}%`,
                maxWidth: i === 0 ? 8 : Math.max(4, 10 - spacing * 0.03),
                backgroundColor: enabled ? color : 'var(--text-muted)',
              }}
            />
          </div>
        );
      })}
    </div>
  );
};

// Detailed Reverb impulse/envelope/tone visualizer with real-time wet energy bloom
const DetailedReverbViz: React.FC<{
  target: 'track' | 'master';
  trackId: string | null;
  reverb: ReverbEffect;
  color: string;
}> = ({ target, trackId, reverb, color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wetSmoothRef = useRef(0);

  const preDelay = reverb.preDelay ?? 18;
  const decay = reverb.decay || 1.8;
  const size = reverb.size ?? 0.55;
  const damping = reverb.damping ?? 6800;
  const lowCut = reverb.lowCut ?? 160;
  const early = reverb.earlyLevel ?? 0.45;
  const width = reverb.width ?? 0.85;
  const mix = reverb.mix;
  const enabled = reverb.enabled;

  useEffect(() => {
    let rafId = 0;
    const render = () => {
      const liveWet = enabled ? audioEngine.getReverbWetLevel(target, trackId) : 0;
      wetSmoothRef.current = liveWet > wetSmoothRef.current
        ? wetSmoothRef.current * 0.3 + liveWet * 0.7
        : wetSmoothRef.current * 0.9 + liveWet * 0.1;

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.clientWidth || 350;
        const h = canvas.clientHeight || 66;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const resolved = color.startsWith('var(')
            ? getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#8b7be8'
            : color;

          const baseLineY = h - 13; // leave bottom strip for lowCut -> damping tone band
          const drawH = baseLineY - 6;

          // Pre-delay gap region
          const preFrac = Math.min(0.24, (preDelay / 120) * 0.24);
          const preX = Math.max(6, preFrac * w);
          if (preX > 8) {
            ctx.fillStyle = 'rgba(148,163,184,0.12)';
            ctx.fillRect(0, 0, preX, baseLineY);
            ctx.strokeStyle = 'rgba(148,163,184,0.45)';
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(preX, 0);
            ctx.lineTo(preX, baseLineY);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // Early reflection spikes (left/right width offset visualized subtly)
          const tapCount = 6;
          for (let i = 0; i < tapCount; i++) {
            const tapSpan = (0.04 + i * 0.032) * (0.6 + size * 0.65);
            const tx = Math.min(w - 6, preX + tapSpan * w * 0.85);
            const spikeH = early * (0.85 - i * 0.1) * drawH * (0.65 + wetSmoothRef.current * 0.55);
            ctx.strokeStyle = enabled ? resolved : '#666';
            ctx.globalAlpha = 0.65 - i * 0.06;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(tx, baseLineY);
            ctx.lineTo(tx, Math.max(4, baseLineY - spikeH));
            ctx.stroke();
            // Stereo decorrelation ghost spike
            const rx = Math.min(w - 4, tx + width * 3.5);
            ctx.globalAlpha = 0.28;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rx, baseLineY);
            ctx.lineTo(rx, Math.max(4, baseLineY - spikeH * 0.82));
            ctx.stroke();
          }
          ctx.globalAlpha = 1;

          // Exponential decay envelope tail + reactive live wet glow
          const tailW = w - preX;
          const dampNorm = (Math.log10(Math.max(1200, damping)) - Math.log10(1200)) / (Math.log10(18000) - Math.log10(1200));
          const decayRate = Math.max(1.2, 5.2 - (decay / 6.0) * 3.7);
          const bloom = 1 + wetSmoothRef.current * 0.7;

          ctx.beginPath();
          ctx.moveTo(preX, baseLineY);
          const steps = 48;
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = preX + t * tailW;
            const amp = Math.exp(-t * decayRate) * Math.max(0.28, Math.min(1, mix * 1.45)) * Math.min(1, 0.72 * bloom);
            const y = baseLineY - amp * drawH;
            ctx.lineTo(x, Math.max(3, y));
          }
          ctx.lineTo(w, baseLineY);
          ctx.closePath();

          const grad = ctx.createLinearGradient(preX, 0, w, 0);
          const warmTint = dampNorm < 0.45 ? '#e09f3e' : resolved;
          grad.addColorStop(0, enabled ? `${resolved}55` : 'rgba(130,130,130,0.12)');
          grad.addColorStop(0.55, enabled ? `${warmTint}${wetSmoothRef.current > 0.12 ? '48' : '28'}` : 'rgba(130,130,130,0.08)');
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = preX + t * tailW;
            const amp = Math.exp(-t * decayRate) * Math.max(0.28, Math.min(1, mix * 1.45)) * Math.min(1, 0.72 * bloom);
            const y = baseLineY - amp * drawH;
            if (i === 0) ctx.moveTo(x, Math.max(3, y));
            else ctx.lineTo(x, Math.max(3, y));
          }
          ctx.strokeStyle = enabled ? warmTint : '#666';
          ctx.lineWidth = 1.7 + wetSmoothRef.current * 0.8;
          ctx.stroke();

          // Live wet energy shimmer bar on right edge
          if (enabled && wetSmoothRef.current > 0.02) {
            const ew = wetSmoothRef.current * 36;
            ctx.fillStyle = `${resolved}99`;
            ctx.fillRect(w - ew - 4, 5, ew, 3);
          }

          // Bottom Tone Passband Strip (lowCut -> damping across log 20Hz..20kHz)
          ctx.fillStyle = 'rgba(0,0,0,0.28)';
          ctx.fillRect(0, baseLineY, w, h - baseLineY);
          const lcX = freqToNorm(lowCut) * w;
          const dpX = freqToNorm(damping) * w;
          const bandGrad = ctx.createLinearGradient(lcX, 0, dpX, 0);
          bandGrad.addColorStop(0, `${resolved}33`);
          bandGrad.addColorStop(0.5, `${resolved}77`);
          bandGrad.addColorStop(1, `${warmTint}55`);
          ctx.fillStyle = enabled ? bandGrad : 'rgba(130,130,130,0.22)';
          ctx.fillRect(lcX, baseLineY + 3, Math.max(4, dpX - lcX), 6);

          ctx.font = '8px monospace';
          ctx.fillStyle = 'rgba(180,190,205,0.75)';
          ctx.fillText(`PD ${Math.round(preDelay)}ms`, 4, 11);
          ctx.fillText(`ER ${Math.round(early * 100)}%`, Math.min(w - 92, preX + 6), 11);
          ctx.fillText(`W ${Math.round(width * 100)}%`, w - 42, 11);
          ctx.fillText(`${Math.round(lowCut)}–${formatHz(damping)}Hz`, Math.max(4, Math.min(w - 66, lcX + 2)), h - 2);
        }
      }
      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [target, trackId, preDelay, decay, size, damping, lowCut, early, width, mix, enabled, color]);

  return (
    <canvas
      ref={canvasRef}
      className="block w-full h-[66px] rounded-md border"
      style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', opacity: enabled ? 1 : 0.45 }}
    />
  );
};

interface DetailedReverbModuleProps {
  title: string;
  target: 'track' | 'master';
  trackId: string | null;
  reverb: ReverbEffect;
  accentColor: string;
  automatedParams?: Set<AutomationParamId>;
  onAddAutomation?: (param: AutomationParamId, currentNorm: number) => void;
  onChange: (patch: Partial<ReverbEffect>) => void;
  onRemove: () => void;
}

const DetailedReverbModule: React.FC<DetailedReverbModuleProps> = ({
  title,
  target,
  trackId,
  reverb,
  accentColor,
  automatedParams,
  onAddAutomation,
  onChange,
  onRemove,
}) => {
  const preDelay = reverb.preDelay ?? 18;
  const damping = reverb.damping ?? 6800;
  const lowCut = reverb.lowCut ?? 160;
  const size = reverb.size ?? 0.55;
  const width = reverb.width ?? 0.85;
  const earlyLevel = reverb.earlyLevel ?? 0.45;

  const update = (patch: Partial<ReverbEffect>) => onChange({ ...patch, presetName: patch.presetName ?? 'Custom' });

  return (
    <div
      className="relative flex flex-col justify-between p-2.5 rounded-lg border w-[412px] shrink-0 overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: reverb.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
      }}
    >
      <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accentColor, opacity: reverb.enabled ? 0.9 : 0.15 }} />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {title}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <select
            value={reverb.presetName || 'Custom'}
            onChange={(e) => {
              const found = REVERB_PRESETS.find((p) => p.name === e.target.value);
              if (found) onChange(found.patch);
            }}
            className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
            style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            aria-label="Reverb Preset"
          >
            {REVERB_PRESETS.map((p) => (
              <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                {p.name}
              </option>
            ))}
            <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
              Custom
            </option>
          </select>

          <UserPresetButton<Partial<ReverbEffect>>
            scope="effect"
            category="reverb"
            label="Save"
            accent={accentColor}
            compact
            getCurrentData={() => ({ ...reverb })}
            onLoadData={(data, name) => onChange({ ...data, presetName: name })}
          />

          <button
            type="button"
            onClick={() => onChange({ ...REVERB_PRESETS[0].patch, enabled: reverb.enabled })}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title={`Reset ${title} to Room default`}
          >
            <RotateCcw size={11} />
          </button>

          <button
            onClick={() => onChange({ enabled: !reverb.enabled })}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer"
            style={{
              backgroundColor: reverb.enabled ? `color-mix(in srgb, ${accentColor} 18%, transparent)` : 'var(--bg-sunken)',
              color: reverb.enabled ? accentColor : 'var(--text-muted)',
            }}
          >
            <Power size={10} />
            <span>{reverb.enabled ? 'On' : 'Off'}</span>
          </button>

          <button
            onClick={onRemove}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title={`Remove ${title}`}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="my-1.5">
        <DetailedReverbViz target={target} trackId={trackId} reverb={reverb} color={accentColor} />
      </div>

      {/* Detailed 8-parameter knob strip */}
      <div className="flex items-center justify-between gap-1">
        <Knob label="Pre" value={preDelay} min={0} max={120} step={1} size={30} defaultValue={18} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v)}ms`} onChange={(v) => update({ preDelay: v })} automationParam="fx.reverb.preDelay" hasAutomation={automatedParams?.has('fx.reverb.preDelay')} onAddAutomation={target === 'track' ? onAddAutomation : undefined} />
        <Knob label="Decay" value={reverb.decay} min={0.3} max={6.0} step={0.1} size={30} defaultValue={1.8} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${v.toFixed(1)}s`} onChange={(v) => update({ decay: v })} />
        <Knob label="Size" value={size} min={0.2} max={1.0} step={0.01} size={30} defaultValue={0.55} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update({ size: v })} />
        <Knob label="Damp" value={damping} min={1200} max={18000} step={100} size={30} defaultValue={6800} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${formatHz(v)}`} onChange={(v) => update({ damping: v })} automationParam="fx.reverb.damping" hasAutomation={automatedParams?.has('fx.reverb.damping')} onAddAutomation={target === 'track' ? onAddAutomation : undefined} />
        <Knob label="LoCut" value={lowCut} min={20} max={600} step={10} size={30} defaultValue={160} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v)}Hz`} onChange={(v) => update({ lowCut: v })} automationParam="fx.reverb.lowCut" hasAutomation={automatedParams?.has('fx.reverb.lowCut')} onAddAutomation={target === 'track' ? onAddAutomation : undefined} />
        <Knob label="Early" value={earlyLevel} min={0} max={1} step={0.01} size={30} defaultValue={0.45} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update({ earlyLevel: v })} />
        <Knob label="Width" value={width} min={0} max={1} step={0.01} size={30} defaultValue={0.85} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update({ width: v })} />
        <Knob label="Mix" value={reverb.mix} min={0} max={1} step={0.01} size={30} defaultValue={0.24} disabled={!reverb.enabled} color={accentColor} formatValue={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update({ mix: v })} automationParam="fx.reverb.mix" hasAutomation={automatedParams?.has('fx.reverb.mix')} onAddAutomation={target === 'track' ? onAddAutomation : undefined} />
      </div>
    </div>
  );
};

const REVERSE_PRESETS: { name: string; patch: Partial<ReverseEffect> }[] = [
  {
    name: 'Backspin Quarter',
    patch: { presetName: 'Backspin Quarter', mode: 'reverse', syncDivision: '1/4', windowMs: 500, crossfade: 0.16, feedback: 0.22, tone: 12000, mix: 0.5 },
  },
  {
    name: 'Lush Tape Swell',
    patch: { presetName: 'Lush Tape Swell', mode: 'swell', syncDivision: '1/2', windowMs: 900, crossfade: 0.42, feedback: 0.46, tone: 6400, mix: 0.65 },
  },
  {
    name: 'Ping-Pong Glitch',
    patch: { presetName: 'Ping-Pong Glitch', mode: 'pingpong', syncDivision: '1/8', windowMs: 250, crossfade: 0.09, feedback: 0.38, tone: 14500, mix: 0.58 },
  },
  {
    name: 'Ambient Cloud',
    patch: { presetName: 'Ambient Cloud', mode: 'swell', syncDivision: '1bar', windowMs: 1400, crossfade: 0.48, feedback: 0.62, tone: 4200, mix: 0.72 },
  },
];

const ReverseGrainViz: React.FC<{
  reverse: ReverseEffect;
  color: string;
}> = ({ reverse, color }) => {
  const width = 260;
  const height = 54;
  const bars = 26;
  const activeColor = '#d475a2';
  const strokeColor = reverse.enabled ? color || activeColor : 'var(--text-muted)';

  return (
    <div
      className="relative rounded border overflow-hidden select-none"
      style={{
        height,
        backgroundColor: 'var(--bg-sunken)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full block">
        <line x1={0} y1={height / 2} x2={width} y2={height / 2} stroke="var(--border-subtle)" strokeWidth={0.8} />
        {Array.from({ length: bars }, (_, idx) => {
          const p = idx / (bars - 1);
          const x = 10 + p * (width - 20);
          // Reverse envelope profile
          const fade = Math.max(0.05, Math.min(0.48, reverse.crossfade));
          let env = 1;
          if (reverse.mode === 'swell') {
            env = Math.pow(p, 1.75) * (p > 1 - Math.max(0.06, fade) ? (1 - p) / Math.max(0.06, fade) : 1);
          } else {
            if (p < fade) env = 0.5 * (1 - Math.cos((Math.PI * p) / fade));
            else if (p > 1 - fade) env = 0.5 * (1 - Math.cos((Math.PI * (1 - p)) / fade));
          }
          const bounceMod = reverse.mode === 'pingpong' ? (idx % 2 === 0 ? 1 : 0.62) : 1;
          const amp = (4 + env * 19 * bounceMod) * (0.35 + reverse.mix * 0.65);
          return (
            <line
              key={idx}
              x1={x}
              y1={height / 2 - amp}
              x2={x}
              y2={height / 2 + amp}
              stroke={strokeColor}
              strokeWidth={4}
              strokeLinecap="round"
              opacity={reverse.enabled ? 0.25 + env * 0.72 : 0.28}
            />
          );
        })}
        {/* Backward play arrow indicator */}
        <path
          d={`M ${width - 14} 11 L 14 11 M 20 7 L 13 11 L 20 15`}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={reverse.enabled ? 0.85 : 0.35}
        />
      </svg>
      <div
        className="absolute bottom-1 right-1.5 font-mono text-[8.5px] uppercase tracking-wider pointer-events-none"
        style={{ color: 'var(--text-muted)' }}
      >
        {reverse.mode === 'pingpong' ? 'PING-PONG REV' : reverse.mode === 'swell' ? 'SWELL ENV' : 'BACKWARD GRAIN'}
      </div>
    </div>
  );
};

interface ReverseModuleProps {
  reverse: ReverseEffect;
  accentColor: string;
  automatedParams?: Set<AutomationParamId>;
  onAddAutomation?: (param: AutomationParamId, currentNorm: number) => void;
  onChange: (patch: Partial<ReverseEffect>) => void;
  onRemove: () => void;
}

const ReverseModule: React.FC<ReverseModuleProps> = ({
  reverse,
  accentColor,
  automatedParams,
  onAddAutomation,
  onChange,
  onRemove,
}) => {
  const update = (patch: Partial<ReverseEffect>) =>
    onChange({ ...patch, presetName: patch.presetName ?? 'Custom' });

  return (
    <div
      className="relative flex flex-col justify-between p-2.5 rounded-lg border shrink-0 overflow-hidden w-[332px]"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: reverse.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
      }}
    >
      <div
        className="absolute inset-x-0 top-0 h-[2px]"
        style={{ backgroundColor: accentColor, opacity: reverse.enabled ? 0.9 : 0.15 }}
      />

      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
          Reverse FX
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <select
            value={reverse.presetName || 'Custom'}
            onChange={(e) => {
              const found = REVERSE_PRESETS.find((p) => p.name === e.target.value);
              if (found) onChange(found.patch);
            }}
            className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            aria-label="Reverse Preset"
          >
            {REVERSE_PRESETS.map((p) => (
              <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                {p.name}
              </option>
            ))}
            <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
              Custom
            </option>
          </select>

          <UserPresetButton<ReverseEffect>
            scope="effect"
            category="reverse"
            label="Save"
            accent={accentColor}
            compact
            getCurrentData={() => ({ ...reverse })}
            onLoadData={(data) => onChange({ ...data })}
          />

          <button
            type="button"
            onClick={() => onChange({ ...createDefaultReverseEffect(), enabled: reverse.enabled })}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title="Reset Reverse FX"
          >
            <RotateCcw size={11} />
          </button>

          <button
            onClick={() => onChange({ enabled: !reverse.enabled })}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer"
            style={{
              backgroundColor: reverse.enabled ? `color-mix(in srgb, ${accentColor} 18%, transparent)` : 'var(--bg-sunken)',
              color: reverse.enabled ? accentColor : 'var(--text-muted)',
            }}
            title={`${reverse.enabled ? 'Bypass' : 'Enable'} Reverse FX`}
          >
            <Power size={10} />
            <span>{reverse.enabled ? 'On' : 'Off'}</span>
          </button>

          <button
            onClick={onRemove}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title="Remove Reverse FX"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Mode & Tempo Sync Strip */}
      <div className="flex items-center justify-between gap-1.5 my-1">
        <div
          className="flex items-center p-0.5 rounded border text-[9.5px] font-medium"
          style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
        >
          {(
            [
              { id: 'reverse', label: 'Reverse' },
              { id: 'pingpong', label: 'Ping-Pong' },
              { id: 'swell', label: 'Swell' },
            ] as { id: ReverseMode; label: string }[]
          ).map((m) => (
            <button
              key={m.id}
              onClick={() => update({ mode: m.id })}
              className="px-1.5 py-0.5 rounded cursor-pointer transition-colors"
              style={{
                backgroundColor: reverse.mode === m.id ? 'var(--bg-elevated)' : 'transparent',
                color: reverse.mode === m.id ? accentColor : 'var(--text-muted)',
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        <select
          value={reverse.syncDivision}
          onChange={(e) => update({ syncDivision: e.target.value as ReverseSyncDivision })}
          className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
            color: reverse.syncDivision === 'free' ? 'var(--text-secondary)' : accentColor,
          }}
          title="Tempo sync division for grain window"
          aria-label="Reverse sync division"
        >
          <option value="free" style={{ backgroundColor: 'var(--bg-surface)' }}>Free ms</option>
          <option value="1/16" style={{ backgroundColor: 'var(--bg-surface)' }}>Sync 1/16</option>
          <option value="1/8" style={{ backgroundColor: 'var(--bg-surface)' }}>Sync 1/8</option>
          <option value="1/4" style={{ backgroundColor: 'var(--bg-surface)' }}>Sync 1/4</option>
          <option value="1/2" style={{ backgroundColor: 'var(--bg-surface)' }}>Sync 1/2</option>
          <option value="1bar" style={{ backgroundColor: 'var(--bg-surface)' }}>Sync 1 Bar</option>
        </select>
      </div>

      {/* Grain Envelope Preview */}
      <div className="mb-1.5">
        <ReverseGrainViz reverse={reverse} color={accentColor} />
      </div>

      {/* 5 Customizable Knobs */}
      <div className="flex items-center justify-between gap-1">
        <Knob
          label="Grain"
          value={reverse.windowMs}
          min={80}
          max={2000}
          step={10}
          size={32}
          defaultValue={500}
          disabled={!reverse.enabled || reverse.syncDivision !== 'free'}
          color={accentColor}
          formatValue={(v) => (reverse.syncDivision === 'free' ? `${Math.round(v)}ms` : reverse.syncDivision)}
          onChange={(windowMs) => update({ windowMs })}
          automationParam="fx.reverse.windowMs"
          hasAutomation={automatedParams?.has('fx.reverse.windowMs')}
          onAddAutomation={onAddAutomation}
        />
        <Knob
          label="Smooth"
          value={reverse.crossfade}
          min={0.02}
          max={0.5}
          step={0.01}
          size={32}
          defaultValue={0.18}
          disabled={!reverse.enabled}
          color={accentColor}
          formatValue={(v) => `${Math.round((v / 0.5) * 100)}%`}
          onChange={(crossfade) => update({ crossfade })}
          automationParam="fx.reverse.crossfade"
          hasAutomation={automatedParams?.has('fx.reverse.crossfade')}
          onAddAutomation={onAddAutomation}
        />
        <Knob
          label="Fdbk"
          value={reverse.feedback}
          min={0}
          max={0.82}
          step={0.01}
          size={32}
          defaultValue={0.22}
          disabled={!reverse.enabled}
          color={accentColor}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(feedback) => update({ feedback })}
          automationParam="fx.reverse.feedback"
          hasAutomation={automatedParams?.has('fx.reverse.feedback')}
          onAddAutomation={onAddAutomation}
        />
        <Knob
          label="Tone"
          value={reverse.tone}
          min={600}
          max={18000}
          step={100}
          size={32}
          defaultValue={12000}
          disabled={!reverse.enabled}
          color={accentColor}
          formatValue={(v) => formatHz(v)}
          onChange={(tone) => update({ tone })}
          automationParam="fx.reverse.tone"
          hasAutomation={automatedParams?.has('fx.reverse.tone')}
          onAddAutomation={onAddAutomation}
        />
        <Knob
          label="Mix"
          value={reverse.mix}
          min={0}
          max={1}
          step={0.01}
          size={32}
          defaultValue={0.48}
          disabled={!reverse.enabled}
          color={accentColor}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(mix) => update({ mix })}
          automationParam="fx.reverse.mix"
          hasAutomation={automatedParams?.has('fx.reverse.mix')}
          onAddAutomation={onAddAutomation}
        />
      </div>
    </div>
  );
};

const CompactInstrumentViz: React.FC<{
  inst: InstrumentParams;
  color: string;
}> = ({ inst, color }) => {
  const w = 220;
  const h = 44;

  if (inst.kind === 'drum-kit') {
    const pts: string[] = [];
    const samples = 36;
    const rate = 2.2 + (1 - Math.min(1, inst.decay / 0.8)) * 5.2;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const env = Math.exp(-t * rate);
      const harmonic = Math.sin(t * (10 + inst.tone * 26) * Math.PI * 0.35);
      const shaped = Math.tanh(env * (0.75 + 0.25 * harmonic) * (1 + inst.drive * 2.5));
      const x = 4 + t * (w - 8);
      const y = h - 5 - Math.abs(shaped) * (h - 10);
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    const line = pts.join(' ');
    const fill = `${line} L ${w - 4} ${h - 5} L 4 ${h - 5} Z`;
    return (
      <div
        className="relative rounded-md border overflow-hidden px-1.5 py-1"
        style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
      >
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[42px] block" preserveAspectRatio="none">
          <line x1={0} y1={h - 5} x2={w} y2={h - 5} stroke="var(--border-subtle)" strokeWidth={1} />
          <path d={fill} fill={`color-mix(in srgb, ${color} 18%, transparent)`} />
          <path d={line} fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span
          className="absolute top-1 right-1.5 font-mono text-[8.5px] uppercase pointer-events-none"
          style={{ color: 'var(--text-muted)' }}
        >
          8-Pad Kit
        </span>
      </div>
    );
  }

  // Split preview: left half ADSR envelope, right half LP12 filter cutoff/resonance curve
  const adsrW = 104;
  const aNorm = Math.min(0.28, Math.max(0.04, Math.sqrt(inst.attack / 1.2) * 0.28));
  const dNorm = Math.min(0.3, Math.max(0.06, Math.sqrt(inst.decay / 1.5) * 0.3));
  const rNorm = Math.min(0.28, Math.max(0.06, Math.sqrt(inst.release / 2.4) * 0.28));
  const sHold = Math.max(0.12, 1 - aNorm - dNorm - rNorm);
  const topY = 6;
  const botY = h - 5;
  const usableW = adsrW - 8;
  const x0 = 4;
  const x1 = x0 + aNorm * usableW;
  const x2 = x1 + dNorm * usableW;
  const x3 = x2 + sHold * usableW;
  const x4 = adsrW - 4;
  const sY = botY - Math.max(0, Math.min(1, inst.sustain)) * (botY - topY);
  const adsrLine = `M ${x0} ${botY} L ${x1.toFixed(1)} ${topY} L ${x2.toFixed(1)} ${sY.toFixed(1)} L ${x3.toFixed(1)} ${sY.toFixed(1)} L ${x4} ${botY}`;
  const adsrFill = `${adsrLine} L ${x4} ${botY} L ${x0} ${botY} Z`;

  const fltX0 = 116;
  const fltW = w - fltX0 - 4;
  const minLog = Math.log10(120);
  const maxLog = Math.log10(14000);
  const fc = Math.max(120, Math.min(12000, inst.cutoff));
  const q = Math.max(0.5, Math.min(10, inst.resonance));
  const fltPts: string[] = [];
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const f = Math.pow(10, minLog + t * (maxLog - minLog));
    const ratio = f / fc;
    const denom = Math.sqrt(Math.pow(1 - ratio * ratio, 2) + Math.pow(ratio / q, 2));
    const mag = 1 / Math.max(0.08, denom);
    const db = Math.max(-24, Math.min(14, 20 * Math.log10(mag)));
    const fx = fltX0 + t * fltW;
    const fy = h - 4 - ((db + 24) / 38) * (h - 9);
    fltPts.push(`${i === 0 ? 'M' : 'L'} ${fx.toFixed(1)} ${fy.toFixed(1)}`);
  }
  const fltLine = fltPts.join(' ');
  const fltFill = `${fltLine} L ${fltX0 + fltW} ${h} L ${fltX0} ${h} Z`;

  return (
    <div
      className="relative rounded-md border overflow-hidden px-1 py-0.5"
      style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
    >
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[42px] block" preserveAspectRatio="none">
        <line x1={110} y1={4} x2={110} y2={h - 4} stroke="var(--border-subtle)" strokeWidth={0.8} strokeDasharray="2 2" />
        <path d={adsrFill} fill={`color-mix(in srgb, ${color} 18%, transparent)`} />
        <path d={adsrLine} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <path d={fltFill} fill={`color-mix(in srgb, ${color} 14%, transparent)`} />
        <path d={fltLine} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" opacity={0.9} />
      </svg>
      <div className="flex items-center justify-between px-1 pb-0.5 font-mono text-[8px] uppercase pointer-events-none" style={{ color: 'var(--text-muted)' }}>
        <span>Env · {inst.waveform.slice(0, 3)}</span>
        <span>LP12 · {inst.cutoff >= 1000 ? `${(inst.cutoff / 1000).toFixed(1)}k` : Math.round(inst.cutoff)}Hz</span>
      </div>
    </div>
  );
};

export const EffectsRack: React.FC<EffectsRackProps> = ({
  target,
  track,
  master,
  masterWaveform = [],
  bpm = 120,
  octave = 4,
  activeNotes = new Set(),
  onOctaveChange,
  onUpdateInstrument,
  onSelectInstrumentKind,
  onApplyPreset,
  onNoteOn,
  onNoteOff,
  onSelectTarget,
  onUpdateTrackEffects,
  onUpdateMasterEffects,
  onToggleExternalVst,
  onRemoveExternalVst,
  onDropExternalPlugin,
  onSetExternalVstParam,
  onOpenExternalVstEditor,
  onCloseExternalVstEditor,
  openingVstEditorTrackIds,
  openVstEditorTrackIds,
  onAddAutomation,
  onNotify,
}) => {
  const activeTarget = target === 'master' || !track ? 'master' : 'track';
  const [showFullSynthView, setShowFullSynthView] = useState(false);
  const [bypassSnapshots, setBypassSnapshots] = useState<Record<string, Record<string, boolean>>>({});
  const [abSlotByTarget, setAbSlotByTarget] = useState<Record<string, 'A' | 'B'>>({});
  const [abStore, setAbStore] = useState<Record<string, { A?: unknown; B?: unknown }>>({});
  const addFxBtnRef = useRef<HTMLButtonElement | null>(null);

  const automatedParams = React.useMemo(() => {
    const s = new Set<AutomationParamId>();
    if (activeTarget === 'track' && track?.automation) {
      for (const l of track.automation) {
        if (l.points.length > 0) s.add(l.param);
      }
    }
    return s;
  }, [activeTarget, track?.automation]);
  const handleTrackAuto =
    activeTarget === 'track' && track && onAddAutomation
      ? (param: AutomationParamId, currentNorm: number) => onAddAutomation(track.id, param, currentNorm)
      : undefined;
  const [dropFeedback, setDropFeedback] = useState<{
    valid: boolean;
    label: string;
    reason?: string;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const clear = () => setDropFeedback(null);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, []);

  useEffect(() => {
    if (activeTarget === 'master' || !track || track.vstPlugin || (track.type !== 'midi' && track.type !== 'drum')) {
      setShowFullSynthView(false);
    }
  }, [activeTarget, track?.id, track?.vstPlugin, track?.type]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const fx = activeTarget === 'track' && track ? track.effects : null;
  const trackColor = track?.color || 'var(--accent)';
  const trackChain: EffectSlotId[] = fx?.chain ?? [];
  const masterChain: MasterEffectSlotId[] = master.chain ?? [];
  const externalVst = activeTarget === 'track' ? track?.vstPlugin ?? null : null;
  const hasBuiltinInstrumentCard = Boolean(
    activeTarget === 'track' &&
      track &&
      !externalVst &&
      (track.type === 'midi' || track.type === 'drum') &&
      track.instrument &&
      onUpdateInstrument
  );
  const currentChainLength =
    activeTarget === 'master' ? masterChain.length : trackChain.length + (externalVst ? 1 : 0);
  const hasAnyRenderedModule =
    activeTarget === 'master'
      ? masterChain.length > 0
      : trackChain.length > 0 || Boolean(externalVst) || hasBuiltinInstrumentCard;

  const insertTrackFx = (slot: EffectSlotId) => {
    if (!track || !fx) return;
    const nextChain = trackChain.includes(slot) ? trackChain : [...trackChain, slot];
    const currentSlot = slot === 'reverse' ? fx.reverse ?? createDefaultReverseEffect() : fx[slot];
    onUpdateTrackEffects(track.id, {
      ...fx,
      chain: nextChain,
      [slot]: { ...currentSlot, enabled: true },
    });
  };

  const removeTrackFx = (slot: EffectSlotId) => {
    if (!track || !fx) return;
    const nextChain = trackChain.filter((id) => id !== slot);
    const currentSlot = slot === 'reverse' ? fx.reverse ?? createDefaultReverseEffect() : fx[slot];
    onUpdateTrackEffects(track.id, {
      ...fx,
      chain: nextChain,
      [slot]: { ...currentSlot, enabled: false },
    });
  };

  const insertMasterFx = (slot: MasterEffectSlotId) => {
    const nextChain = masterChain.includes(slot) ? masterChain : [...masterChain, slot];
    onUpdateMasterEffects({
      chain: nextChain,
      [slot]: { ...master[slot], enabled: true },
    });
  };

  const removeMasterFx = (slot: MasterEffectSlotId) => {
    const nextChain = masterChain.filter((id) => id !== slot);
    onUpdateMasterEffects({
      chain: nextChain,
      [slot]: { ...master[slot], enabled: false },
    });
  };

  const handleInsertAny = (rawId: string) => {
    if (activeTarget === 'master') {
      if (rawId === 'eq' || rawId === 'compressor' || rawId === 'reverb') {
        insertMasterFx(rawId);
      }
    } else if (
      rawId === 'eq' ||
      rawId === 'drive' ||
      rawId === 'compressor' ||
      rawId === 'delay' ||
      rawId === 'reverb' ||
      rawId === 'reverse'
    ) {
      insertTrackFx(rawId);
    }
  };

  const handleClearChain = () => {
    if (activeTarget === 'master') {
      const def = createDefaultMasterEffects();
      onUpdateMasterEffects({ ...def, volume: master.volume });
    } else if (track) {
      onUpdateTrackEffects(track.id, createDefaultEffects());
    }
  };

  const targetKey = activeTarget === 'master' ? '__master__' : track?.id ?? '__none__';
  const activeAbSlot: 'A' | 'B' = abSlotByTarget[targetKey] ?? 'A';

  const isChainAllBypassed = (() => {
    if (activeTarget === 'master') {
      return masterChain.length > 0 && masterChain.every((s) => !master[s].enabled);
    }
    if (!fx || trackChain.length === 0) return false;
    return trackChain.every((s) => {
      const mod = s === 'reverse' ? fx.reverse : fx[s];
      return !mod?.enabled;
    });
  })();

  const handleToggleBypassAll = () => {
    if (activeTarget === 'master') {
      if (masterChain.length === 0) return;
      if (!isChainAllBypassed) {
        const snap: Record<string, boolean> = {};
        for (const s of masterChain) snap[s] = master[s].enabled;
        setBypassSnapshots((prev) => ({ ...prev, [targetKey]: snap }));
        const patch: Partial<MasterEffects> = {};
        for (const s of masterChain) {
          patch[s] = { ...master[s], enabled: false } as never;
        }
        onUpdateMasterEffects(patch);
      } else {
        const snap = bypassSnapshots[targetKey];
        const patch: Partial<MasterEffects> = {};
        for (const s of masterChain) {
          const restore = snap ? (snap[s] ?? true) : true;
          patch[s] = { ...master[s], enabled: restore } as never;
        }
        onUpdateMasterEffects(patch);
      }
      return;
    }
    if (!track || !fx || trackChain.length === 0) return;
    if (!isChainAllBypassed) {
      const snap: Record<string, boolean> = {};
      for (const s of trackChain) {
        const mod = s === 'reverse' ? fx.reverse ?? createDefaultReverseEffect() : fx[s];
        snap[s] = mod.enabled;
      }
      setBypassSnapshots((prev) => ({ ...prev, [targetKey]: snap }));
      const next: TrackEffects = { ...fx };
      for (const s of trackChain) {
        if (s === 'reverse') {
          next.reverse = { ...(fx.reverse ?? createDefaultReverseEffect()), enabled: false };
        } else {
          next[s] = { ...fx[s], enabled: false } as never;
        }
      }
      onUpdateTrackEffects(track.id, next);
    } else {
      const snap = bypassSnapshots[targetKey];
      const next: TrackEffects = { ...fx };
      for (const s of trackChain) {
        const restore = snap ? (snap[s] ?? true) : true;
        if (s === 'reverse') {
          next.reverse = { ...(fx.reverse ?? createDefaultReverseEffect()), enabled: restore };
        } else {
          next[s] = { ...fx[s], enabled: restore } as never;
        }
      }
      onUpdateTrackEffects(track.id, next);
    }
  };

  const handleToggleAbCompare = () => {
    const nextSlot: 'A' | 'B' = activeAbSlot === 'A' ? 'B' : 'A';
    const currentSnapshot =
      activeTarget === 'master'
        ? JSON.parse(JSON.stringify(master))
        : fx
        ? JSON.parse(JSON.stringify(fx))
        : null;
    if (!currentSnapshot) return;

    const existingForTarget = abStore[targetKey] ?? {};
    const targetSnapshot = existingForTarget[nextSlot];
    setAbStore((prev) => ({
      ...prev,
      [targetKey]: {
        ...existingForTarget,
        [activeAbSlot]: currentSnapshot,
      },
    }));
    setAbSlotByTarget((prev) => ({ ...prev, [targetKey]: nextSlot }));

    if (targetSnapshot) {
      if (activeTarget === 'master') {
        onUpdateMasterEffects({ ...(targetSnapshot as MasterEffects), volume: master.volume });
      } else if (track) {
        onUpdateTrackEffects(track.id, targetSnapshot as TrackEffects);
      }
      onNotify?.(`Switched FX snapshot to ${nextSlot}`);
    } else {
      onNotify?.(`Saved snapshot ${activeAbSlot} · editing ${nextSlot}`);
    }
  };

  const moveChainSlot = (slot: string, dir: -1 | 1) => {
    if (activeTarget === 'master') {
      const idx = masterChain.indexOf(slot as MasterEffectSlotId);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= masterChain.length) return;
      const next = [...masterChain];
      const [moved] = next.splice(idx, 1);
      next.splice(nextIdx, 0, moved);
      onUpdateMasterEffects({ chain: next });
    } else if (track && fx) {
      const idx = trackChain.indexOf(slot as EffectSlotId);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= trackChain.length) return;
      const next = [...trackChain];
      const [moved] = next.splice(idx, 1);
      next.splice(nextIdx, 0, moved);
      onUpdateTrackEffects(track.id, { ...fx, chain: next });
    }
  };

  const toggleSlotEnabled = (slot: string) => {
    if (activeTarget === 'master') {
      const ms = slot as MasterEffectSlotId;
      onUpdateMasterEffects({ [ms]: { ...master[ms], enabled: !master[ms].enabled } } as Partial<MasterEffects>);
    } else if (track && fx) {
      const ts = slot as EffectSlotId;
      if (ts === 'reverse') {
        const rev = fx.reverse ?? createDefaultReverseEffect();
        onUpdateTrackEffects(track.id, { ...fx, reverse: { ...rev, enabled: !rev.enabled } });
      } else {
        onUpdateTrackEffects(track.id, { ...fx, [ts]: { ...fx[ts], enabled: !fx[ts].enabled } });
      }
    }
  };

  const removeSlotById = (slot: string) => {
    if (activeTarget === 'master') removeMasterFx(slot as MasterEffectSlotId);
    else removeTrackFx(slot as EffectSlotId);
  };

  const isSlotEnabled = (slot: string): boolean => {
    if (activeTarget === 'master') return Boolean(master[slot as MasterEffectSlotId]?.enabled);
    if (!fx) return false;
    if (slot === 'reverse') return Boolean(fx.reverse?.enabled);
    return Boolean(fx[slot as Exclude<EffectSlotId, 'reverse'>]?.enabled);
  };

  const renderToggle = (enabled: boolean, onToggle: () => void, label: string, color: string) => (
    <button
      onClick={onToggle}
      className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer"
      style={{
        backgroundColor: enabled ? `color-mix(in srgb, ${color} 18%, transparent)` : 'var(--bg-sunken)',
        color: enabled ? color : 'var(--text-muted)',
      }}
      title={`${enabled ? 'Bypass' : 'Enable'} ${label}`}
    >
      <Power size={10} />
      <span>{enabled ? 'On' : 'Off'}</span>
    </button>
  );

  const renderResetBtn = (label: string, onReset: () => void) => (
    <button
      type="button"
      onClick={onReset}
      className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
      style={{ color: 'var(--text-muted)' }}
      title={`Reset ${label}`}
    >
      <RotateCcw size={11} />
    </button>
  );

  const renderRemoveBtn = (label: string, onRemove: () => void) => (
    <button
      onClick={onRemove}
      className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
      style={{ color: 'var(--text-muted)' }}
      title={`Remove ${label}`}
    >
      <X size={12} />
    </button>
  );

  const cardClass = 'relative flex flex-col justify-between p-2.5 rounded-lg border shrink-0 overflow-hidden';

  const renderTrackSlot = (slot: EffectSlotId) => {
    if (!fx || !track) return null;
    if (slot === 'eq') {
      return (
        <ParametricEqModule
          key="eq"
          title="Parametric EQ"
          target="track"
          trackId={track.id}
          eq={fx.eq}
          accentColor={trackColor}
          showTrim
          automatedParams={automatedParams}
          onAddAutomation={handleTrackAuto}
          onChange={(patch) => onUpdateTrackEffects(track.id, { ...fx, eq: { ...fx.eq, ...patch } })}
          onRemove={() => removeTrackFx('eq')}
        />
      );
    }
    if (slot === 'drive') {
      const activeDrivePreset = DRIVE_PRESETS.find((p) => Math.abs(p.amount - fx.drive.amount) < 0.03)?.name ?? 'Custom';
      return (
        <div
          key="drive"
          className={`${cardClass} w-[224px]`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: fx.drive.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
          }}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: trackColor, opacity: fx.drive.enabled ? 0.9 : 0.15 }} />
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Warm Drive
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={activeDrivePreset}
                onChange={(e) => {
                  const found = DRIVE_PRESETS.find((p) => p.name === e.target.value);
                  if (found) onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, amount: found.amount } });
                }}
                className="rounded border px-1 py-0.5 text-[9.5px] font-mono outline-none cursor-pointer"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                aria-label="Drive preset"
              >
                {DRIVE_PRESETS.map((p) => (
                  <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    {p.name}
                  </option>
                ))}
                <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Custom
                </option>
              </select>
              <UserPresetButton
                scope="effect"
                category="drive"
                label="Save"
                accent={trackColor}
                compact
                getCurrentData={() => ({ ...fx.drive })}
                onLoadData={(data) => onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, ...(data as Partial<typeof fx.drive>) } })}
              />
              {renderResetBtn('Warm Drive', () => onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, amount: 0.2 } }))}
              {renderToggle(
                fx.drive.enabled,
                () => onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, enabled: !fx.drive.enabled } }),
                'Drive',
                trackColor
              )}
              {renderRemoveBtn('Warm Drive', () => removeTrackFx('drive'))}
            </div>
          </div>
          <div className="my-1.5">
            <DriveCurveViz amount={fx.drive.amount} color={trackColor} enabled={fx.drive.enabled} />
          </div>
          <div className="flex items-center justify-between gap-2.5">
            <Knob
              label="Warmth"
              value={fx.drive.amount}
              min={0}
              max={1}
              step={0.01}
              size={36}
              defaultValue={0.2}
              disabled={!fx.drive.enabled}
              color={trackColor}
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={(amount) => onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, amount } })}
              automationParam="fx.drive.amount"
              hasAutomation={automatedParams.has('fx.drive.amount')}
              onAddAutomation={handleTrackAuto}
            />
            <div className="grid grid-cols-2 gap-1 flex-1">
              {[
                { label: 'Soft', amt: 0.14 },
                { label: 'Tape', amt: 0.36 },
                { label: 'Tube', amt: 0.58 },
                { label: 'Crunch', amt: 0.82 },
              ].map((p) => {
                const selected = Math.abs(fx.drive.amount - p.amt) < 0.08;
                return (
                  <button
                    key={p.label}
                    type="button"
                    disabled={!fx.drive.enabled}
                    onClick={() => onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, amount: p.amt } })}
                    className="py-1 rounded border text-[9.5px] font-medium cursor-pointer disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors"
                    style={{
                      backgroundColor: selected ? `color-mix(in srgb, ${trackColor} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                      borderColor: selected ? trackColor : 'var(--border-subtle)',
                      color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      );
    }
    if (slot === 'compressor') {
      const activeCompPreset =
        COMP_PRESETS.find(
          (p) =>
            Math.abs(p.threshold - fx.compressor.threshold) < 1 &&
            Math.abs(p.ratio - fx.compressor.ratio) < 0.3
        )?.name ?? 'Custom';
      return (
        <div
          key="compressor"
          className={`${cardClass} w-[294px]`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: fx.compressor.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
          }}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: trackColor, opacity: fx.compressor.enabled ? 0.9 : 0.15 }} />
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Compressor
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={activeCompPreset}
                onChange={(e) => {
                  const found = COMP_PRESETS.find((p) => p.name === e.target.value);
                  if (found) {
                    onUpdateTrackEffects(track.id, {
                      ...fx,
                      compressor: { ...fx.compressor, threshold: found.threshold, ratio: found.ratio, makeup: found.makeup },
                    });
                  }
                }}
                className="rounded border px-1 py-0.5 text-[9.5px] font-mono outline-none cursor-pointer"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                aria-label="Compressor preset"
              >
                {COMP_PRESETS.map((p) => (
                  <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    {p.name}
                  </option>
                ))}
                <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Custom
                </option>
              </select>
              <UserPresetButton
                scope="effect"
                category="compressor"
                label="Save"
                accent={trackColor}
                compact
                getCurrentData={() => ({ ...fx.compressor })}
                onLoadData={(data) => onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, ...(data as Partial<typeof fx.compressor>) } })}
              />
              {renderResetBtn('Compressor', () =>
                onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, threshold: -18, ratio: 3, makeup: 2 } })
              )}
              {renderToggle(
                fx.compressor.enabled,
                () => onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, enabled: !fx.compressor.enabled } }),
                'Compressor',
                trackColor
              )}
              {renderRemoveBtn('Compressor', () => removeTrackFx('compressor'))}
            </div>
          </div>
          <div className="my-1.5">
            <CompLiveViz
              target="track"
              trackId={track.id}
              threshold={fx.compressor.threshold}
              ratio={fx.compressor.ratio}
              color={trackColor}
              enabled={fx.compressor.enabled}
            />
          </div>
          <div className="flex items-center justify-around">
            <Knob
              label="Thresh"
              value={fx.compressor.threshold}
              min={-48}
              max={0}
              step={0.5}
              size={34}
              defaultValue={-18}
              disabled={!fx.compressor.enabled}
              color={trackColor}
              formatValue={(v) => `${v.toFixed(0)}dB`}
              onChange={(threshold) => onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, threshold } })}
              automationParam="fx.comp.threshold"
              hasAutomation={automatedParams.has('fx.comp.threshold')}
              onAddAutomation={handleTrackAuto}
            />
            <Knob
              label="Ratio"
              value={fx.compressor.ratio}
              min={1}
              max={12}
              step={0.5}
              size={34}
              defaultValue={3}
              disabled={!fx.compressor.enabled}
              color={trackColor}
              formatValue={(v) => `${v.toFixed(1)}:1`}
              onChange={(ratio) => onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, ratio } })}
              automationParam="fx.comp.ratio"
              hasAutomation={automatedParams.has('fx.comp.ratio')}
              onAddAutomation={handleTrackAuto}
            />
            <Knob
              label="Gain"
              value={fx.compressor.makeup}
              min={0}
              max={12}
              step={0.5}
              size={34}
              defaultValue={2}
              disabled={!fx.compressor.enabled}
              color={trackColor}
              formatValue={(v) => `+${v.toFixed(1)}dB`}
              onChange={(makeup) => onUpdateTrackEffects(track.id, { ...fx, compressor: { ...fx.compressor, makeup } })}
              automationParam="fx.comp.makeup"
              hasAutomation={automatedParams.has('fx.comp.makeup')}
              onAddAutomation={handleTrackAuto}
            />
          </div>
        </div>
      );
    }
    if (slot === 'delay') {
      const matchedSync = getMatchingDelaySync(fx.delay.time, bpm);
      const activeDelayPreset =
        DELAY_PRESETS.find(
          (p) => Math.abs(p.time - fx.delay.time) < 0.02 && Math.abs(p.feedback - fx.delay.feedback) < 0.04
        )?.name ?? 'Custom';
      return (
        <div
          key="delay"
          className={`${cardClass} w-[292px]`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: fx.delay.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
          }}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: trackColor, opacity: fx.delay.enabled ? 0.9 : 0.15 }} />
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Echo Delay
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={activeDelayPreset}
                onChange={(e) => {
                  const found = DELAY_PRESETS.find((p) => p.name === e.target.value);
                  if (found) {
                    onUpdateTrackEffects(track.id, {
                      ...fx,
                      delay: { ...fx.delay, time: found.time, feedback: found.feedback, mix: found.mix },
                    });
                  }
                }}
                className="rounded border px-1 py-0.5 text-[9.5px] font-mono outline-none cursor-pointer"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                aria-label="Delay preset"
              >
                {DELAY_PRESETS.map((p) => (
                  <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    {p.name}
                  </option>
                ))}
                <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Custom
                </option>
              </select>
              <UserPresetButton
                scope="effect"
                category="delay"
                label="Save"
                accent={trackColor}
                compact
                getCurrentData={() => ({ ...fx.delay })}
                onLoadData={(data) => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, ...(data as Partial<typeof fx.delay>) } })}
              />
              {renderResetBtn('Echo Delay', () =>
                onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, time: 0.375, feedback: 0.32, mix: 0.2 } })
              )}
              {renderToggle(
                fx.delay.enabled,
                () => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, enabled: !fx.delay.enabled } }),
                'Delay',
                trackColor
              )}
              {renderRemoveBtn('Echo Delay', () => removeTrackFx('delay'))}
            </div>
          </div>
          <div className="my-1">
            <DelayTapsViz
              time={fx.delay.time}
              feedback={fx.delay.feedback}
              mix={fx.delay.mix}
              color={trackColor}
              enabled={fx.delay.enabled}
              syncLabel={matchedSync}
            />
          </div>
          <div className="grid grid-cols-6 gap-0.5 mb-1">
            {DELAY_SYNC_OPTIONS.map((opt) => {
              const targetSec = computeSyncDelaySec(opt.beats, bpm);
              const active = matchedSync === opt.label;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!fx.delay.enabled}
                  onClick={() => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, time: targetSec } })}
                  className="py-0.5 rounded border text-[9px] font-mono tabular-nums cursor-pointer disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors"
                  style={{
                    backgroundColor: active ? `color-mix(in srgb, ${trackColor} 20%, var(--bg-sunken))` : 'var(--bg-sunken)',
                    borderColor: active ? trackColor : 'var(--border-subtle)',
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                  title={`Sync to ${opt.label} at ${Math.round(bpm)} BPM (${Math.round(targetSec * 1000)}ms)`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-around">
            <Knob
              label="Time"
              value={fx.delay.time}
              min={0.05}
              max={1.0}
              step={0.01}
              size={32}
              defaultValue={0.375}
              disabled={!fx.delay.enabled}
              color={trackColor}
              formatValue={(v) => `${Math.round(v * 1000)}ms`}
              onChange={(time) => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, time } })}
              automationParam="fx.delay.time"
              hasAutomation={automatedParams.has('fx.delay.time')}
              onAddAutomation={handleTrackAuto}
            />
            <Knob
              label="Feedbk"
              value={fx.delay.feedback}
              min={0}
              max={0.82}
              step={0.01}
              size={32}
              defaultValue={0.32}
              disabled={!fx.delay.enabled}
              color={trackColor}
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={(feedback) => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, feedback } })}
              automationParam="fx.delay.feedback"
              hasAutomation={automatedParams.has('fx.delay.feedback')}
              onAddAutomation={handleTrackAuto}
            />
            <Knob
              label="Mix"
              value={fx.delay.mix}
              min={0}
              max={0.9}
              step={0.01}
              size={32}
              defaultValue={0.2}
              disabled={!fx.delay.enabled}
              color={trackColor}
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={(mix) => onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, mix } })}
              automationParam="fx.delay.mix"
              hasAutomation={automatedParams.has('fx.delay.mix')}
              onAddAutomation={handleTrackAuto}
            />
          </div>
        </div>
      );
    }
    if (slot === 'reverse') {
      const revData = fx.reverse ?? createDefaultReverseEffect();
      return (
        <ReverseModule
          key="reverse"
          reverse={revData}
          accentColor={trackColor}
          automatedParams={automatedParams}
          onAddAutomation={handleTrackAuto}
          onChange={(patch) =>
            onUpdateTrackEffects(track.id, {
              ...fx,
              reverse: { ...revData, ...patch },
            })
          }
          onRemove={() => removeTrackFx('reverse')}
        />
      );
    }
    return (
      <DetailedReverbModule
        key="reverb"
        title="Room Reverb"
        target="track"
        trackId={track.id}
        reverb={fx.reverb}
        accentColor={trackColor}
        automatedParams={automatedParams}
        onAddAutomation={handleTrackAuto}
        onChange={(patch) => onUpdateTrackEffects(track.id, { ...fx, reverb: { ...fx.reverb, ...patch } })}
        onRemove={() => removeTrackFx('reverb')}
      />
    );
  };

  const renderMasterSlot = (slot: MasterEffectSlotId) => {
    if (slot === 'eq') {
      return (
        <ParametricEqModule
          key="eq"
          title="Master EQ"
          target="master"
          trackId={null}
          eq={master.eq}
          accentColor="var(--accent)"
          onChange={(patch) => onUpdateMasterEffects({ eq: { ...master.eq, ...patch } })}
          onRemove={() => removeMasterFx('eq')}
        />
      );
    }
    if (slot === 'compressor') {
      const activeMasterPreset =
        MASTER_COMP_PRESETS.find(
          (p) =>
            Math.abs(p.threshold - master.compressor.threshold) < 1 &&
            Math.abs(p.ratio - master.compressor.ratio) < 0.3
        )?.name ?? 'Custom';
      return (
        <div
          key="compressor"
          className={`${cardClass} w-[294px]`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: master.compressor.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
          }}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: 'var(--accent)', opacity: master.compressor.enabled ? 0.9 : 0.15 }} />
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              Limiter / Glue
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={activeMasterPreset}
                onChange={(e) => {
                  const found = MASTER_COMP_PRESETS.find((p) => p.name === e.target.value);
                  if (found) {
                    onUpdateMasterEffects({
                      compressor: { ...master.compressor, threshold: found.threshold, ratio: found.ratio },
                    });
                  }
                }}
                className="rounded border px-1 py-0.5 text-[9.5px] font-mono outline-none cursor-pointer"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                aria-label="Master limiter preset"
              >
                {MASTER_COMP_PRESETS.map((p) => (
                  <option key={p.name} value={p.name} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    {p.name}
                  </option>
                ))}
                <option value="Custom" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Custom
                </option>
              </select>
              <UserPresetButton
                scope="effect"
                category="compressor"
                label="Save"
                accent="var(--accent)"
                compact
                getCurrentData={() => ({ ...master.compressor })}
                onLoadData={(data) => onUpdateMasterEffects({ compressor: { ...master.compressor, ...(data as Partial<typeof master.compressor>) } })}
              />
              {renderResetBtn('Limiter / Glue', () =>
                onUpdateMasterEffects({ compressor: { ...master.compressor, threshold: -12, ratio: 2.5 } })
              )}
              {renderToggle(
                master.compressor.enabled,
                () => onUpdateMasterEffects({ compressor: { ...master.compressor, enabled: !master.compressor.enabled } }),
                'Limiter',
                'var(--accent)'
              )}
              {renderRemoveBtn('Limiter / Glue', () => removeMasterFx('compressor'))}
            </div>
          </div>
          <div className="my-1.5">
            <CompLiveViz
              target="master"
              trackId={null}
              threshold={master.compressor.threshold}
              ratio={master.compressor.ratio}
              color="var(--accent)"
              enabled={master.compressor.enabled}
            />
          </div>
          <div className="flex items-center justify-around">
            <Knob
              label="Thresh"
              value={master.compressor.threshold}
              min={-36}
              max={0}
              step={0.5}
              size={34}
              defaultValue={-12}
              disabled={!master.compressor.enabled}
              formatValue={(v) => `${v.toFixed(1)}dB`}
              onChange={(threshold) => onUpdateMasterEffects({ compressor: { ...master.compressor, threshold } })}
            />
            <Knob
              label="Ratio"
              value={master.compressor.ratio}
              min={1}
              max={12}
              step={0.5}
              size={34}
              defaultValue={2.5}
              disabled={!master.compressor.enabled}
              formatValue={(v) => `${v.toFixed(1)}:1`}
              onChange={(ratio) => onUpdateMasterEffects({ compressor: { ...master.compressor, ratio } })}
            />
          </div>
        </div>
      );
    }
    return (
      <DetailedReverbModule
        key="reverb"
        title="Bus Reverb"
        target="master"
        trackId={null}
        reverb={master.reverb}
        accentColor="var(--accent)"
        onChange={(patch) => onUpdateMasterEffects({ reverb: { ...master.reverb, ...patch } })}
        onRemove={() => removeMasterFx('reverb')}
      />
    );
  };

  const menuItems = activeTarget === 'master' ? MASTER_FX_MENU : TRACK_FX_MENU;
  const activeChainIds: string[] = activeTarget === 'master' ? masterChain : trackChain;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header strip */}
      <div
        className="flex items-center justify-between gap-2 px-3 h-9 shrink-0 border-b text-[11px] overflow-hidden"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto no-scrollbar">
          <div
            className="flex items-center p-0.5 rounded border shrink-0"
            style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
          >
            <button
              onClick={() => onSelectTarget('track')}
              disabled={!track}
              className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
              style={{
                backgroundColor: activeTarget === 'track' ? 'var(--bg-elevated)' : 'transparent',
                color: activeTarget === 'track' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {track ? track.name : 'Track'}
            </button>
            <button
              onClick={() => onSelectTarget('master')}
              className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor: activeTarget === 'master' ? 'var(--bg-elevated)' : 'transparent',
                color: activeTarget === 'master' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              Master Bus
            </button>
          </div>

          {showFullSynthView && hasBuiltinInstrumentCard ? (
            <button
              type="button"
              onClick={() => setShowFullSynthView(false)}
              className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
              }}
            >
              <ArrowLeft size={11} />
              <span>Back to FX Chain</span>
            </button>
          ) : activeChainIds.length > 0 ? (
            <div className="flex items-center gap-1 min-w-0 shrink-0 pl-1 border-l" style={{ borderColor: 'var(--border-subtle)' }}>
              {activeChainIds.map((slot, idx) => {
                const enabled = isSlotEnabled(slot);
                const label = SLOT_SHORT_LABELS[slot] ?? slot;
                return (
                  <div
                    key={slot}
                    className="flex items-center gap-0.5 rounded border px-1 py-0.5 shrink-0"
                    style={{
                      backgroundColor: enabled ? 'var(--bg-surface)' : 'var(--bg-sunken)',
                      borderColor: enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                      opacity: enabled ? 1 : 0.65,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSlotEnabled(slot)}
                      className="flex items-center gap-1 px-1 text-[10px] font-medium cursor-pointer"
                      style={{ color: enabled ? 'var(--text-primary)' : 'var(--text-muted)' }}
                      title={`${enabled ? 'Bypass' : 'Enable'} ${label}`}
                    >
                      <Power size={9} style={{ color: enabled ? (activeTarget === 'master' ? 'var(--accent)' : trackColor) : 'var(--text-muted)' }} />
                      <span>{label}</span>
                    </button>
                    {activeChainIds.length > 1 && (
                      <div className="flex items-center">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveChainSlot(slot, -1)}
                          className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-25"
                          style={{ color: 'var(--text-muted)' }}
                          title="Move left in rack"
                        >
                          <ChevronLeft size={9} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === activeChainIds.length - 1}
                          onClick={() => moveChainSlot(slot, 1)}
                          className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-25"
                          style={{ color: 'var(--text-muted)' }}
                          title="Move right in rack"
                        >
                          <ChevronRight size={9} />
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => removeSlotById(slot)}
                      className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                      title={`Remove ${label}`}
                    >
                      <X size={9} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <span className="hidden md:inline truncate min-w-0" style={{ color: 'var(--text-muted)' }}>
              {Math.round(bpm)} BPM · Add a plug-in to shape this {activeTarget === 'master' ? 'bus' : 'track'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!showFullSynthView && (
            <>
              <button
                ref={addFxBtnRef}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(window.innerWidth - 224, Math.max(8, rect.left));
                  const y = Math.min(window.innerHeight - 250, Math.max(8, rect.bottom + 4));
                  setCtxMenu({ x, y });
                }}
                className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
                title="Add built-in FX plug-in"
              >
                <Plus size={11} style={{ color: activeTarget === 'master' ? 'var(--accent)' : trackColor }} />
                <span>Add FX</span>
              </button>

              {activeChainIds.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleToggleBypassAll}
                    className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{
                      backgroundColor: isChainAllBypassed ? 'color-mix(in srgb, #e09f3e 16%, var(--bg-surface))' : 'var(--bg-surface)',
                      borderColor: isChainAllBypassed ? '#e09f3e' : 'var(--border-subtle)',
                      color: isChainAllBypassed ? '#e09f3e' : 'var(--text-secondary)',
                    }}
                    title="Bypass or re-enable all FX in this chain"
                  >
                    <Power size={10} />
                    <span>{isChainAllBypassed ? 'Bypassed' : 'Bypass All'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleAbCompare}
                    className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-mono font-semibold hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: activeAbSlot === 'B' ? 'var(--accent)' : 'var(--border-subtle)',
                      color: activeAbSlot === 'B' ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                    title="Compare A/B FX chain snapshots"
                  >
                    <span>A/B: {activeAbSlot}</span>
                  </button>
                </>
              )}
            </>
          )}

          {hasBuiltinInstrumentCard && !showFullSynthView && (
            <button
              type="button"
              onClick={() => setShowFullSynthView(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title="Open full synth ADSR curves & playable keyboard"
            >
              <Maximize2 size={10} style={{ color: trackColor }} />
              <span>Synth &amp; Keys</span>
            </button>
          )}
          {currentChainLength > 0 && !showFullSynthView && (
            <button
              onClick={handleClearChain}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 whitespace-nowrap"
              style={{ color: 'var(--text-muted)' }}
              title="Clear all plug-ins on this chain"
            >
              <Trash2 size={11} />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Expanded Full Synth & Keyboard Drawer View (accessible inside Plug-ins without a separate tab) */}
      {showFullSynthView &&
      hasBuiltinInstrumentCard &&
      track &&
      onUpdateInstrument &&
      onSelectInstrumentKind &&
      onApplyPreset &&
      onOctaveChange &&
      onNoteOn &&
      onNoteOff ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <InstrumentPanel
            track={track}
            masterWaveform={masterWaveform}
            octave={octave}
            activeNotes={activeNotes}
            onOctaveChange={onOctaveChange}
            onUpdateInstrument={onUpdateInstrument}
            onSelectInstrumentKind={onSelectInstrumentKind}
            onApplyPreset={onApplyPreset}
            onNoteOn={onNoteOn}
            onNoteOff={onNoteOff}
            onAddAutomation={onAddAutomation}
            onNotify={onNotify}
          />
        </div>
      ) : (
        /* Drop Zone & Right-Click Empty Space Plug-ins Chain Canvas */
        <div
          className="relative flex-1 min-h-0 overflow-x-auto overflow-y-auto p-2.5 transition-colors"
          style={{
            backgroundColor: dropFeedback
              ? dropFeedback.valid
                ? 'color-mix(in srgb, var(--accent) 8%, var(--bg-canvas))'
                : 'rgba(239,75,83,0.08)'
              : 'var(--bg-canvas)',
            boxShadow: dropFeedback
              ? dropFeedback.valid
                ? 'inset 0 0 0 2px var(--accent)'
                : 'inset 0 0 0 2px rgba(239,75,83,0.78)'
              : undefined,
          }}
          onDragOver={(e) => {
            const types = Array.from(e.dataTransfer.types || []);
            if (types.includes('application/x-hexa-vst')) {
              const isInst = types.includes('application/x-hexa-vst-inst');
              if (activeTarget === 'master' || !track) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'none';
                setDropFeedback({
                  valid: false,
                  label: 'Track Required',
                  reason: 'External VST plug-ins can only be dropped on a Track (switch from Master Bus)',
                });
                return;
              }
              if (isInst && track.type !== 'midi') {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'none';
                setDropFeedback({
                  valid: false,
                  label: 'MIDI Track Only',
                  reason: `Instrument VSTs can only be dropped on a MIDI track ("${track.name}" is ${track.type})`,
                });
                return;
              }
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              setDropFeedback({
                valid: true,
                label: isInst
                  ? `Drop Instrument VST onto ${track.name}`
                  : `Drop FX VST onto ${track.name}`,
              });
              return;
            }
            if (types.includes('application/x-hexa-fx') || types.includes('text/plain')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              setDropFeedback({
                valid: true,
                label: 'Drop to insert Plug-in',
              });
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropFeedback(null);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDropFeedback(null);
            const vstRaw = e.dataTransfer.getData('application/x-hexa-vst');
            if (vstRaw) {
              try {
                const plugin = JSON.parse(vstRaw) as HexaExternalPlugin;
                if (activeTarget === 'master' || !track) {
                  onNotify?.('Select a Track (not Master Bus) to drop an external VST plug-in.');
                  return;
                }
                if (plugin.isInstrument && track.type !== 'midi') {
                  onNotify?.(`"${plugin.name}" is an Instrument VST and can only be dropped on a MIDI track.`);
                  return;
                }
                onDropExternalPlugin?.(plugin, track.id);
              } catch {
                // ignore invalid JSON payload
              }
              return;
            }
            let fxId = e.dataTransfer.getData('application/x-hexa-fx');
            if (!fxId) {
              const txt = e.dataTransfer.getData('text/plain');
              if (txt.startsWith('hexa-fx:')) fxId = txt.slice('hexa-fx:'.length);
            }
            if (fxId) handleInsertAny(fxId);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const menuW = 220;
            const menuH = 220;
            const x = Math.min(window.innerWidth - menuW - 8, Math.max(8, e.clientX));
            const y = Math.min(window.innerHeight - menuH - 8, Math.max(8, e.clientY));
            setCtxMenu({ x, y });
          }}
        >
          {dropFeedback && hasAnyRenderedModule && (
            <div
              className="pointer-events-none sticky top-1 z-30 mx-auto mb-1.5 w-fit px-3 py-1 rounded border text-[11px] font-medium shadow-md"
              style={{
                backgroundColor: dropFeedback.valid ? 'var(--bg-elevated)' : 'rgba(42,16,20,0.94)',
                borderColor: dropFeedback.valid ? 'var(--accent)' : 'rgba(239,75,83,0.8)',
                color: dropFeedback.valid ? 'var(--accent)' : '#ff9ca2',
              }}
            >
              {dropFeedback.reason || dropFeedback.label}
            </div>
          )}
          {!hasAnyRenderedModule ? (
            <div
              className="flex flex-col items-center justify-center gap-2 h-full w-full rounded-lg border border-dashed select-none"
              style={{
                borderColor: dropFeedback
                  ? dropFeedback.valid
                    ? 'var(--accent)'
                    : 'rgba(239,75,83,0.8)'
                  : 'var(--border-strong)',
                backgroundColor: dropFeedback
                  ? dropFeedback.valid
                    ? 'color-mix(in srgb, var(--accent) 6%, transparent)'
                    : 'rgba(239,75,83,0.08)'
                  : 'rgba(255,255,255,0.01)',
                color: 'var(--text-muted)',
              }}
            >
              <Sliders
                size={18}
                style={{
                  color: dropFeedback
                    ? dropFeedback.valid
                      ? 'var(--accent)'
                      : '#f06a71'
                    : 'var(--text-muted)',
                  opacity: 0.75,
                }}
              />
              <div
                className="text-[12px] font-medium text-center px-4"
                style={{
                  color: dropFeedback && !dropFeedback.valid ? '#ff9ca2' : 'var(--text-secondary)',
                }}
              >
                {dropFeedback
                  ? dropFeedback.reason || dropFeedback.label
                  : `No plug-ins loaded on ${activeTarget === 'master' ? 'Master Bus' : track?.name || 'Track'}`}
              </div>
              <div className="text-[11px]">
                Drag a plug-in from the Side bar or right-click here to add
              </div>
            </div>
          ) : (
            <div className="flex items-stretch gap-2 h-full min-h-[224px] min-w-max pr-16">
              {/* Slot 0 (Track Source): Loaded External VST Plug-in */}
              {activeTarget === 'track' && track && externalVst && (
                <>
                  <div
                    className="relative flex flex-col w-[304px] shrink-0 rounded-lg border p-2.5 gap-2 overflow-hidden"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor:
                        externalVst.bridgeStatus === 'error'
                          ? '#f06a71'
                          : externalVst.enabled
                          ? 'var(--border-strong)'
                          : 'var(--border-subtle)',
                    }}
                  >
                    <div
                      className="absolute inset-x-0 top-0 h-[2px]"
                      style={{
                        backgroundColor: externalVst.bridgeStatus === 'error' ? '#f06a71' : 'var(--accent)',
                        opacity: externalVst.enabled ? 0.95 : 0.25,
                      }}
                    />

                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold uppercase"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              color: 'var(--accent)',
                            }}
                          >
                            {externalVst.format}
                          </span>
                          <span
                            className="px-1.5 py-0.5 rounded text-[8.5px] font-mono uppercase border"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              backgroundColor: 'var(--bg-sunken)',
                            }}
                          >
                            {externalVst.isInstrument ? 'VSTi' : 'FX'}
                          </span>
                          <span className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {externalVst.name}
                          </span>
                        </div>
                        <div className="text-[10px] truncate mt-0.5 flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                externalVst.bridgeStatus === 'active'
                                  ? '#34b37e'
                                  : externalVst.bridgeStatus === 'error'
                                  ? '#f06a71'
                                  : '#e09f3e',
                            }}
                          />
                          <span className="truncate">
                            {externalVst.vendor} ·{' '}
                            {externalVst.bridgeStatus === 'active'
                              ? 'Active'
                              : externalVst.bridgeStatus === 'loading'
                              ? 'Loading…'
                              : externalVst.bridgeStatus === 'error'
                              ? 'Load Error'
                              : 'Desktop Required'}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleExternalVst?.(track.id, !externalVst.enabled)}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{ color: externalVst.enabled ? 'var(--accent)' : 'var(--text-muted)' }}
                          title={externalVst.enabled ? 'Bypass plug-in' : 'Enable plug-in'}
                        >
                          <Power size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveExternalVst?.(track.id)}
                          className="p-1 rounded hover:bg-[rgba(239,75,83,0.16)] cursor-pointer"
                          style={{ color: '#f06a71' }}
                          title="Unload VST plug-in"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    {(() => {
                      const isOpeningUi = Boolean(openingVstEditorTrackIds?.has(track.id));
                      const isUiOpen = Boolean(openVstEditorTrackIds?.has(track.id));
                      return (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={externalVst.bridgeStatus !== 'active' || isOpeningUi}
                            onClick={() => {
                              if (isOpeningUi) return;
                              onOpenExternalVstEditor?.(track.id);
                            }}
                            className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-semibold cursor-pointer disabled:opacity-55 disabled:cursor-wait hover:bg-[var(--bg-hover)] transition-colors"
                            style={{
                              backgroundColor: isUiOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                              borderColor: isUiOpen ? 'var(--accent)' : 'var(--border-strong)',
                              color: isUiOpen ? 'var(--accent)' : 'var(--text-primary)',
                            }}
                            title={
                              isOpeningUi
                                ? 'Opening plug-in editor window…'
                                : isUiOpen
                                ? 'Bring the open plug-in window to front'
                                : 'Open plug-in editor window'
                            }
                          >
                            {isOpeningUi ? (
                              <Loader2 size={12} className="animate-spin" style={{ color: 'var(--accent)' }} />
                            ) : (
                              <ExternalLink size={12} style={{ color: 'var(--accent)' }} />
                            )}
                            <span>
                              {isOpeningUi ? 'Opening Plugin UI…' : isUiOpen ? 'Plugin UI Open' : 'Open Plugin UI'}
                            </span>
                          </button>

                          {externalVst.isInstrument && (
                            <button
                              type="button"
                              onClick={() => audioEngine.previewNote(track, 60, 0.82, 0.45)}
                              className="p-1.5 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--accent)',
                              }}
                              title="Audition C4 test note"
                            >
                              <Volume2 size={12} />
                            </button>
                          )}

                          {isUiOpen && !isOpeningUi && onCloseExternalVstEditor && (
                            <button
                              type="button"
                              onClick={() => onCloseExternalVstEditor(track.id)}
                              className="p-1.5 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-muted)',
                              }}
                              title="Close plug-in UI window"
                              aria-label="Close plug-in UI window"
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {externalVst.bridgeError && (
                      <div
                        className="px-2 py-1.5 rounded border text-[10px] leading-snug"
                        style={{
                          backgroundColor: 'rgba(239, 75, 83, 0.08)',
                          borderColor: 'rgba(239, 75, 83, 0.35)',
                          color: '#f06a71',
                        }}
                      >
                        {externalVst.bridgeError}
                      </div>
                    )}

                    <div className="flex-1 overflow-y-auto pr-1 space-y-1.5">
                      {(externalVst.params ?? []).length === 0 ? (
                        <div
                          className="h-full flex flex-col justify-between rounded-md border p-2.5"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between text-[9.5px] font-mono uppercase" style={{ color: 'var(--text-secondary)' }}>
                            <span>{externalVst.isInstrument ? 'MIDI In → VSTi Out' : 'Audio Insert FX'}</span>
                            <span style={{ color: externalVst.bridgeStatus === 'active' ? '#34b37e' : 'var(--text-muted)' }}>
                              {externalVst.bridgeStatus === 'active' ? 'Bridged' : 'Standby'}
                            </span>
                          </div>
                          <div className="text-[10px] leading-relaxed my-auto py-1" style={{ color: 'var(--text-muted)' }}>
                            {externalVst.bridgeStatus === 'active'
                              ? 'No exposed automation parameters. Use “Open Plugin UI” above to control the plug-in directly.'
                              : 'Parameters populate automatically once the desktop VST bridge loads this plug-in.'}
                          </div>
                        </div>
                      ) : (
                        (externalVst.params ?? []).slice(0, 16).map((param) => (
                          <div key={param.id} className="space-y-0.5">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="truncate pr-2" style={{ color: 'var(--text-secondary)' }}>
                                {param.name}
                              </span>
                              <span className="font-mono shrink-0" style={{ color: 'var(--text-muted)' }}>
                                {Math.round(param.value * 100)}%{param.label ? ` ${param.label}` : ''}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.001}
                              value={Math.max(0, Math.min(1, param.value))}
                              onChange={(e) => onSetExternalVstParam?.(track.id, param.id, Number(e.target.value))}
                              className="w-full h-1.5 accent-[var(--accent)] cursor-pointer"
                            />
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                  <div className="flex items-center shrink-0 pointer-events-none" style={{ color: 'var(--text-muted)', opacity: 0.45 }}>
                    <ChevronRight size={14} />
                  </div>
                </>
              )}

              {/* Slot 0 (Fallback when no External VST on MIDI/Drum track): Compact Built-in Synth / Drum Kit Card */}
              {hasBuiltinInstrumentCard && track && track.instrument && onUpdateInstrument && (
                <>
                  {(() => {
                    const inst = track.instrument;
                    const kindPresets = INSTRUMENT_PRESETS[inst.kind] || [];
                    const defaultPreset = kindPresets.find((p) => p.presetName === inst.presetName) ?? kindPresets[0];
                    const quickWaves: { id: InstrumentParams['waveform']; label: string }[] = [
                      { id: 'sawtooth', label: 'Saw' },
                      { id: 'square', label: 'Sqr' },
                      { id: 'triangle', label: 'Tri' },
                      { id: 'sine', label: 'Sin' },
                    ];
                    return (
                      <div
                        className="relative flex flex-col justify-between p-2.5 rounded-lg border shrink-0 w-[312px] overflow-hidden"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                        }}
                      >
                        <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: trackColor, opacity: 0.9 }} />
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {INSTRUMENT_LABELS[inst.kind]}
                            </span>
                            <span className="text-[9.5px] font-mono shrink-0" style={{ color: 'var(--text-muted)' }}>
                              · {inst.kind === 'drum-kit' ? 'Drums' : 'Synth'}
                            </span>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <UserPresetButton<InstrumentParams>
                              scope="instrument"
                              category={inst.kind}
                              label="Save"
                              accent={trackColor}
                              compact
                              getCurrentData={() => ({ ...inst })}
                              onLoadData={(data, name) => {
                                const nextPreset: InstrumentParams = {
                                  ...inst,
                                  ...data,
                                  kind: inst.kind,
                                  presetName: name,
                                };
                                onApplyPreset?.(track.id, nextPreset);
                                audioEngine.previewNote(
                                  { ...track, instrument: nextPreset },
                                  inst.kind === 'drum-kit' ? 36 : 60,
                                  0.82,
                                  0.35
                                );
                              }}
                              onNotify={onNotify}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const patch = mutateInstrumentParams(inst);
                                onUpdateInstrument(track.id, patch);
                                audioEngine.previewNote(
                                  { ...track, instrument: { ...inst, ...patch } },
                                  inst.kind === 'drum-kit' ? 36 : 60,
                                  0.8,
                                  0.32
                                );
                              }}
                              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                              title="Subtle randomize"
                            >
                              <Shuffle size={11} />
                            </button>
                            {defaultPreset && (
                              <button
                                type="button"
                                onClick={() => {
                                  onApplyPreset?.(track.id, defaultPreset);
                                  audioEngine.previewNote(
                                    { ...track, instrument: defaultPreset },
                                    inst.kind === 'drum-kit' ? 36 : 60,
                                    0.8,
                                    0.32
                                  );
                                }}
                                className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                                title="Reset to preset defaults"
                              >
                                <RotateCcw size={11} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                audioEngine.previewNote(
                                  track,
                                  inst.kind === 'drum-kit' ? 36 : 60,
                                  0.82,
                                  0.35
                                )
                              }
                              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{ color: trackColor }}
                              title="Audition sound"
                            >
                              <Volume2 size={11} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowFullSynthView(true)}
                              className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                              title="Open full synth ADSR, Oscillator & playable keyboard"
                            >
                              <Keyboard size={10} style={{ color: trackColor }} />
                              <span>Keys</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 mt-1.5">
                          {onSelectInstrumentKind && (
                            <select
                              value={inst.kind}
                              onChange={(e) => onSelectInstrumentKind(track.id, e.target.value as InstrumentKind)}
                              className="rounded border px-1.5 py-1 text-[10.5px] font-medium outline-none cursor-pointer min-w-0"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                              aria-label="Instrument voice"
                            >
                              {(Object.keys(INSTRUMENT_LABELS) as InstrumentKind[]).map((k) => (
                                <option key={k} value={k} style={{ backgroundColor: 'var(--bg-surface)' }}>
                                  {INSTRUMENT_LABELS[k]}
                                </option>
                              ))}
                            </select>
                          )}
                          {onApplyPreset && (
                            <select
                              value={inst.presetName || kindPresets[0]?.presetName || ''}
                              onChange={(e) => {
                                const found = kindPresets.find((p) => p.presetName === e.target.value);
                                if (found) {
                                  onApplyPreset(track.id, found);
                                  audioEngine.previewNote(
                                    { ...track, instrument: found },
                                    inst.kind === 'drum-kit' ? 36 : 60,
                                    0.8,
                                    0.35
                                  );
                                }
                              }}
                              className="rounded border px-1.5 py-1 text-[10.5px] font-mono outline-none cursor-pointer min-w-0"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                              aria-label="Instrument preset"
                            >
                              {kindPresets.map((p) => (
                                <option key={p.presetName} value={p.presetName} style={{ backgroundColor: 'var(--bg-surface)' }}>
                                  {p.presetName}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {inst.kind !== 'drum-kit' && (
                          <div className="grid grid-cols-4 gap-1 mt-1">
                            {quickWaves.map((w) => {
                              const active = inst.waveform === w.id;
                              return (
                                <button
                                  key={w.id}
                                  type="button"
                                  onClick={() => onUpdateInstrument(track.id, { waveform: w.id })}
                                  className="py-0.5 rounded border text-[9px] font-mono cursor-pointer transition-colors"
                                  style={{
                                    backgroundColor: active ? `color-mix(in srgb, ${trackColor} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                                    borderColor: active ? trackColor : 'var(--border-subtle)',
                                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                                  }}
                                >
                                  {w.label}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="my-1">
                          <CompactInstrumentViz inst={inst} color={trackColor} />
                        </div>

                        {inst.kind === 'drum-kit' ? (
                          <div className="flex items-center justify-around gap-1 pt-0.5">
                            <Knob
                              label="Tone"
                              value={inst.tone}
                              min={0}
                              max={1}
                              step={0.01}
                              size={32}
                              defaultValue={0.5}
                              color={trackColor}
                              formatValue={(v) => `${Math.round(v * 100)}%`}
                              onChange={(tone) => onUpdateInstrument(track.id, { tone })}
                              automationParam="inst.tone"
                              hasAutomation={automatedParams.has('inst.tone')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Decay"
                              value={inst.decay}
                              min={0.05}
                              max={0.8}
                              step={0.01}
                              size={32}
                              defaultValue={0.28}
                              color={trackColor}
                              formatValue={(v) => `${Math.round(v * 100)}%`}
                              onChange={(decay) => onUpdateInstrument(track.id, { decay })}
                              automationParam="inst.decay"
                              hasAutomation={automatedParams.has('inst.decay')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Cutoff"
                              value={inst.cutoff}
                              min={800}
                              max={12000}
                              step={100}
                              size={32}
                              defaultValue={9000}
                              color={trackColor}
                              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`)}
                              onChange={(cutoff) => onUpdateInstrument(track.id, { cutoff })}
                              automationParam="inst.cutoff"
                              hasAutomation={automatedParams.has('inst.cutoff')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Drive"
                              value={inst.drive}
                              min={0}
                              max={1}
                              step={0.01}
                              size={32}
                              defaultValue={0.12}
                              color={trackColor}
                              formatValue={(v) => `${Math.round(v * 100)}%`}
                              onChange={(drive) => onUpdateInstrument(track.id, { drive })}
                              automationParam="inst.drive"
                              hasAutomation={automatedParams.has('inst.drive')}
                              onAddAutomation={handleTrackAuto}
                            />
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-0.5 pt-0.5">
                            <Knob
                              label="Cutoff"
                              value={inst.cutoff}
                              min={180}
                              max={10000}
                              step={40}
                              size={30}
                              defaultValue={2400}
                              color={trackColor}
                              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`)}
                              onChange={(cutoff) => onUpdateInstrument(track.id, { cutoff })}
                              automationParam="inst.cutoff"
                              hasAutomation={automatedParams.has('inst.cutoff')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Res"
                              value={inst.resonance}
                              min={0.5}
                              max={10}
                              step={0.1}
                              size={30}
                              defaultValue={1.4}
                              color={trackColor}
                              formatValue={(v) => v.toFixed(1)}
                              onChange={(resonance) => onUpdateInstrument(track.id, { resonance })}
                              automationParam="inst.resonance"
                              hasAutomation={automatedParams.has('inst.resonance')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Drive"
                              value={inst.drive}
                              min={0}
                              max={1}
                              step={0.01}
                              size={30}
                              defaultValue={0.1}
                              color={trackColor}
                              formatValue={(v) => `${Math.round(v * 100)}%`}
                              onChange={(drive) => onUpdateInstrument(track.id, { drive })}
                              automationParam="inst.drive"
                              hasAutomation={automatedParams.has('inst.drive')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Attack"
                              value={inst.attack}
                              min={0.002}
                              max={1.2}
                              step={0.005}
                              size={30}
                              defaultValue={0.01}
                              color={trackColor}
                              formatValue={(v) => (v < 0.1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`)}
                              onChange={(attack) => onUpdateInstrument(track.id, { attack })}
                              automationParam="inst.attack"
                              hasAutomation={automatedParams.has('inst.attack')}
                              onAddAutomation={handleTrackAuto}
                            />
                            <Knob
                              label="Release"
                              value={inst.release}
                              min={0.02}
                              max={2.4}
                              step={0.02}
                              size={30}
                              defaultValue={0.4}
                              color={trackColor}
                              formatValue={(v) => `${v.toFixed(2)}s`}
                              onChange={(release) => onUpdateInstrument(track.id, { release })}
                              automationParam="inst.release"
                              hasAutomation={automatedParams.has('inst.release')}
                              onAddAutomation={handleTrackAuto}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })()}
                  <div className="flex items-center shrink-0 pointer-events-none" style={{ color: 'var(--text-muted)', opacity: 0.45 }}>
                    <ChevronRight size={14} />
                  </div>
                </>
              )}

              {(activeTarget === 'master' ? masterChain : trackChain).map((slot) => (
                <React.Fragment key={slot}>
                  {activeTarget === 'master'
                    ? renderMasterSlot(slot as MasterEffectSlotId)
                    : renderTrackSlot(slot as EffectSlotId)}
                  <div className="flex items-center shrink-0 pointer-events-none" style={{ color: 'var(--text-muted)', opacity: 0.45 }}>
                    <ChevronRight size={14} />
                  </div>
                </React.Fragment>
              ))}

              {/* Trailing compact right-click / drop slot */}
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.min(window.innerWidth - 228, Math.max(8, rect.left));
                  const y = Math.min(window.innerHeight - 228, Math.max(8, rect.top));
                  setCtxMenu({ x, y });
                }}
                className="flex flex-col items-center justify-center gap-1 w-28 shrink-0 rounded-lg border border-dashed cursor-pointer hover:bg-[var(--bg-hover)] transition-colors select-none"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                title="Add a plug-in"
              >
                <Plus size={14} />
                <span className="text-[10px] font-medium">Add Plug-in</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* macOS-style Context Menu for inserting Plug-ins */}
      {ctxMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed z-50 w-[216px] p-1.5 rounded-xl border shadow-2xl backdrop-blur-md"
            style={{
              left: ctxMenu.x,
              top: ctxMenu.y,
              backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 92%, transparent)',
              borderColor: 'var(--border-strong)',
            }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--text-muted)' }}>
              Add {activeTarget === 'master' ? 'Master' : 'Track'} Plug-in
            </div>
            <div className="flex flex-col gap-0.5">
              {menuItems.map((item) => {
                const inserted = activeChainIds.includes(item.id);
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      handleInsertAny(item.id);
                      setCtxMenu(null);
                    }}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                      <div className="flex flex-col min-w-0">
                        <span className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                          {item.label}
                        </span>
                        <span className="text-[9.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {item.desc}
                        </span>
                      </div>
                    </div>
                    {inserted && <Check size={12} style={{ color: item.color }} className="shrink-0" />}
                  </button>
                );
              })}
            </div>
            {currentChainLength > 0 && (
              <>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                <button
                  onClick={() => {
                    handleClearChain();
                    setCtxMenu(null);
                  }}
                  className="flex items-center gap-2 w-full px-2 py-1 rounded-md text-[11px] hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Trash2 size={11} />
                  <span>Clear All Plug-ins</span>
                </button>
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
