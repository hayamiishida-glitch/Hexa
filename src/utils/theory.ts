import {
  AutomationLane,
  AutomationParamId,
  KeyChangeMarker,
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

export interface AutomationParamMeta {
  id: AutomationParamId;
  label: string;
  short: string;
  color: string;
  defaultNorm: number;
}

export const AUTOMATION_PARAMS: AutomationParamMeta[] = [
  { id: 'volume', label: 'Volume', short: 'Vol', color: '#32a8c2', defaultNorm: 0.64 },
  { id: 'pan', label: 'Pan', short: 'Pan', color: '#34b37e', defaultNorm: 0.5 },
  { id: 'cutoff', label: 'Filter Cutoff', short: 'Filt', color: '#e09f3e', defaultNorm: 1.0 },
  { id: 'reverbSend', label: 'Reverb Send', short: 'Rev', color: '#8b7be8', defaultNorm: 0.0 },
  { id: 'delaySend', label: 'Delay Send', short: 'Dly', color: '#d475a2', defaultNorm: 0.0 },
];

export function getAutomationParamMeta(id: AutomationParamId): AutomationParamMeta {
  return AUTOMATION_PARAMS.find((p) => p.id === id) || AUTOMATION_PARAMS[0];
}

export function normToAutoValue(param: AutomationParamId, norm: number): number {
  const n = Math.max(0, Math.min(1, norm));
  switch (param) {
    case 'volume':
      return n * 1.25; // 0..1.25 linear gain
    case 'pan':
      return n * 2 - 1; // -1..+1
    case 'cutoff': {
      // Logarithmic 120 Hz .. 20000 Hz
      return 120 * Math.pow(20000 / 120, n);
    }
    case 'reverbSend':
    case 'delaySend':
      return n; // 0..1
  }
}

export function autoValueToNorm(param: AutomationParamId, value: number): number {
  switch (param) {
    case 'volume':
      return Math.max(0, Math.min(1, value / 1.25));
    case 'pan':
      return Math.max(0, Math.min(1, (value + 1) * 0.5));
    case 'cutoff': {
      const clamped = Math.max(120, Math.min(20000, value));
      return Math.log(clamped / 120) / Math.log(20000 / 120);
    }
    case 'reverbSend':
    case 'delaySend':
      return Math.max(0, Math.min(1, value));
  }
}

export function getTrackParamDefaultNorm(track: Track, param: AutomationParamId): number {
  switch (param) {
    case 'volume':
      return autoValueToNorm('volume', track.volume);
    case 'pan':
      return autoValueToNorm('pan', track.pan);
    case 'cutoff':
      return 1.0;
    case 'reverbSend':
      return track.sends?.reverb?.enabled ? track.sends.reverb.amount : 0;
    case 'delaySend':
      return track.sends?.delay?.enabled ? track.sends.delay.amount : 0;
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
      return val >= 1000 ? `${(val / 1000).toFixed(2)} kHz` : `${Math.round(val)} Hz`;
    case 'reverbSend':
    case 'delaySend':
      return `${Math.round(val * 100)}%`;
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
