import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Trash2,
  AlignLeft,
  Grid3X3,
  Music2,
  Lock,
  Sparkles,
  Scissors,
  Copy,
  ClipboardPaste,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { DRUM_LANES, MidiNote, ProjectData, TimelineClip, Track } from '../types/daw';
import { isBlackKey, midiToName, snapValue, uid } from '../utils/music';
import {
  formatKeyName,
  getKeyAtBeat,
  getKeyChangesInsideRange,
  getKeyColor,
  isPitchInScale,
  isPitchRoot,
  snapPitchToScale,
} from '../utils/theory';
import { audioEngine } from '../audio/engine';

interface PianoRollEditorProps {
  project?: ProjectData;
  track: Track | null;
  clip: TimelineClip | null;
  playheadBeat: number;
  bpm: number;
  selectedNoteIds?: string[];
  hasCopiedNotes?: boolean;
  onSelectedNoteIdsChange?: (ids: string[]) => void;
  onCopyNotes?: (notes: MidiNote[]) => void;
  onCutNotes?: (noteIds: string[]) => void;
  onPasteNotes?: () => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<TimelineClip>) => void;
  onCreateClip: (trackId: string) => void;
  onFocusEditor?: () => void;
}

const PITCH_MIN = 36; // C2
const PITCH_MAX = 83; // B5
const ROW_H = 18;
const KEY_W = 54;

