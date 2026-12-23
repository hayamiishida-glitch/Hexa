import {
  AutomationLane,
  AutomationParamId,
  KeyChangeMarker,
  MidiClipAutomationLane,
  MidiClipAutomationTarget,
  ProjectData,
  ScaleId,
  Track,
} from '../types/daw';
import { gainToDb, NOTE_NAMES } from './music';

export interface ScaleDefinition {
  id: ScaleId;
  label: string;
  short: string;
  intervals: number[];
}

export const SCALE_DEFINITIONS: ScaleDefinition[] = [
  { id: 'major', label: 'Major', short: 'Maj', intervals: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'minor', label: 'Natural Minor', short: 'min', intervals: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'harmonic-minor', label: 'Harmonic Minor', short: 'Hmin', intervals: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'dorian', label: 'Dorian', short: 'Dor', intervals: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'mixolydian', label: 'Mixolydian', short: 'Mix', intervals: [0, 2, 4, 5, 7, 9, 10] },
  { id: 'pentatonic-major', label: 'Pentatonic Major', short: 'PMaj', intervals: [0, 2, 4, 7, 9] },
  { id: 'pentatonic-minor', label: 'Pentatonic Minor', short: 'Pmin', intervals: [0, 3, 5, 7, 10] },
  { id: 'chromatic', label: 'Chromatic', short: 'Chr', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];

export const KEY_COLORS = [
  '#32a8c2',
  '#8b7be8',
  '#34b37e',
  '#e09f3e',
  '#e06a5a',
  '#5b8af0',
  '#d475a2',
];

export function getScaleDefinition(scale: ScaleId): ScaleDefinition {
  return SCALE_DEFINITIONS.find((s) => s.id === scale) || SCALE_DEFINITIONS[1];
}

export function getKeyRootName(root: number): string {
  return NOTE_NAMES[((root % 12) + 12) % 12];
}

export function formatKeyName(root: number, scale: ScaleId, compact = false): string {
  const def = getScaleDefinition(scale);
  return `${getKeyRootName(root)} ${compact ? def.short : def.label}`;
}

export function isPitchInScale(midi: number, root: number, scale: ScaleId): boolean {
  if (scale === 'chromatic') return true;
  const rel = (((midi - root) % 12) + 12) % 12;
  return getScaleDefinition(scale).intervals.includes(rel);
}

export function isPitchRoot(midi: number, root: number): boolean {
  return (((midi - root) % 12) + 12) % 12 === 0;
}

export function snapPitchToScale(midi: number, root: number, scale: ScaleId): number {
  if (isPitchInScale(midi, root, scale)) return midi;
  for (let delta = 1; delta <= 6; delta++) {
    if (isPitchInScale(midi + delta, root, scale)) return Math.min(108, midi + delta);
    if (isPitchInScale(midi - delta, root, scale)) return Math.max(24, midi - delta);
  }
  return midi;
}

/**
 * Shortest-interval intelligent transposition between two musical keys.
 * Shifts by the minimal signed semitone distance (-6..+6) and snaps to the
 * nearest diatonic pitch in the target scale.
 */
export function transposePitchBetweenKeys(
  midi: number,
  fromRoot: number,
  fromScale: ScaleId,
  toRoot: number,
  toScale: ScaleId
): number {
  let diff = (((toRoot - fromRoot) % 12) + 12) % 12;
  if (diff > 6) diff -= 12;
  const shifted = Math.max(24, Math.min(108, midi + diff));
  if (fromScale === toScale && diff === 0) return midi;
  return snapPitchToScale(shifted, toRoot, toScale);
}

export interface ActiveKeyInfo {
  root: number;
  scale: ScaleId;
  source: 'base' | 'marker';
  markerId?: string;
  markerBeat: number;
}

export function getSortedKeyChanges(project: ProjectData): KeyChangeMarker[] {
  return [...(project.keyChanges || [])].sort((a, b) => a.beat - b.beat);
}

export function getKeyAtBeat(project: ProjectData, beat: number): ActiveKeyInfo {
  const baseRoot = project.keyRoot ?? 0;
  const baseScale: ScaleId = project.scaleId ?? 'major';
  const markers = getSortedKeyChanges(project);
  let active: ActiveKeyInfo = {
    root: baseRoot,
    scale: baseScale,
    source: 'base',
    markerBeat: 0,
  };
  for (const m of markers) {
    if (m.beat <= beat + 0.0005) {
      active = {
        root: m.root,
        scale: m.scale,
        source: 'marker',
        markerId: m.id,
        markerBeat: m.beat,
      };
    } else {
      break;
    }
  }
  return active;
}

export function getKeyChangesInsideRange(
  project: ProjectData,
  startBeat: number,
  endBeat: number
): KeyChangeMarker[] {
  return getSortedKeyChanges(project).filter(
    (m) => m.beat > startBeat + 0.01 && m.beat < endBeat - 0.01
  );
}

export function getKeyColor(root: number): string {
  return KEY_COLORS[((root % 12) + 12) % KEY_COLORS.length];
}

// Track Automation parameter definitions & normalized value conversions

export type AutomationCategory = 'Mixer' | 'Instrument' | 'EQ' | 'Drive' | 'Compressor' | 'Delay' | 'Reverb' | 'Reverse';

export interface AutomationParamMeta {
  id: AutomationParamId;
  label: string;
  short: string;
  category: AutomationCategory;
  color: string;
  defaultNorm: number;
  min: number;
  max: number;
  log?: boolean;
}

export const AUTOMATION_PARAMS: AutomationParamMeta[] = [
  // Mixer & Sends
  { id: 'volume', label: 'Volume', short: 'Vol', category: 'Mixer', color: '#32a8c2', defaultNorm: 0.64, min: 0, max: 1.25 },
  { id: 'pan', label: 'Pan', short: 'Pan', category: 'Mixer', color: '#34b37e', defaultNorm: 0.5, min: -1, max: 1 },
  { id: 'cutoff', label: 'Track Filter', short: 'Filt', category: 'Mixer', color: '#e09f3e', defaultNorm: 1.0, min: 120, max: 20000, log: true },
  { id: 'reverbSend', label: 'Reverb Send', short: 'RevS', category: 'Mixer', color: '#8b7be8', defaultNorm: 0.0, min: 0, max: 1 },
  { id: 'delaySend', label: 'Delay Send', short: 'DlyS', category: 'Mixer', color: '#d475a2', defaultNorm: 0.0, min: 0, max: 1 },

  // Instrument / Synth
  { id: 'inst.cutoff', label: 'Synth Cutoff', short: 'Cut', category: 'Instrument', color: '#32a8c2', defaultNorm: 0.72, min: 180, max: 12000, log: true },
  { id: 'inst.resonance', label: 'Synth Resonance', short: 'Res', category: 'Instrument', color: '#5b8af0', defaultNorm: 0.1, min: 0.5, max: 10 },
  { id: 'inst.attack', label: 'Env Attack', short: 'Atk', category: 'Instrument', color: '#34b37e', defaultNorm: 0.01, min: 0.002, max: 1.2 },
  { id: 'inst.decay', label: 'Env Decay', short: 'Dec', category: 'Instrument', color: '#7aa84d', defaultNorm: 0.2, min: 0.02, max: 1.5 },
  { id: 'inst.sustain', label: 'Env Sustain', short: 'Sus', category: 'Instrument', color: '#e09f3e', defaultNorm: 0.45, min: 0, max: 1 },
  { id: 'inst.release', label: 'Env Release', short: 'Rel', category: 'Instrument', color: '#e06a5a', defaultNorm: 0.16, min: 0.02, max: 2.4 },
  { id: 'inst.tone', label: 'Tone / Mod', short: 'Tone', category: 'Instrument', color: '#d475a2', defaultNorm: 0.5, min: 0, max: 1 },
  { id: 'inst.drive', label: 'Synth Drive', short: 'SDrv', category: 'Instrument', color: '#e06a5a', defaultNorm: 0.12, min: 0, max: 1 },

  // Parametric EQ
  { id: 'fx.eq.low', label: 'EQ Low Gain', short: 'LoG', category: 'EQ', color: '#e8984c', defaultNorm: 0.5, min: -12, max: 12 },
  { id: 'fx.eq.mid', label: 'EQ Mid Gain', short: 'MdG', category: 'EQ', color: '#32a8c2', defaultNorm: 0.5, min: -12, max: 12 },
  { id: 'fx.eq.high', label: 'EQ High Gain', short: 'HiG', category: 'EQ', color: '#8b7be8', defaultNorm: 0.5, min: -12, max: 12 },
  { id: 'fx.eq.lowFreq', label: 'EQ Low Freq', short: 'LoF', category: 'EQ', color: '#e8984c', defaultNorm: 0.51, min: 30, max: 450, log: true },
  { id: 'fx.eq.midFreq', label: 'EQ Mid Freq', short: 'MdF', category: 'EQ', color: '#32a8c2', defaultNorm: 0.46, min: 180, max: 7500, log: true },
  { id: 'fx.eq.midQ', label: 'EQ Mid Q', short: 'MdQ', category: 'EQ', color: '#5b8af0', defaultNorm: 0.08, min: 0.3, max: 8 },
  { id: 'fx.eq.highFreq', label: 'EQ High Freq', short: 'HiF', category: 'EQ', color: '#8b7be8', defaultNorm: 0.55, min: 1800, max: 16000, log: true },
  { id: 'fx.eq.outputGain', label: 'EQ Output Trim', short: 'Trim', category: 'EQ', color: '#9aa4b4', defaultNorm: 0.5, min: -12, max: 12 },

  // Warm Drive
  { id: 'fx.drive.amount', label: 'Drive Warmth', short: 'Drv', category: 'Drive', color: '#e09f3e', defaultNorm: 0.2, min: 0, max: 1 },

  // Compressor
  { id: 'fx.comp.threshold', label: 'Comp Threshold', short: 'Thr', category: 'Compressor', color: '#34b37e', defaultNorm: 0.625, min: -48, max: 0 },
  { id: 'fx.comp.ratio', label: 'Comp Ratio', short: 'Rat', category: 'Compressor', color: '#34b37e', defaultNorm: 0.18, min: 1, max: 12 },
  { id: 'fx.comp.makeup', label: 'Comp Makeup', short: 'Mkup', category: 'Compressor', color: '#7aa84d', defaultNorm: 0.16, min: 0, max: 12 },

  // Echo Delay
  { id: 'fx.delay.time', label: 'Delay Time', short: 'DTim', category: 'Delay', color: '#5b8af0', defaultNorm: 0.34, min: 0.05, max: 1.0 },
  { id: 'fx.delay.feedback', label: 'Delay Feedback', short: 'DFbk', category: 'Delay', color: '#5b8af0', defaultNorm: 0.39, min: 0, max: 0.82 },
  { id: 'fx.delay.mix', label: 'Delay Mix', short: 'DMix', category: 'Delay', color: '#d475a2', defaultNorm: 0.22, min: 0, max: 0.9 },

  // Room Reverb
  { id: 'fx.reverb.mix', label: 'Reverb Mix', short: 'RMix', category: 'Reverb', color: '#8b7be8', defaultNorm: 0.24, min: 0, max: 1 },
  { id: 'fx.reverb.preDelay', label: 'Reverb Pre-Delay', short: 'RPre', category: 'Reverb', color: '#8b7be8', defaultNorm: 0.15, min: 0, max: 120 },
  { id: 'fx.reverb.damping', label: 'Reverb Damping', short: 'RDmp', category: 'Reverb', color: '#a389ef', defaultNorm: 0.64, min: 1200, max: 18000, log: true },
  { id: 'fx.reverb.lowCut', label: 'Reverb Low Cut', short: 'RLoC', category: 'Reverb', color: '#a389ef', defaultNorm: 0.24, min: 20, max: 600 },

  // Reverse FX
  { id: 'fx.reverse.mix', label: 'Reverse Mix', short: 'RevM', category: 'Reverse', color: '#d475a2', defaultNorm: 0.48, min: 0, max: 1 },
  { id: 'fx.reverse.windowMs', label: 'Reverse Grain', short: 'RevW', category: 'Reverse', color: '#d475a2', defaultNorm: 0.22, min: 80, max: 2000 },
  { id: 'fx.reverse.feedback', label: 'Reverse Feedback', short: 'RevF', category: 'Reverse', color: '#e06a5a', defaultNorm: 0.26, min: 0, max: 0.82 },
  { id: 'fx.reverse.tone', label: 'Reverse Tone', short: 'RevT', category: 'Reverse', color: '#32a8c2', defaultNorm: 0.88, min: 600, max: 18000, log: true },
  { id: 'fx.reverse.crossfade', label: 'Reverse Smooth', short: 'RevS', category: 'Reverse', color: '#8b7be8', defaultNorm: 0.34, min: 0.02, max: 0.5 },
];

export const AUTOMATION_CATEGORIES: AutomationCategory[] = [
  'Mixer',
  'Instrument',
  'EQ',
  'Drive',
  'Compressor',
  'Delay',
  'Reverb',
  'Reverse',
];

export function getAutomationParamMeta(id: AutomationParamId): AutomationParamMeta {
  return AUTOMATION_PARAMS.find((p) => p.id === id) || AUTOMATION_PARAMS[0];
}

export function normToAutoValue(param: AutomationParamId, norm: number): number {
  const n = Math.max(0, Math.min(1, norm));
  const meta = getAutomationParamMeta(param);
  if (meta.log && meta.min > 0) {
    return meta.min * Math.pow(meta.max / meta.min, n);
  }
  return meta.min + n * (meta.max - meta.min);
}

export function autoValueToNorm(param: AutomationParamId, value: number): number {
  const meta = getAutomationParamMeta(param);
  const clamped = Math.max(meta.min, Math.min(meta.max, value));
  if (meta.log && meta.min > 0) {
    return Math.log(clamped / meta.min) / Math.log(meta.max / meta.min);
  }
  return (clamped - meta.min) / (meta.max - meta.min || 1);
}

export function getTrackParamDefaultNorm(track: Track, param: AutomationParamId): number {
  const eq = track.effects.eq;
  const inst = track.instrument;
  switch (param) {
    case 'volume': return autoValueToNorm(param, track.volume);
    case 'pan': return autoValueToNorm(param, track.pan);
    case 'cutoff': return 1.0;
    case 'reverbSend': return track.sends?.reverb?.enabled ? track.sends.reverb.amount : 0;
    case 'delaySend': return track.sends?.delay?.enabled ? track.sends.delay.amount : 0;
    case 'inst.cutoff': return autoValueToNorm(param, inst.cutoff);
    case 'inst.resonance': return autoValueToNorm(param, inst.resonance);
    case 'inst.drive': return autoValueToNorm(param, inst.drive);
    case 'inst.attack': return autoValueToNorm(param, inst.attack);
    case 'inst.decay': return autoValueToNorm(param, inst.decay);
    case 'inst.sustain': return autoValueToNorm(param, inst.sustain);
    case 'inst.release': return autoValueToNorm(param, inst.release);
    case 'inst.tone': return autoValueToNorm(param, inst.tone);
    case 'fx.eq.low': return autoValueToNorm(param, eq.low);
    case 'fx.eq.mid': return autoValueToNorm(param, eq.mid);
    case 'fx.eq.high': return autoValueToNorm(param, eq.high);
    case 'fx.eq.lowFreq': return autoValueToNorm(param, eq.lowFreq ?? 120);
    case 'fx.eq.midFreq': return autoValueToNorm(param, eq.midFreq ?? 1000);
    case 'fx.eq.midQ': return autoValueToNorm(param, eq.midQ ?? 0.9);
    case 'fx.eq.highFreq': return autoValueToNorm(param, eq.highFreq ?? 6000);
    case 'fx.eq.outputGain': return autoValueToNorm(param, eq.outputGain ?? 0);
    case 'fx.drive.amount': return autoValueToNorm(param, track.effects.drive.amount);
    case 'fx.comp.threshold': return autoValueToNorm(param, track.effects.compressor.threshold);
    case 'fx.comp.ratio': return autoValueToNorm(param, track.effects.compressor.ratio);
    case 'fx.comp.makeup': return autoValueToNorm(param, track.effects.compressor.makeup);
    case 'fx.delay.time': return autoValueToNorm(param, track.effects.delay.time);
    case 'fx.delay.feedback': return autoValueToNorm(param, track.effects.delay.feedback);
    case 'fx.delay.mix': return autoValueToNorm(param, track.effects.delay.mix);
    case 'fx.reverb.mix': return autoValueToNorm(param, track.effects.reverb.mix);
    case 'fx.reverb.preDelay': return autoValueToNorm(param, track.effects.reverb.preDelay ?? 18);
    case 'fx.reverb.damping': return autoValueToNorm(param, track.effects.reverb.damping ?? 6800);
    case 'fx.reverb.lowCut': return autoValueToNorm(param, track.effects.reverb.lowCut ?? 160);
    case 'fx.reverse.mix': return autoValueToNorm(param, track.effects.reverse?.mix ?? 0.48);
    case 'fx.reverse.windowMs': return autoValueToNorm(param, track.effects.reverse?.windowMs ?? 500);
    case 'fx.reverse.feedback': return autoValueToNorm(param, track.effects.reverse?.feedback ?? 0.22);
    case 'fx.reverse.tone': return autoValueToNorm(param, track.effects.reverse?.tone ?? 12000);
    case 'fx.reverse.crossfade': return autoValueToNorm(param, track.effects.reverse?.crossfade ?? 0.18);
  }
}

export function formatAutoValue(param: AutomationParamId, norm: number): string {
  const val = normToAutoValue(param, norm);
  switch (param) {
    case 'volume':
      return val <= 0.005 ? '-inf dB' : `${gainToDb(val)} dB`;
    case 'pan':
      if (Math.abs(val) < 0.03) return 'Center';
      return val < 0 ? `L${Math.round(-val * 100)}` : `R${Math.round(val * 100)}`;
    case 'cutoff':
    case 'inst.cutoff':
    case 'fx.eq.lowFreq':
    case 'fx.eq.midFreq':
    case 'fx.eq.highFreq':
    case 'fx.reverb.damping':
    case 'fx.reverb.lowCut':
    case 'fx.reverse.tone':
      return val >= 1000 ? `${(val / 1000).toFixed(2)} kHz` : `${Math.round(val)} Hz`;
    case 'reverbSend':
    case 'delaySend':
    case 'inst.sustain':
    case 'inst.tone':
    case 'inst.drive':
    case 'fx.drive.amount':
    case 'fx.delay.feedback':
    case 'fx.delay.mix':
    case 'fx.reverb.mix':
    case 'fx.reverse.mix':
    case 'fx.reverse.feedback':
      return `${Math.round(val * 100)}%`;
    case 'fx.reverse.crossfade':
      return `${Math.round((val / 0.5) * 100)}%`;
    case 'inst.attack':
    case 'inst.decay':
    case 'inst.release':
      return val < 0.1 ? `${Math.round(val * 1000)} ms` : `${val.toFixed(2)} s`;
    case 'inst.resonance':
    case 'fx.eq.midQ':
      return val.toFixed(2);
    case 'fx.eq.low':
    case 'fx.eq.mid':
    case 'fx.eq.high':
    case 'fx.eq.outputGain':
      return `${val > 0 ? '+' : ''}${val.toFixed(1)} dB`;
    case 'fx.comp.threshold':
      return `${val.toFixed(1)} dB`;
    case 'fx.comp.makeup':
      return `+${val.toFixed(1)} dB`;
    case 'fx.comp.ratio':
      return `${val.toFixed(1)}:1`;
    case 'fx.delay.time':
    case 'fx.reverb.preDelay':
    case 'fx.reverse.windowMs':
      return `${Math.round(param === 'fx.delay.time' ? val * 1000 : val)} ms`;
  }
}

/**
 * Evaluate a normalized automation lane value (0..1) at a given beat via linear interpolation.
 * Returns null if the lane is disabled or has zero points.
 */
export function evaluateAutomationLane(lane: AutomationLane | undefined, beat: number): number | null {
  if (!lane || !lane.enabled || lane.points.length === 0) return null;
  const pts = lane.points;
  if (pts.length === 1) return Math.max(0, Math.min(1, pts[0].value));
  if (beat <= pts[0].beat) return Math.max(0, Math.min(1, pts[0].value));
  const last = pts[pts.length - 1];
  if (beat >= last.beat) return Math.max(0, Math.min(1, last.value));

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (beat >= a.beat && beat <= b.beat) {
      const span = b.beat - a.beat;
      if (span <= 0.00001) return Math.max(0, Math.min(1, b.value));
      const t = (beat - a.beat) / span;
      return Math.max(0, Math.min(1, a.value + (b.value - a.value) * t));
    }
  }
  return Math.max(0, Math.min(1, last.value));
}

