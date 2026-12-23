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
  Music,
  Music2,
  Pencil,
  Scissors,
  Sliders,
  Sparkles,
  SquareCheck,
  Trash2,
  Wand2,
  X,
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
  CHORD_PROGRESSION_TEMPLATES,
  ChordVoicingKind,
  evaluateMidiClipAutomation,
  formatKeyName,
  formatMidiClipAutomationValue,
  getKeyAtBeat,
  getKeyChangesInsideRange,
  getKeyColor,
  getScaleDiatonicChords,
  isPitchInScale,
  isPitchRoot,
  MIDI_CLIP_AUTOMATION_META,
  snapPitchToScale,
  SuggestedChord,
} from '../utils/theory';
import { audioEngine } from '../audio/engine';

export type PianoRollTool = 'draw' | 'select' | 'erase' | 'slice' | 'velocity';
export type SubLaneTab = 'velocity' | MidiClipAutomationTarget;
export type ExpressionDrawerState = 'open' | 'retracted' | 'hidden';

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
  onSeekPlayhead?: (absBeat: number) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<TimelineClip>) => void;
  onCreateClip: (trackId: string) => void;
  onFocusEditor?: () => void;
}

const PITCH_MIN = 24; // C1
const PITCH_MAX = 95; // B6
const KEY_W = 64;
const RULER_H = 26;
const TIMELINE_PAD_L = 12; // prevents beat-0 / clip-left-border clipping against sticky piano keys

