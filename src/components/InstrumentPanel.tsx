import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Lock,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Volume2,
  Waves,
} from 'lucide-react';
import { AutomationParamId, DRUM_LANES, InstrumentKind, InstrumentParams, SynthWaveform, Track } from '../types/daw';
import { INSTRUMENT_LABELS, INSTRUMENT_PRESETS } from '../data/presets';
import { isBlackKey, NOTE_KEY_LABELS } from '../utils/music';
import { audioEngine } from '../audio/engine';
import { Knob } from './Knob';
import { UserPresetButton } from './UserPresetButton';

const ADSR_SHAPES: { label: string; patch: Pick<InstrumentParams, 'attack' | 'decay' | 'sustain' | 'release'> }[] = [
  { label: 'Pluck', patch: { attack: 0.004, decay: 0.16, sustain: 0.08, release: 0.18 } },
  { label: 'Keys', patch: { attack: 0.008, decay: 0.34, sustain: 0.42, release: 0.36 } },
  { label: 'Lead', patch: { attack: 0.012, decay: 0.22, sustain: 0.78, release: 0.24 } },
  { label: 'Pad', patch: { attack: 0.38, decay: 0.55, sustain: 0.76, release: 1.15 } },
  { label: 'Swell', patch: { attack: 0.85, decay: 0.4, sustain: 0.82, release: 1.55 } },
];

const FILTER_CHARACTERS: { label: string; cutoff: number; resonance: number; drive: number }[] = [
  { label: 'Warm', cutoff: 950, resonance: 1.1, drive: 0.18 },
  { label: 'Bal', cutoff: 2600, resonance: 1.5, drive: 0.1 },
  { label: 'Bright', cutoff: 6800, resonance: 1.2, drive: 0.08 },
  { label: 'Reso', cutoff: 1900, resonance: 5.4, drive: 0.24 },
];

const DRUM_CHARACTERS: { label: string; tone: number; decay: number; cutoff: number; drive: number }[] = [
  { label: 'Tight', tone: 0.58, decay: 0.14, cutoff: 8200, drive: 0.08 },
  { label: 'Punch', tone: 0.5, decay: 0.26, cutoff: 9200, drive: 0.22 },
  { label: 'Fat', tone: 0.32, decay: 0.46, cutoff: 6400, drive: 0.36 },
  { label: 'Lo-Fi', tone: 0.26, decay: 0.22, cutoff: 2800, drive: 0.44 },
];

type ChordModeId = 'single' | 'oct' | '5th' | 'maj' | 'min' | '7th';

const CHORD_MODES: { id: ChordModeId; label: string; intervals: number[] }[] = [
  { id: 'single', label: '1', intervals: [0] },
  { id: 'oct', label: 'Oct', intervals: [0, 12] },
  { id: '5th', label: '5th', intervals: [0, 7] },
  { id: 'maj', label: 'Maj', intervals: [0, 4, 7] },
  { id: 'min', label: 'Min', intervals: [0, 3, 7] },
  { id: '7th', label: '7th', intervals: [0, 4, 7, 10] },
];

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

interface InstrumentPanelProps {
  track: Track | null;
  masterWaveform: number[];
  octave: number;
  activeNotes: Set<number>;
  onOctaveChange: (oct: number) => void;
  onUpdateInstrument: (trackId: string, patch: Partial<InstrumentParams>) => void;
  onSelectInstrumentKind: (trackId: string, kind: InstrumentKind) => void;
  onApplyPreset: (trackId: string, preset: InstrumentParams) => void;
  onNoteOn: (pitch: number) => void;
  onNoteOff: (pitch: number) => void;
  onAddAutomation?: (trackId: string, param: AutomationParamId, currentNorm: number) => void;
  onNotify?: (msg: string) => void;
}