export const PianoRollEditor: React.FC<PianoRollEditorProps> = ({
  project,
  track,
  clip,
  playheadBeat,
  bpm,
  selectedNoteIds = [],
  hasCopiedNotes = false,
  onSelectedNoteIdsChange,
  onCopyNotes,
  onCutNotes,
  onPasteNotes,
  onUpdateClip,
  onCreateClip,
  onFocusEditor,
}) => {
  const [gridSnap, setGridSnap] = useState(0.25); // 1/16 note
  const [beatWidth, setBeatWidth] = useState(68);
  const [viewMode, setViewMode] = useState<'auto' | 'piano' | 'drum'>('auto');
  const [scaleLock, setScaleLock] = useState(true);
  const [localSelectedIds, setLocalSelectedIds] = useState<string[]>([]);

  const activeSelectedIds = onSelectedNoteIdsChange ? selectedNoteIds : localSelectedIds;
  const setSelection = (ids: string[]) => {
    if (onSelectedNoteIdsChange) onSelectedNoteIdsChange(ids);
    else setLocalSelectedIds(ids);
  };

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const beatWidthRef = useRef(beatWidth);
  beatWidthRef.current = beatWidth;

  const dragNoteRef = useRef<{
    mode: 'move' | 'resize';
    noteId: string;
    startX: number;
    startY: number;
    origBeat: number;
    origPitch: number;
    origDur: number;
    moved: boolean;
  } | null>(null);

  const pitches = useMemo(() => {
    const arr: number[] = [];
    for (let p = PITCH_MAX; p >= PITCH_MIN; p--) arr.push(p);
    return arr;
  }, []);

  // Ctrl + Scroll => smooth zoom in/out; Alt + Scroll => smooth horizontal pan
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0024);
        const cur = beatWidthRef.current;
        const next = Math.max(28, Math.min(220, Math.round(cur * factor)));
        if (next !== cur) {
          const rect = el.getBoundingClientRect();
          const mouseX = Math.max(0, e.clientX - rect.left - KEY_W);
          const beatAtCursor = (el.scrollLeft + mouseX) / cur;
          setBeatWidth(next);
          window.requestAnimationFrame(() => {
            if (scrollRef.current) {
              scrollRef.current.scrollLeft = Math.max(0, beatAtCursor * next - mouseX);
            }
          });
        }
        return;
      }
      if (e.altKey) {
        e.preventDefault();
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        el.scrollLeft = Math.max(0, el.scrollLeft + delta);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [clip?.id, viewMode]);

  if (!track) {
    return (
      <div
        className="flex items-center justify-center h-full text-[13px]"
        style={{ color: 'var(--text-muted)' }}
      >
        Select a track to edit clips, notes, or drum patterns.
      </div>
    );
  }

  if (!clip) {
    return (
      <div
        className="flex flex-col items-center justify-center h-full gap-3"
        style={{ color: 'var(--text-muted)' }}
      >
        <p className="text-[13px]">
          {track.type === 'audio'
            ? `No audio clip selected on ${track.name}. Import a file or arm and press Record.`
            : `No clip selected on ${track.name}.`}
        </p>
        {track.type !== 'audio' && (
          <button
            onClick={() => onCreateClip(track.id)}
            className="px-3 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-contrast)',
            }}
          >
            Create {track.type === 'drum' ? 'Drum Pattern' : 'MIDI Clip'}
          </button>
        )}
      </div>
    );
  }

  // Audio clip inspector
  if (clip.type === 'audio') {
    const peaks = clip.peaks || [];
    const barCount = Math.min(200, peaks.length || 1);
    const step = (peaks.length || 1) / barCount;
    return (
      <div className="flex flex-col h-full p-3 gap-3" onMouseDown={() => onFocusEditor?.()}>
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {clip.name}
            </span>
            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {(clip.audioDurationSec || 0).toFixed(2)}s · {clip.durationBeats.toFixed(1)} beats ·{' '}
              {bpm} BPM
            </span>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <span>Clip Gain</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.02}
                value={clip.gain ?? 1}
                onChange={(e) =>
                  onUpdateClip(track.id, clip.id, { gain: parseFloat(e.target.value) })
                }
                className="daw-slider w-24"
              />
              <span className="font-mono w-9 text-right tabular-nums">
                {Math.round((clip.gain ?? 1) * 100)}%
              </span>
            </label>
          </div>
        </div>
        <div
          className="flex-1 rounded-md border overflow-hidden p-2"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {peaks.length > 0 ? (
            <svg className="w-full h-full" viewBox={`0 0 ${barCount} 100`} preserveAspectRatio="none">
              <line x1={0} y1={50} x2={barCount} y2={50} stroke="var(--border-subtle)" strokeWidth={0.4} />
              {Array.from({ length: barCount }).map((_, i) => {
                const p = (peaks[Math.floor(i * step)] || 0) * (clip.gain ?? 1);
                const h = Math.max(2, Math.min(96, p * 88));
                return (
                  <rect
                    key={i}
                    x={i + 0.12}
                    y={50 - h / 2}
                    width={0.72}
                    height={h}
                    rx={0.2}
                    fill={track.color}
                    fillOpacity={0.85}
                  />
                );
              })}
            </svg>
          ) : (
            <div className="flex items-center justify-center h-full text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Audio waveform preview unavailable
            </div>
          )}
        </div>
      </div>
    );
  }

  const notes = clip.notes || [];
  const selectedSet = new Set(activeSelectedIds);
  const selectedNotes = notes.filter((n) => selectedSet.has(n.id));
  const isDrumView = viewMode === 'drum' || (viewMode === 'auto' && clip.type === 'drum');
  const localPlayhead = playheadBeat - clip.startBeat;

  const updateNotes = (nextNotes: MidiNote[]) => {
    onUpdateClip(track.id, clip.id, { notes: nextNotes });
  };

  const handleQuantize = () => {
    const snapRes = gridSnap || 0.25;
    const onlySelected = selectedSet.size > 0;
    updateNotes(
      notes.map((n) => {
        if (onlySelected && !selectedSet.has(n.id)) return n;
        return {
          ...n,
          startBeat: Math.min(
            Math.max(0, clip.durationBeats - 0.125),
            snapValue(n.startBeat, snapRes)
          ),
        };
      })
    );
  };

  const handleDeleteSelected = () => {
    if (selectedSet.size === 0) return;
    updateNotes(notes.filter((n) => !selectedSet.has(n.id)));
    setSelection([]);
  };

  // Drum Step Sequencer View
  if (isDrumView) {
    const stepsPerBeat = 4; // 16th-note resolution
    const stepCount = Math.max(16, Math.min(64, Math.round(clip.durationBeats * stepsPerBeat)));

    const toggleDrumStep = (pitch: number, stepIdx: number) => {
      const stepBeat = stepIdx / stepsPerBeat;
      const existing = notes.find(
        (n) => n.pitch === pitch && Math.abs(n.startBeat - stepBeat) < 0.08
      );
      if (existing) {
        updateNotes(notes.filter((n) => n.id !== existing.id));
      } else {
        audioEngine.previewNote(track, pitch, 0.85, 0.25);
        updateNotes([
          ...notes,
          {
            id: uid('n'),
            pitch,
            startBeat: stepBeat,
            durationBeats: 0.25,
            velocity: stepIdx % 4 === 0 ? 0.92 : 0.72,
          },
        ]);
      }
    };

    return (
      <div className="flex flex-col h-full overflow-hidden" onMouseDown={() => onFocusEditor?.()}>
        {/* Toolbar */}
        <div
          className="flex items-center justify-between px-3 h-8 shrink-0 border-b text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {clip.name}
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              · {stepCount} steps ({clip.durationBeats} beats)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleQuantize}
              className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Quantize hits (Ctrl+U)"
            >
              <AlignLeft size={11} />
              <span>Quantize</span>
            </button>
            <button
              onClick={() => setViewMode('piano')}
              className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Music2 size={11} />
              <span>Piano Roll</span>
            </button>
            <button
              onClick={() => updateNotes([])}
              className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Trash2 size={11} />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Step Grid */}
        <div className="flex-1 overflow-auto p-2.5">
          <div className="flex flex-col gap-1 min-w-max">
            {DRUM_LANES.map((lane) => (
              <div key={lane.pitch} className="flex items-center gap-1.5">
                <button
                  onClick={() => audioEngine.previewNote(track, lane.pitch, 0.85, 0.25)}
                  className="flex items-center justify-between w-28 px-2 py-1 rounded text-[11px] font-medium border hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                  title={`Trigger ${lane.name}`}
                >
                  <span className="truncate">{lane.name}</span>
                  <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {lane.short}
                  </span>
                </button>

                <div className="flex items-center gap-1">
                  {Array.from({ length: stepCount }).map((_, stepIdx) => {
                    const stepBeat = stepIdx / stepsPerBeat;
                    const hit = notes.find(
                      (n) => n.pitch === lane.pitch && Math.abs(n.startBeat - stepBeat) < 0.08
                    );
                    const isQuarter = stepIdx % 4 === 0;
                    const isPlayheadHere =
                      localPlayhead >= stepBeat && localPlayhead < stepBeat + 0.25;
                    const groupShade = Math.floor(stepIdx / 4) % 2 === 1;

                    return (
                      <button
                        key={stepIdx}
                        onClick={() => toggleDrumStep(lane.pitch, stepIdx)}
                        className="w-7 h-6 rounded-[3px] border transition-colors cursor-pointer relative"
                        style={{
                          backgroundColor: hit
                            ? track.color
                            : groupShade
                            ? 'var(--bg-elevated)'
                            : 'var(--bg-sunken)',
                          borderColor: isPlayheadHere
                            ? 'var(--text-primary)'
                            : hit
                            ? track.color
                            : isQuarter
                            ? 'var(--border-strong)'
                            : 'var(--border-subtle)',
                          opacity: hit ? 0.55 + hit.velocity * 0.45 : 1,
                        }}
                        aria-label={`${lane.name} step ${stepIdx + 1}`}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Melodic Piano Roll View
  const gridWidth = Math.max(640, clip.durationBeats * beatWidth);
  const activeClipKey = project
    ? getKeyAtBeat(project, clip.startBeat)
    : { root: 0, scale: 'major' as const, source: 'base' as const, markerBeat: 0 };
  const innerKeyChanges = project
    ? getKeyChangesInsideRange(project, clip.startBeat, clip.startBeat + clip.durationBeats)
    : [];
  const outOfKeyCount = project
    ? notes.filter((n) => {
        const k = getKeyAtBeat(project, clip.startBeat + n.startBeat);
        return !isPitchInScale(n.pitch, k.root, k.scale);
      }).length
    : 0;

  const handleFitToKey = () => {
    if (!project) return;
    updateNotes(
      notes.map((n) => {
        const k = getKeyAtBeat(project, clip.startBeat + n.startBeat);
        return { ...n, pitch: snapPitchToScale(n.pitch, k.root, k.scale) };
      })
    );
  };

  const handleCellClick = (e: React.MouseEvent, pitch: number) => {
    onFocusEditor?.();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left;
    const rawBeat = x / beatWidth;
    const startBeat = Math.min(
      Math.max(0, clip.durationBeats - 0.125),
      gridSnap > 0 ? snapValue(rawBeat, gridSnap) : rawBeat
    );
    const defaultDur = Math.max(gridSnap || 0.5, 0.5);
    const keyHere = project ? getKeyAtBeat(project, clip.startBeat + startBeat) : activeClipKey;
    const finalPitch =
      scaleLock && project ? snapPitchToScale(pitch, keyHere.root, keyHere.scale) : pitch;

    audioEngine.previewNote(track, finalPitch, 0.78, 0.28);
    const newNote: MidiNote = {
      id: uid('n'),
      pitch: finalPitch,
      startBeat,
      durationBeats: Math.min(defaultDur, Math.max(0.125, clip.durationBeats - startBeat)),
      velocity: 0.78,
    };
    updateNotes([...notes, newNote]);
    setSelection([newNote.id]);
  };

  const handleNotePointerMove = (e: React.PointerEvent) => {
    const r = dragNoteRef.current;
    if (!r) return;
    const dx = e.clientX - r.startX;
    const dy = e.clientY - r.startY;
    if (!r.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    r.moved = true;

    const freeMove = e.altKey;

    if (r.mode === 'resize') {
      const dBeats = dx / beatWidth;
      const snapRes = freeMove ? 0 : gridSnap || 0.125;
      const rawDur = r.origDur + dBeats;
      const nextDur = Math.max(0.0625, snapRes > 0 ? snapValue(rawDur, snapRes) : rawDur);
      updateNotes(notes.map((n) => (n.id === r.noteId ? { ...n, durationBeats: nextDur } : n)));
      return;
    }

    // Move note pitch + startBeat
    const dBeats = dx / beatWidth;
    const snapRes = freeMove ? 0 : gridSnap > 0 ? gridSnap : 0;
    const rawBeat = r.origBeat + dBeats;
    const snappedBeat = snapRes > 0 ? snapValue(rawBeat, snapRes) : rawBeat;
    const nextStart = Math.max(0, Math.min(clip.durationBeats - 0.125, snappedBeat));
    const rowShift = Math.round(dy / ROW_H);
    const rawPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, r.origPitch - rowShift));
    const keyHere = project ? getKeyAtBeat(project, clip.startBeat + nextStart) : activeClipKey;
    const nextPitch =
      scaleLock && project ? snapPitchToScale(rawPitch, keyHere.root, keyHere.scale) : rawPitch;

    updateNotes(
      notes.map((n) =>
        n.id === r.noteId ? { ...n, startBeat: nextStart, pitch: nextPitch } : n
      )
    );
  };

  return (
    <div
      className="flex flex-col h-full overflow-hidden"
      onMouseDown={() => onFocusEditor?.()}
      onPointerMove={handleNotePointerMove}
      onPointerUp={() => {
        dragNoteRef.current = null;
      }}
    >
      {/* Toolbar */}
      <div
        className="flex items-center justify-between px-3 h-8 shrink-0 border-b text-[11px] gap-2 overflow-x-auto"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <span className="font-semibold truncate max-w-[140px]" style={{ color: 'var(--text-primary)' }}>
            {clip.name}
          </span>
          {project && (
            <span
              className="px-1.5 py-0.5 rounded font-mono text-[9.5px] font-semibold border shrink-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                borderColor: 'color-mix(in srgb, var(--accent) 38%, transparent)',
                color: 'var(--text-primary)',
              }}
              title="Active musical key at clip start"
            >
              {formatKeyName(activeClipKey.root, activeClipKey.scale, true)}
            </span>
          )}
          <span className="truncate hidden lg:inline font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
            · {notes.length} notes
            {selectedNotes.length > 0 ? ` (${selectedNotes.length} sel)` : ''}
            {outOfKeyCount > 0 ? ` · ${outOfKeyCount} out of key` : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Edit / Clipboard Actions */}
          <button
            onClick={() => {
              const target = selectedNotes.length > 0 ? selectedNotes : notes;
              if (target.length > 0) onCopyNotes?.(target);
            }}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Copy selected notes (Ctrl+C)"
          >
            <Copy size={11} />
          </button>
          <button
            onClick={() => {
              const ids = selectedNotes.length > 0 ? selectedNotes.map((n) => n.id) : notes.map((n) => n.id);
              if (ids.length > 0) onCutNotes?.(ids);
            }}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Cut selected notes (Ctrl+X)"
          >
            <Scissors size={11} />
          </button>
          <button
            onClick={() => onPasteNotes?.()}
            disabled={!hasCopiedNotes}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Paste notes (Ctrl+V)"
          >
            <ClipboardPaste size={11} />
          </button>

          {project && (
            <>
              <button
                onClick={() => setScaleLock((v) => !v)}
                className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] cursor-pointer transition-colors"
                style={{
                  backgroundColor: scaleLock ? 'var(--accent-soft)' : 'transparent',
                  borderColor: scaleLock ? 'var(--accent)' : 'var(--border-subtle)',
                  color: scaleLock ? 'var(--accent)' : 'var(--text-secondary)',
                }}
                title="When on, new notes snap automatically into the active key"
              >
                <Lock size={10} />
                <span>Scale Lock</span>
              </button>
              {outOfKeyCount > 0 && (
                <button
                  onClick={handleFitToKey}
                  className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] cursor-pointer hover:brightness-110 transition-colors"
                  style={{
                    backgroundColor: 'rgba(224, 159, 62, 0.16)',
                    borderColor: 'rgba(224, 159, 62, 0.55)',
                    color: '#f2bd6b',
                  }}
                  title="Snap all out-of-key notes into the active scale"
                >
                  <Sparkles size={10} />
                  <span>Fit to Key</span>
                </button>
              )}
            </>
          )}

          <label className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
            <span>Grid</span>
            <select
              value={gridSnap}
              onChange={(e) => setGridSnap(Number(e.target.value))}
              className="rounded border px-1 py-0.5 text-[11px] font-mono outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value={0}>Free</option>
              <option value={1}>1/4</option>
              <option value={0.5}>1/8</option>
              <option value={0.25}>1/16</option>
              <option value={0.125}>1/32</option>
            </select>
          </label>

          <button
            onClick={handleQuantize}
            className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title={selectedNotes.length > 0 ? 'Quantize selected notes (Ctrl+U)' : 'Quantize all notes (Ctrl+U)'}
          >
            <AlignLeft size={11} />
            <span>Quantize</span>
          </button>

          {/* Zoom buttons */}
          <div className="flex items-center gap-0.5 border-l pl-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => setBeatWidth((w) => Math.max(28, Math.round(w * 0.85)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom out (Ctrl+Scroll)"
            >
              <ZoomOut size={11} />
            </button>
            <button
              onClick={() => setBeatWidth((w) => Math.min(220, Math.round(w * 1.18)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom in (Ctrl+Scroll)"
            >
              <ZoomIn size={11} />
            </button>
          </div>

          {clip.type === 'drum' && (
            <button
              onClick={() => setViewMode('drum')}
              className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Grid3X3 size={11} />
              <span>Step Grid</span>
            </button>
          )}
          <button
            onClick={() => (selectedNotes.length > 0 ? handleDeleteSelected() : updateNotes([]))}
            className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title={selectedNotes.length > 0 ? 'Delete selected notes' : 'Clear all notes'}
          >
            <Trash2 size={11} />
            <span>{selectedNotes.length > 0 ? 'Del Sel' : 'Clear'}</span>
          </button>
        </div>
      </div>

      {/* Piano Keys + Scrollable Grid */}
      <div ref={scrollRef} className="flex-1 overflow-auto relative">
        <div className="flex min-w-max">
          {/* Sticky left piano keys */}
          <div
            className="sticky left-0 z-20 shrink-0 border-r"
            style={{
              width: KEY_W,
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            {pitches.map((p) => {
              const black = isBlackKey(p);
              const isC = p % 12 === 0;
              const isRoot = project ? isPitchRoot(p, activeClipKey.root) : false;
              const inScale = project ? isPitchInScale(p, activeClipKey.root, activeClipKey.scale) : true;
              return (
                <button
                  key={p}
                  onMouseDown={() => audioEngine.previewNote(track, p, 0.8, 0.35)}
                  className="relative flex items-center justify-end pr-1.5 w-full border-b font-mono text-[9px] cursor-pointer hover:brightness-110"
                  style={{
                    height: ROW_H,
                    backgroundColor: isRoot
                      ? 'color-mix(in srgb, var(--accent) 42%, #1d222b)'
                      : black
                      ? '#181a20'
                      : '#d9dde4',
                    color: isRoot ? '#ffffff' : black ? '#a0a8b8' : '#252932',
                    borderColor: 'var(--border-subtle)',
                    fontWeight: isRoot || isC ? 700 : 400,
                    opacity: inScale ? 1 : 0.62,
                  }}
                >
                  {isRoot && (
                    <span
                      className="absolute left-1 w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                  )}
                  {isRoot || isC || black ? midiToName(p) : ''}
                </button>
              );
            })}
          </div>

          {/* Note Grid */}
          <div className="relative" style={{ width: gridWidth }}>
            {/* Beat grid lines */}
            <div className="absolute inset-0 pointer-events-none z-0">
              {Array.from({ length: Math.ceil(clip.durationBeats * 2) }).map((_, i) => {
                const beat = i * 0.5;
                const isBar = beat % 4 === 0;
                const isWhole = beat % 1 === 0;
                return (
                  <div
                    key={i}
                    className="absolute top-0 bottom-0 w-px"
                    style={{
                      left: beat * beatWidth,
                      backgroundColor: isBar
                        ? 'var(--grid-bar)'
                        : isWhole
                        ? 'var(--grid-beat)'
                        : 'var(--grid-sub)',
                    }}
                  />
                );
              })}
            </div>

            {pitches.map((p) => {
              const black = isBlackKey(p);
              const isC = p % 12 === 0;
              const isRoot = project ? isPitchRoot(p, activeClipKey.root) : false;
              const inScale = project ? isPitchInScale(p, activeClipKey.root, activeClipKey.scale) : true;
              return (
                <div
                  key={p}
                  onClick={(e) => handleCellClick(e, p)}
                  className="relative border-b cursor-crosshair"
                  style={{
                    height: ROW_H,
                    borderColor: isC ? 'var(--grid-bar)' : 'var(--border-subtle)',
                    backgroundColor: isRoot
                      ? 'color-mix(in srgb, var(--accent) 12%, transparent)'
                      : inScale
                      ? black
                        ? 'rgba(0,0,0,0.08)'
                        : 'rgba(255,255,255,0.025)'
                      : 'rgba(0,0,0,0.24)',
                  }}
                />
              );
            })}

            {/* Mid-song Key Change vertical divider flags inside clip */}
            {innerKeyChanges.map((kc) => {
              const relBeat = kc.beat - clip.startBeat;
              const kColor = getKeyColor(kc.root);
              return (
                <div
                  key={kc.id}
                  className="absolute top-0 bottom-0 z-10 pointer-events-none"
                  style={{
                    left: relBeat * beatWidth,
                    borderLeft: `1.5px dashed ${kColor}`,
                  }}
                >
                  <span
                    className="absolute top-1 left-1 px-1 py-0.5 rounded font-mono text-[8.5px] font-semibold whitespace-nowrap"
                    style={{ backgroundColor: `${kColor}28`, color: kColor }}
                  >
                    {formatKeyName(kc.root, kc.scale, true)}
                  </span>
                </div>
              );
            })}

            {/* Rendered Notes */}
            {notes.map((note) => {
              const rowIdx = PITCH_MAX - note.pitch;
              if (rowIdx < 0 || rowIdx >= pitches.length) return null;
              const noteKey = project ? getKeyAtBeat(project, clip.startBeat + note.startBeat) : activeClipKey;
              const inKey = project ? isPitchInScale(note.pitch, noteKey.root, noteKey.scale) : true;
              const isSelected = selectedSet.has(note.id);
              return (
                <div
                  key={note.id}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    onFocusEditor?.();
                    if (e.ctrlKey || e.metaKey || e.shiftKey) {
                      const next = isSelected
                        ? activeSelectedIds.filter((id) => id !== note.id)
                        : [...activeSelectedIds, note.id];
                      setSelection(next);
                    } else if (!isSelected) {
                      setSelection([note.id]);
                    }
                    audioEngine.previewNote(track, note.pitch, note.velocity, 0.22);
                    try {
                      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                    } catch {
                      // ignore
                    }
                    dragNoteRef.current = {
                      mode: 'move',
                      noteId: note.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      origBeat: note.startBeat,
                      origPitch: note.pitch,
                      origDur: note.durationBeats,
                      moved: false,
                    };
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    updateNotes(notes.filter((n) => n.id !== note.id));
                    setSelection(activeSelectedIds.filter((id) => id !== note.id));
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    updateNotes(notes.filter((n) => n.id !== note.id));
                    setSelection(activeSelectedIds.filter((id) => id !== note.id));
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute z-10 rounded-[2px] flex items-center justify-between px-1 overflow-hidden cursor-grab active:cursor-grabbing border"
                  style={{
                    top: rowIdx * ROW_H + 1,
                    left: note.startBeat * beatWidth + 1,
                    width: Math.max(8, note.durationBeats * beatWidth - 2),
                    height: ROW_H - 2,
                    backgroundColor: track.color,
                    borderColor: isSelected
                      ? '#ffffff'
                      : inKey
                      ? 'rgba(255,255,255,0.28)'
                      : '#f2bd6b',
                    borderStyle: inKey || isSelected ? 'solid' : 'dashed',
                    boxShadow: isSelected ? '0 0 0 1px rgba(255,255,255,0.65)' : undefined,
                    opacity: isSelected ? 1 : 0.65 + note.velocity * 0.35,
                  }}
                  title={`${midiToName(note.pitch)}${inKey ? '' : ` · Outside ${formatKeyName(noteKey.root, noteKey.scale)}`} · Click select, drag move, right-edge resize, right/2x-click delete`}
                >
                  <span className="font-mono text-[9px] font-semibold text-white drop-shadow truncate pointer-events-none">
                    {note.durationBeats * beatWidth >= 24 ? midiToName(note.pitch) : ''}
                  </span>
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      try {
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                      dragNoteRef.current = {
                        mode: 'resize',
                        noteId: note.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origBeat: note.startBeat,
                        origPitch: note.pitch,
                        origDur: note.durationBeats,
                        moved: false,
                      };
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-2 h-full cursor-ew-resize shrink-0"
                  />
                </div>
              );
            })}

            {/* Playhead cursor inside clip */}
            {localPlayhead >= 0 && localPlayhead <= clip.durationBeats && (
              <div
                className="absolute top-0 bottom-0 w-px z-30 pointer-events-none"
                style={{
                  left: localPlayhead * beatWidth,
                  backgroundColor: 'var(--accent)',
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