export interface MidiClipAutomationMeta {
  target: MidiClipAutomationTarget;
  label: string;
  shortLabel: string;
  ccNumber: number | null; // null for pitchBend
  bipolar: boolean;
  defaultValue: number; // normalized 0..1
  color: string;
}

export const MIDI_CLIP_AUTOMATION_META: Record<MidiClipAutomationTarget, MidiClipAutomationMeta> = {
  pitchBend: {
    target: 'pitchBend',
    label: 'Pitch Bend',
    shortLabel: 'Pitch',
    ccNumber: null,
    bipolar: true,
    defaultValue: 0.5,
    color: '#38bdf8',
  },
  modWheel: {
    target: 'modWheel',
    label: 'Modulation (CC1)',
    shortLabel: 'Mod CC1',
    ccNumber: 1,
    bipolar: false,
    defaultValue: 0,
    color: '#a78bfa',
  },
  expression: {
    target: 'expression',
    label: 'Expression (CC11)',
    shortLabel: 'Expr CC11',
    ccNumber: 11,
    bipolar: false,
    defaultValue: 1,
    color: '#34d399',
  },
  filterCutoff: {
    target: 'filterCutoff',
    label: 'Filter Cutoff (CC74)',
    shortLabel: 'Cutoff CC74',
    ccNumber: 74,
    bipolar: false,
    defaultValue: 0.5,
    color: '#f59e0b',
  },
  pan: {
    target: 'pan',
    label: 'Stereo Pan (CC10)',
    shortLabel: 'Pan CC10',
    ccNumber: 10,
    bipolar: true,
    defaultValue: 0.5,
    color: '#fb7185',
  },
};

