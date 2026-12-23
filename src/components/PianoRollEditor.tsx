import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Eraser,
  FoldVertical,
  Gauge,
  Grid3X3,
  Lock,
  MousePointer2,
  Music2,
  Pencil,
  Scissors,
  Sliders,
  Sparkles,
  SquareCheck,
  Trash2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DRUM_LANES,
  MidiClipAutomationLane,
  MidiClipAutomationPoint,
  MidiClipAutomationTarget,
  MidiNote,
  ProjectData,
  TimelineClip,
  Track,
} from '../types/daw';
import { isBlackKey, midiToName, snapValue, uid } from '../utils/music';
import {
  evaluateMidiClipAutomation,
  formatKeyName,
  formatMidiClipAutomationValue,
  getKeyAtBeat,
  getKeyChangesInsideRange,
  getKeyColor,
  isPitchInScale,
  isPitchRoot,
  MIDI_CLIP_AUTOMATION_META,
  snapPitchToScale,
} from '../utils/theory';
import { audioEngine } from '../audio/engine';

export type PianoRollTool = 'select' | 'draw' | 'erase' | 'slice' | 'velocity';
export type SubLaneTab = 'velocity' | MidiClipAutomationTarget;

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

const PITCH_MIN = 24; // C1
const PITCH_MAX = 95; // B6
const KEY_W = 64;
const RULER_H = 22;

const AUTOMATION_TABS: Array<{ id: SubLaneTab; label: string }> = [
  { id: 'velocity', label: 'Velocity' },
  { id: 'pitchBend', label: 'Pitch Bend' },
  { id: 'modWheel', label: 'Mod CC1' },
  { id: 'expression', label: 'Expr CC11' },
  { id: 'filterCutoff', label: 'Cutoff CC74' },
  { id: 'pan', label: 'Pan CC10' },
];