const WaveformIcon: React.FC<{ wave: SynthWaveform; color: string }> = ({ wave, color }) => {
  const paths: Record<SynthWaveform, string> = {
    sawtooth: 'M 2 10 L 8 3 L 8 10 L 14 3 L 14 10',
    square: 'M 2 10 L 2 3 L 8 3 L 8 10 L 14 10 L 14 3',
    triangle: 'M 2 10 L 5 3 L 11 10 L 14 3',
    sine: 'M 1.5 6.5 C 3.5 1.5, 6 1.5, 8 6.5 C 10 11.5, 12.5 11.5, 14.5 6.5',
  };
  return (
    <svg width="16" height="12" viewBox="0 0 16 12" fill="none" aria-hidden="true">
      <path d={paths[wave]} stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
};

function buildAdsrPaths(attack: number, decay: number, sustain: number, release: number) {
  const w = 156;
  const h = 36;
  const padX = 4;
  const topY = 5;
  const botY = h - 4;
  const usableW = w - padX * 2;

  const aNorm = Math.min(0.28, Math.max(0.03, Math.sqrt(attack / 1.2) * 0.28));
  const dNorm = Math.min(0.3, Math.max(0.05, Math.sqrt(decay / 1.5) * 0.3));
  const rNorm = Math.min(0.28, Math.max(0.05, Math.sqrt(release / 2.4) * 0.28));
  const sHold = Math.max(0.12, 1 - aNorm - dNorm - rNorm);

  const x0 = padX;
  const x1 = x0 + aNorm * usableW;
  const x2 = x1 + dNorm * usableW;
  const x3 = x2 + sHold * usableW;
  const x4 = w - padX;
  const sY = botY - Math.max(0, Math.min(1, sustain)) * (botY - topY);

  const line = `M ${x0} ${botY} L ${x1.toFixed(1)} ${topY} L ${x2.toFixed(1)} ${sY.toFixed(1)} L ${x3.toFixed(1)} ${sY.toFixed(1)} L ${x4} ${botY}`;
  const fill = `${line} L ${x4} ${botY} L ${x0} ${botY} Z`;
  return { line, fill, nodes: [{ x: x1, y: topY }, { x: x2, y: sY }, { x: x3, y: sY }] };
}

function buildFilterCurvePaths(cutoff: number, resonance: number) {
  const w = 128;
  const h = 36;
  const samples = 44;
  const minLog = Math.log10(120);
  const maxLog = Math.log10(14000);
  const fc = Math.max(120, Math.min(12000, cutoff));
  const q = Math.max(0.5, Math.min(10, resonance));

  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const f = Math.pow(10, minLog + t * (maxLog - minLog));
    const ratio = f / fc;
    const denom = Math.sqrt(Math.pow(1 - ratio * ratio, 2) + Math.pow(ratio / q, 2));
    const mag = 1 / Math.max(0.08, denom);
    const db = Math.max(-24, Math.min(14, 20 * Math.log10(mag)));
    const x = t * w;
    const y = h - 4 - ((db + 24) / 38) * (h - 9);
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const line = pts.join(' ');
  const fill = `${line} L ${w} ${h} L 0 ${h} Z`;
  return { line, fill };
}

function buildDrumEnvelopePaths(decay: number, tone: number, drive: number) {
  const w = 180;
  const h = 36;
  const pts: string[] = [];
  const samples = 40;
  const rate = 2.2 + (1 - Math.min(1, decay / 0.8)) * 5.2;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const env = Math.exp(-t * rate);
    const harmonic = Math.sin(t * (10 + tone * 26) * Math.PI * 0.35);
    const shaped = Math.tanh((env * (0.75 + 0.25 * harmonic)) * (1 + drive * 2.5));
    const x = 4 + t * (w - 8);
    const y = h - 5 - Math.abs(shaped) * (h - 10);
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const line = pts.join(' ');
  const fill = `${line} L ${w - 4} ${h - 5} L 4 ${h - 5} Z`;
  return { line, fill };
}

export const InstrumentPanel: React.FC<InstrumentPanelProps> = ({
  track,
  masterWaveform,
  octave,
  activeNotes,
  onOctaveChange,
  onUpdateInstrument,
  onSelectInstrumentKind,
  onApplyPreset,
  onNoteOn,
  onNoteOff,
  onAddAutomation,
  onNotify,
}) => {
  const [mouseDownPitches, setMouseDownPitches] = useState<number[]>([]);
  const [chordMode, setChordMode] = useState<ChordModeId>('single');
  const [holdEnabled, setHoldEnabled] = useState(false);
  const latchedPitchesRef = useRef<number[]>([]);
  const onNoteOffRef = useRef(onNoteOff);
  onNoteOffRef.current = onNoteOff;

  const releaseLatchedNotes = useCallback(() => {
    if (latchedPitchesRef.current.length === 0) return;
    for (const p of latchedPitchesRef.current) {
      onNoteOffRef.current(p);
    }
    latchedPitchesRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      releaseLatchedNotes();
    };
  }, [releaseLatchedNotes, track?.id]);

  const getChordPitches = useCallback(
    (rootPitch: number): number[] => {
      const mode = CHORD_MODES.find((m) => m.id === chordMode) ?? CHORD_MODES[0];
      return mode.intervals.map((i) => Math.max(0, Math.min(127, rootPitch + i)));
    },
    [chordMode]
  );

  const pressKey = useCallback(
    (rootPitch: number) => {
      const pitches = getChordPitches(rootPitch);
      if (holdEnabled) {
        releaseLatchedNotes();
        for (const p of pitches) onNoteOn(p);
        latchedPitchesRef.current = pitches;
        return;
      }
      setMouseDownPitches(pitches);
      for (const p of pitches) onNoteOn(p);
    },
    [getChordPitches, holdEnabled, onNoteOn, releaseLatchedNotes]
  );

  const releasePressedKeys = useCallback(() => {
    if (holdEnabled || mouseDownPitches.length === 0) return;
    for (const p of mouseDownPitches) onNoteOff(p);
    setMouseDownPitches([]);
  }, [holdEnabled, mouseDownPitches, onNoteOff]);

  const automatedParams = useMemo(() => {
    const s = new Set<AutomationParamId>();
    if (track?.automation) {
      for (const l of track.automation) {
        if (l.points.length > 0) s.add(l.param);
      }
    }
    return s;
  }, [track?.automation]);
  const handleTrackAuto =
    track && onAddAutomation
      ? (param: AutomationParamId, currentNorm: number) => onAddAutomation(track.id, param, currentNorm)
      : undefined;

  const inst = track?.instrument;
  const adsr = useMemo(
    () =>
      inst
        ? buildAdsrPaths(inst.attack, inst.decay, inst.sustain, inst.release)
        : null,
    [inst?.attack, inst?.decay, inst?.sustain, inst?.release]
  );
  const filterCurve = useMemo(
    () => (inst ? buildFilterCurvePaths(inst.cutoff, inst.resonance) : null),
    [inst?.cutoff, inst?.resonance]
  );
  const drumEnv = useMemo(
    () =>
      inst ? buildDrumEnvelopePaths(inst.decay, inst.tone, inst.drive) : null,
    [inst?.decay, inst?.tone, inst?.drive]
  );

  if (!track || !inst) {
    return (
      <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
        Select a virtual instrument or drum track to shape its sound.
      </div>
    );
  }

  if (track.type === 'audio') {
    return (
      <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
        {track.name} is an audio recording track. Open Plug-ins to add EQ, drive, compression, delay, or reverb.
      </div>
    );
  }

  const presets = INSTRUMENT_PRESETS[inst.kind] || [];
  const accent = track.color || 'var(--accent)';

  // Keyboard spans 2 full octaves starting from baseMidi (C + octave)
  const baseMidi = (octave + 1) * 12;
  const whiteNotes: number[] = [];
  const allNotes: number[] = [];
  for (let i = 0; i <= 24; i++) {
    const m = baseMidi + i;
    allNotes.push(m);
    if (!isBlackKey(m)) whiteNotes.push(m);
  }

  const scopePath =
    masterWaveform.length > 1
      ? masterWaveform
          .map((v, i) => {
            const x = (i / (masterWaveform.length - 1)) * 136;
            const y = 30 - Math.max(-1, Math.min(1, v * 2.2)) * 24;
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : 'M 0 30 L 136 30';

  const waveOptions: { id: SynthWaveform; label: string }[] = [
    { id: 'sawtooth', label: 'Saw' },
    { id: 'square', label: 'Sqr' },
    { id: 'triangle', label: 'Tri' },
    { id: 'sine', label: 'Sin' },
  ];

  const cardStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-surface)',
    borderColor: 'var(--border-strong)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
  };

  const defaultPreset = presets.find((p) => p.presetName === inst.presetName) ?? presets[0];

  const handleAudition = () => {
    const root = inst.kind === 'drum-kit' ? 36 : 60;
    const pitches = inst.kind === 'drum-kit' ? [36, 42] : getChordPitches(root);
    pitches.forEach((p, idx) => {
      audioEngine.previewNote(track, p, idx === 0 ? 0.84 : 0.62, inst.kind === 'drum-kit' ? 0.28 : 0.48);
    });
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Upper Modular Synth Rack */}
      <div
        className="flex items-stretch gap-2 px-2.5 py-1.5 flex-1 min-h-0 overflow-x-auto overflow-y-hidden"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        {/* Module 1: Instrument Voice, Presets & Oscillator Wave */}
        <div
          className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[224px] overflow-hidden"
          style={cardStyle}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.9 }} />
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                <Waves size={10} style={{ color: accent }} />
                <span>Voice</span>
              </span>
              <div className="flex items-center gap-0.5">
                <UserPresetButton<InstrumentParams>
                  scope="instrument"
                  category={inst.kind}
                  label="Save"
                  accent={accent}
                  compact
                  getCurrentData={() => ({ ...inst })}
                  onLoadData={(data, name) => {
                    const nextPreset: InstrumentParams = {
                      ...inst,
                      ...data,
                      kind: inst.kind,
                      presetName: name,
                    };
                    onApplyPreset(track.id, nextPreset);
                    audioEngine.previewNote(
                      { ...track, instrument: nextPreset },
                      inst.kind === 'drum-kit' ? 36 : 60,
                      0.8,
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
                  <Shuffle size={10} />
                </button>
                {defaultPreset && (
                  <button
                    type="button"
                    onClick={() => {
                      onApplyPreset(track.id, defaultPreset);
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
                    <RotateCcw size={10} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAudition}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: accent }}
                  title={inst.kind === 'drum-kit' ? 'Audition kit' : 'Audition C4 / chord'}
                >
                  <Volume2 size={11} />
                </button>
              </div>
            </div>

            <select
              value={inst.kind}
              onChange={(e) => onSelectInstrumentKind(track.id, e.target.value as InstrumentKind)}
              className="w-full rounded-md border px-2 py-1 text-[11.5px] font-semibold outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-strong)',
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

            <div className="grid grid-cols-2 gap-1">
              {presets.map((p) => {
                const active = inst.presetName === p.presetName;
                return (
                  <button
                    key={p.presetName}
                    onClick={() => {
                      onApplyPreset(track.id, p);
                      audioEngine.previewNote(
                        { ...track, instrument: p },
                        inst.kind === 'drum-kit' ? 36 : 60,
                        0.8,
                        0.35
                      );
                    }}
                    className="px-2 py-1 rounded border text-[10px] font-medium truncate text-left transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? `color-mix(in srgb, ${accent} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                      borderColor: active ? accent : 'var(--border-subtle)',
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                    title={p.presetName}
                  >
                    {p.presetName}
                  </button>
                );
              })}
            </div>
          </div>

          {inst.kind !== 'drum-kit' && (
            <div className="grid grid-cols-4 gap-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              {waveOptions.map((w) => {
                const active = inst.waveform === w.id;
                return (
                  <button
                    key={w.id}
                    onClick={() => onUpdateInstrument(track.id, { waveform: w.id })}
                    className="flex flex-col items-center justify-center gap-0.5 py-0.5 rounded border text-[8.5px] font-mono transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? `color-mix(in srgb, ${accent} 16%, var(--bg-elevated))` : 'var(--bg-sunken)',
                      borderColor: active ? accent : 'var(--border-subtle)',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                    title={w.id}
                  >
                    <WaveformIcon wave={w.id} color={active ? accent : 'var(--text-muted)'} />
                    <span>{w.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {inst.kind === 'drum-kit' ? (
          /* Drum Kit Shaper Module */
          <div
            className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 min-w-[320px] flex-1 max-w-[460px] overflow-hidden"
            style={cardStyle}
          >
            <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                <SlidersHorizontal size={11} style={{ color: accent }} />
                <span>Drum Shaper</span>
              </span>
              <div className="flex items-center gap-1">
                {DRUM_CHARACTERS.map((dc) => {
                  const active = Math.abs(inst.decay - dc.decay) < 0.04 && Math.abs(inst.drive - dc.drive) < 0.06;
                  return (
                    <button
                      key={dc.label}
                      type="button"
                      onClick={() =>
                        onUpdateInstrument(track.id, {
                          tone: dc.tone,
                          decay: dc.decay,
                          cutoff: dc.cutoff,
                          drive: dc.drive,
                        })
                      }
                      className="px-1.5 py-0.5 rounded border text-[9px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? `color-mix(in srgb, ${accent} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                        borderColor: active ? accent : 'var(--border-subtle)',
                        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {dc.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              className="rounded-md border px-1.5 py-1 my-1"
              style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
            >
              <svg width="100%" height={36} viewBox="0 0 180 36" preserveAspectRatio="none">
                <line x1={0} y1={31} x2={180} y2={31} stroke="var(--border-subtle)" strokeWidth={1} />
                {drumEnv && (
                  <>
                    <path d={drumEnv.fill} fill={`color-mix(in srgb, ${accent} 18%, transparent)`} />
                    <path d={drumEnv.line} fill="none" stroke={accent} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
                  </>
                )}
              </svg>
            </div>

            <div className="flex items-center justify-around gap-3 pt-0.5">
              <Knob
                label="Tone"
                value={inst.tone}
                min={0}
                max={1}
                step={0.01}
                size={36}
                defaultValue={0.5}
                color={accent}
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
                size={36}
                defaultValue={0.28}
                color={accent}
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
                size={36}
                defaultValue={9000}
                color={accent}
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
                size={36}
                defaultValue={0.12}
                color={accent}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(drive) => onUpdateInstrument(track.id, { drive })}
                automationParam="inst.drive"
                hasAutomation={automatedParams.has('inst.drive')}
                onAddAutomation={handleTrackAuto}
              />
            </div>
          </div>
        ) : (
          <>
            {/* Module 2: Amp Envelope (ADSR) with Live Curve & Quick Shapes */}
            <div
              className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[262px] overflow-hidden"
              style={cardStyle}
            >
              <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                  Envelope · ADSR
                </span>
                <span className="font-mono tabular-nums text-[9px]" style={{ color: 'var(--text-muted)' }}>
                  {inst.attack < 0.1 ? `${Math.round(inst.attack * 1000)}ms` : `${inst.attack.toFixed(1)}s`} · {Math.round(inst.sustain * 100)}%
                </span>
              </div>

              <div className="grid grid-cols-5 gap-0.5 mt-1">
                {ADSR_SHAPES.map((s) => {
                  const active =
                    Math.abs(inst.attack - s.patch.attack) < 0.025 &&
                    Math.abs(inst.sustain - s.patch.sustain) < 0.08;
                  return (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => onUpdateInstrument(track.id, s.patch)}
                      className="py-0.5 rounded border text-[9px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? `color-mix(in srgb, ${accent} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                        borderColor: active ? accent : 'var(--border-subtle)',
                        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>

              <div
                className="rounded-md border px-1 py-0.5 my-1"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
              >
                <svg width="100%" height={32} viewBox="0 0 156 36" preserveAspectRatio="none">
                  <line x1={0} y1={18} x2={156} y2={18} stroke="var(--border-subtle)" strokeWidth={0.75} strokeDasharray="2 3" />
                  {adsr && (
                    <>
                      <path d={adsr.fill} fill={`color-mix(in srgb, ${accent} 18%, transparent)`} />
                      <path d={adsr.line} fill="none" stroke={accent} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
                      {adsr.nodes.map((n, i) => (
                        <circle key={i} cx={n.x} cy={n.y} r={2.3} fill="var(--bg-surface)" stroke={accent} strokeWidth={1.4} />
                      ))}
                    </>
                  )}
                </svg>
              </div>

              <div className="flex items-center justify-between gap-1">
                <Knob
                  label="Attack"
                  value={inst.attack}
                  min={0.002}
                  max={1.2}
                  step={0.005}
                  size={34}
                  defaultValue={0.01}
                  color={accent}
                  formatValue={(v) => (v < 0.1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`)}
                  onChange={(attack) => onUpdateInstrument(track.id, { attack })}
                  automationParam="inst.attack"
                  hasAutomation={automatedParams.has('inst.attack')}
                  onAddAutomation={handleTrackAuto}
                />
                <Knob
                  label="Decay"
                  value={inst.decay}
                  min={0.02}
                  max={1.5}
                  step={0.01}
                  size={34}
                  defaultValue={0.28}
                  color={accent}
                  formatValue={(v) => `${v.toFixed(2)}s`}
                  onChange={(decay) => onUpdateInstrument(track.id, { decay })}
                  automationParam="inst.decay"
                  hasAutomation={automatedParams.has('inst.decay')}
                  onAddAutomation={handleTrackAuto}
                />
                <Knob
                  label="Sustain"
                  value={inst.sustain}
                  min={0}
                  max={1}
                  step={0.01}
                  size={34}
                  defaultValue={0.45}
                  color={accent}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(sustain) => onUpdateInstrument(track.id, { sustain })}
                  automationParam="inst.sustain"
                  hasAutomation={automatedParams.has('inst.sustain')}
                  onAddAutomation={handleTrackAuto}
                />
                <Knob
                  label="Release"
                  value={inst.release}
                  min={0.02}
                  max={2.4}
                  step={0.02}
                  size={34}
                  defaultValue={0.4}
                  color={accent}
                  formatValue={(v) => `${v.toFixed(2)}s`}
                  onChange={(release) => onUpdateInstrument(track.id, { release })}
                  automationParam="inst.release"
                  hasAutomation={automatedParams.has('inst.release')}
                  onAddAutomation={handleTrackAuto}
                />
              </div>
            </div>

            {/* Module 3: Filter & Character with Live Response Curve & Drive */}
            <div
              className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[252px] overflow-hidden"
              style={cardStyle}
            >
              <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                  Filter &amp; Drive
                </span>
                <span className="font-mono tabular-nums text-[9px]" style={{ color: 'var(--text-muted)' }}>
                  LP12 · {inst.cutoff >= 1000 ? `${(inst.cutoff / 1000).toFixed(1)}k` : `${Math.round(inst.cutoff)}Hz`}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-0.5 mt-1">
                {FILTER_CHARACTERS.map((fc) => {
                  const active = Math.abs(inst.cutoff - fc.cutoff) < 250 && Math.abs(inst.resonance - fc.resonance) < 0.8;
                  return (
                    <button
                      key={fc.label}
                      type="button"
                      onClick={() =>
                        onUpdateInstrument(track.id, {
                          cutoff: fc.cutoff,
                          resonance: fc.resonance,
                          drive: fc.drive,
                        })
                      }
                      className="py-0.5 rounded border text-[9px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? `color-mix(in srgb, ${accent} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
                        borderColor: active ? accent : 'var(--border-subtle)',
                        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {fc.label}
                    </button>
                  );
                })}
              </div>

              <div
                className="rounded-md border px-1 py-0.5 my-1"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
              >
                <svg width="100%" height={32} viewBox="0 0 128 36" preserveAspectRatio="none">
                  <line x1={0} y1={18} x2={128} y2={18} stroke="var(--border-subtle)" strokeWidth={0.75} strokeDasharray="2 3" />
                  {filterCurve && (
                    <>
                      <path d={filterCurve.fill} fill={`color-mix(in srgb, ${accent} 18%, transparent)`} />
                      <path d={filterCurve.line} fill="none" stroke={accent} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  )}
                </svg>
              </div>

              <div className="flex items-center justify-between gap-1">
                <Knob
                  label="Cutoff"
                  value={inst.cutoff}
                  min={180}
                  max={10000}
                  step={40}
                  size={34}
                  defaultValue={2400}
                  color={accent}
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
                  size={34}
                  defaultValue={1.4}
                  color={accent}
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
                  size={34}
                  defaultValue={0.1}
                  color={accent}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(drive) => onUpdateInstrument(track.id, { drive })}
                  automationParam="inst.drive"
                  hasAutomation={automatedParams.has('inst.drive')}
                  onAddAutomation={handleTrackAuto}
                />
                <Knob
                  label={inst.kind === 'electric-piano' ? 'Tine' : inst.kind === 'bass-synth' ? 'Sub' : 'Detune'}
                  value={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? inst.detune : inst.tone}
                  min={0}
                  max={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 30 : 1}
                  step={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 1 : 0.01}
                  size={34}
                  defaultValue={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 10 : 0.5}
                  color={accent}
                  formatValue={(v) =>
                    inst.kind === 'poly-synth' || inst.kind === 'warm-pad'
                      ? `${Math.round(v)}c`
                      : `${Math.round(v * 100)}%`
                  }
                  onChange={(val) =>
                    onUpdateInstrument(
                      track.id,
                      inst.kind === 'poly-synth' || inst.kind === 'warm-pad'
                        ? { detune: val }
                        : { tone: val }
                    )
                  }
                  automationParam={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? undefined : 'inst.tone'}
                  hasAutomation={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? false : automatedParams.has('inst.tone')}
                  onAddAutomation={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? undefined : handleTrackAuto}
                />
              </div>
            </div>
          </>
        )}

        {/* Module 4: Output Oscilloscope */}
        <div
          className="hidden lg:flex flex-col justify-between p-2 rounded-lg border shrink-0 flex-1 min-w-[162px] max-w-[260px]"
          style={cardStyle}
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
              <Activity size={11} style={{ color: accent }} />
              <span>Scope</span>
            </span>
            <span className="font-mono tabular-nums text-[9px]" style={{ color: 'var(--text-muted)' }}>
              Drive {Math.round(inst.drive * 100)}%
            </span>
          </div>
          <div
            className="flex-1 my-1.5 rounded-md border overflow-hidden flex items-center"
            style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
          >
            <svg width="100%" height={60} viewBox="0 0 136 60" preserveAspectRatio="none">
              <line x1={0} y1={15} x2={136} y2={15} stroke="var(--border-subtle)" strokeWidth={0.6} opacity={0.6} />
              <line x1={0} y1={30} x2={136} y2={30} stroke="var(--border-strong)" strokeWidth={0.8} strokeDasharray="3 3" />
              <line x1={0} y1={45} x2={136} y2={45} stroke="var(--border-subtle)" strokeWidth={0.6} opacity={0.6} />
              <line x1={68} y1={0} x2={68} y2={60} stroke="var(--border-subtle)" strokeWidth={0.6} opacity={0.5} />
              <path
                d={scopePath}
                fill="none"
                stroke={accent}
                strokeWidth={1.9}
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div className="flex items-center justify-between text-[9px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
            <span>{inst.kind === 'drum-kit' ? 'Percussion' : inst.waveform.toUpperCase()}</span>
            <span>{activeNotes.size > 0 ? `${activeNotes.size} active` : 'Ready'}</span>
          </div>
        </div>
      </div>

      {/* Bottom Interactive Keyboard or Drum Pads */}
      <div
        className="flex items-center gap-2 px-2.5 py-1.5 border-t shrink-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          height: 68,
        }}
      >
        {inst.kind === 'drum-kit' ? (
          <div className="flex items-center gap-1.5 flex-1 h-full">
            {DRUM_LANES.map((lane) => {
              const hit = activeNotes.has(lane.pitch);
              return (
                <button
                  key={lane.pitch}
                  onPointerDown={() => onNoteOn(lane.pitch)}
                  onPointerUp={() => onNoteOff(lane.pitch)}
                  className="relative flex-1 h-full rounded-md border flex flex-col items-center justify-center gap-0.5 pt-1 active:scale-[0.97] transition-all cursor-pointer overflow-hidden"
                  style={{
                    backgroundColor: hit ? accent : 'var(--bg-elevated)',
                    borderColor: hit ? accent : 'var(--border-strong)',
                    color: hit ? '#101216' : 'var(--text-primary)',
                    boxShadow: hit
                      ? `0 0 14px color-mix(in srgb, ${accent} 55%, transparent)`
                      : 'inset 0 1px 0 rgba(255,255,255,0.04)',
                  }}
                >
                  <span
                    className="absolute inset-x-3 top-1 h-[2px] rounded-full"
                    style={{ backgroundColor: hit ? 'rgba(0,0,0,0.35)' : accent, opacity: hit ? 0.8 : 0.45 }}
                  />
                  <span className="text-[11px] font-semibold leading-none">{lane.name}</span>
                  <span className="font-mono text-[9px] opacity-65">{lane.short}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <>
            {/* Compact Octave, Chord & Hold Play Tools */}
            <div
              className="flex flex-col justify-between gap-1 shrink-0 w-[138px] h-full rounded-md border px-1.5 py-1"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-0.5">
                  <button
                    onClick={() => onOctaveChange(Math.max(1, octave - 1))}
                    className="p-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
                    aria-label="Octave down"
                  >
                    <ChevronLeft size={10} />
                  </button>
                  <span className="font-mono tabular-nums text-[10px] font-bold w-6 text-center" style={{ color: 'var(--text-primary)' }}>
                    C{octave}
                  </span>
                  <button
                    onClick={() => onOctaveChange(Math.min(6, octave + 1))}
                    className="p-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
                    aria-label="Octave up"
                  >
                    <ChevronRight size={10} />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (holdEnabled) {
                      releaseLatchedNotes();
                      setHoldEnabled(false);
                    } else {
                      setHoldEnabled(true);
                    }
                  }}
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-semibold cursor-pointer transition-colors"
                  style={{
                    backgroundColor: holdEnabled ? `color-mix(in srgb, ${accent} 22%, var(--bg-elevated))` : 'var(--bg-elevated)',
                    borderColor: holdEnabled ? accent : 'var(--border-strong)',
                    color: holdEnabled ? accent : 'var(--text-muted)',
                  }}
                  title="Hold / latch played notes while tweaking knobs"
                >
                  <Lock size={8} />
                  <span>Hold</span>
                </button>
              </div>

              <div className="grid grid-cols-6 gap-0.5">
                {CHORD_MODES.map((m) => {
                  const active = chordMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setChordMode(m.id)}
                      className="py-0.5 rounded border text-[8.5px] font-mono cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? `color-mix(in srgb, ${accent} 20%, var(--bg-elevated))` : 'var(--bg-elevated)',
                        borderColor: active ? accent : 'var(--border-subtle)',
                        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                      title={`Chord helper: ${m.label}`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tactile Piano Keys */}
            <div
              className="relative flex flex-1 h-full select-none rounded-md overflow-hidden border"
              style={{ borderColor: 'var(--border-strong)' }}
              onPointerLeave={releasePressedKeys}
            >
              {whiteNotes.map((pitch) => {
                const isPressed = activeNotes.has(pitch);
                const keyLabel = NOTE_KEY_LABELS[pitch - baseMidi];
                const isC = pitch % 12 === 0;
                return (
                  <button
                    key={pitch}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      pressKey(pitch);
                    }}
                    onPointerUp={releasePressedKeys}
                    className="flex-1 h-full rounded-b-[2px] border-r last:border-r-0 flex items-end justify-center pb-1.5 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isPressed ? accent : '#e9edf3',
                      borderColor: '#b5becb',
                      color: isPressed ? '#0e1116' : isC ? '#2b3240' : '#657082',
                      boxShadow: isPressed
                        ? `inset 0 2px 6px rgba(0,0,0,0.22)`
                        : 'inset 0 -3px 0 rgba(0,0,0,0.08)',
                    }}
                  >
                    <span className="font-mono text-[8.5px] font-semibold">
                      {keyLabel || (isC ? `C${Math.floor(pitch / 12) - 1}` : '')}
                    </span>
                  </button>
                );
              })}

              {/* Black keys overlay */}
              {allNotes.map((pitch) => {
                if (!isBlackKey(pitch)) return null;
                const whitesBefore = whiteNotes.filter((w) => w < pitch).length;
                const leftPct = (whitesBefore / whiteNotes.length) * 100;
                const widthPct = (1 / whiteNotes.length) * 60;
                const isPressed = activeNotes.has(pitch);
                const keyLabel = NOTE_KEY_LABELS[pitch - baseMidi];
                return (
                  <button
                    key={pitch}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      pressKey(pitch);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      releasePressedKeys();
                    }}
                    className="absolute top-0 rounded-b-[3px] border z-10 flex items-end justify-center pb-1 cursor-pointer transition-colors"
                    style={{
                      left: `calc(${leftPct}% - ${widthPct / 2}%)`,
                      width: `${widthPct}%`,
                      height: '61%',
                      backgroundColor: isPressed ? accent : '#1a1e26',
                      borderColor: '#0c0f14',
                      color: isPressed ? '#0e1116' : '#8590a2',
                      boxShadow: isPressed
                        ? 'inset 0 2px 4px rgba(0,0,0,0.3)'
                        : '0 2px 4px rgba(0,0,0,0.45), inset 0 -2px 0 rgba(255,255,255,0.06)',
                    }}
                  >
                    <span className="font-mono text-[7.5px]">{keyLabel || ''}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