export function evaluateMidiClipAutomation(
  lane: MidiClipAutomationLane | undefined,
  relBeat: number
): number | null {
  if (!lane || !lane.enabled || !lane.points || lane.points.length === 0) return null;
  const pts = [...lane.points].sort((a, b) => a.beat - b.beat);
  if (pts.length === 1) return Math.max(0, Math.min(1, pts[0].value));
  if (relBeat <= pts[0].beat) return Math.max(0, Math.min(1, pts[0].value));
  const last = pts[pts.length - 1];
  if (relBeat >= last.beat) return Math.max(0, Math.min(1, last.value));

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (relBeat >= a.beat && relBeat <= b.beat) {
      const span = b.beat - a.beat;
      if (span <= 0.00001) return Math.max(0, Math.min(1, b.value));
      const t = (relBeat - a.beat) / span;
      return Math.max(0, Math.min(1, a.value + (b.value - a.value) * t));
    }
  }
  return Math.max(0, Math.min(1, last.value));
}

export function formatMidiClipAutomationValue(
  target: MidiClipAutomationTarget,
  normValue: number,
  rangeSemitones = 2
): string {
  const n = Math.max(0, Math.min(1, normValue));
  switch (target) {
    case 'pitchBend': {
      const st = (n - 0.5) * 2 * rangeSemitones;
      if (Math.abs(st) < 0.04) return '0.0 st';
      return `${st > 0 ? '+' : ''}${st.toFixed(1)} st`;
    }
    case 'pan': {
      const p = (n - 0.5) * 2;
      if (Math.abs(p) < 0.03) return 'Center';
      return p < 0 ? `L${Math.round(Math.abs(p) * 100)}` : `R${Math.round(p * 100)}`;
    }
    case 'modWheel':
    case 'expression':
    case 'filterCutoff': {
      return `${Math.round(n * 127)}`;
    }
  }
}

