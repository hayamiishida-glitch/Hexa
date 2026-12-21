import React, { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DRUM_LANES, InstrumentKind, InstrumentParams, SynthWaveform, Track } from '../types/daw';
import { INSTRUMENT_LABELS, INSTRUMENT_PRESETS } from '../data/presets';
import { isBlackKey, NOTE_KEY_LABELS } from '../utils/music';
import { audioEngine } from '../audio/engine';
import { Knob } from './Knob';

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
}) => {
  const [mouseDownPitch, setMouseDownPitch] = useState<number | null>(null);

  if (!track) {
    return (
      <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
        Select a virtual instrument or drum track to shape its sound.
      </div>
    );
  }

  if (track.type === 'audio') {
    return (
      <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
        {track.name} is an audio recording track. Open Effects to add EQ, compression, delay, or reverb.
      </div>
    );
  }

  const inst = track.instrument;
  const presets = INSTRUMENT_PRESETS[inst.kind] || [];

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
            const x = (i / (masterWaveform.length - 1)) * 140;
            const y = 24 - Math.max(-1, Math.min(1, v * 2.2)) * 20;
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : 'M 0 24 L 140 24';

  const waveOptions: SynthWaveform[] = ['sawtooth', 'square', 'triangle', 'sine'];

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Upper Synth Controls */}
      <div className="flex items-center justify-between gap-4 px-4 py-2.5 flex-1 min-h-0 overflow-x-auto">
        {/* Left: Instrument Selector + Presets + Waveform */}
        <div className="flex flex-col gap-2 shrink-0 w-52">
          <div className="flex items-center gap-2">
            <select
              value={inst.kind}
              onChange={(e) => onSelectInstrumentKind(track.id, e.target.value as InstrumentKind)}
              className="flex-1 rounded border px-2 py-1 text-[12px] font-semibold outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              {(Object.keys(INSTRUMENT_LABELS) as InstrumentKind[]).map((k) => (
                <option key={k} value={k} style={{ backgroundColor: 'var(--bg-surface)' }}>
                  {INSTRUMENT_LABELS[k]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {presets.map((p) => (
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
                className="px-2 py-0.5 rounded border text-[10px] font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    inst.presetName === p.presetName ? 'var(--accent-soft)' : 'var(--bg-sunken)',
                  borderColor:
                    inst.presetName === p.presetName ? 'var(--accent)' : 'var(--border-subtle)',
                  color:
                    inst.presetName === p.presetName ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {p.presetName}
              </button>
            ))}
          </div>

          {inst.kind !== 'drum-kit' && (
            <div className="flex items-center gap-1 pt-0.5">
              {waveOptions.map((w) => (
                <button
                  key={w}
                  onClick={() => onUpdateInstrument(track.id, { waveform: w })}
                  className="flex-1 py-1 rounded border text-[10px] font-medium capitalize transition-colors cursor-pointer"
                  style={{
                    backgroundColor:
                      inst.waveform === w ? 'var(--bg-elevated)' : 'var(--bg-sunken)',
                    borderColor: inst.waveform === w ? 'var(--accent)' : 'var(--border-subtle)',
                    color: inst.waveform === w ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  {w.slice(0, 3)}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Center: Rotary Synth Parameters */}
        <div
          className="flex items-center gap-4 px-4 py-2 rounded-md border shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {inst.kind === 'drum-kit' ? (
            <>
              <Knob
                label="Tone"
                value={inst.tone}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.5}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(tone) => onUpdateInstrument(track.id, { tone })}
              />
              <Knob
                label="Decay"
                value={inst.decay}
                min={0.05}
                max={0.8}
                step={0.01}
                defaultValue={0.28}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(decay) => onUpdateInstrument(track.id, { decay })}
              />
              <Knob
                label="Cutoff"
                value={inst.cutoff}
                min={800}
                max={12000}
                step={100}
                defaultValue={9000}
                formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`)}
                onChange={(cutoff) => onUpdateInstrument(track.id, { cutoff })}
              />
              <Knob
                label="Drive"
                value={inst.drive}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.12}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(drive) => onUpdateInstrument(track.id, { drive })}
              />
            </>
          ) : (
            <>
              <Knob
                label="Attack"
                value={inst.attack}
                min={0.002}
                max={1.2}
                step={0.005}
                defaultValue={0.01}
                formatValue={(v) => (v < 0.1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`)}
                onChange={(attack) => onUpdateInstrument(track.id, { attack })}
              />
              <Knob
                label="Decay"
                value={inst.decay}
                min={0.02}
                max={1.5}
                step={0.01}
                defaultValue={0.28}
                formatValue={(v) => `${v.toFixed(2)}s`}
                onChange={(decay) => onUpdateInstrument(track.id, { decay })}
              />
              <Knob
                label="Sustain"
                value={inst.sustain}
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.45}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(sustain) => onUpdateInstrument(track.id, { sustain })}
              />
              <Knob
                label="Release"
                value={inst.release}
                min={0.02}
                max={2.4}
                step={0.02}
                defaultValue={0.4}
                formatValue={(v) => `${v.toFixed(2)}s`}
                onChange={(release) => onUpdateInstrument(track.id, { release })}
              />
              <div className="h-10 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
              <Knob
                label="Cutoff"
                value={inst.cutoff}
                min={180}
                max={10000}
                step={40}
                defaultValue={2400}
                formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`)}
                onChange={(cutoff) => onUpdateInstrument(track.id, { cutoff })}
              />
              <Knob
                label="Res"
                value={inst.resonance}
                min={0.5}
                max={10}
                step={0.1}
                defaultValue={1.4}
                formatValue={(v) => v.toFixed(1)}
                onChange={(resonance) => onUpdateInstrument(track.id, { resonance })}
              />
              <Knob
                label={inst.kind === 'electric-piano' ? 'Tine' : inst.kind === 'bass-synth' ? 'Sub' : 'Detune'}
                value={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? inst.detune : inst.tone}
                min={0}
                max={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 30 : 1}
                step={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 1 : 0.01}
                defaultValue={inst.kind === 'poly-synth' || inst.kind === 'warm-pad' ? 10 : 0.5}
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
              />
            </>
          )}
        </div>

        {/* Right: Mini live oscilloscope */}
        <div
          className="hidden lg:flex flex-col items-center gap-1 px-3 py-2 rounded-md border shrink-0"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <svg width={140} height={48} viewBox="0 0 140 48">
            <line x1={0} y1={24} x2={140} y2={24} stroke="var(--border-subtle)" strokeWidth={1} />
            <path d={scopePath} fill="none" stroke={track.color} strokeWidth={1.75} strokeLinecap="round" />
          </svg>
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Output Scope
          </span>
        </div>
      </div>

      {/* Bottom Interactive Keyboard or Drum Pads */}
      <div
        className="flex items-center gap-3 px-3 py-2 border-t shrink-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          height: 88,
        }}
      >
        {inst.kind === 'drum-kit' ? (
          <div className="flex items-center gap-2 flex-1 h-full">
            {DRUM_LANES.map((lane) => (
              <button
                key={lane.pitch}
                onPointerDown={() => onNoteOn(lane.pitch)}
                onPointerUp={() => onNoteOff(lane.pitch)}
                className="flex-1 h-full rounded-md border flex flex-col items-center justify-center gap-1 active:scale-[0.98] transition-transform cursor-pointer"
                style={{
                  backgroundColor: activeNotes.has(lane.pitch)
                    ? track.color
                    : 'var(--bg-elevated)',
                  borderColor: activeNotes.has(lane.pitch)
                    ? track.color
                    : 'var(--border-strong)',
                  color: activeNotes.has(lane.pitch) ? '#141414' : 'var(--text-primary)',
                }}
              >
                <span className="text-[12px] font-semibold">{lane.name}</span>
                <span className="font-mono text-[10px] opacity-65">{lane.short}</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            {/* Octave Shift */}
            <div className="flex flex-col items-center gap-1 shrink-0 w-16">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Octave
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onOctaveChange(Math.max(1, octave - 1))}
                  className="p-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  aria-label="Octave down"
                >
                  <ChevronLeft size={11} />
                </button>
                <span className="font-mono text-[11px] font-semibold w-4 text-center" style={{ color: 'var(--text-primary)' }}>
                  {octave}
                </span>
                <button
                  onClick={() => onOctaveChange(Math.min(6, octave + 1))}
                  className="p-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  aria-label="Octave up"
                >
                  <ChevronRight size={11} />
                </button>
              </div>
              <span className="font-mono text-[9px]" style={{ color: 'var(--text-muted)' }}>
                Keys A–L
              </span>
            </div>

            {/* Piano Keys */}
            <div
              className="relative flex flex-1 h-full select-none"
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
                    className="flex-1 h-full rounded-b-[3px] border flex items-end justify-center pb-1.5 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isPressed ? track.color : '#e8ecf2',
                      borderColor: '#98a1b0',
                      color: isPressed ? '#ffffff' : '#555e6e',
                    }}
                  >
                    <span className="font-mono text-[9px] font-medium">
                      {keyLabel || (pitch % 12 === 0 ? `C${Math.floor(pitch / 12) - 1}` : '')}
                    </span>
                  </button>
                );
              })}

              {/* Black keys overlay */}
              {allNotes.map((pitch) => {
                if (!isBlackKey(pitch)) return null;
                const whitesBefore = whiteNotes.filter((w) => w < pitch).length;
                const leftPct = (whitesBefore / whiteNotes.length) * 100;
                const widthPct = (1 / whiteNotes.length) * 62;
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
                      height: '60%',
                      backgroundColor: isPressed ? track.color : '#1b1f26',
                      borderColor: '#0e1116',
                      color: isPressed ? '#ffffff' : '#8b94a4',
                    }}
                  >
                    <span className="font-mono text-[8px]">{keyLabel || ''}</span>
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
