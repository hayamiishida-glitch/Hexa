import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, SlidersHorizontal, Waves, Activity } from 'lucide-react';
import { AutomationParamId, DRUM_LANES, InstrumentKind, InstrumentParams, SynthWaveform, Track } from '../types/daw';
import { INSTRUMENT_LABELS, INSTRUMENT_PRESETS } from '../data/presets';
import { isBlackKey, NOTE_KEY_LABELS } from '../utils/music';
import { audioEngine } from '../audio/engine';
import { Knob } from './Knob';
import { UserPresetButton } from './UserPresetButton';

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
  const [mouseDownPitch, setMouseDownPitch] = useState<number | null>(null);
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

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Upper Modular Synth Rack */}
      <div
        className="flex items-stretch gap-2 px-2.5 py-1.5 flex-1 min-h-0 overflow-x-auto overflow-y-hidden"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        {/* Module 1: Instrument Voice, Presets & Oscillator Wave */}
        <div
          className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[214px] overflow-hidden"
          style={cardStyle}
        >
          <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.9 }} />
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                <Waves size={10} style={{ color: accent }} />
                <span>Voice</span>
              </span>
              <UserPresetButton<InstrumentParams>
                scope="instrument"
                category={inst.kind}
                label="Save / Load"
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
            className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 min-w-[290px] flex-1 max-w-[440px] overflow-hidden"
            style={cardStyle}
          >
            <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                <SlidersHorizontal size={11} style={{ color: accent }} />
                <span>Drum Shaper</span>
              </span>
              <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                8-Pad Kit
              </span>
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
            {/* Module 2: Amp Envelope (ADSR) with Live Curve Display */}
            <div
              className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[238px] overflow-hidden"
              style={cardStyle}
            >
              <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                  Envelope · ADSR
                </span>
                <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  Amp
                </span>
              </div>

              <div
                className="rounded-md border px-1 py-0.5 my-1"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
              >
                <svg width="100%" height={36} viewBox="0 0 156 36" preserveAspectRatio="none">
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
                  size={36}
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
                  size={36}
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
                  size={36}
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
                  size={36}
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

            {/* Module 3: Filter & Character with Live Response Curve */}
            <div
              className="relative flex flex-col justify-between p-2 rounded-lg border shrink-0 w-[206px] overflow-hidden"
              style={cardStyle}
            >
              <div className="absolute inset-x-0 top-0 h-[2px]" style={{ backgroundColor: accent, opacity: 0.7 }} />
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
                  Filter & Tone
                </span>
                <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  LP12
                </span>
              </div>

              <div
                className="rounded-md border px-1 py-0.5 my-1"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
              >
                <svg width="100%" height={36} viewBox="0 0 128 36" preserveAspectRatio="none">
                  <line x1={0} y1={18} x2={128} y2={18} stroke="var(--border-subtle)" strokeWidth={0.75} strokeDasharray="2 3" />
                  {filterCurve && (
                    <>
                      <path d={filterCurve.fill} fill={`color-mix(in srgb, ${accent} 18%, transparent)`} />
                      <path d={filterCurve.line} fill="none" stroke={accent} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  )}
                </svg>
              </div>

              <div className="flex items-center justify-around gap-1">
                <Knob
                  label="Cutoff"
                  value={inst.cutoff}
                  min={180}
                  max={10000}
                  step={40}
                  size={36}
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
                  size={36}
                  defaultValue={1.4}
                  color={accent}
                  formatValue={(v) => v.toFixed(1)}
                  onChange={(resonance) => onUpdateInstrument(track.id, { resonance })}
                  automationParam="inst.resonance"
                  hasAutomation={automatedParams.has('inst.resonance')}
                  onAddAutomation={handleTrackAuto}
                />
                <Knob
                  label={inst.kind === 'electric-piano' ? 'Tine' : inst.kind === 'bass-synth' ? 'Sub' : 'Detune'}
                  value={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? inst.detune : inst.tone}
                  min={0}
                  max={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 30 : 1}
                  step={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 1 : 0.01}
                  size={36}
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
            <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
              <Activity size={11} style={{ color: accent }} />
              <span>Scope</span>
            </span>
            <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
              Live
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
                style={{ filter: `drop-shadow(0 0 4px ${accent}55)` }}
              />
            </svg>
          </div>
          <div className="flex items-center justify-between text-[9.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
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
            {/* Compact Octave Control Module */}
            <div
              className="flex flex-col items-center justify-center gap-1 shrink-0 w-[68px] h-full rounded-md border"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <span className="text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Oct
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onOctaveChange(Math.max(1, octave - 1))}
                  className="p-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
                  aria-label="Octave down"
                >
                  <ChevronLeft size={11} />
                </button>
                <span className="font-mono text-[11px] font-bold w-3.5 text-center" style={{ color: 'var(--text-primary)' }}>
                  {octave}
                </span>
                <button
                  onClick={() => onOctaveChange(Math.min(6, octave + 1))}
                  className="p-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
                  aria-label="Octave up"
                >
                  <ChevronRight size={11} />
                </button>
              </div>
              <span className="font-mono text-[8.5px]" style={{ color: 'var(--text-muted)' }}>
                Keys A–L
              </span>
            </div>

            {/* Tactile Piano Keys */}
            <div
              className="relative flex flex-1 h-full select-none rounded-md overflow-hidden border"
              style={{ borderColor: 'var(--border-strong)' }}
              onPointerLeave={() => {
                if (mouseDownPitch !== null) {
                  onNoteOff(mouseDownPitch);
                  setMouseDownPitch(null);
                }
              }}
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
                      setMouseDownPitch(pitch);
                      onNoteOn(pitch);
                    }}
                    onPointerUp={() => {
                      onNoteOff(pitch);
                      setMouseDownPitch(null);
                    }}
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
                      setMouseDownPitch(pitch);
                      onNoteOn(pitch);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      onNoteOff(pitch);
                      setMouseDownPitch(null);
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