export type ChordVoicingKind = 'triad' | '7th' | '9th' | 'sus4';

export interface SuggestedChord {
  degree: number; // 1-based scale degree (1..7)
  roman: string;
  symbol: string;
  quality: string;
  functionRole: 'tonic' | 'subdominant' | 'dominant' | 'color';
  pitches: number[];
}

const ROMAN_UPPER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const ROMAN_LOWER = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii'];

function getParentDiatonicIntervals(scale: ScaleId): number[] {
  switch (scale) {
    case 'pentatonic-major':
      return [0, 2, 4, 5, 7, 9, 11];
    case 'pentatonic-minor':
      return [0, 2, 3, 5, 7, 8, 10];
    case 'chromatic':
      return [0, 2, 4, 5, 7, 9, 11];
    default:
      return getScaleDefinition(scale).intervals;
  }
}

export function applyChordInversion(pitches: number[], inversion: 0 | 1 | 2): number[] {
  if (pitches.length <= 1 || inversion === 0) return pitches;
  const sorted = [...pitches].sort((a, b) => a - b);
  const count = Math.min(inversion, sorted.length - 1);
  for (let i = 0; i < count; i++) {
    const lowest = sorted.shift();
    if (lowest !== undefined) sorted.push(Math.min(108, lowest + 12));
  }
  return sorted;
}