function getDefaultLaneValue(target: MidiClipAutomationTarget): number {
  return MIDI_CLIP_AUTOMATION_META[target].defaultValue;
}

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
  const [tool, setTool] = useState<PianoRollTool>('select');
  const [gridSnap, setGridSnap] = useState(0.25); // 1/16 note
  const [beatWidth, setBeatWidth] = useState(74);
  const [rowHeight, setRowHeight] = useState(19);
  const [viewMode, setViewMode] = useState<'auto' | 'piano' | 'drum'>('auto');
  const [scaleLock, setScaleLock] = useState(false);
  const [foldScale, setFoldScale] = useState(false);
  const [localSelectedIds, setLocalSelectedIds] = useState<string[]>([]);
  const [hoveredPitch, setHoveredPitch] = useState<number | null>(null);
  const [pressedPitch, setPressedPitch] = useState<number | null>(null);

  // Bottom Expression / Automation Drawer
  const [showSubLane, setShowSubLane] = useState(true);
  const [subLaneTab, setSubLaneTab] = useState<SubLaneTab>('pitchBend');
  const [subLaneHeight, setSubLaneHeight] = useState(118);

  // Marquee selection & live HUD feedback
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);

  const activeSelectedIds = onSelectedNoteIdsChange ? selectedNoteIds : localSelectedIds;
  const setSelection = useCallback(
    (ids: string[]) => {
      if (onSelectedNoteIdsChange) onSelectedNoteIdsChange(ids);
      else setLocalSelectedIds(ids);
    },
    [onSelectedNoteIdsChange]
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollSyncRef = useRef<HTMLDivElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const beatWidthRef = useRef(beatWidth);
  beatWidthRef.current = beatWidth;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;
  const didInitialCenterRef = useRef<string | null>(null);

  const dragStateRef = useRef<
    | {
        kind: 'move';
        anchorId: string;
        startX: number;
        startY: number;
        snapshot: Array<{ id: string; startBeat: number; rowIdx: number; pitch: number }>;
        moved: boolean;
      }
    | {
        kind: 'resize';
        anchorId: string;
        startX: number;
        snapshot: Array<{ id: string; startBeat: number; durationBeats: number }>;
        moved: boolean;
      }
    | {
        kind: 'draw';
        noteId: string;
        startBeat: number;
        pitch: number;
        moved: boolean;
      }
    | {
        kind: 'marquee';
        startX: number; // grid-local px
        startY: number; // grid-local px
        additive: boolean;
        baseSelected: string[];
      }
    | {
        kind: 'erase';
        erasedIds: Set<string>;
      }
    | {
        kind: 'velocityNote';
        noteId: string;
        startY: number;
        origVel: number;
      }
    | null
  >(null);

  const subDragRef = useRef<
    | {
        kind: 'velocityRamp';
        lastX: number;
        lastY: number;
      }
    | {
        kind: 'autoDraw';
        target: MidiClipAutomationTarget;
        pointId?: string;
        shiftLine?: boolean;
        startBeat?: number;
        startVal?: number;
      }
    | null
  >(null);

  const activeClipKey = useMemo(
    () =>
      project && clip
        ? getKeyAtBeat(project, clip.startBeat)
        : { root: 0, scale: 'major' as const, source: 'base' as const, markerBeat: 0 },
    [project, clip]
  );

  const visiblePitches = useMemo(() => {
    const usedSet = new Set((clip?.notes || []).map((n) => n.pitch));
    const arr: number[] = [];
    for (let p = PITCH_MAX; p >= PITCH_MIN; p--) {
      if (foldScale && project) {
        const inScale = isPitchInScale(p, activeClipKey.root, activeClipKey.scale);
        if (!inScale && !usedSet.has(p)) continue;
      }
      arr.push(p);
    }
    return arr;
  }, [foldScale, project, activeClipKey.root, activeClipKey.scale, clip?.notes]);

  const pitchToRowIdx = useMemo(() => {
    const map = new Map<number, number>();
    visiblePitches.forEach((p, idx) => map.set(p, idx));
    return map;
  }, [visiblePitches]);

  // Center vertically on notes (or C4) when opening a clip
  useEffect(() => {
    if (!clip || !scrollRef.current) return;
    if (didInitialCenterRef.current === clip.id) return;
    didInitialCenterRef.current = clip.id;

    const el = scrollRef.current;
    const notes = clip.notes || [];
    let focusPitch = 60;
    if (notes.length > 0) {
      const avg = notes.reduce((sum, n) => sum + n.pitch, 0) / notes.length;
      focusPitch = Math.round(avg);
    }
    const idx = visiblePitches.findIndex((p) => p <= focusPitch);
    const targetIdx = idx >= 0 ? idx : Math.floor(visiblePitches.length / 2);
    window.requestAnimationFrame(() => {
      if (!scrollRef.current) return;
      const targetScroll = Math.max(
        0,
        targetIdx * rowHeightRef.current - el.clientHeight * 0.42
      );
      scrollRef.current.scrollTop = targetScroll;
    });
  }, [clip, visiblePitches]);

  // Keyboard shortcuts local to Piano Roll tools (1-5) and Arrow nudging for selected notes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!clip || clip.type === 'audio' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') {
        setTool('select');
        return;
      }
      if (e.key === '2') {
        setTool('draw');
        return;
      }
      if (e.key === '3') {
        setTool('erase');
        return;
      }
      if (e.key === '4') {
        setTool('slice');
        return;
      }
      if (e.key === '5') {
        setTool('velocity');
        return;
      }

      // Arrow-key nudging for selected notes
      if (
        activeSelectedIds.length > 0 &&
        clip.notes &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const selSet = new Set(activeSelectedIds);
        const pitchDelta =
          e.key === 'ArrowUp'
            ? e.shiftKey
              ? 12
              : 1
            : e.key === 'ArrowDown'
            ? e.shiftKey
              ? -12
              : -1
            : 0;
        const step = gridSnap > 0 ? gridSnap : 0.25;
        const beatDelta =
          e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;

        onUpdateClip(track!.id, clip.id, {
          notes: clip.notes.map((n) => {
            if (!selSet.has(n.id)) return n;
            return {
              ...n,
              pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + pitchDelta)),
              startBeat: Math.max(
                0,
                Math.min(clip.durationBeats - 0.0625, n.startBeat + beatDelta)
              ),
            };
          }),
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clip, track, activeSelectedIds, gridSnap, onUpdateClip]);

  // Ctrl+Scroll zoom & horizontal scroll sync with bottom automation lane
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0024);
        const cur = beatWidthRef.current;
        const next = Math.max(30, Math.min(240, Math.round(cur * factor)));
        if (next !== cur) {
          const rect = el.getBoundingClientRect();
          const mouseX = Math.max(0, e.clientX - rect.left - KEY_W);
          const beatAtCursor = (el.scrollLeft + mouseX) / cur;
          setBeatWidth(next);
          window.requestAnimationFrame(() => {
            if (scrollRef.current) {
              const sl = Math.max(0, beatAtCursor * next - mouseX);
              scrollRef.current.scrollLeft = sl;
              if (autoScrollSyncRef.current) autoScrollSyncRef.current.scrollLeft = sl;
            }
          });
        }
        return;
      }
      if (e.altKey) {
        e.preventDefault();
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        const sl = Math.max(0, el.scrollLeft + delta);
        el.scrollLeft = sl;
        if (autoScrollSyncRef.current) autoScrollSyncRef.current.scrollLeft = sl;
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
            className="px-3.5 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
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
  const allSelected = notes.length > 0 && selectedNotes.length === notes.length;
  const isDrumView = viewMode === 'drum' || (viewMode === 'auto' && clip.type === 'drum');
  const localPlayhead = playheadBeat - clip.startBeat;

  const updateNotes = (nextNotes: MidiNote[]) => {
    onUpdateClip(track.id, clip.id, { notes: nextNotes });
  };

  const updateClipAutomationLanes = (nextLanes: MidiClipAutomationLane[]) => {
    onUpdateClip(track.id, clip.id, { automationLanes: nextLanes });
  };

  const getOrCreateAutomationLane = (target: MidiClipAutomationTarget): MidiClipAutomationLane => {
    const existing = clip.automationLanes?.find((l) => l.target === target);
    if (existing) return existing;
    return {
      id: uid('mca'),
      target,
      enabled: true,
      rangeSemitones: target === 'pitchBend' ? 2 : undefined,
      points: [],
    };
  };

  const upsertAutomationLane = (updated: MidiClipAutomationLane) => {
    const current = clip.automationLanes || [];
    const idx = current.findIndex((l) => l.target === updated.target);
    const next =
      idx >= 0
        ? current.map((l, i) => (i === idx ? updated : l))
        : [...current, updated];
    updateClipAutomationLanes(next);
  };

  const handleSelectAllToggle = () => {
    onFocusEditor?.();
    if (notes.length === 0) return;
    if (allSelected) {
      setSelection([]);
    } else {
      setSelection(notes.map((n) => n.id));
    }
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

  const handleLegato = () => {
    if (notes.length === 0) return;
    const targetIds = selectedSet.size > 0 ? selectedSet : new Set(notes.map((n) => n.id));
    const sorted = [...notes].sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
    const nextMap = new Map<string, number>();

    sorted.forEach((n, idx) => {
      if (!targetIds.has(n.id)) return;
      // Find next note that starts strictly after this note's startBeat
      const nextNote = sorted.slice(idx + 1).find((cand) => cand.startBeat > n.startBeat + 0.02);
      const endBeat = nextNote ? nextNote.startBeat : clip.durationBeats;
      nextMap.set(n.id, Math.max(0.125, endBeat - n.startBeat));
    });

    updateNotes(
      notes.map((n) =>
        nextMap.has(n.id) ? { ...n, durationBeats: nextMap.get(n.id)! } : n
      )
    );
  };

  const handleHumanize = () => {
    if (notes.length === 0) return;
    const onlySelected = selectedSet.size > 0;
    updateNotes(
      notes.map((n) => {
        if (onlySelected && !selectedSet.has(n.id)) return n;
        const timingJitter = (Math.random() - 0.5) * 0.05;
        const velJitter = (Math.random() - 0.5) * 0.18;
        return {
          ...n,
          startBeat: Math.max(
            0,
            Math.min(clip.durationBeats - 0.08, n.startBeat + timingJitter)
          ),
          velocity: Math.max(0.18, Math.min(1, n.velocity + velJitter)),
        };
      })
    );
  };

  const handleTranspose = (semitones: number) => {
    if (notes.length === 0) return;
    const onlySelected = selectedSet.size > 0;
    updateNotes(
      notes.map((n) => {
        if (onlySelected && !selectedSet.has(n.id)) return n;
        const shifted = Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + semitones));
        return { ...n, pitch: shifted };
      })
    );
  };

  const handleDuplicateSelected = () => {
    const source = selectedNotes.length > 0 ? selectedNotes : notes;
    if (source.length === 0) return;
    const minBeat = Math.min(...source.map((n) => n.startBeat));
    const maxEnd = Math.max(...source.map((n) => n.startBeat + n.durationBeats));
    const rawSpan = Math.max(gridSnap || 0.25, maxEnd - minBeat);
    const offset = gridSnap > 0 ? snapValue(rawSpan, gridSnap) : rawSpan;
    const dupes: MidiNote[] = [];
    for (const n of source) {
      const nextStart = n.startBeat + offset;
      if (nextStart >= clip.durationBeats - 0.03) continue;
      dupes.push({
        ...n,
        id: uid('n'),
        startBeat: nextStart,
        durationBeats: Math.min(n.durationBeats, Math.max(0.0625, clip.durationBeats - nextStart)),
      });
    }
    if (dupes.length === 0) return;
    updateNotes([...notes, ...dupes]);
    setSelection(dupes.map((d) => d.id));
  };

  const handleDeleteSelected = () => {
    if (selectedSet.size === 0) return;
    updateNotes(notes.filter((n) => !selectedSet.has(n.id)));
    setSelection([]);
  };

  // Drum Step Sequencer View
  if (isDrumView) {
    const stepsPerBeat = 4;
    const stepCount = Math.max(16, Math.min(64, Math.round(clip.durationBeats * stepsPerBeat)));

    const toggleDrumStep = (pitch: number, stepIdx: number) => {
      const stepBeat = stepIdx / stepsPerBeat;
      const existing = notes.find(
        (n) => n.pitch === pitch && Math.abs(n.startBeat - stepBeat) < 0.08
      );
      if (existing) {
        updateNotes(notes.filter((n) => n.id !== existing.id));
      } else {
        const vel = stepIdx % 4 === 0 ? 0.92 : 0.74;
        audioEngine.previewNote(track, pitch, vel, 0.25);
        updateNotes([
          ...notes,
          {
            id: uid('n'),
            pitch,
            startBeat: stepBeat,
            durationBeats: 0.25,
            velocity: vel,
          },
        ]);
      }
    };

    return (
      <div className="flex flex-col h-full overflow-hidden" onMouseDown={() => onFocusEditor?.()}>
        <div
          className="flex items-center justify-between px-3 h-9 shrink-0 border-b text-[11px] gap-2"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2.5">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {clip.name}
            </span>
            <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {stepCount} steps · {clip.durationBeats} beats · {notes.length} hits
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleHumanize}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Add subtle drum groove velocity variation"
            >
              <Wand2 size={11} />
              <span>Humanize</span>
            </button>
            <button
              onClick={handleQuantize}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Quantize hits (Ctrl+U)"
            >
              <AlignLeft size={11} />
              <span>Quantize</span>
            </button>
            <button
              onClick={() => setViewMode('piano')}
              className="flex items-center gap-1 px-2 py-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <Music2 size={11} />
              <span>Piano Roll</span>
            </button>
            <button
              onClick={() => updateNotes([])}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Trash2 size={11} />
              <span>Clear</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-3">
          <div className="flex flex-col gap-1.5 min-w-max">
            {DRUM_LANES.map((lane) => (
              <div key={lane.pitch} className="flex items-center gap-2">
                <button
                  onClick={() => audioEngine.previewNote(track, lane.pitch, 0.85, 0.25)}
                  className="flex items-center justify-between w-32 px-2.5 py-1.5 rounded text-[11px] font-medium border hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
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
                        className="w-7 h-7 rounded-[4px] border transition-all cursor-pointer relative overflow-hidden"
                        style={{
                          backgroundColor: hit
                            ? `color-mix(in srgb, ${track.color} ${Math.round(45 + hit.velocity * 55)}%, var(--bg-sunken))`
                            : groupShade
                            ? 'var(--bg-elevated)'
                            : 'var(--bg-sunken)',
                          borderColor: isPlayheadHere
                            ? 'var(--accent)'
                            : hit
                            ? track.color
                            : isQuarter
                            ? 'var(--border-strong)'
                            : 'var(--border-subtle)',
                        }}
                        aria-label={`${lane.name} step ${stepIdx + 1}`}
                      >
                        {hit && (
                          <span
                            className="absolute bottom-0 left-0 right-0"
                            style={{
                              height: `${Math.round(hit.velocity * 100)}%`,
                              backgroundColor: track.color,
                              opacity: 0.35,
                            }}
                          />
                        )}
                      </button>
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

  // Melodic Piano Roll Geometry
  const gridWidth = Math.max(640, clip.durationBeats * beatWidth);
  const gridHeight = visiblePitches.length * rowHeight;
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

  const getGridCoords = (clientX: number, clientY: number) => {
    const el = gridContainerRef.current;
    if (!el) return { x: 0, y: 0, beat: 0, rowIdx: 0, pitch: 60 };
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(gridWidth, clientX - rect.left));
    const y = Math.max(0, Math.min(gridHeight - 1, clientY - rect.top));
    const beat = Math.max(0, Math.min(clip.durationBeats, x / beatWidth));
    const rowIdx = Math.max(0, Math.min(visiblePitches.length - 1, Math.floor(y / rowHeight)));
    const pitch = visiblePitches[rowIdx] ?? 60;
    return { x, y, beat, rowIdx, pitch };
  };

  const resolveGridPitch = (rawPitch: number, relBeat: number): number => {
    if (!scaleLock || !project) return rawPitch;
    const keyHere = getKeyAtBeat(project, clip.startBeat + relBeat);
    return snapPitchToScale(rawPitch, keyHere.root, keyHere.scale);
  };

  const createNoteAt = (rawBeat: number, rawPitch: number, startDragStretch = false) => {
    const startBeat = Math.min(
      Math.max(0, clip.durationBeats - 0.125),
      gridSnap > 0 ? snapValue(rawBeat, gridSnap) : rawBeat
    );
    const finalPitch = resolveGridPitch(rawPitch, startBeat);
    const defaultDur = Math.max(gridSnap || 0.5, 0.25);
    const dur = Math.min(defaultDur, Math.max(0.125, clip.durationBeats - startBeat));
    audioEngine.previewNote(track, finalPitch, 0.8, 0.26);
    const newNote: MidiNote = {
      id: uid('n'),
      pitch: finalPitch,
      startBeat,
      durationBeats: dur,
      velocity: 0.8,
    };
    updateNotes([...notes, newNote]);
    setSelection([newNote.id]);
    if (startDragStretch) {
      dragStateRef.current = {
        kind: 'draw',
        noteId: newNote.id,
        startBeat,
        pitch: finalPitch,
        moved: false,
      };
    }
  };

  const handleGridPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    onFocusEditor?.();
    const { x, y, beat, pitch } = getGridCoords(e.clientX, e.clientY);

    if (tool === 'draw') {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      createNoteAt(beat, pitch, true);
      return;
    }

    if (tool === 'erase') {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragStateRef.current = { kind: 'erase', erasedIds: new Set() };
      return;
    }

    if (tool === 'select') {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (!additive) {
        setSelection([]);
      }
      dragStateRef.current = {
        kind: 'marquee',
        startX: x,
        startY: y,
        additive,
        baseSelected: additive ? [...activeSelectedIds] : [],
      };
      setMarqueeBox({ left: x, top: y, width: 0, height: 0 });
    }
  };

  const handleGridDoubleClick = (e: React.MouseEvent) => {
    if (tool !== 'select') return;
    onFocusEditor?.();
    const { beat, pitch } = getGridCoords(e.clientX, e.clientY);
    createNoteAt(beat, pitch, false);
  };

  const handleNotePointerDown = (e: React.PointerEvent, note: MidiNote) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onFocusEditor?.();

    if (tool === 'erase') {
      updateNotes(notes.filter((n) => n.id !== note.id));
      setSelection(activeSelectedIds.filter((id) => id !== note.id));
      dragStateRef.current = { kind: 'erase', erasedIds: new Set([note.id]) };
      return;
    }

    if (tool === 'slice') {
      const { beat } = getGridCoords(e.clientX, e.clientY);
      const rawSplit = gridSnap > 0 ? snapValue(beat, gridSnap) : beat;
      const minSplit = note.startBeat + 0.0625;
      const maxSplit = note.startBeat + note.durationBeats - 0.0625;
      if (maxSplit <= minSplit) return;
      const splitBeat = Math.max(minSplit, Math.min(maxSplit, rawSplit));
      const leftDur = splitBeat - note.startBeat;
      const rightDur = note.startBeat + note.durationBeats - splitBeat;
      const rightNote: MidiNote = {
        id: uid('n'),
        pitch: note.pitch,
        startBeat: splitBeat,
        durationBeats: rightDur,
        velocity: note.velocity,
      };
      updateNotes([
        ...notes.map((n) => (n.id === note.id ? { ...n, durationBeats: leftDur } : n)),
        rightNote,
      ]);
      setSelection([note.id, rightNote.id]);
      audioEngine.previewNote(track, note.pitch, note.velocity, 0.16);
      return;
    }

    if (tool === 'velocity') {
      setSelection([note.id]);
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragStateRef.current = {
        kind: 'velocityNote',
        noteId: note.id,
        startY: e.clientY,
        origVel: note.velocity,
      };
      setHoverInfo(`Vel ${Math.round(note.velocity * 127)}`);
      return;
    }

    // Select or Draw click on existing note => move (all selected notes together!)
    const isSelected = selectedSet.has(note.id);
    let nextSelected = activeSelectedIds;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      nextSelected = isSelected
        ? activeSelectedIds.filter((id) => id !== note.id)
        : [...activeSelectedIds, note.id];
      setSelection(nextSelected);
    } else if (!isSelected) {
      nextSelected = [note.id];
      setSelection(nextSelected);
    }

    audioEngine.previewNote(track, note.pitch, note.velocity, 0.2);

    const activeIds = new Set(nextSelected.length > 0 ? nextSelected : [note.id]);
    const snapshot = notes
      .filter((n) => activeIds.has(n.id))
      .map((n) => ({
        id: n.id,
        startBeat: n.startBeat,
        rowIdx: pitchToRowIdx.get(n.pitch) ?? (PITCH_MAX - n.pitch),
        pitch: n.pitch,
      }));

    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    dragStateRef.current = {
      kind: 'move',
      anchorId: note.id,
      startX: e.clientX,
      startY: e.clientY,
      snapshot,
      moved: false,
    };
  };

  const handleNoteResizePointerDown = (e: React.PointerEvent, note: MidiNote) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onFocusEditor?.();

    const activeIds = selectedSet.has(note.id)
      ? selectedSet
      : new Set([note.id]);
    if (!selectedSet.has(note.id)) {
      setSelection([note.id]);
    }
    const snapshot = notes
      .filter((n) => activeIds.has(n.id))
      .map((n) => ({
        id: n.id,
        startBeat: n.startBeat,
        durationBeats: n.durationBeats,
      }));

    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    dragStateRef.current = {
      kind: 'resize',
      anchorId: note.id,
      startX: e.clientX,
      snapshot,
      moved: false,
    };
  };

  const handleEditorPointerMove = (e: React.PointerEvent) => {
    const d = dragStateRef.current;
    if (!d) return;
    const freeMove = e.altKey;

    if (d.kind === 'marquee') {
      const { x, y } = getGridCoords(e.clientX, e.clientY);
      const left = Math.min(d.startX, x);
      const top = Math.min(d.startY, y);
      const width = Math.abs(x - d.startX);
      const height = Math.abs(y - d.startY);
      setMarqueeBox({ left, top, width, height });

      const hits = notes
        .filter((n) => {
          const rIdx = pitchToRowIdx.get(n.pitch);
          if (rIdx === undefined) return false;
          const nLeft = n.startBeat * beatWidth;
          const nRight = nLeft + Math.max(8, n.durationBeats * beatWidth);
          const nTop = rIdx * rowHeight;
          const nBottom = nTop + rowHeight;
          return nLeft <= left + width && nRight >= left && nTop <= top + height && nBottom >= top;
        })
        .map((n) => n.id);

      if (d.additive) {
        setSelection(Array.from(new Set([...d.baseSelected, ...hits])));
      } else {
        setSelection(hits);
      }
      return;
    }

    if (d.kind === 'draw') {
      const { beat } = getGridCoords(e.clientX, e.clientY);
      const snapRes = freeMove ? 0 : gridSnap || 0.125;
      const rawEnd = snapRes > 0 ? snapValue(beat, snapRes) : beat;
      const nextDur = Math.max(
        gridSnap || 0.125,
        Math.min(clip.durationBeats - d.startBeat, rawEnd - d.startBeat)
      );
      if (Math.abs(nextDur - (notes.find((n) => n.id === d.noteId)?.durationBeats ?? 0)) > 0.01) {
        d.moved = true;
        updateNotes(notes.map((n) => (n.id === d.noteId ? { ...n, durationBeats: nextDur } : n)));
        setHoverInfo(`${midiToName(d.pitch)} · ${nextDur.toFixed(2)}b`);
      }
      return;
    }

    if (d.kind === 'velocityNote') {
      const dy = d.startY - e.clientY;
      const nextVel = Math.max(0.08, Math.min(1, d.origVel + dy / 110));
      updateNotes(notes.map((n) => (n.id === d.noteId ? { ...n, velocity: nextVel } : n)));
      setHoverInfo(`Vel ${Math.round(nextVel * 127)} (${Math.round(nextVel * 100)}%)`);
      return;
    }

    if (d.kind === 'resize') {
      const dx = e.clientX - d.startX;
      if (!d.moved && Math.abs(dx) < 3) return;
      d.moved = true;
      const snapRes = freeMove ? 0 : gridSnap || 0.125;
      const anchorOrig = d.snapshot.find((s) => s.id === d.anchorId);
      if (!anchorOrig) return;
      const rawAnchorDur = anchorOrig.durationBeats + dx / beatWidth;
      const snappedAnchorDur = Math.max(
        0.0625,
        snapRes > 0 ? snapValue(rawAnchorDur, snapRes) : rawAnchorDur
      );
      const deltaDur = snappedAnchorDur - anchorOrig.durationBeats;
      const snapMap = new Map(d.snapshot.map((s) => [s.id, s]));

      updateNotes(
        notes.map((n) => {
          const orig = snapMap.get(n.id);
          if (!orig) return n;
          const nextDur = Math.max(
            0.0625,
            Math.min(clip.durationBeats - n.startBeat, orig.durationBeats + deltaDur)
          );
          return { ...n, durationBeats: nextDur };
        })
      );
      setHoverInfo(`Len ${snappedAnchorDur.toFixed(2)}b`);
      return;
    }

    if (d.kind === 'move') {
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      d.moved = true;

      const anchorOrig = d.snapshot.find((s) => s.id === d.anchorId);
      if (!anchorOrig) return;

      const snapRes = freeMove ? 0 : gridSnap > 0 ? gridSnap : 0;
      const rawAnchorBeat = anchorOrig.startBeat + dx / beatWidth;
      const snappedAnchorBeat = snapRes > 0 ? snapValue(rawAnchorBeat, snapRes) : rawAnchorBeat;
      let deltaBeat = snappedAnchorBeat - anchorOrig.startBeat;

      // Clamp deltaBeat so the entire selected group stays inside 0..clip.durationBeats
      const minGroupStart = Math.min(...d.snapshot.map((s) => s.startBeat));
      const maxGroupStart = Math.max(...d.snapshot.map((s) => s.startBeat));
      deltaBeat = Math.max(-minGroupStart, Math.min(clip.durationBeats - 0.125 - maxGroupStart, deltaBeat));

      const rowShift = Math.round(dy / rowHeight);
      const minRow = Math.min(...d.snapshot.map((s) => s.rowIdx));
      const maxRow = Math.max(...d.snapshot.map((s) => s.rowIdx));
      const clampedRowShift = Math.max(-minRow, Math.min(visiblePitches.length - 1 - maxRow, rowShift));

      const snapMap = new Map(d.snapshot.map((s) => [s.id, s]));
      updateNotes(
        notes.map((n) => {
          const orig = snapMap.get(n.id);
          if (!orig) return n;
          const nextBeat = Math.max(0, Math.min(clip.durationBeats - 0.0625, orig.startBeat + deltaBeat));
          const targetPitch = visiblePitches[orig.rowIdx + clampedRowShift] ?? orig.pitch;
          const nextPitch =
            d.snapshot.length === 1 && scaleLock && project
              ? resolveGridPitch(targetPitch, nextBeat)
              : targetPitch;
          return { ...n, startBeat: nextBeat, pitch: nextPitch };
        })
      );
      const anchorNewPitch = visiblePitches[anchorOrig.rowIdx + clampedRowShift] ?? anchorOrig.pitch;
      setHoverInfo(
        `${midiToName(anchorNewPitch)} · Beat ${(anchorOrig.startBeat + deltaBeat + 1).toFixed(2)}`
      );
    }
  };

  const handleEditorPointerUp = () => {
    dragStateRef.current = null;
    subDragRef.current = null;
    setMarqueeBox(null);
    setHoverInfo(null);
  };

  // --- Bottom Expression / Automation Drawer Helpers ---
  const activeAutoTarget: MidiClipAutomationTarget | null =
    subLaneTab === 'velocity' ? null : subLaneTab;
  const activeAutoLane = activeAutoTarget
    ? getOrCreateAutomationLane(activeAutoTarget)
    : null;
  const activeAutoMeta = activeAutoTarget ? MIDI_CLIP_AUTOMATION_META[activeAutoTarget] : null;

  const upsertAutomationPointAt = (
    target: MidiClipAutomationTarget,
    relBeat: number,
    normVal: number,
    replaceNear = true
  ) => {
    const lane = getOrCreateAutomationLane(target);
    const clampedBeat = Math.max(0, Math.min(clip.durationBeats, relBeat));
    const clampedVal = Math.max(0, Math.min(1, normVal));
    let nextPoints = [...lane.points];
    const nearIdx = replaceNear
      ? nextPoints.findIndex((p) => Math.abs(p.beat - clampedBeat) <= 0.1)
      : -1;
    if (nearIdx >= 0) {
      nextPoints[nearIdx] = { ...nextPoints[nearIdx], beat: clampedBeat, value: clampedVal };
    } else {
      nextPoints.push({ id: uid('mcp'), beat: clampedBeat, value: clampedVal });
    }
    nextPoints.sort((a, b) => a.beat - b.beat);
    upsertAutomationLane({ ...lane, enabled: true, points: nextPoints });
  };

  const applyAutomationPreset = (preset: 'rise' | 'drop' | 'wave' | 'flat' | 'clear') => {
    if (!activeAutoTarget || !activeAutoLane) return;
    if (preset === 'clear') {
      upsertAutomationLane({ ...activeAutoLane, points: [] });
      return;
    }
    const dur = clip.durationBeats;
    const def = getDefaultLaneValue(activeAutoTarget);
    let pts: MidiClipAutomationPoint[] = [];
    if (preset === 'flat') {
      pts = [
        { id: uid('mcp'), beat: 0, value: def },
        { id: uid('mcp'), beat: dur, value: def },
      ];
    } else if (preset === 'rise') {
      const startVal = activeAutoTarget === 'pitchBend' ? 0.22 : activeAutoTarget === 'pan' ? 0.15 : 0.12;
      const endVal = activeAutoTarget === 'pitchBend' ? 0.5 : activeAutoTarget === 'pan' ? 0.85 : 0.95;
      pts = [
        { id: uid('mcp'), beat: 0, value: startVal },
        { id: uid('mcp'), beat: dur * 0.35, value: (startVal + endVal) * 0.55 },
        { id: uid('mcp'), beat: dur, value: endVal },
      ];
    } else if (preset === 'drop') {
      const startVal = activeAutoTarget === 'pitchBend' ? 0.78 : activeAutoTarget === 'pan' ? 0.85 : 0.95;
      const endVal = activeAutoTarget === 'pitchBend' ? 0.15 : activeAutoTarget === 'pan' ? 0.15 : 0.1;
      pts = [
        { id: uid('mcp'), beat: 0, value: startVal },
        { id: uid('mcp'), beat: dur * 0.6, value: (startVal + endVal) * 0.48 },
        { id: uid('mcp'), beat: dur, value: endVal },
      ];
    } else if (preset === 'wave') {
      const steps = Math.max(8, Math.round(dur * 4));
      const amp = activeAutoTarget === 'pitchBend' ? 0.22 : 0.38;
      const center = activeAutoTarget === 'pitchBend' || activeAutoTarget === 'pan' ? 0.5 : 0.5;
      for (let i = 0; i <= steps; i++) {
        const b = (i / steps) * dur;
        const val = Math.max(0.05, Math.min(0.95, center + Math.sin((i / steps) * Math.PI * 4) * amp));
        pts.push({ id: uid('mcp'), beat: b, value: val });
      }
    }
    upsertAutomationLane({ ...activeAutoLane, enabled: true, points: pts });
  };

  const applyVelocityAtSubCanvas = (clientX: number, clientY: number, rect: DOMRect) => {
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const beat = x / beatWidth;
    const vel = Math.max(0.08, Math.min(1, 1 - y / rect.height));
    const hitWindow = Math.max(0.18, gridSnap || 0.25);

    const targetNotes = notes.filter((n) => {
      if (selectedSet.size > 0 && !selectedSet.has(n.id)) return false;
      return Math.abs(n.startBeat - beat) <= hitWindow * 0.65;
    });
    if (targetNotes.length === 0) return;
    const ids = new Set(targetNotes.map((t) => t.id));
    updateNotes(notes.map((n) => (ids.has(n.id) ? { ...n, velocity: vel } : n)));
    setHoverInfo(`Vel ${Math.round(vel * 127)}`);
  };

  const handleSubCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    onFocusEditor?.();
    const rect = e.currentTarget.getBoundingClientRect();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (subLaneTab === 'velocity') {
      subDragRef.current = { kind: 'velocityRamp', lastX: e.clientX, lastY: e.clientY };
      applyVelocityAtSubCanvas(e.clientX, e.clientY, rect);
      return;
    }

    if (activeAutoTarget) {
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const beat = x / beatWidth;
      const val = Math.max(0, Math.min(1, 1 - y / rect.height));
      const snappedBeat = gridSnap > 0 ? snapValue(beat, gridSnap) : beat;
      upsertAutomationPointAt(activeAutoTarget, snappedBeat, val, true);
      subDragRef.current = {
        kind: 'autoDraw',
        target: activeAutoTarget,
        shiftLine: e.shiftKey,
        startBeat: snappedBeat,
        startVal: val,
      };
      setHoverInfo(
        formatMidiClipAutomationValue(
          activeAutoTarget,
          val,
          activeAutoLane?.rangeSemitones ?? 2
        )
      );
    }
  };

  const handleSubCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const sd = subDragRef.current;
    if (!sd) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (sd.kind === 'velocityRamp') {
      applyVelocityAtSubCanvas(e.clientX, e.clientY, rect);
      return;
    }
    if (sd.kind === 'autoDraw') {
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const beat = x / beatWidth;
      const val = Math.max(0, Math.min(1, 1 - y / rect.height));
      if (sd.pointId) {
        const lane = getOrCreateAutomationLane(sd.target);
        const clampedBeat = Math.max(0, Math.min(clip.durationBeats, beat));
        const nextPts = lane.points
          .map((p) => (p.id === sd.pointId ? { ...p, beat: clampedBeat, value: val } : p))
          .sort((a, b) => a.beat - b.beat);
        upsertAutomationLane({ ...lane, enabled: true, points: nextPts });
      } else {
        upsertAutomationPointAt(sd.target, beat, val, true);
      }
      setHoverInfo(
        formatMidiClipAutomationValue(
          sd.target,
          val,
          activeAutoLane?.rangeSemitones ?? 2
        )
      );
    }
  };

  const toolItems: Array<{ id: PianoRollTool; label: string; keyHint: string; icon: React.ReactNode }> = [
    { id: 'select', label: 'Select / Move', keyHint: '1', icon: <MousePointer2 size={12} /> },
    { id: 'draw', label: 'Draw', keyHint: '2', icon: <Pencil size={12} /> },
    { id: 'erase', label: 'Erase', keyHint: '3', icon: <Eraser size={12} /> },
    { id: 'slice', label: 'Split', keyHint: '4', icon: <Scissors size={12} /> },
    { id: 'velocity', label: 'Velocity', keyHint: '5', icon: <Gauge size={12} /> },
  ];

  // Build sorted SVG polyline string for active automation lane (pure calculation, no hook after early returns)
  const sortedAutoPoints = activeAutoLane
    ? [...activeAutoLane.points].sort((a, b) => a.beat - b.beat)
    : [];
  const subCanvasHeight = Math.max(48, subLaneHeight - 28);
  const autoSvgPoints = (() => {
    if (!activeAutoLane || sortedAutoPoints.length === 0) return '';
    const first = sortedAutoPoints[0];
    const last = sortedAutoPoints[sortedAutoPoints.length - 1];
    const pts: Array<{ x: number; y: number }> = [];
    if (first.beat > 0.001) {
      pts.push({ x: 0, y: (1 - first.value) * subCanvasHeight });
    }
    for (const p of sortedAutoPoints) {
      pts.push({ x: p.beat * beatWidth, y: (1 - p.value) * subCanvasHeight });
    }
    if (last.beat < clip.durationBeats - 0.001) {
      pts.push({ x: clip.durationBeats * beatWidth, y: (1 - last.value) * subCanvasHeight });
    }
    return pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  })();

  return (
    <div
      className="flex flex-col h-full overflow-hidden select-none"
      onMouseDown={() => onFocusEditor?.()}
      onPointerMove={handleEditorPointerMove}
      onPointerUp={handleEditorPointerUp}
      onPointerCancel={handleEditorPointerUp}
    >
      {/* Row 1: Primary Tools, Selection & Musical Transforms */}
      <div
        className="flex items-center justify-between px-2.5 h-9 shrink-0 border-b text-[11px] gap-2 overflow-x-auto"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        {/* Left: Clip Title + Tool Palette */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: track.color }}
            />
            <span className="font-semibold truncate max-w-[120px]" style={{ color: 'var(--text-primary)' }}>
              {clip.name}
            </span>
            {project && (
              <span
                className="font-mono text-[10px] font-semibold tabular-nums"
                style={{ color: 'var(--accent)' }}
                title="Active musical key at clip start"
              >
                {formatKeyName(activeClipKey.root, activeClipKey.scale, true)}
              </span>
            )}
          </div>

          {/* Segmented Tool Bar */}
          <div
            className="flex items-center rounded-md border overflow-hidden"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-sunken)',
            }}
          >
            {toolItems.map((t) => {
              const active = tool === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setTool(t.id)}
                  className="flex items-center gap-1 px-2 py-1 text-[10.5px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                  }}
                  title={`${t.label} (${t.keyHint})`}
                >
                  {t.icon}
                  <span className="hidden xl:inline">{t.label.split(' ')[0]}</span>
                </button>
              );
            })}
          </div>

          {/* Selection Count / Select All / Duplicate */}
          <div className="flex items-center gap-1">
            <button
              onClick={handleSelectAllToggle}
              disabled={notes.length === 0}
              className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors"
              style={{
                backgroundColor: allSelected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                borderColor: allSelected ? 'var(--accent)' : 'var(--border-subtle)',
                color: allSelected ? 'var(--accent)' : 'var(--text-primary)',
              }}
              title="Select all notes in clip (Ctrl+A)"
            >
              <SquareCheck size={11} />
              <span>{allSelected ? 'All Sel' : 'Select All'}</span>
            </button>

            <button
              onClick={handleDuplicateSelected}
              disabled={notes.length === 0}
              className="flex items-center gap-1 px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
              style={{ color: 'var(--text-secondary)' }}
              title="Duplicate selected notes forward"
            >
              <Copy size={11} />
              <span className="hidden md:inline">Dup</span>
            </button>

            <button
              onClick={() => {
                const target = selectedNotes.length > 0 ? selectedNotes : notes;
                if (target.length > 0) onCopyNotes?.(target);
              }}
              disabled={notes.length === 0}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Copy selected notes (Ctrl+C)"
            >
              <Copy size={11} />
            </button>
            <button
              onClick={() => {
                const ids =
                  selectedNotes.length > 0
                    ? selectedNotes.map((n) => n.id)
                    : notes.map((n) => n.id);
                if (ids.length > 0) onCutNotes?.(ids);
              }}
              disabled={notes.length === 0}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Cut selected notes (Ctrl+X)"
            >
              <Scissors size={11} />
            </button>
            <button
              onClick={() => onPasteNotes?.()}
              disabled={!hasCopiedNotes}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Paste notes (Ctrl+V)"
            >
              <ClipboardPaste size={11} />
            </button>
          </div>
        </div>

        {/* Right: Musical Transforms, Grid, Scale Lock, Zoom, Sub-lane */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hoverInfo && (
            <span
              className="font-mono text-[10px] px-1.5 py-0.5 rounded tabular-nums whitespace-nowrap"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              {hoverInfo}
            </span>
          )}
          <span className="font-mono text-[10px] tabular-nums hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
            {selectedNotes.length > 0 ? `${selectedNotes.length}/${notes.length} sel` : `${notes.length} notes`}
          </span>

          {/* Transpose cluster */}
          <div
            className="flex items-center rounded border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
          >
            <button
              onClick={() => handleTranspose(-12)}
              disabled={notes.length === 0}
              className="px-1.5 py-0.5 text-[10px] font-mono hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose -1 Octave"
            >
              -8va
            </button>
            <button
              onClick={() => handleTranspose(-1)}
              disabled={notes.length === 0}
              className="p-1 hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose -1 Semitone"
            >
              <ArrowDown size={11} />
            </button>
            <button
              onClick={() => handleTranspose(1)}
              disabled={notes.length === 0}
              className="p-1 hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose +1 Semitone"
            >
              <ArrowUp size={11} />
            </button>
            <button
              onClick={() => handleTranspose(12)}
              disabled={notes.length === 0}
              className="px-1.5 py-0.5 text-[10px] font-mono hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose +1 Octave"
            >
              +8va
            </button>
          </div>

          <button
            onClick={handleQuantize}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title={selectedNotes.length > 0 ? 'Quantize selected (Ctrl+U)' : 'Quantize all (Ctrl+U)'}
          >
            <AlignLeft size={11} />
            <span>Quantize</span>
          </button>

          <button
            onClick={handleLegato}
            disabled={notes.length === 0}
            className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title="Extend notes seamlessly to next note (Legato)"
          >
            Legato
          </button>

          <button
            onClick={handleHumanize}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title="Add subtle velocity & timing humanization"
          >
            <Wand2 size={11} />
            <span className="hidden lg:inline">Humanize</span>
          </button>

          {project && (
            <>
              <button
                onClick={() => setScaleLock((v) => !v)}
                className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] cursor-pointer transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: scaleLock ? 'var(--accent-soft)' : 'transparent',
                  borderColor: scaleLock ? 'var(--accent)' : 'var(--border-subtle)',
                  color: scaleLock ? 'var(--accent)' : 'var(--text-secondary)',
                }}
                title="Snap new & dragged notes automatically into active scale"
              >
                <Lock size={10} />
                <span>Scale</span>
              </button>
              <button
                onClick={() => setFoldScale((v) => !v)}
                className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] cursor-pointer transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: foldScale ? 'var(--accent-soft)' : 'transparent',
                  borderColor: foldScale ? 'var(--accent)' : 'var(--border-subtle)',
                  color: foldScale ? 'var(--accent)' : 'var(--text-secondary)',
                }}
                title="Fold piano roll rows to only show pitches in scale or used in clip"
              >
                <FoldVertical size={10} />
                <span>Fold</span>
              </button>
              {outOfKeyCount > 0 && (
                <button
                  onClick={handleFitToKey}
                  className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] cursor-pointer hover:brightness-110 transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(224, 159, 62, 0.16)',
                    borderColor: 'rgba(224, 159, 62, 0.55)',
                    color: '#f2bd6b',
                  }}
                  title="Snap all out-of-key notes into the active scale"
                >
                  <Sparkles size={10} />
                  <span>Fit ({outOfKeyCount})</span>
                </button>
              )}
            </>
          )}

          {/* Grid Selector */}
          <select
            value={gridSnap}
            onChange={(e) => setGridSnap(Number(e.target.value))}
            className="rounded border px-1.5 py-0.5 text-[11px] font-mono outline-none cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Grid snap resolution"
          >
            <option value={0}>Free</option>
            <option value={1}>1/4</option>
            <option value={0.5}>1/8</option>
            <option value={0.25}>1/16</option>
            <option value={0.125}>1/32</option>
            <option value={1 / 3}>1/8T</option>
            <option value={1 / 6}>1/16T</option>
          </select>

          {/* Zoom Controls */}
          <div className="flex items-center gap-0.5 border-l pl-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => setBeatWidth((w) => Math.max(30, Math.round(w * 0.85)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom out horizontally (Ctrl+Scroll)"
            >
              <ZoomOut size={11} />
            </button>
            <button
              onClick={() => setBeatWidth((w) => Math.min(240, Math.round(w * 1.18)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom in horizontally (Ctrl+Scroll)"
            >
              <ZoomIn size={11} />
            </button>
            <button
              onClick={() => setRowHeight((h) => (h === 19 ? 24 : h === 24 ? 15 : 19))}
              className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[10px] font-mono cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Cycle vertical note row height"
            >
              {rowHeight}px
            </button>
          </div>

          {/* Toggle Expression / Automation Drawer */}
          <button
            onClick={() => setShowSubLane((v) => !v)}
            className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: showSubLane ? 'var(--accent-soft)' : 'transparent',
              borderColor: showSubLane ? 'var(--accent)' : 'var(--border-subtle)',
              color: showSubLane ? 'var(--accent)' : 'var(--text-secondary)',
            }}
            title="Toggle Velocity, Pitch Bend & MIDI CC automation drawer"
          >
            <Sliders size={11} />
            <span>Expression</span>
            {showSubLane ? <ChevronDown size={11} /> : <ChevronUp size={11} />}
          </button>

          {clip.type === 'drum' && (
            <button
              onClick={() => setViewMode('drum')}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Grid3X3 size={11} />
              <span>Steps</span>
            </button>
          )}

          <button
            onClick={() => (selectedNotes.length > 0 ? handleDeleteSelected() : updateNotes([]))}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title={selectedNotes.length > 0 ? 'Delete selected notes (Del)' : 'Clear all notes'}
          >
            <Trash2 size={11} />
            <span>{selectedNotes.length > 0 ? 'Del' : 'Clear'}</span>
          </button>
        </div>
      </div>

      {/* Main Scrollable Piano Roll */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (autoScrollSyncRef.current) {
            autoScrollSyncRef.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
        className="flex-1 min-h-0 overflow-auto relative"
        style={{ backgroundColor: 'var(--bg-sunken)' }}
      >
        <div className="flex flex-col min-w-max">
          {/* Sticky Top Beat Ruler Row */}
          <div className="sticky top-0 z-30 flex" style={{ height: RULER_H }}>
            <div
              className="sticky left-0 z-40 shrink-0 border-r border-b flex items-center justify-center font-mono text-[9px] uppercase tracking-wider"
              style={{
                width: KEY_W,
                height: RULER_H,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              Pitch
            </div>
            <div
              className="relative border-b"
              style={{
                width: gridWidth,
                height: RULER_H,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {Array.from({ length: Math.ceil(clip.durationBeats * 2) }).map((_, i) => {
                const beat = i * 0.5;
                const isBar = beat % 4 === 0;
                const isWhole = beat % 1 === 0;
                if (!isWhole) return null;
                const barNum = Math.floor(beat / 4) + 1;
                const beatInBar = (beat % 4) + 1;
                return (
                  <div
                    key={beat}
                    className="absolute top-0 bottom-0 flex items-center pl-1.5 border-l font-mono text-[9.5px] tabular-nums pointer-events-none"
                    style={{
                      left: beat * beatWidth,
                      borderColor: isBar ? 'var(--border-strong)' : 'var(--border-subtle)',
                      color: isBar ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: isBar ? 700 : 400,
                    }}
                  >
                    {isBar ? `${barNum}` : `${barNum}.${beatInBar}`}
                  </div>
                );
              })}

              {localPlayhead >= 0 && localPlayhead <= clip.durationBeats && (
                <div
                  className="absolute top-0 bottom-0 w-[1.5px] pointer-events-none"
                  style={{ left: localPlayhead * beatWidth, backgroundColor: 'var(--accent)' }}
                >
                  <div
                    className="w-2.5 h-2 -ml-[4px] rounded-b-sm"
                    style={{ backgroundColor: 'var(--accent)' }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Keys + Grid Row */}
          <div className="flex min-w-max">
            {/* Sticky Left Piano Keys */}
            <div
              className="sticky left-0 z-20 shrink-0 border-r"
              style={{
                width: KEY_W,
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              {visiblePitches.map((p) => {
                const black = isBlackKey(p);
                const isC = p % 12 === 0;
                const isRoot = project ? isPitchRoot(p, activeClipKey.root) : false;
                const inScale = project ? isPitchInScale(p, activeClipKey.root, activeClipKey.scale) : true;
                const isPressed = pressedPitch === p;
                const isHover = hoveredPitch === p;
                return (
                  <button
                    key={p}
                    onMouseDown={() => {
                      setPressedPitch(p);
                      audioEngine.previewNote(track, p, 0.82, 0.35);
                    }}
                    onMouseUp={() => setPressedPitch(null)}
                    onMouseLeave={() => {
                      if (pressedPitch === p) setPressedPitch(null);
                    }}
                    onMouseEnter={() => setHoveredPitch(p)}
                    className="relative flex items-center justify-end pr-2 w-full border-b font-mono text-[9.5px] cursor-pointer transition-colors"
                    style={{
                      height: rowHeight,
                      backgroundColor: isPressed
                        ? 'var(--accent)'
                        : isRoot
                        ? 'color-mix(in srgb, var(--accent) 44%, #1d222b)'
                        : black
                        ? isHover
                          ? '#262b36'
                          : '#181a20'
                        : isHover
                        ? '#eceff4'
                        : '#dde1e8',
                      color: isPressed
                        ? 'var(--accent-contrast)'
                        : isRoot
                        ? '#ffffff'
                        : black
                        ? '#a4adbd'
                        : '#1f242d',
                      borderColor: isC ? 'var(--border-strong)' : 'var(--border-subtle)',
                      fontWeight: isRoot || isC ? 700 : 500,
                      opacity: inScale ? 1 : 0.65,
                    }}
                  >
                    {isRoot && (
                      <span
                        className="absolute left-1.5 w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                    )}
                    {isRoot || isC || isHover || black ? midiToName(p) : ''}
                  </button>
                );
              })}
            </div>

            {/* Interactive Note Grid */}
            <div
              ref={gridContainerRef}
              onPointerDown={handleGridPointerDown}
              onDoubleClick={handleGridDoubleClick}
              onPointerMove={(e) => {
                const { pitch } = getGridCoords(e.clientX, e.clientY);
                setHoveredPitch(pitch);
              }}
              onPointerLeave={() => setHoveredPitch(null)}
              className="relative"
              style={{
                width: gridWidth,
                height: gridHeight,
                cursor:
                  tool === 'draw'
                    ? 'crosshair'
                    : tool === 'erase'
                    ? 'not-allowed'
                    : tool === 'slice'
                    ? 'col-resize'
                    : 'default',
              }}
            >
              {/* Vertical Beat / Sub-grid Lines */}
              <div className="absolute inset-0 pointer-events-none z-0">
                {Array.from({
                  length: Math.ceil(clip.durationBeats / Math.max(0.125, gridSnap || 0.25)) + 1,
                }).map((_, i) => {
                  const step = Math.max(0.125, gridSnap || 0.25);
                  const beat = i * step;
                  if (beat > clip.durationBeats + 0.001) return null;
                  const isBar = Math.abs(beat % 4) < 0.001;
                  const isWhole = Math.abs(beat % 1) < 0.001;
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

              {/* Horizontal Pitch Rows */}
              {visiblePitches.map((p, idx) => {
                const black = isBlackKey(p);
                const isC = p % 12 === 0;
                const isRoot = project ? isPitchRoot(p, activeClipKey.root) : false;
                const inScale = project
                  ? isPitchInScale(p, activeClipKey.root, activeClipKey.scale)
                  : true;
                const isHover = hoveredPitch === p;
                return (
                  <div
                    key={p}
                    className="border-b pointer-events-none"
                    style={{
                      height: rowHeight,
                      borderColor: isC ? 'var(--grid-bar)' : 'var(--border-subtle)',
                      backgroundColor: isHover
                        ? 'color-mix(in srgb, var(--accent) 10%, transparent)'
                        : isRoot
                        ? 'color-mix(in srgb, var(--accent) 9%, transparent)'
                        : inScale
                        ? black
                          ? 'rgba(0,0,0,0.12)'
                          : 'rgba(255,255,255,0.025)'
                        : 'rgba(0,0,0,0.26)',
                      boxShadow: idx === 0 ? undefined : undefined,
                    }}
                  />
                );
              })}

              {/* Empty Clip Hint */}
              {notes.length === 0 && (
                <div
                  className="absolute inset-0 flex items-center justify-center pointer-events-none z-10"
                >
                  <div
                    className="px-3.5 py-2 rounded-md border text-[11.5px] font-medium"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--bg-surface) 90%, transparent)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Double-click to add a note, switch to Draw (2) to paint &amp; stretch, or drag with Select (1) to box-select
                  </div>
                </div>
              )}

              {/* Mid-song Key Change flags */}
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
                const rowIdx = pitchToRowIdx.get(note.pitch);
                if (rowIdx === undefined) return null;
                const noteKey = project
                  ? getKeyAtBeat(project, clip.startBeat + note.startBeat)
                  : activeClipKey;
                const inKey = project
                  ? isPitchInScale(note.pitch, noteKey.root, noteKey.scale)
                  : true;
                const isSelected = selectedSet.has(note.id);
                const noteW = Math.max(8, note.durationBeats * beatWidth - 2);

                return (
                  <div
                    key={note.id}
                    onPointerDown={(e) => handleNotePointerDown(e, note)}
                    onPointerEnter={() => {
                      if (dragStateRef.current?.kind === 'erase') {
                        if (!dragStateRef.current.erasedIds.has(note.id)) {
                          dragStateRef.current.erasedIds.add(note.id);
                          updateNotes(notes.filter((n) => n.id !== note.id));
                        }
                      }
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (tool === 'draw' || tool === 'erase') {
                        updateNotes(notes.filter((n) => n.id !== note.id));
                        setSelection(activeSelectedIds.filter((id) => id !== note.id));
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      updateNotes(notes.filter((n) => n.id !== note.id));
                      setSelection(activeSelectedIds.filter((id) => id !== note.id));
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="absolute z-10 rounded-[3px] flex items-center justify-between px-1.5 overflow-hidden border transition-shadow"
                    style={{
                      top: rowIdx * rowHeight + 1,
                      left: note.startBeat * beatWidth + 1,
                      width: noteW,
                      height: rowHeight - 2,
                      cursor:
                        tool === 'erase'
                          ? 'not-allowed'
                          : tool === 'slice'
                          ? 'col-resize'
                          : tool === 'velocity'
                          ? 'ns-resize'
                          : 'grab',
                      backgroundColor: isSelected
                        ? `color-mix(in srgb, ${track.color} 88%, #ffffff)`
                        : track.color,
                      borderColor: isSelected
                        ? '#ffffff'
                        : inKey
                        ? 'rgba(255,255,255,0.34)'
                        : '#f2bd6b',
                      borderStyle: inKey || isSelected ? 'solid' : 'dashed',
                      boxShadow: isSelected
                        ? '0 0 0 1.5px var(--accent), 0 2px 8px rgba(0,0,0,0.4)'
                        : undefined,
                      opacity: isSelected ? 1 : 0.62 + note.velocity * 0.38,
                    }}
                    title={`${midiToName(note.pitch)} · Vel ${Math.round(note.velocity * 127)} · Len ${note.durationBeats.toFixed(2)}b${inKey ? '' : ` · Outside ${formatKeyName(noteKey.root, noteKey.scale)}`}`}
                  >
                    {/* Bottom velocity strength bar inside note */}
                    <span
                      className="absolute bottom-0 left-0 h-[2.5px] pointer-events-none"
                      style={{
                        width: `${Math.round(note.velocity * 100)}%`,
                        backgroundColor: 'rgba(255,255,255,0.75)',
                      }}
                    />
                    <span className="font-mono text-[9.5px] font-semibold text-white drop-shadow truncate pointer-events-none">
                      {noteW >= 26 ? midiToName(note.pitch) : ''}
                    </span>
                    <div
                      onPointerDown={(e) => handleNoteResizePointerDown(e, note)}
                      onClick={(e) => e.stopPropagation()}
                      className="w-2 h-full cursor-ew-resize shrink-0 -mr-1"
                      title="Drag right edge to resize note(s)"
                    />
                  </div>
                );
              })}

              {/* Marquee Selection Overlay */}
              {marqueeBox && (
                <div
                  className="absolute z-20 pointer-events-none border"
                  style={{
                    left: marqueeBox.left,
                    top: marqueeBox.top,
                    width: marqueeBox.width,
                    height: marqueeBox.height,
                    backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)',
                    borderColor: 'var(--accent)',
                  }}
                />
              )}

              {/* Playhead Cursor inside Grid */}
              {localPlayhead >= 0 && localPlayhead <= clip.durationBeats && (
                <div
                  className="absolute top-0 bottom-0 w-[1.5px] z-30 pointer-events-none"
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

      {/* Bottom Expression & Automation Lane Drawer */}
      {showSubLane && (
        <div
          className="shrink-0 border-t flex flex-col overflow-hidden"
          style={{
            height: subLaneHeight,
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          {/* Drawer Header Bar */}
          <div
            className="flex items-center justify-between px-2.5 h-7 shrink-0 border-b text-[10.5px] gap-2 overflow-x-auto"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            <div className="flex items-center gap-1 shrink-0">
              {AUTOMATION_TABS.map((tab) => {
                const active = subLaneTab === tab.id;
                const lane =
                  tab.id === 'velocity'
                    ? null
                    : clip.automationLanes?.find((l) => l.target === tab.id);
                const hasPoints = Boolean(lane && lane.points.length > 0);
                return (
                  <button
                    key={tab.id}
                    onClick={() => setSubLaneTab(tab.id)}
                    className="flex items-center gap-1.5 px-2 py-0.5 rounded font-medium cursor-pointer transition-colors whitespace-nowrap"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    <span>{tab.label}</span>
                    {hasPoints && (
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            MIDI_CLIP_AUTOMATION_META[tab.id as MidiClipAutomationTarget].color,
                        }}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Lane Quick Presets & Range */}
            <div className="flex items-center gap-1.5 shrink-0">
              {activeAutoTarget && activeAutoLane && (
                <>
                  {activeAutoTarget === 'pitchBend' && (
                    <select
                      value={activeAutoLane.rangeSemitones ?? 2}
                      onChange={(e) =>
                        upsertAutomationLane({
                          ...activeAutoLane,
                          rangeSemitones: Number(e.target.value),
                        })
                      }
                      className="rounded border px-1 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                      title="Pitch bend range for built-in synth voices"
                    >
                      <option value={2}>±2 st</option>
                      <option value={7}>±7 st</option>
                      <option value={12}>±12 st</option>
                    </select>
                  )}
                  <button
                    onClick={() => applyAutomationPreset('rise')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                    title="Insert rising expression curve"
                  >
                    {activeAutoTarget === 'pitchBend' ? 'Scoop Up' : 'Rise'}
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('drop')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                    title="Insert falling expression curve"
                  >
                    {activeAutoTarget === 'pitchBend' ? 'Dive Drop' : 'Fade'}
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('wave')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                    title="Insert smooth LFO wave"
                  >
                    Wave
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('flat')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                    title="Reset curve flat to default center"
                  >
                    Reset
                  </button>
                  <button
                    onClick={() =>
                      upsertAutomationLane({
                        ...activeAutoLane,
                        enabled: !activeAutoLane.enabled,
                      })
                    }
                    className="px-1.5 py-0.5 rounded border text-[10px] cursor-pointer whitespace-nowrap"
                    style={{
                      borderColor: activeAutoLane.enabled ? 'var(--accent)' : 'var(--border-subtle)',
                      color: activeAutoLane.enabled ? 'var(--accent)' : 'var(--text-muted)',
                    }}
                  >
                    {activeAutoLane.enabled ? 'On' : 'Bypass'}
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('clear')}
                    disabled={activeAutoLane.points.length === 0}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Clear
                  </button>
                </>
              )}

              {subLaneTab === 'velocity' && (
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Drag across stems to sculpt note velocities
                </span>
              )}

              <button
                onClick={() => setSubLaneHeight((h) => (h >= 160 ? 96 : h + 32))}
                className="px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[10px] font-mono cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                title="Cycle expression drawer height"
              >
                {subLaneHeight}px
              </button>
            </div>
          </div>

          {/* Drawer Content (aligned horizontally with piano keys + grid) */}
          <div
            ref={autoScrollSyncRef}
            className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden flex"
            onScroll={(e) => {
              if (scrollRef.current) {
                scrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
              }
            }}
          >
            {/* Left Axis Legend matching KEY_W */}
            <div
              className="sticky left-0 z-20 shrink-0 border-r flex flex-col justify-between py-1 px-1.5 font-mono text-[9px] tabular-nums"
              style={{
                width: KEY_W,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-muted)',
              }}
            >
              {subLaneTab === 'velocity' ? (
                <>
                  <span>127</span>
                  <span>64</span>
                  <span>0</span>
                </>
              ) : activeAutoTarget === 'pitchBend' ? (
                <>
                  <span>+{activeAutoLane?.rangeSemitones ?? 2}st</span>
                  <span>0 st</span>
                  <span>-{activeAutoLane?.rangeSemitones ?? 2}st</span>
                </>
              ) : activeAutoTarget === 'pan' ? (
                <>
                  <span>R100</span>
                  <span>C</span>
                  <span>L100</span>
                </>
              ) : (
                <>
                  <span>127</span>
                  <span>64</span>
                  <span>0</span>
                </>
              )}
            </div>

            {/* Interactive Velocity or Curve Canvas */}
            <div
              onPointerDown={handleSubCanvasPointerDown}
              onPointerMove={handleSubCanvasPointerMove}
              onPointerUp={handleEditorPointerUp}
              className="relative shrink-0 cursor-crosshair"
              style={{
                width: gridWidth,
                height: subCanvasHeight,
                backgroundColor: 'var(--bg-sunken)',
              }}
            >
              {/* Vertical beat lines */}
              {Array.from({ length: Math.ceil(clip.durationBeats) + 1 }).map((_, b) => (
                <div
                  key={b}
                  className="absolute top-0 bottom-0 w-px pointer-events-none"
                  style={{
                    left: b * beatWidth,
                    backgroundColor: b % 4 === 0 ? 'var(--grid-bar)' : 'var(--grid-beat)',
                  }}
                />
              ))}

              {/* Center zero line for bipolar Pitch Bend / Pan */}
              {activeAutoMeta?.bipolar && (
                <div
                  className="absolute left-0 right-0 h-px pointer-events-none"
                  style={{
                    top: subCanvasHeight / 2,
                    borderTop: '1px dashed var(--border-strong)',
                  }}
                />
              )}

              {/* Mode 1: Note Velocity Stems */}
              {subLaneTab === 'velocity' &&
                notes.map((note) => {
                  const stemH = Math.max(4, note.velocity * (subCanvasHeight - 6));
                  const isSel = selectedSet.has(note.id);
                  return (
                    <div
                      key={note.id}
                      className="absolute bottom-0 pointer-events-none flex flex-col items-center"
                      style={{
                        left: note.startBeat * beatWidth + 2,
                        width: 6,
                        height: stemH,
                      }}
                    >
                      <div
                        className="w-2 h-2 rounded-full -mt-1 shrink-0"
                        style={{
                          backgroundColor: isSel ? '#ffffff' : track.color,
                          boxShadow: isSel ? '0 0 0 1.5px var(--accent)' : undefined,
                        }}
                      />
                      <div
                        className="w-[2px] flex-1"
                        style={{
                          backgroundColor: isSel ? '#ffffff' : track.color,
                          opacity: isSel ? 1 : 0.78,
                        }}
                      />
                    </div>
                  );
                })}

              {/* Mode 2: Continuous Automation Curve & Points */}
              {activeAutoTarget && activeAutoLane && activeAutoMeta && (
                <>
                  {sortedAutoPoints.length === 0 && (
                    <div
                      className="absolute inset-0 flex items-center justify-center pointer-events-none text-[10.5px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Click or drag to draw {activeAutoMeta.label} automation · or pick a preset above
                    </div>
                  )}

                  {sortedAutoPoints.length > 0 && (
                    <svg
                      className="absolute inset-0 pointer-events-none overflow-visible"
                      width={gridWidth}
                      height={subCanvasHeight}
                    >
                      <polyline
                        fill="none"
                        stroke={activeAutoMeta.color}
                        strokeWidth={2}
                        strokeOpacity={activeAutoLane.enabled ? 0.92 : 0.35}
                        points={autoSvgPoints}
                      />
                    </svg>
                  )}

                  {sortedAutoPoints.map((pt) => {
                    const cx = pt.beat * beatWidth;
                    const cy = (1 - pt.value) * subCanvasHeight;
                    return (
                      <div
                        key={pt.id}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          onFocusEditor?.();
                          try {
                            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                          } catch {
                            // ignore
                          }
                          subDragRef.current = {
                            kind: 'autoDraw',
                            target: activeAutoTarget,
                            pointId: pt.id,
                          };
                          setHoverInfo(
                            formatMidiClipAutomationValue(
                              activeAutoTarget,
                              pt.value,
                              activeAutoLane.rangeSemitones ?? 2
                            )
                          );
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          upsertAutomationLane({
                            ...activeAutoLane,
                            points: activeAutoLane.points.filter((p) => p.id !== pt.id),
                          });
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          upsertAutomationLane({
                            ...activeAutoLane,
                            points: activeAutoLane.points.filter((p) => p.id !== pt.id),
                          });
                        }}
                        className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 cursor-grab active:cursor-grabbing z-10"
                        style={{
                          left: cx,
                          top: cy,
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: activeAutoMeta.color,
                        }}
                        title={`${formatMidiClipAutomationValue(activeAutoTarget, pt.value, activeAutoLane.rangeSemitones ?? 2)} · Drag to edit, double-click to remove`}
                      />
                    );
                  })}
                </>
              )}

              {/* Playhead readout dot in sub-lane */}
              {localPlayhead >= 0 && localPlayhead <= clip.durationBeats && (
                <div
                  className="absolute top-0 bottom-0 w-[1.5px] z-20 pointer-events-none"
                  style={{ left: localPlayhead * beatWidth, backgroundColor: 'var(--accent)' }}
                >
                  {activeAutoLane &&
                    activeAutoTarget &&
                    (() => {
                      const val = evaluateMidiClipAutomation(activeAutoLane, localPlayhead);
                      if (val === null) return null;
                      return (
                        <span
                          className="absolute w-2 h-2 -ml-[3.25px] -mt-1 rounded-full"
                          style={{
                            top: (1 - val) * subCanvasHeight,
                            backgroundColor: activeAutoMeta?.color || 'var(--accent)',
                          }}
                        />
                      );
                    })()}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