const AUTOMATION_TABS: Array<{ id: SubLaneTab; label: string }> = [
  { id: 'pitchBend', label: 'Pitch Bend' },
  { id: 'velocity', label: 'Velocity' },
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
  onSeekPlayhead,
  onUpdateClip,
  onCreateClip,
  onFocusEditor,
}) => {
  const [tool, setTool] = useState<PianoRollTool>('draw');
  const [gridSnap, setGridSnap] = useState(0.25); // 1/16 note
  const [beatWidth, setBeatWidth] = useState(64);
  const [rowHeight, setRowHeight] = useState(19);
  const [viewMode, setViewMode] = useState<'auto' | 'piano' | 'drum'>('auto');
  const [scaleLock, setScaleLock] = useState(false);
  const [foldScale, setFoldScale] = useState(false);
  const [localSelectedIds, setLocalSelectedIds] = useState<string[]>([]);
  const [hoveredPitch, setHoveredPitch] = useState<number | null>(null);
  const [pressedPitch, setPressedPitch] = useState<number | null>(null);
  const [ghostCursor, setGhostCursor] = useState<{ absBeat: number; pitch: number } | null>(null);

  // Absolute timeline beat for the Insert / Audition Cursor
  const [insertAbsBeat, setInsertAbsBeat] = useState(0);

  // Key-Aware Chord Suggester Panel (Click = Preview, Drag to grid = Insert!)
  const [showChordBar, setShowChordBar] = useState(true);
  const [chordVoicing, setChordVoicing] = useState<ChordVoicingKind>('7th');
  const [chordInversion, setChordInversion] = useState<0 | 1 | 2>(0);
  const [chordDurationBeats, setChordDurationBeats] = useState<number>(2);
  const [draggingChord, setDraggingChord] = useState<{
    chord: SuggestedChord;
    clientX: number;
    clientY: number;
    hoverAbsBeat: number | null;
    hoverBasePitch: number | null;
  } | null>(null);
  const chordDragRef = useRef<{
    chord: SuggestedChord;
    startX: number;
    startY: number;
    isDragging: boolean;
  } | null>(null);

  // Retractable Bottom Pitch Bend / Expression Drawer
  const [drawerState, setDrawerState] = useState<ExpressionDrawerState>('open');
  const [subLaneTab, setSubLaneTab] = useState<SubLaneTab>('pitchBend');
  const [subLaneHeight, setSubLaneHeight] = useState(104);

  // Marquee selection & live HUD feedback
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);
  const [isPanningCanvas, setIsPanningCanvas] = useState(false);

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
  const lastNoteDurRef = useRef(0.5);
  const didInitialCenterRef = useRef<string | null>(null);
  const lastPointerClientRef = useRef<{ x: number; y: number; altKey: boolean }>({
    x: 0,
    y: 0,
    altKey: false,
  });
  const lastPreviewPitchRef = useRef<number | null>(null);
  const edgeAutoScrollRafRef = useRef<number | null>(null);
  const sashResizeRef = useRef<{ startY: number; startH: number } | null>(null);

  const dragStateRef = useRef<
    | {
        kind: 'move';
        anchorId: string;
        startX: number;
        startY: number;
        startScrollLeft: number;
        startScrollTop: number;
        snapshot: Array<{ id: string; startBeat: number; rowIdx: number; pitch: number }>;
        moved: boolean;
      }
    | {
        kind: 'resize';
        anchorId: string;
        startX: number;
        startScrollLeft: number;
        snapshot: Array<{ id: string; startBeat: number; durationBeats: number }>;
        moved: boolean;
      }
    | {
        kind: 'draw';
        noteId: string;
        absStartBeat: number;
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
    | {
        kind: 'pan';
        startX: number;
        startY: number;
        startScrollLeft: number;
        startScrollTop: number;
      }
    | {
        kind: 'scrubRuler';
      }
    | {
        kind: 'resizeClipEnd';
      }
    | {
        kind: 'resizeClipStart';
        origStart: number;
        origEnd: number;
        origNotes: MidiNote[];
        origLanes: MidiClipAutomationLane[];
      }
    | null
  >(null);

  const subDragRef = useRef<
    | {
        kind: 'velocityRamp';
      }
    | {
        kind: 'autoDraw';
        target: MidiClipAutomationTarget;
        pointId?: string;
      }
    | null
  >(null);

  const beatsPerBar = project?.timeSignature?.[0] || 4;
  const totalTimelineBeats = useMemo(() => {
    const projBeats = (project?.totalBars ?? 16) * beatsPerBar;
    const clipNeed = clip ? clip.startBeat + clip.durationBeats + beatsPerBar * 2 : 0;
    return Math.max(projBeats, Math.ceil(clipNeed / beatsPerBar) * beatsPerBar, 32);
  }, [project?.totalBars, beatsPerBar, clip]);

  // Reset insert cursor when switching clips & scroll cleanly to clip start
  useEffect(() => {
    if (!clip) return;
    setInsertAbsBeat(clip.startBeat);
    setGhostCursor(null);
  }, [clip?.id]);

  // Follow transport playhead when playing inside timeline
  useEffect(() => {
    setInsertAbsBeat(playheadBeat);
  }, [playheadBeat]);

  const activeClipStartKey = useMemo(
    () =>
      project && clip
        ? getKeyAtBeat(project, clip.startBeat)
        : { root: 0, scale: 'major' as const, source: 'base' as const, markerBeat: 0 },
    [project, clip]
  );

  // Dynamic key at the current Insert Cursor beat (follows project root & mid-song key changes!)
  const activeCursorKey = useMemo(() => {
    if (!project) return activeClipStartKey;
    return getKeyAtBeat(project, insertAbsBeat);
  }, [project, insertAbsBeat, activeClipStartKey]);

  const visiblePitches = useMemo(() => {
    const usedSet = new Set((clip?.notes || []).map((n) => n.pitch));
    const arr: number[] = [];
    for (let p = PITCH_MAX; p >= PITCH_MIN; p--) {
      if (foldScale && project) {
        const inScale = isPitchInScale(p, activeCursorKey.root, activeCursorKey.scale);
        if (!inScale && !usedSet.has(p)) continue;
      }
      arr.push(p);
    }
    return arr;
  }, [foldScale, project, activeCursorKey.root, activeCursorKey.scale, clip?.notes]);

  const pitchToRowIdx = useMemo(() => {
    const map = new Map<number, number>();
    visiblePitches.forEach((p, idx) => map.set(p, idx));
    return map;
  }, [visiblePitches]);

  // Key-aware diatonic chord suggestions for the active key at `insertAbsBeat`
  const suggestedChords = useMemo(
    () =>
      getScaleDiatonicChords(
        activeCursorKey.root,
        activeCursorKey.scale,
        chordVoicing,
        chordInversion,
        60
      ),
    [activeCursorKey.root, activeCursorKey.scale, chordVoicing, chordInversion]
  );

  // Key segments inside the full timeline up to clip end + beyond
  const timelineKeySegments = useMemo(() => {
    if (!project) return [];
    const changes = getKeyChangesInsideRange(project, 0, totalTimelineBeats);
    const baseRoot = project.keyRoot ?? 0;
    const baseScale = project.scaleId ?? 'major';
    const segments: Array<{
      id: string;
      absBeat: number;
      root: number;
      scale: typeof baseScale;
      label: string;
    }> = [
      {
        id: 'base',
        absBeat: 0,
        root: baseRoot,
        scale: baseScale,
        label: `Bar 1: ${formatKeyName(baseRoot, baseScale, true)}`,
      },
    ];
    for (const kc of changes) {
      const barNum = Math.floor(kc.beat / beatsPerBar) + 1;
      segments.push({
        id: kc.id,
        absBeat: kc.beat,
        root: kc.root,
        scale: kc.scale,
        label: `Bar ${barNum}: ${formatKeyName(kc.root, kc.scale, true)}`,
      });
    }
    return segments;
  }, [project, totalTimelineBeats, beatsPerBar]);

  // Center vertically on notes (or C4) & horizontally on clip start when opening a clip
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
      const targetTop = Math.max(
        0,
        targetIdx * rowHeightRef.current - el.clientHeight * 0.42
      );
      const targetLeft = Math.max(0, clip.startBeat * beatWidthRef.current);
      scrollRef.current.scrollTop = targetTop;
      scrollRef.current.scrollLeft = targetLeft;
      if (autoScrollSyncRef.current) autoScrollSyncRef.current.scrollLeft = targetLeft;
    });
  }, [clip, visiblePitches]);

  // Global window pointer handlers for dragging chord pills onto grid
  useEffect(() => {
    if (!clip || !track) return;

    const computeHoveredChordPlacement = (clientX: number, clientY: number) => {
      const gridEl = gridContainerRef.current;
      if (!gridEl) return { absBeat: null, basePitch: null };
      const rect = gridEl.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return { absBeat: null, basePitch: null };
      }
      const x = Math.max(0, clientX - rect.left);
      const y = Math.max(0, clientY - rect.top);
      const rawBeat = Math.max(0, (x - TIMELINE_PAD_L) / beatWidthRef.current);
      const absBeat = gridSnap > 0 ? snapValue(rawBeat, gridSnap) : rawBeat;
      const rowIdx = Math.max(0, Math.min(visiblePitches.length - 1, Math.floor(y / rowHeightRef.current)));
      const hoverPitch = visiblePitches[rowIdx] ?? 60;
      return { absBeat, basePitch: hoverPitch };
    };

    const onWinPointerMove = (e: PointerEvent) => {
      const cd = chordDragRef.current;
      if (!cd) return;
      const dist = Math.hypot(e.clientX - cd.startX, e.clientY - cd.startY);
      if (!cd.isDragging && dist < 6) return;
      cd.isDragging = true;
      const { absBeat, basePitch } = computeHoveredChordPlacement(e.clientX, e.clientY);
      setDraggingChord({
        chord: cd.chord,
        clientX: e.clientX,
        clientY: e.clientY,
        hoverAbsBeat: absBeat,
        hoverBasePitch: basePitch,
      });
    };

    const onWinPointerUp = (e: PointerEvent) => {
      const cd = chordDragRef.current;
      if (!cd) return;
      chordDragRef.current = null;

      if (cd.isDragging) {
        const { absBeat, basePitch } = computeHoveredChordPlacement(e.clientX, e.clientY);
        setDraggingChord(null);
        if (absBeat !== null && basePitch !== null) {
          // Shift chord octave so lowest note aligns near hovered pitch (keeping exact chord intervals!)
          const chordLowest = Math.min(...cd.chord.pitches);
          const octaveDelta = Math.round((basePitch - chordLowest) / 12) * 12;
          const relStart = absBeat - clip.startBeat;

          let nextStartBeat = clip.startBeat;
          let nextDuration = clip.durationBeats;
          let shiftedNotes = [...(clip.notes || [])];

          if (relStart < 0) {
            // Dropped before current clip start -> expand clip left cleanly
            const expandLeft = clip.startBeat - absBeat;
            nextStartBeat = absBeat;
            nextDuration += expandLeft;
            shiftedNotes = shiftedNotes.map((n) => ({ ...n, startBeat: n.startBeat + expandLeft }));
          }

          const finalRelStart = absBeat - nextStartBeat;
          const neededEnd = finalRelStart + chordDurationBeats;
          if (neededEnd > nextDuration) {
            nextDuration = Math.ceil(neededEnd / beatsPerBar) * beatsPerBar;
          }

          const newNotes: MidiNote[] = cd.chord.pitches.map((p) => ({
            id: uid('n'),
            pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, p + octaveDelta)),
            startBeat: finalRelStart,
            durationBeats: chordDurationBeats,
            velocity: 0.78,
          }));

          // Audition dropped chord
          newNotes.forEach((n, idx) => {
            window.setTimeout(() => audioEngine.previewNote(track, n.pitch, n.velocity, 0.45), idx * 20);
          });

          onUpdateClip(track.id, clip.id, {
            startBeat: nextStartBeat,
            durationBeats: nextDuration,
            notes: [...shiftedNotes, ...newNotes],
          });
          setSelection(newNotes.map((n) => n.id));
          setInsertAbsBeat(absBeat + chordDurationBeats);
          onSeekPlayhead?.(absBeat + chordDurationBeats);
        }
      } else {
        setDraggingChord(null);
      }
    };

    window.addEventListener('pointermove', onWinPointerMove);
    window.addEventListener('pointerup', onWinPointerUp);
    window.addEventListener('pointercancel', onWinPointerUp);
    return () => {
      window.removeEventListener('pointermove', onWinPointerMove);
      window.removeEventListener('pointerup', onWinPointerUp);
      window.removeEventListener('pointercancel', onWinPointerUp);
    };
  }, [clip, track, gridSnap, visiblePitches, chordDurationBeats, beatsPerBar, onUpdateClip, setSelection, onSeekPlayhead]);

  // Keyboard shortcuts local to Piano Roll tools (1-5) and Arrow nudging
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
        setTool('draw');
        return;
      }
      if (e.key === '2') {
        setTool('select');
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

  // Ctrl+Scroll zoom & Alt+Scroll horizontal pan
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
          const beatAtCursor = Math.max(0, (el.scrollLeft + mouseX - TIMELINE_PAD_L) / cur);
          setBeatWidth(next);
          window.requestAnimationFrame(() => {
            if (scrollRef.current) {
              const sl = Math.max(0, TIMELINE_PAD_L + beatAtCursor * next - mouseX);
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

  // Cleanup RAF on unmount
  useEffect(() => {
    return () => {
      if (edgeAutoScrollRafRef.current !== null) {
        cancelAnimationFrame(edgeAutoScrollRafRef.current);
      }
    };
  }, []);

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
      dupes.push({
        ...n,
        id: uid('n'),
        startBeat: nextStart,
        durationBeats: n.durationBeats,
      });
    }
    if (dupes.length === 0) return;
    const maxDupeEnd = Math.max(...dupes.map((d) => d.startBeat + d.durationBeats));
    onUpdateClip(track.id, clip.id, {
      durationBeats: Math.max(clip.durationBeats, Math.ceil(maxDupeEnd / beatsPerBar) * beatsPerBar),
      notes: [...notes, ...dupes],
    });
    setSelection(dupes.map((d) => d.id));
  };

  const handleDeleteSelected = () => {
    if (selectedSet.size === 0) return;
    updateNotes(notes.filter((n) => !selectedSet.has(n.id)));
    setSelection([]);
  };

  // Preview Chord (Audition only!)
  const previewChord = (pitches: number[]) => {
    pitches.forEach((p, idx) => {
      window.setTimeout(() => {
        audioEngine.previewNote(track, p, 0.72, 0.55);
      }, idx * 24);
    });
  };

  // Key-Following Progression Builder
  const insertKeyAwareProgression = (degrees: number[], label: string) => {
    onFocusEditor?.();
    const stepDur = Math.max(1, Math.min(chordDurationBeats, clip.durationBeats / Math.max(1, degrees.length)));
    const slotCount = Math.max(1, Math.floor(clip.durationBeats / stepDur));
    const newNotes: MidiNote[] = [];

    for (let i = 0; i < slotCount; i++) {
      const relBeat = i * stepDur;
      const keyHere = project ? getKeyAtBeat(project, clip.startBeat + relBeat) : activeClipStartKey;
      const chordsHere = getScaleDiatonicChords(
        keyHere.root,
        keyHere.scale,
        chordVoicing,
        chordInversion,
        60
      );
      const targetDeg = degrees[i % degrees.length];
      const chosen = chordsHere[(targetDeg - 1) % chordsHere.length] || chordsHere[0];
      if (!chosen) continue;
      if (i === 0) previewChord(chosen.pitches);
      for (const pitch of chosen.pitches) {
        newNotes.push({
          id: uid('n'),
          pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, pitch)),
          startBeat: relBeat,
          durationBeats: Math.max(0.25, stepDur - 0.04),
          velocity: i === 0 ? 0.8 : 0.72,
        });
      }
    }

    if (newNotes.length > 0) {
      updateNotes(newNotes);
      setSelection(newNotes.map((n) => n.id));
      setHoverInfo(`Built ${label} following key changes`);
      window.setTimeout(() => setHoverInfo(null), 1600);
    }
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
          className="flex flex-wrap items-center justify-between px-3 py-1.5 shrink-0 border-b text-[11px] gap-2"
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
            >
              <Wand2 size={11} />
              <span>Humanize</span>
            </button>
            <button
              onClick={handleQuantize}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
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

  // Full Timeline Geometry (no dead black space!)
  const absBeatToX = (b: number) => TIMELINE_PAD_L + b * beatWidth;
  const gridWidth = TIMELINE_PAD_L + totalTimelineBeats * beatWidth + 24;
  const gridHeight = visiblePitches.length * rowHeight;
  const clipEndAbs = clip.startBeat + clip.durationBeats;
  const clipStartX = absBeatToX(clip.startBeat);
  const clipEndX = absBeatToX(clipEndAbs);

  const timelineKeyChanges = project
    ? getKeyChangesInsideRange(project, 0, totalTimelineBeats)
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
    if (!el) return { x: TIMELINE_PAD_L, y: 0, absBeat: 0, rowIdx: 0, pitch: 60 };
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(gridWidth, clientX - rect.left));
    const y = Math.max(0, Math.min(gridHeight - 1, clientY - rect.top));
    const absBeat = Math.max(0, Math.min(totalTimelineBeats, (x - TIMELINE_PAD_L) / beatWidth));
    const rowIdx = Math.max(0, Math.min(visiblePitches.length - 1, Math.floor(y / rowHeight)));
    const pitch = visiblePitches[rowIdx] ?? 60;
    return { x, y, absBeat, rowIdx, pitch };
  };

  const resolveGridPitch = (rawPitch: number, absBeat: number): number => {
    if (!scaleLock || !project) return rawPitch;
    const keyHere = getKeyAtBeat(project, absBeat);
    return snapPitchToScale(rawPitch, keyHere.root, keyHere.scale);
  };

  const moveInsertCursorSmoothly = (clientX: number, freeScrub: boolean) => {
    const el = gridContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const rawX = Math.max(0, Math.min(gridWidth, clientX - rect.left));
    const rawBeat = Math.max(0, Math.min(totalTimelineBeats, (rawX - TIMELINE_PAD_L) / beatWidth));
    const nextBeat =
      freeScrub || gridSnap <= 0
        ? rawBeat
        : Math.max(0, Math.min(totalTimelineBeats, snapValue(rawBeat, Math.min(gridSnap, 0.25))));
    setInsertAbsBeat(nextBeat);
    onSeekPlayhead?.(nextBeat);
    const keyAtPos = project ? getKeyAtBeat(project, nextBeat) : activeClipStartKey;
    setHoverInfo(
      `Cursor ${(nextBeat + 1).toFixed(2)} · ${formatKeyName(keyAtPos.root, keyAtPos.scale, true)}`
    );
  };

  const createNoteAt = (rawAbsBeat: number, rawPitch: number, startDragStretch = false) => {
    const defaultDur = Math.max(gridSnap || 0.25, lastNoteDurRef.current);
    const rawStart = rawAbsBeat - defaultDur / 2;
    const absStart = Math.max(
      0,
      Math.min(totalTimelineBeats - defaultDur, gridSnap > 0 ? snapValue(rawStart, gridSnap) : rawStart)
    );
    const finalPitch = resolveGridPitch(rawPitch, absStart);

    let nextClipStart = clip.startBeat;
    let nextDuration = clip.durationBeats;
    let baseNotes = [...notes];

    if (absStart < nextClipStart) {
      const expandL = nextClipStart - absStart;
      nextClipStart = absStart;
      nextDuration += expandL;
      baseNotes = baseNotes.map((n) => ({ ...n, startBeat: n.startBeat + expandL }));
    }

    const relStart = absStart - nextClipStart;
    if (relStart + defaultDur > nextDuration) {
      nextDuration = Math.max(nextDuration, Math.ceil((relStart + defaultDur) / beatsPerBar) * beatsPerBar);
    }

    lastPreviewPitchRef.current = finalPitch;
    audioEngine.previewNote(track, finalPitch, 0.8, 0.24);
    const newNote: MidiNote = {
      id: uid('n'),
      pitch: finalPitch,
      startBeat: relStart,
      durationBeats: defaultDur,
      velocity: 0.82,
    };

    onUpdateClip(track.id, clip.id, {
      startBeat: nextClipStart,
      durationBeats: nextDuration,
      notes: [...baseNotes, newNote],
    });
    setSelection([newNote.id]);
    setInsertAbsBeat(absStart);
    if (startDragStretch) {
      dragStateRef.current = {
        kind: 'draw',
        noteId: newNote.id,
        absStartBeat: absStart,
        pitch: finalPitch,
        moved: false,
      };
    }
  };

  const applyDragAtPointer = (clientX: number, clientY: number, altKey: boolean) => {
    const d = dragStateRef.current;
    if (!d) return;

    if (d.kind === 'pan' && scrollRef.current) {
      const dx = clientX - d.startX;
      const dy = clientY - d.startY;
      scrollRef.current.scrollLeft = Math.max(0, d.startScrollLeft - dx);
      scrollRef.current.scrollTop = Math.max(0, d.startScrollTop - dy);
      if (autoScrollSyncRef.current) {
        autoScrollSyncRef.current.scrollLeft = scrollRef.current.scrollLeft;
      }
      return;
    }

    if (d.kind === 'scrubRuler') {
      moveInsertCursorSmoothly(clientX, altKey);
      return;
    }

    if (d.kind === 'resizeClipEnd') {
      const { absBeat } = getGridCoords(clientX, clientY);
      const snapRes = altKey ? 0 : gridSnap > 0 ? Math.max(0.25, gridSnap) : 0.25;
      const snappedEnd = snapRes > 0 ? snapValue(absBeat, snapRes) : absBeat;
      const nextDur = Math.max(0.5, snappedEnd - clip.startBeat);
      onUpdateClip(track.id, clip.id, { durationBeats: nextDur });
      setHoverInfo(`Clip Len ${nextDur.toFixed(2)}b (${(nextDur / beatsPerBar).toFixed(1)} bars)`);
      return;
    }

    if (d.kind === 'resizeClipStart') {
      const { absBeat } = getGridCoords(clientX, clientY);
      const snapRes = altKey ? 0 : gridSnap > 0 ? Math.max(0.25, gridSnap) : 0.25;
      const rawStart = snapRes > 0 ? snapValue(absBeat, snapRes) : absBeat;
      const nextStart = Math.max(0, Math.min(d.origEnd - 0.5, rawStart));
      const shift = nextStart - d.origStart;
      const nextDur = d.origEnd - nextStart;
      const nextNotes = d.origNotes.map((n) => ({
        ...n,
        startBeat: n.startBeat - shift,
      }));
      const nextLanes = d.origLanes.map((l) => ({
        ...l,
        points: l.points.map((pt) => ({ ...pt, beat: pt.beat - shift })),
      }));
      onUpdateClip(track.id, clip.id, {
        startBeat: nextStart,
        durationBeats: nextDur,
        notes: nextNotes,
        automationLanes: nextLanes,
      });
      setHoverInfo(`Clip Start Bar ${(nextStart / beatsPerBar + 1).toFixed(2)}`);
      return;
    }

    const freeMove = altKey;

    if (d.kind === 'marquee') {
      const { x, y } = getGridCoords(clientX, clientY);
      const left = Math.min(d.startX, x);
      const top = Math.min(d.startY, y);
      const width = Math.abs(x - d.startX);
      const height = Math.abs(y - d.startY);
      setMarqueeBox({ left, top, width, height });

      const hits = notes
        .filter((n) => {
          const rIdx = pitchToRowIdx.get(n.pitch);
          if (rIdx === undefined) return false;
          const nLeft = absBeatToX(clip.startBeat + n.startBeat);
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
      const { absBeat } = getGridCoords(clientX, clientY);
      const snapRes = freeMove ? 0 : gridSnap || 0.125;
      const rawEnd = snapRes > 0 ? snapValue(absBeat, snapRes) : absBeat;
      const nextDur = Math.max(gridSnap || 0.125, rawEnd - d.absStartBeat);
      const existing = notes.find((n) => n.id === d.noteId);
      if (existing && Math.abs(nextDur - existing.durationBeats) > 0.01) {
        d.moved = true;
        lastNoteDurRef.current = nextDur;
        const neededEndRel = existing.startBeat + nextDur;
        onUpdateClip(track.id, clip.id, {
          durationBeats: Math.max(clip.durationBeats, neededEndRel),
          notes: notes.map((n) => (n.id === d.noteId ? { ...n, durationBeats: nextDur } : n)),
        });
        setHoverInfo(`${midiToName(d.pitch)} · ${nextDur.toFixed(2)}b`);
      }
      return;
    }

    if (d.kind === 'velocityNote') {
      const dy = d.startY - clientY;
      const nextVel = Math.max(0.08, Math.min(1, d.origVel + dy / 110));
      updateNotes(notes.map((n) => (n.id === d.noteId ? { ...n, velocity: nextVel } : n)));
      setHoverInfo(`Vel ${Math.round(nextVel * 127)} (${Math.round(nextVel * 100)}%)`);
      return;
    }

    if (d.kind === 'resize') {
      const scrollDeltaX = (scrollRef.current?.scrollLeft ?? 0) - d.startScrollLeft;
      const dx = clientX - d.startX + scrollDeltaX;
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
      lastNoteDurRef.current = snappedAnchorDur;
      const deltaDur = snappedAnchorDur - anchorOrig.durationBeats;
      const snapMap = new Map(d.snapshot.map((s) => [s.id, s]));

      const updated = notes.map((n) => {
        const orig = snapMap.get(n.id);
        if (!orig) return n;
        const nextDur = Math.max(0.0625, orig.durationBeats + deltaDur);
        return { ...n, durationBeats: nextDur };
      });
      const maxEnd = updated.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), clip.durationBeats);
      onUpdateClip(track.id, clip.id, {
        durationBeats: Math.max(clip.durationBeats, maxEnd),
        notes: updated,
      });
      setHoverInfo(`Len ${snappedAnchorDur.toFixed(2)}b`);
      return;
    }

    if (d.kind === 'move') {
      const scrollDeltaX = (scrollRef.current?.scrollLeft ?? 0) - d.startScrollLeft;
      const scrollDeltaY = (scrollRef.current?.scrollTop ?? 0) - d.startScrollTop;
      const dx = clientX - d.startX + scrollDeltaX;
      const dy = clientY - d.startY + scrollDeltaY;
      if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      d.moved = true;

      const anchorOrig = d.snapshot.find((s) => s.id === d.anchorId);
      if (!anchorOrig) return;

      const snapRes = freeMove ? 0 : gridSnap > 0 ? gridSnap : 0;
      const rawAnchorBeat = anchorOrig.startBeat + dx / beatWidth;
      const snappedAnchorBeat = snapRes > 0 ? snapValue(rawAnchorBeat, snapRes) : rawAnchorBeat;
      let deltaBeat = snappedAnchorBeat - anchorOrig.startBeat;

      const minGroupStart = Math.min(...d.snapshot.map((s) => s.startBeat));
      deltaBeat = Math.max(-minGroupStart, deltaBeat);

      const rowShift = Math.round(dy / rowHeight);
      const minRow = Math.min(...d.snapshot.map((s) => s.rowIdx));
      const maxRow = Math.max(...d.snapshot.map((s) => s.rowIdx));
      const clampedRowShift = Math.max(
        -minRow,
        Math.min(visiblePitches.length - 1 - maxRow, rowShift)
      );

      const snapMap = new Map(d.snapshot.map((s) => [s.id, s]));
      const updated = notes.map((n) => {
        const orig = snapMap.get(n.id);
        if (!orig) return n;
        const nextBeat = Math.max(0, orig.startBeat + deltaBeat);
        const targetPitch = visiblePitches[orig.rowIdx + clampedRowShift] ?? orig.pitch;
        const nextPitch =
          d.snapshot.length === 1 && scaleLock && project
            ? resolveGridPitch(targetPitch, clip.startBeat + nextBeat)
            : targetPitch;
        return { ...n, startBeat: nextBeat, pitch: nextPitch };
      });

      const maxRelEnd = updated.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), clip.durationBeats);
      onUpdateClip(track.id, clip.id, {
        durationBeats: Math.max(clip.durationBeats, maxRelEnd),
        notes: updated,
      });

      const anchorNewPitch =
        visiblePitches[anchorOrig.rowIdx + clampedRowShift] ?? anchorOrig.pitch;
      if (lastPreviewPitchRef.current !== anchorNewPitch) {
        lastPreviewPitchRef.current = anchorNewPitch;
        audioEngine.previewNote(track, anchorNewPitch, 0.72, 0.16);
      }
      setHoverInfo(
        `${midiToName(anchorNewPitch)} · Beat ${(clip.startBeat + anchorOrig.startBeat + deltaBeat + 1).toFixed(2)}`
      );
    }
  };

  // Continuous smooth edge auto-scroll loop while dragging
  const startEdgeAutoScrollLoop = () => {
    if (edgeAutoScrollRafRef.current !== null) return;
    const step = () => {
      const d = dragStateRef.current;
      const scroller = scrollRef.current;
      if (!d || !scroller || d.kind === 'pan' || d.kind === 'erase' || d.kind === 'velocityNote') {
        edgeAutoScrollRafRef.current = null;
        return;
      }

      const rect = scroller.getBoundingClientRect();
      const { x, y, altKey } = lastPointerClientRef.current;
      const margin = 34;
      let vx = 0;
      let vy = 0;

      const leftBound = rect.left + KEY_W + margin;
      const rightBound = rect.right - margin;
      const topBound = rect.top + RULER_H + margin;
      const bottomBound = rect.bottom - margin;

      if (x < leftBound) vx = -Math.min(14, Math.ceil((leftBound - x) * 0.32));
      else if (x > rightBound) vx = Math.min(14, Math.ceil((x - rightBound) * 0.32));

      if (d.kind !== 'scrubRuler' && d.kind !== 'resizeClipEnd' && d.kind !== 'resizeClipStart') {
        if (y < topBound) vy = -Math.min(12, Math.ceil((topBound - y) * 0.28));
        else if (y > bottomBound) vy = Math.min(12, Math.ceil((y - bottomBound) * 0.28));
      }

      if (vx !== 0 || vy !== 0) {
        const prevL = scroller.scrollLeft;
        const prevT = scroller.scrollTop;
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft + vx);
        scroller.scrollTop = Math.max(0, scroller.scrollTop + vy);
        if (autoScrollSyncRef.current) {
          autoScrollSyncRef.current.scrollLeft = scroller.scrollLeft;
        }
        if (scroller.scrollLeft !== prevL || scroller.scrollTop !== prevT) {
          applyDragAtPointer(x, y, altKey);
        }
      }

      edgeAutoScrollRafRef.current = requestAnimationFrame(step);
    };
    edgeAutoScrollRafRef.current = requestAnimationFrame(step);
  };

  const handleGridPointerDown = (e: React.PointerEvent) => {
    onFocusEditor?.();
    lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setIsPanningCanvas(true);
      dragStateRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        startScrollTop: scrollRef.current?.scrollTop ?? 0,
      };
      return;
    }

    if (e.button !== 0) return;
    const { x, y, absBeat, pitch } = getGridCoords(e.clientX, e.clientY);

    if (tool === 'select' || (tool === 'draw' && e.shiftKey)) {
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
      startEdgeAutoScrollLoop();
      return;
    }

    if (tool === 'draw') {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      createNoteAt(absBeat, pitch, true);
      startEdgeAutoScrollLoop();
      return;
    }

    if (tool === 'erase') {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragStateRef.current = { kind: 'erase', erasedIds: new Set() };
    }
  };

  const handleGridDoubleClick = (e: React.MouseEvent) => {
    const { absBeat, pitch } = getGridCoords(e.clientX, e.clientY);
    if (absBeat > clipEndAbs) {
      // Double-clicking dimmed timeline expands the clip smoothly up to that bar!
      const nextEnd = Math.ceil(absBeat / beatsPerBar) * beatsPerBar;
      onUpdateClip(track.id, clip.id, { durationBeats: Math.max(1, nextEnd - clip.startBeat) });
      return;
    }
    if (tool !== 'select') return;
    onFocusEditor?.();
    createNoteAt(absBeat, pitch, false);
  };

  const handleNotePointerDown = (e: React.PointerEvent, note: MidiNote) => {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      setIsPanningCanvas(true);
      dragStateRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        startScrollTop: scrollRef.current?.scrollTop ?? 0,
      };
      return;
    }
    if (e.button !== 0) return;
    e.stopPropagation();
    onFocusEditor?.();
    lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };

    if (tool === 'erase') {
      updateNotes(notes.filter((n) => n.id !== note.id));
      setSelection(activeSelectedIds.filter((id) => id !== note.id));
      dragStateRef.current = { kind: 'erase', erasedIds: new Set([note.id]) };
      return;
    }

    if (tool === 'slice') {
      const { absBeat } = getGridCoords(e.clientX, e.clientY);
      const relBeat = absBeat - clip.startBeat;
      const rawSplit = gridSnap > 0 ? snapValue(relBeat, gridSnap) : relBeat;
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

    lastPreviewPitchRef.current = note.pitch;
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
      startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
      startScrollTop: scrollRef.current?.scrollTop ?? 0,
      snapshot,
      moved: false,
    };
    startEdgeAutoScrollLoop();
  };

  const handleNoteResizePointerDown = (e: React.PointerEvent, note: MidiNote) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onFocusEditor?.();
    lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };

    const activeIds = selectedSet.has(note.id) ? selectedSet : new Set([note.id]);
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
      startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
      snapshot,
      moved: false,
    };
    startEdgeAutoScrollLoop();
  };

  const handleEditorPointerMove = (e: React.PointerEvent) => {
    if (sashResizeRef.current) {
      const dy = sashResizeRef.current.startY - e.clientY;
      setSubLaneHeight(Math.max(82, Math.min(260, sashResizeRef.current.startH + dy)));
      return;
    }

    lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };
    if (dragStateRef.current) {
      applyDragAtPointer(e.clientX, e.clientY, e.altKey);
    }
  };

  const handleEditorPointerUp = () => {
    dragStateRef.current = null;
    subDragRef.current = null;
    sashResizeRef.current = null;
    lastPreviewPitchRef.current = null;
    if (edgeAutoScrollRafRef.current !== null) {
      cancelAnimationFrame(edgeAutoScrollRafRef.current);
      edgeAutoScrollRafRef.current = null;
    }
    setIsPanningCanvas(false);
    setMarqueeBox(null);
    setHoverInfo(null);
  };

  // --- Bottom Expression / Pitch Bend Drawer Helpers ---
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
    const nextPoints = [...lane.points];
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
      for (let i = 0; i <= steps; i++) {
        const b = (i / steps) * dur;
        const val = Math.max(0.05, Math.min(0.95, 0.5 + Math.sin((i / steps) * Math.PI * 4) * amp));
        pts.push({ id: uid('mcp'), beat: b, value: val });
      }
    }
    upsertAutomationLane({ ...activeAutoLane, enabled: true, points: pts });
  };

  const applyVelocityAtSubCanvas = (clientX: number, clientY: number, rect: DOMRect) => {
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const absBeat = Math.max(0, (x - TIMELINE_PAD_L) / beatWidth);
    const relBeat = absBeat - clip.startBeat;
    const vel = Math.max(0.08, Math.min(1, 1 - y / rect.height));
    const hitWindow = Math.max(0.18, gridSnap || 0.25);

    const targetNotes = notes.filter((n) => {
      if (selectedSet.size > 0 && !selectedSet.has(n.id)) return false;
      return Math.abs(n.startBeat - relBeat) <= hitWindow * 0.65;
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
      subDragRef.current = { kind: 'velocityRamp' };
      applyVelocityAtSubCanvas(e.clientX, e.clientY, rect);
      return;
    }

    if (activeAutoTarget) {
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const absBeat = Math.max(0, (x - TIMELINE_PAD_L) / beatWidth);
      const relBeat = absBeat - clip.startBeat;
      const val = Math.max(0, Math.min(1, 1 - y / rect.height));
      const snappedRelBeat = gridSnap > 0 ? snapValue(relBeat, gridSnap) : relBeat;
      upsertAutomationPointAt(activeAutoTarget, snappedRelBeat, val, true);
      subDragRef.current = {
        kind: 'autoDraw',
        target: activeAutoTarget,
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
      const absBeat = Math.max(0, (x - TIMELINE_PAD_L) / beatWidth);
      const relBeat = absBeat - clip.startBeat;
      const val = Math.max(0, Math.min(1, 1 - y / rect.height));
      if (sd.pointId) {
        const lane = getOrCreateAutomationLane(sd.target);
        const clampedBeat = Math.max(0, Math.min(clip.durationBeats, relBeat));
        const nextPts = lane.points
          .map((p) => (p.id === sd.pointId ? { ...p, beat: clampedBeat, value: val } : p))
          .sort((a, b) => a.beat - b.beat);
        upsertAutomationLane({ ...lane, enabled: true, points: nextPts });
      } else {
        upsertAutomationPointAt(sd.target, relBeat, val, true);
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
    { id: 'draw', label: 'Draw', keyHint: '1', icon: <Pencil size={11} /> },
    { id: 'select', label: 'Box', keyHint: '2', icon: <MousePointer2 size={11} /> },
    { id: 'erase', label: 'Erase', keyHint: '3', icon: <Eraser size={11} /> },
    { id: 'slice', label: 'Split', keyHint: '4', icon: <Scissors size={11} /> },
    { id: 'velocity', label: 'Vel', keyHint: '5', icon: <Gauge size={11} /> },
  ];

  // Build sorted SVG polyline string mapped in timeline coordinates inside active clip bounds
  const sortedAutoPoints = activeAutoLane
    ? [...activeAutoLane.points].sort((a, b) => a.beat - b.beat)
    : [];
  const subCanvasHeight = Math.max(44, subLaneHeight - 32);
  const autoSvgPoints = (() => {
    if (!activeAutoLane || sortedAutoPoints.length === 0) return '';
    const first = sortedAutoPoints[0];
    const last = sortedAutoPoints[sortedAutoPoints.length - 1];
    const pts: Array<{ x: number; y: number }> = [];
    if (first.beat > 0.001) {
      pts.push({ x: absBeatToX(clip.startBeat), y: (1 - first.value) * subCanvasHeight });
    }
    for (const p of sortedAutoPoints) {
      pts.push({ x: absBeatToX(clip.startBeat + p.beat), y: (1 - p.value) * subCanvasHeight });
    }
    if (last.beat < clip.durationBeats - 0.001) {
      pts.push({
        x: absBeatToX(clip.startBeat + clip.durationBeats),
        y: (1 - last.value) * subCanvasHeight,
      });
    }
    return pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  })();

  const ghostRowIdx = ghostCursor ? pitchToRowIdx.get(ghostCursor.pitch) : undefined;
  const ghostDur = Math.max(gridSnap || 0.25, lastNoteDurRef.current);

  // Dragged chord preview octave shift
  const draggedChordPreviewNotes =
    draggingChord &&
    draggingChord.hoverAbsBeat !== null &&
    draggingChord.hoverBasePitch !== null
      ? (() => {
          const lowest = Math.min(...draggingChord.chord.pitches);
          const octShift = Math.round((draggingChord.hoverBasePitch - lowest) / 12) * 12;
          return draggingChord.chord.pitches.map((p) =>
            Math.max(PITCH_MIN, Math.min(PITCH_MAX, p + octShift))
          );
        })()
      : null;

  // Other MIDI clips on the same track (rendered gently dimmed on timeline for context)
  const siblingClips = track.clips.filter(
    (c) => c.id !== clip.id && c.notes && c.notes.length > 0
  );

  return (
    <div
      className="relative flex flex-col h-full overflow-hidden select-none"
      onMouseDown={() => onFocusEditor?.()}
      onPointerMove={handleEditorPointerMove}
      onPointerUp={handleEditorPointerUp}
      onPointerCancel={handleEditorPointerUp}
    >
      {/* Row 1: Wrapping-safe Studio Toolbar (zero horizontal cropping!) */}
      <div
        className="flex flex-wrap items-center justify-between px-2.5 py-1 shrink-0 border-b text-[11px] gap-x-2 gap-y-1"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0 pr-1">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: track.color }} />
            <span className="font-semibold truncate max-w-[110px]" style={{ color: 'var(--text-primary)' }}>
              {clip.name}
            </span>
          </div>

          {/* Tool Bar */}
          <div
            className="flex items-center rounded border overflow-hidden"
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
                  className="flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                  }}
                  title={`${t.label} (${t.keyHint})`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {/* Select All & Clipboard */}
          <button
            onClick={handleSelectAllToggle}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors"
            style={{
              backgroundColor: allSelected ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: allSelected ? 'var(--accent)' : 'var(--border-subtle)',
              color: allSelected ? 'var(--accent)' : 'var(--text-primary)',
            }}
            title="Select all notes in clip (Ctrl+A)"
          >
            <SquareCheck size={11} />
            <span>{allSelected ? 'All' : 'Select All'}</span>
          </button>

          <button
            onClick={handleDuplicateSelected}
            disabled={notes.length === 0}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Duplicate selected notes forward"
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

          <button
            onClick={() => setShowChordBar((v) => !v)}
            className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-medium cursor-pointer transition-colors whitespace-nowrap"
            style={{
              backgroundColor: showChordBar ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: showChordBar ? 'var(--accent)' : 'var(--border-subtle)',
              color: showChordBar ? 'var(--accent)' : 'var(--text-primary)',
            }}
            title="Key-aware Chord Suggestions (click to audition, drag onto grid to drop)"
          >
            <Music size={11} />
            <span>Chords</span>
          </button>
        </div>

        {/* Right Controls: Transforms, Grid, Scale, Zoom, Pitch Bend toggle */}
        <div className="flex flex-wrap items-center gap-1.5">
          {hoverInfo && (
            <span
              className="font-mono text-[10px] px-1.5 py-0.5 rounded tabular-nums whitespace-nowrap"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              {hoverInfo}
            </span>
          )}

          {/* Transpose */}
          <div
            className="flex items-center rounded border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
          >
            <button
              onClick={() => handleTranspose(-12)}
              disabled={notes.length === 0}
              className="px-1 py-0.5 text-[10px] font-mono hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose -1 Octave"
            >
              -8va
            </button>
            <button
              onClick={() => handleTranspose(-1)}
              disabled={notes.length === 0}
              className="p-0.5 hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose -1 Semitone"
            >
              <ArrowDown size={11} />
            </button>
            <button
              onClick={() => handleTranspose(1)}
              disabled={notes.length === 0}
              className="p-0.5 hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose +1 Semitone"
            >
              <ArrowUp size={11} />
            </button>
            <button
              onClick={() => handleTranspose(12)}
              disabled={notes.length === 0}
              className="px-1 py-0.5 text-[10px] font-mono hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Transpose +1 Octave"
            >
              +8va
            </button>
          </div>

          <button
            onClick={handleQuantize}
            disabled={notes.length === 0}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title="Quantize notes (Ctrl+U)"
          >
            <AlignLeft size={11} />
            <span>Quant</span>
          </button>

          <button
            onClick={handleLegato}
            disabled={notes.length === 0}
            className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--text-secondary)' }}
            title="Extend notes to next note (Legato)"
          >
            Legato
          </button>

          <button
            onClick={handleHumanize}
            disabled={notes.length === 0}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Humanize velocity & timing"
          >
            <Wand2 size={11} />
          </button>

          {project && (
            <>
              <button
                onClick={() => setScaleLock((v) => !v)}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: scaleLock ? 'var(--accent-soft)' : 'transparent',
                  borderColor: scaleLock ? 'var(--accent)' : 'var(--border-subtle)',
                  color: scaleLock ? 'var(--accent)' : 'var(--text-secondary)',
                }}
                title="Snap new & dragged notes to scale"
              >
                <Lock size={10} />
                <span>Scale</span>
              </button>
              <button
                onClick={() => setFoldScale((v) => !v)}
                className="p-1 rounded border cursor-pointer transition-colors"
                style={{
                  backgroundColor: foldScale ? 'var(--accent-soft)' : 'transparent',
                  borderColor: foldScale ? 'var(--accent)' : 'var(--border-subtle)',
                  color: foldScale ? 'var(--accent)' : 'var(--text-secondary)',
                }}
                title="Fold rows to scale + used pitches"
              >
                <FoldVertical size={10} />
              </button>
              {outOfKeyCount > 0 && (
                <button
                  onClick={handleFitToKey}
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer hover:brightness-110 transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(224, 159, 62, 0.16)',
                    borderColor: 'rgba(224, 159, 62, 0.55)',
                    color: '#f2bd6b',
                  }}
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
            className="rounded border px-1 py-0.5 text-[10.5px] font-mono outline-none cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Grid snap"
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
          <div className="flex items-center gap-0.5 border-l pl-1" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => setBeatWidth((w) => Math.max(28, Math.round(w * 0.85)))}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom out"
            >
              <ZoomOut size={11} />
            </button>
            <button
              onClick={() => setBeatWidth((w) => Math.min(220, Math.round(w * 1.18)))}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Zoom in"
            >
              <ZoomIn size={11} />
            </button>
            <button
              onClick={() => setRowHeight((h) => (h === 19 ? 24 : h === 24 ? 15 : 19))}
              className="px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[10px] font-mono cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Row height"
            >
              {rowHeight}px
            </button>
          </div>

          {/* Pitch Bend / Expression Drawer Toggle */}
          <button
            onClick={() => setDrawerState((s) => (s === 'open' ? 'hidden' : 'open'))}
            className="flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-medium cursor-pointer whitespace-nowrap transition-colors"
            style={{
              backgroundColor: drawerState === 'open' ? 'var(--accent-soft)' : 'var(--bg-surface)',
              borderColor: drawerState === 'open' ? 'var(--accent)' : 'var(--border-subtle)',
              color: drawerState === 'open' ? 'var(--accent)' : 'var(--text-primary)',
            }}
            title={
              drawerState === 'open'
                ? 'Hide Pitch Bend & CC drawer'
                : 'Show Pitch Bend & CC drawer'
            }
          >
            <Sliders size={10} style={{ color: drawerState === 'open' ? 'var(--accent)' : 'var(--text-secondary)' }} />
            <span>Pitch Bend</span>
            {(clip.automationLanes || []).some((l) => l.points.length > 0) && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            )}
          </button>

          {clip.type === 'drum' && (
            <button
              onClick={() => setViewMode('drum')}
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title="Step Sequencer View"
            >
              <Grid3X3 size={11} />
            </button>
          )}

          <button
            onClick={() => (selectedNotes.length > 0 ? handleDeleteSelected() : updateNotes([]))}
            disabled={notes.length === 0}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title={selectedNotes.length > 0 ? 'Delete selected notes' : 'Clear all notes'}
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      {/* Key-Aware Chord Suggestion Strip (Click = Preview Sound, Drag onto Grid = Add Chord!) */}
      {showChordBar && (
        <div
          className="flex flex-wrap items-center justify-between px-2.5 py-1.5 shrink-0 border-b text-[11px] gap-2"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-1.5 pr-1">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: getKeyColor(activeCursorKey.root) }}
              />
              <span className="font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
                {formatKeyName(activeCursorKey.root, activeCursorKey.scale, false)}
              </span>
              <span className="font-mono text-[9.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                (Click preview · Drag to grid)
              </span>
            </div>

            {timelineKeySegments.length > 1 && (
              <div
                className="flex items-center gap-1 pl-1.5 border-l"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {timelineKeySegments.map((seg) => {
                  const isCurrentSeg =
                    activeCursorKey.root === seg.root && activeCursorKey.scale === seg.scale;
                  const segColor = getKeyColor(seg.root);
                  return (
                    <button
                      key={seg.id}
                      onClick={() => {
                        setInsertAbsBeat(seg.absBeat);
                        onSeekPlayhead?.(seg.absBeat);
                        if (scrollRef.current) {
                          const targetX = Math.max(0, absBeatToX(seg.absBeat) - 36);
                          scrollRef.current.scrollTo({ left: targetX, behavior: 'smooth' });
                        }
                      }}
                      className="px-1.5 py-0.5 rounded font-mono text-[9.5px] font-semibold border cursor-pointer transition-colors whitespace-nowrap"
                      style={{
                        borderColor: isCurrentSeg ? segColor : 'var(--border-subtle)',
                        backgroundColor: isCurrentSeg ? `${segColor}24` : 'transparent',
                        color: isCurrentSeg ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                      title="Jump cursor to key change section"
                    >
                      {seg.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Draggable Diatonic Chord Pills */}
            <div
              className="flex flex-wrap items-center gap-1 pl-1.5 border-l"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {suggestedChords.map((ch) => (
                <button
                  key={ch.degree}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    onFocusEditor?.();
                    // Click immediately previews sound! Dragging onto grid adds it!
                    previewChord(ch.pitches);
                    chordDragRef.current = {
                      chord: ch,
                      startX: e.clientX,
                      startY: e.clientY,
                      isDragging: false,
                    };
                  }}
                  className="flex items-center gap-1 px-2 py-0.5 rounded border hover:brightness-110 active:scale-[0.98] cursor-grab active:cursor-grabbing transition-all whitespace-nowrap"
                  style={{
                    backgroundColor:
                      ch.functionRole === 'tonic'
                        ? 'color-mix(in srgb, var(--accent) 12%, var(--bg-elevated))'
                        : 'var(--bg-elevated)',
                    borderColor:
                      ch.functionRole === 'tonic'
                        ? 'color-mix(in srgb, var(--accent) 42%, var(--border-subtle))'
                        : 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                  title={`Click to preview ${ch.symbol} (${ch.roman}) · Drag into grid to drop`}
                >
                  <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                    {ch.roman}
                  </span>
                  <span className="font-semibold text-[11px]">{ch.symbol}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <select
              value={chordVoicing}
              onChange={(e) => setChordVoicing(e.target.value as ChordVoicingKind)}
              className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="triad">Triads</option>
              <option value="7th">7ths</option>
              <option value="9th">9ths</option>
              <option value="sus4">Sus4</option>
            </select>

            <select
              value={chordInversion}
              onChange={(e) => setChordInversion(Number(e.target.value) as 0 | 1 | 2)}
              className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value={0}>Root</option>
              <option value={1}>1st Inv</option>
              <option value={2}>2nd Inv</option>
            </select>

            <select
              value={chordDurationBeats}
              onChange={(e) => setChordDurationBeats(Number(e.target.value))}
              className="rounded border px-1.5 py-0.5 text-[10px] font-mono outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value={1}>1 Beat</option>
              <option value={2}>2 Beats</option>
              <option value={4}>1 Bar</option>
            </select>

            <select
              value=""
              onChange={(e) => {
                const tpl = CHORD_PROGRESSION_TEMPLATES.find((t) => t.id === e.target.value);
                if (tpl) insertKeyAwareProgression(tpl.degrees, tpl.label);
              }}
              className="rounded border px-1.5 py-0.5 text-[10px] font-medium outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
              }}
              title="Auto-fill chord progression across clip following any key changes"
            >
              <option value="" disabled>
                Auto Fill...
              </option>
              {CHORD_PROGRESSION_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Main Scrollable Full-Timeline Piano Roll */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (autoScrollSyncRef.current) {
            autoScrollSyncRef.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
        className="flex-1 min-h-[110px] overflow-auto relative"
        style={{ backgroundColor: 'var(--bg-sunken)' }}
      >
        <div className="flex flex-col min-w-max">
          {/* Sticky Top Beat Ruler Row — Full Project Timeline + Active Clip Highlight + Resize Handles */}
          <div className="sticky top-0 z-30 flex" style={{ height: RULER_H }}>
            <div
              className="sticky left-0 z-40 shrink-0 border-r border-b flex items-center justify-center font-mono text-[9px] uppercase tracking-wider"
              style={{
                width: KEY_W,
                height: RULER_H,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-muted)',
              }}
            >
              Pitch
            </div>
            <div
              onPointerDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  setIsPanningCanvas(true);
                  dragStateRef.current = {
                    kind: 'pan',
                    startX: e.clientX,
                    startY: e.clientY,
                    startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
                    startScrollTop: scrollRef.current?.scrollTop ?? 0,
                  };
                  return;
                }
                if (e.button !== 0) return;
                onFocusEditor?.();
                try {
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };
                dragStateRef.current = { kind: 'scrubRuler' };
                moveInsertCursorSmoothly(e.clientX, e.altKey);
                startEdgeAutoScrollLoop();
              }}
              className="relative border-b cursor-ew-resize"
              style={{
                width: gridWidth,
                height: RULER_H,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
              title="Click or drag smoothly to scrub cursor · Drag clip edges [ or ] to resize clip on timeline"
            >
              {/* Active Clip Span Bar in Ruler */}
              <div
                className="absolute top-0 bottom-0 pointer-events-none"
                style={{
                  left: clipStartX,
                  width: Math.max(8, clipEndX - clipStartX),
                  backgroundColor: `color-mix(in srgb, ${track.color} 18%, transparent)`,
                  borderTop: `2px solid ${track.color}`,
                }}
              />

              {/* Draggable Left Clip Start Boundary Handle */}
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onFocusEditor?.();
                  try {
                    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };
                  dragStateRef.current = {
                    kind: 'resizeClipStart',
                    origStart: clip.startBeat,
                    origEnd: clipEndAbs,
                    origNotes: notes,
                    origLanes: clip.automationLanes || [],
                  };
                  startEdgeAutoScrollLoop();
                }}
                className="absolute top-0 bottom-0 w-2.5 -ml-1 z-30 cursor-ew-resize flex items-center justify-center group"
                style={{ left: clipStartX }}
                title="Drag left handle to extend or trim clip start"
              >
                <div
                  className="w-1 h-4 rounded-sm opacity-80 group-hover:opacity-100"
                  style={{ backgroundColor: track.color }}
                />
              </div>

              {/* Draggable Right Clip End Boundary Handle (expands clip straight into timeline!) */}
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onFocusEditor?.();
                  try {
                    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  lastPointerClientRef.current = { x: e.clientX, y: e.clientY, altKey: e.altKey };
                  dragStateRef.current = { kind: 'resizeClipEnd' };
                  startEdgeAutoScrollLoop();
                }}
                className="absolute top-0 bottom-0 w-3 -ml-1.5 z-30 cursor-ew-resize flex items-center justify-center group"
                style={{ left: clipEndX }}
                title="Drag right edge to expand or shorten clip on the project timeline"
              >
                <div
                  className="w-1.5 h-4 rounded-sm opacity-90 group-hover:scale-110 transition-transform"
                  style={{ backgroundColor: track.color }}
                />
              </div>

              {Array.from({ length: totalTimelineBeats + 1 }).map((_, beat) => {
                const isBar = beat % beatsPerBar === 0;
                const barNum = Math.floor(beat / beatsPerBar) + 1;
                const beatInBar = (beat % beatsPerBar) + 1;
                return (
                  <div
                    key={beat}
                    className="absolute top-0 bottom-0 flex items-center pl-2 border-l font-mono text-[9.5px] tabular-nums pointer-events-none"
                    style={{
                      left: absBeatToX(beat),
                      borderColor: isBar ? 'var(--border-strong)' : 'var(--border-subtle)',
                      color: isBar ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: isBar ? 700 : 400,
                    }}
                  >
                    {isBar ? `${barNum}` : beatWidth >= 46 ? `${barNum}.${beatInBar}` : ''}
                  </div>
                );
              })}

              {/* Timeline Key Change Markers */}
              {timelineKeyChanges.map((kc) => {
                const kColor = getKeyColor(kc.root);
                return (
                  <div
                    key={kc.id}
                    className="absolute top-0.5 px-1 py-0.5 rounded font-mono text-[8.5px] font-semibold whitespace-nowrap pointer-events-none z-10"
                    style={{
                      left: absBeatToX(kc.beat) + 2,
                      backgroundColor: `${kColor}2e`,
                      color: kColor,
                    }}
                  >
                    Key → {formatKeyName(kc.root, kc.scale, true)}
                  </div>
                );
              })}

              {/* Fluid Insert / Playhead Cursor Diamond */}
              <div
                className="absolute top-0 bottom-0 w-[2px] pointer-events-none z-30"
                style={{
                  left: Math.max(TIMELINE_PAD_L, absBeatToX(insertAbsBeat)),
                  backgroundColor: 'var(--accent)',
                }}
              >
                <div
                  className="w-3 h-3 -ml-[5px] mt-[2px] rotate-45 rounded-[2px] border"
                  style={{
                    backgroundColor: 'var(--accent)',
                    borderColor: 'var(--bg-surface)',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Keys + Full Timeline Grid Row */}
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
                const isRoot = project ? isPitchRoot(p, activeCursorKey.root) : false;
                const inScale = project
                  ? isPitchInScale(p, activeCursorKey.root, activeCursorKey.scale)
                  : true;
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
                    onMouseEnter={() => {
                      setHoveredPitch(p);
                      if (pressedPitch !== null && pressedPitch !== p) {
                        setPressedPitch(p);
                        audioEngine.previewNote(track, p, 0.78, 0.25);
                      }
                    }}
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

            {/* Interactive Full-Timeline Note Grid */}
            <div
              ref={gridContainerRef}
              onPointerDown={handleGridPointerDown}
              onDoubleClick={handleGridDoubleClick}
              onPointerMove={(e) => {
                const { absBeat, pitch } = getGridCoords(e.clientX, e.clientY);
                setHoveredPitch(pitch);
                if (!dragStateRef.current && tool === 'draw' && !e.altKey && !e.shiftKey) {
                  const defaultDur = Math.max(gridSnap || 0.25, lastNoteDurRef.current);
                  const rawStart = absBeat - defaultDur / 2;
                  const snappedBeat = Math.max(
                    0,
                    Math.min(totalTimelineBeats - defaultDur, gridSnap > 0 ? snapValue(rawStart, gridSnap) : rawStart)
                  );
                  const snappedPitch = resolveGridPitch(pitch, snappedBeat);
                  setGhostCursor({ absBeat: snappedBeat, pitch: snappedPitch });
                } else if (ghostCursor) {
                  setGhostCursor(null);
                }
              }}
              onPointerLeave={() => {
                setHoveredPitch(null);
                setGhostCursor(null);
              }}
              className="relative"
              style={{
                width: gridWidth,
                height: gridHeight,
                cursor: isPanningCanvas
                  ? 'grabbing'
                  : tool === 'draw'
                  ? 'crosshair'
                  : tool === 'erase'
                  ? 'not-allowed'
                  : tool === 'slice'
                  ? 'col-resize'
                  : 'default',
              }}
            >
              {/* Vertical Beat / Sub-grid Lines across ENTIRE timeline */}
              <div className="absolute inset-0 pointer-events-none z-0">
                {Array.from({
                  length: Math.ceil(totalTimelineBeats / Math.max(0.25, gridSnap || 0.25)) + 1,
                }).map((_, i) => {
                  const step = Math.max(0.25, gridSnap || 0.25);
                  const beat = i * step;
                  if (beat > totalTimelineBeats + 0.001) return null;
                  const isBar = Math.abs(beat % beatsPerBar) < 0.001;
                  const isWhole = Math.abs(beat % 1) < 0.001;
                  return (
                    <div
                      key={i}
                      className="absolute top-0 bottom-0 w-px"
                      style={{
                        left: absBeatToX(beat),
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
              {visiblePitches.map((p) => {
                const black = isBlackKey(p);
                const isC = p % 12 === 0;
                const isRoot = project ? isPitchRoot(p, activeCursorKey.root) : false;
                const inScale = project
                  ? isPitchInScale(p, activeCursorKey.root, activeCursorKey.scale)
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
                    }}
                  />
                );
              })}

              {/* Dimmed Regions Outside Current Highlighted Clip Bounds */}
              {clipStartX > TIMELINE_PAD_L && (
                <div
                  className="absolute top-0 bottom-0 left-0 pointer-events-none z-[5]"
                  style={{
                    width: clipStartX,
                    backgroundColor: 'rgba(4, 6, 10, 0.48)',
                    borderRight: `1.5px solid ${track.color}`,
                  }}
                />
              )}
              <div
                className="absolute top-0 bottom-0 pointer-events-none z-[5]"
                style={{
                  left: clipEndX,
                  right: 0,
                  backgroundColor: 'rgba(4, 6, 10, 0.48)',
                  borderLeft: `1.5px solid ${track.color}`,
                }}
              >
                <span
                  className="sticky left-2 top-2 inline-block m-2 px-2 py-0.5 rounded font-mono text-[9.5px] opacity-65"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-muted)',
                  }}
                >
                  Double-click or drag clip edge to expand
                </span>
              </div>

              {/* Active Clip Highlight Outline Overlay */}
              <div
                className="absolute top-0 bottom-0 pointer-events-none z-[4]"
                style={{
                  left: clipStartX,
                  width: Math.max(8, clipEndX - clipStartX),
                  backgroundColor: `color-mix(in srgb, ${track.color} 4%, transparent)`,
                  borderLeft: `1.5px solid ${track.color}`,
                }}
              />

              {/* Sibling Clips on Same Track (Dimmed Reference Notes) */}
              {siblingClips.map((sc) =>
                (sc.notes || []).map((sn) => {
                  const rIdx = pitchToRowIdx.get(sn.pitch);
                  if (rIdx === undefined) return null;
                  return (
                    <div
                      key={`${sc.id}-${sn.id}`}
                      className="absolute rounded-[2px] pointer-events-none z-[6]"
                      style={{
                        top: rIdx * rowHeight + 2,
                        left: absBeatToX(sc.startBeat + sn.startBeat),
                        width: Math.max(6, sn.durationBeats * beatWidth - 2),
                        height: Math.max(4, rowHeight - 4),
                        backgroundColor: track.color,
                        opacity: 0.22,
                      }}
                    />
                  );
                })
              )}

              {/* Timeline Key Change Dividers */}
              {timelineKeyChanges.map((kc) => {
                const kColor = getKeyColor(kc.root);
                return (
                  <div
                    key={kc.id}
                    className="absolute top-0 bottom-0 z-10 pointer-events-none"
                    style={{
                      left: absBeatToX(kc.beat),
                      borderLeft: `1.5px dashed ${kColor}`,
                    }}
                  />
                );
              })}

              {/* Live Ghost Note Preview before clicking in Draw mode */}
              {ghostCursor && ghostRowIdx !== undefined && !dragStateRef.current && !draggingChord && (
                <div
                  className="absolute z-10 rounded-[3px] border border-dashed pointer-events-none flex items-center px-1.5"
                  style={{
                    top: ghostRowIdx * rowHeight + 1,
                    left: absBeatToX(ghostCursor.absBeat) + 1,
                    width: Math.max(10, ghostDur * beatWidth - 2),
                    height: rowHeight - 2,
                    backgroundColor: `color-mix(in srgb, ${track.color} 28%, transparent)`,
                    borderColor: track.color,
                  }}
                >
                  <span className="font-mono text-[9px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {midiToName(ghostCursor.pitch)}
                  </span>
                </div>
              )}

              {/* Live Dragged Chord Ghost Preview onto Piano Roll Grid! */}
              {draggingChord &&
                draggingChord.hoverAbsBeat !== null &&
                draggedChordPreviewNotes &&
                draggedChordPreviewNotes.map((p, idx) => {
                  const rIdx = pitchToRowIdx.get(p);
                  if (rIdx === undefined) return null;
                  return (
                    <div
                      key={`${p}-${idx}`}
                      className="absolute z-20 rounded-[3px] border-2 pointer-events-none flex items-center px-1.5"
                      style={{
                        top: rIdx * rowHeight + 1,
                        left: absBeatToX(draggingChord.hoverAbsBeat!) + 1,
                        width: Math.max(12, chordDurationBeats * beatWidth - 2),
                        height: rowHeight - 2,
                        backgroundColor: 'color-mix(in srgb, var(--accent) 36%, transparent)',
                        borderColor: 'var(--accent)',
                      }}
                    >
                      <span className="font-mono text-[9px] font-bold text-white">
                        {midiToName(p)}
                      </span>
                    </div>
                  );
                })}

              {/* Rendered Active Clip Notes */}
              {notes.map((note) => {
                const rowIdx = pitchToRowIdx.get(note.pitch);
                if (rowIdx === undefined) return null;
                const absNoteBeat = clip.startBeat + note.startBeat;
                const noteKey = project ? getKeyAtBeat(project, absNoteBeat) : activeClipStartKey;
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
                    className="absolute z-10 rounded-[3px] flex items-center justify-between px-1.5 overflow-hidden border"
                    style={{
                      top: rowIdx * rowHeight + 1,
                      left: absBeatToX(absNoteBeat) + 1,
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
                      opacity: isSelected ? 1 : 0.65 + note.velocity * 0.35,
                    }}
                    title={`${midiToName(note.pitch)} · Vel ${Math.round(note.velocity * 127)} · Len ${note.durationBeats.toFixed(2)}b${inKey ? '' : ` · Outside ${formatKeyName(noteKey.root, noteKey.scale)}`}`}
                  >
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
                      className="w-2.5 h-full cursor-ew-resize shrink-0 -mr-1"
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

              {/* Fluid Insert / Playhead Cursor inside Grid */}
              <div
                className="absolute top-0 bottom-0 w-[1.5px] z-30 pointer-events-none"
                style={{
                  left: Math.max(TIMELINE_PAD_L, absBeatToX(insertAbsBeat)),
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Floating Chord Drag Chip */}
      {draggingChord && (
        <div
          className="fixed z-50 pointer-events-none px-2.5 py-1 rounded border text-[11px] font-semibold shadow-lg"
          style={{
            left: draggingChord.clientX + 14,
            top: draggingChord.clientY - 12,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--accent)',
            color: 'var(--text-primary)',
          }}
        >
          {draggingChord.chord.symbol}{' '}
          <span className="font-mono text-[9.5px]" style={{ color: 'var(--accent)' }}>
            {draggingChord.hoverAbsBeat !== null
              ? `@ Beat ${(draggingChord.hoverAbsBeat + 1).toFixed(1)}`
              : 'Drop on grid'}
          </span>
        </div>
      )}

      {/* Bottom Restore Tab when Pitch Bend / Expression Drawer is Hidden */}
      {drawerState === 'hidden' && (
        <button
          type="button"
          onClick={() => setDrawerState('open')}
          className="absolute bottom-0 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-3 h-5 rounded-t-md border border-b-0 shadow-md text-[10px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-secondary)',
          }}
          title="Show Pitch Bend & Expression drawer"
          aria-label="Show Pitch Bend and Expression drawer"
        >
          <Sliders size={10} style={{ color: 'var(--accent)' }} />
          <span style={{ color: 'var(--text-primary)' }}>Pitch Bend</span>
          {(clip.automationLanes || [])
            .filter((l) => l.points.length > 0)
            .map((l) => (
              <span
                key={l.target}
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: MIDI_CLIP_AUTOMATION_META[l.target].color }}
              />
            ))}
          <ChevronUp size={11} style={{ color: 'var(--accent)' }} />
        </button>
      )}

      {/* Retractable Bottom Pitch Bend / Expression Drawer */}
      {drawerState === 'retracted' && (
        <div
          className="shrink-0 h-6 border-t px-2.5 flex items-center justify-between text-[10.5px]"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
          }}
        >
          <div className="flex items-center gap-2">
            <Sliders size={11} style={{ color: 'var(--accent)' }} />
            <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
              Pitch Bend &amp; Expression
            </span>
            <div className="flex items-center gap-1.5">
              {(clip.automationLanes || [])
                .filter((l) => l.points.length > 0)
                .map((l) => (
                  <span
                    key={l.target}
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: MIDI_CLIP_AUTOMATION_META[l.target].color }}
                    title={`${MIDI_CLIP_AUTOMATION_META[l.target].label} active`}
                  />
                ))}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setDrawerState('open')}
              className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--accent)' }}
              title="Expand Pitch Bend & Expression drawer"
            >
              <span>Expand</span>
              <ChevronUp size={12} />
            </button>
            <button
              onClick={() => setDrawerState('hidden')}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              title="Hide Pitch Bend drawer"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {drawerState === 'open' && (
        <div
          className="shrink-0 border-t flex flex-col overflow-hidden"
          style={{
            height: subLaneHeight,
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          {/* Draggable Retractable Grip Handle */}
          <div
            onPointerDown={(e) => {
              e.preventDefault();
              try {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              } catch {
                // ignore
              }
              sashResizeRef.current = { startY: e.clientY, startH: subLaneHeight };
            }}
            onDoubleClick={() => setDrawerState('retracted')}
            className="h-1.5 w-full shrink-0 cursor-ns-resize flex items-center justify-center hover:bg-[var(--accent-soft)] transition-colors"
            style={{ backgroundColor: 'var(--bg-elevated)' }}
            title="Drag up/down to resize Pitch Bend drawer · Double-click to retract"
          >
            <span
              className="w-8 h-[2px] rounded-full"
              style={{ backgroundColor: 'var(--border-strong)' }}
            />
          </div>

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
                  >
                    {activeAutoTarget === 'pitchBend' ? 'Scoop Up' : 'Rise'}
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('drop')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {activeAutoTarget === 'pitchBend' ? 'Dive Drop' : 'Fade'}
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('wave')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Wave
                  </button>
                  <button
                    onClick={() => applyAutomationPreset('flat')}
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                    style={{ color: 'var(--text-secondary)' }}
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

              <button
                onClick={() => setDrawerState('retracted')}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                title="Retract drawer down to compact bar"
              >
                <ChevronDown size={12} />
                <span>Retract</span>
              </button>
              <button
                onClick={() => setDrawerState('hidden')}
                className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                title="Hide drawer completely"
              >
                <X size={11} />
              </button>
            </div>
          </div>

          {/* Drawer Content (aligned horizontally with full timeline piano roll!) */}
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

            {/* Interactive Full-Timeline Velocity or Curve Canvas */}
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
              {Array.from({ length: totalTimelineBeats + 1 }).map((_, b) => (
                <div
                  key={b}
                  className="absolute top-0 bottom-0 w-px pointer-events-none"
                  style={{
                    left: absBeatToX(b),
                    backgroundColor: b % beatsPerBar === 0 ? 'var(--grid-bar)' : 'var(--grid-beat)',
                  }}
                />
              ))}

              {/* Dimmed regions outside active clip bounds */}
              {clipStartX > TIMELINE_PAD_L && (
                <div
                  className="absolute top-0 bottom-0 left-0 pointer-events-none"
                  style={{ width: clipStartX, backgroundColor: 'rgba(4, 6, 10, 0.45)' }}
                />
              )}
              <div
                className="absolute top-0 bottom-0 pointer-events-none"
                style={{ left: clipEndX, right: 0, backgroundColor: 'rgba(4, 6, 10, 0.45)' }}
              />

              {activeAutoMeta?.bipolar && (
                <div
                  className="absolute left-0 right-0 h-px pointer-events-none"
                  style={{
                    top: subCanvasHeight / 2,
                    borderTop: '1px dashed var(--border-strong)',
                  }}
                />
              )}

              {subLaneTab === 'velocity' &&
                notes.map((note) => {
                  const stemH = Math.max(4, note.velocity * (subCanvasHeight - 6));
                  const isSel = selectedSet.has(note.id);
                  return (
                    <div
                      key={note.id}
                      className="absolute bottom-0 pointer-events-none flex flex-col items-center"
                      style={{
                        left: absBeatToX(clip.startBeat + note.startBeat) + 2,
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

              {activeAutoTarget && activeAutoLane && activeAutoMeta && (
                <>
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
                    const cx = absBeatToX(clip.startBeat + pt.beat);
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

              {/* Playhead / Insert line in sub-lane */}
              <div
                className="absolute top-0 bottom-0 w-[1.5px] z-20 pointer-events-none"
                style={{
                  left: Math.max(TIMELINE_PAD_L, absBeatToX(insertAbsBeat)),
                  backgroundColor: 'var(--accent)',
                }}
              >
                {activeAutoLane &&
                  activeAutoTarget &&
                  insertAbsBeat >= clip.startBeat &&
                  insertAbsBeat <= clipEndAbs &&
                  (() => {
                    const val = evaluateMidiClipAutomation(
                      activeAutoLane,
                      insertAbsBeat - clip.startBeat
                    );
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
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