export function getScaleDiatonicChords(
  root: number,
  scale: ScaleId,
  voicing: ChordVoicingKind = 'triad',
  inversion: 0 | 1 | 2 = 0,
  baseOctaveMidi = 60
): SuggestedChord[] {
  const intervals = getParentDiatonicIntervals(scale);
  const len = intervals.length;
  const baseAnchor = baseOctaveMidi - ((baseOctaveMidi - root) % 12) + (root % 12);
  const normalizedBase =
    baseAnchor < 48 ? baseAnchor + 12 : baseAnchor > 67 ? baseAnchor - 12 : baseAnchor;

  const getScaleMidiAtStep = (step: number): number => {
    const oct = Math.floor(step / len);
    const deg = ((step % len) + len) % len;
    return normalizedBase + intervals[deg] + oct * 12;
  };

  return intervals.map((degInterval, idx) => {
    const rootMidi = getScaleMidiAtStep(idx);
    const thirdMidi = getScaleMidiAtStep(idx + 2);
    const fifthMidi = getScaleMidiAtStep(idx + 4);
    const seventhMidi = getScaleMidiAtStep(idx + 6);
    const ninthMidi = getScaleMidiAtStep(idx + 8);
    const fourthMidi = getScaleMidiAtStep(idx + 3);

    const i3 = (thirdMidi - rootMidi + 12) % 12;
    const i5 = (fifthMidi - rootMidi + 12) % 12;
    const i7 = (seventhMidi - rootMidi + 12) % 12;

    let quality = '';
    let romanBase = ROMAN_UPPER[idx] || `${idx + 1}`;
    if (i3 === 3 && i5 === 6) {
      quality = voicing === '7th' || voicing === '9th' ? 'm7b5' : 'dim';
      romanBase = `${ROMAN_LOWER[idx] || `${idx + 1}`}°`;
    } else if (i3 === 4 && i5 === 8) {
      quality = 'aug';
      romanBase = `${ROMAN_UPPER[idx] || `${idx + 1}`}+`;
    } else if (i3 === 3) {
      romanBase = ROMAN_LOWER[idx] || `${idx + 1}`;
      if (voicing === '7th') quality = i7 === 11 ? 'mMaj7' : 'm7';
      else if (voicing === '9th') quality = 'm9';
      else if (voicing === 'sus4') quality = 'sus4';
      else quality = 'm';
    } else {
      romanBase = ROMAN_UPPER[idx] || `${idx + 1}`;
      if (voicing === '7th') quality = i7 === 11 ? 'maj7' : '7';
      else if (voicing === '9th') quality = i7 === 11 ? 'maj9' : '9';
      else if (voicing === 'sus4') quality = 'sus4';
      else quality = '';
    }

    let rawPitches: number[];
    if (voicing === 'sus4') {
      rawPitches = [rootMidi, fourthMidi, fifthMidi];
    } else if (voicing === '7th') {
      rawPitches = [rootMidi, thirdMidi, fifthMidi, seventhMidi];
    } else if (voicing === '9th') {
      rawPitches = [rootMidi, thirdMidi, fifthMidi, seventhMidi, ninthMidi];
    } else {
      rawPitches = [rootMidi, thirdMidi, fifthMidi];
    }

    const chordRootName = getKeyRootName(root + degInterval);
    const romanSuffix =
      voicing === '7th'
        ? quality === 'm7b5'
          ? 'ø7'
          : '7'
        : voicing === '9th'
        ? '9'
        : voicing === 'sus4'
        ? 'sus4'
        : '';

    const functionRole: SuggestedChord['functionRole'] =
      idx === 0 || idx === 5 || idx === 2
        ? 'tonic'
        : idx === 1 || idx === 3
        ? 'subdominant'
        : idx === 4 || idx === 6
        ? 'dominant'
        : 'color';

    return {
      degree: idx + 1,
      roman: `${romanBase}${romanSuffix}`,
      symbol: `${chordRootName}${quality}`,
      quality,
      functionRole,
      pitches: applyChordInversion(rawPitches, inversion),
    };
  });
}

export interface ChordProgressionTemplate {
  id: string;
  label: string;
  degrees: number[]; // 1-based scale degrees
}

export const CHORD_PROGRESSION_TEMPLATES: ChordProgressionTemplate[] = [
  { id: 'pop', label: 'I – V – vi – IV', degrees: [1, 5, 6, 4] },
  { id: 'jazz', label: 'ii – V – I – vi', degrees: [2, 5, 1, 6] },
  { id: 'emotional', label: 'vi – IV – I – V', degrees: [6, 4, 1, 5] },
  { id: 'minor-epic', label: 'i – VI – III – VII', degrees: [1, 6, 3, 7] },
];


