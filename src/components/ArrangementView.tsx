import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Scissors,
  Copy,
  Trash2,
  Mic,
  Upload,
  ZoomIn,
  ZoomOut,
  Volume2,
  VolumeX,
  Music,
  Drum,
  AudioWaveform,
  ChevronDown,
  Headphones,
  Activity,
  Music2,
  Play,
  RefreshCw,
  Layers,
  Sparkles,
  GripVertical,
  X,
} from 'lucide-react';
import {
  AutomationLane,
  AutomationParamId,
  InstrumentKind,
  KeyChangeMarker,
  ProjectData,
  ScaleId,
  TimelineClip,
  TRACK_COLORS,
  Track,
  TrackSends,
  TrackType,
  WorkspacePreferences,
} from '../types/daw';
import { createDefaultTrackSends, INSTRUMENT_LABELS } from '../data/presets';
import { gainToDb, snapValue, uid } from '../utils/music';
import { classifyDragTransfer, classifyDroppedFile, DragItemKind } from '../utils/midiImport';
import {
  AUTOMATION_CATEGORIES,
  AUTOMATION_PARAMS,
  evaluateAutomationLane,
  formatAutoValue,
  formatKeyName,
  getAutomationParamMeta,
  getKeyAtBeat,
  getKeyColor,
  getTrackParamDefaultNorm,
} from '../utils/theory';
import {
  ChordSourceMode,
  DetectedChord,
  detectChordsFromAudioBuffer,
  detectChordsFromProjectMidi,
  formatPitchClass,
  getChordAtBeat,
  identifyChordFromWeights,
  isPercussionClip,
  isPercussionTrack,
  mergeMidiAndAudioChords,
  prefersFlats,
} from '../utils/chords';
import { FloatingScrollbar } from './FloatingScrollbar';
import { LevelMeter } from './LevelMeter';
import { AutomationLaneView } from './AutomationLaneView';
import { audioEngine, getTrackPrimaryOutputTarget, wouldCreateRoutingCycle } from '../audio/engine';

interface LiveTakeInfo {
  trackId: string;
  type: 'audio' | 'midi' | 'drum';
  startBeat: number;
  clipId?: string;
}

const LiveAudioTakeWaveform: React.FC<{ pxPerBeat: number }> = ({ pxPerBeat }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(1, canvas.clientWidth);
        const h = Math.max(1, canvas.clientHeight);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          const rec = audioEngine.getLiveRecordingState();
          if (rec && rec.peaks.length > 0) {
            const mid = h * 0.5;
            const barStep = Math.max(2, rec.stepBeats * pxPerBeat);
            ctx.fillStyle = '#ff6b72';
            for (let i = 0; i < rec.peaks.length; i++) {
              const x = i * barStep;
              if (x > w) break;
              const amp = Math.min(1, rec.peaks[i]) * (h * 0.44);
              const bh = Math.max(2, amp * 2);
              ctx.fillRect(x, mid - bh * 0.5, Math.max(1.5, barStep * 0.65), bh);
            }
          }
        }
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [pxPerBeat]);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

interface ArrangementViewProps {
  project: ProjectData;
  prefs: WorkspacePreferences;
  selectedTrackId: string | null;
  selectedTrackIds?: string[];
  selectedClipId: string | null;
  selectedClipIds?: string[];
  playheadBeat: number;
  isRecording: boolean;
  liveTake?: LiveTakeInfo | null;
  trackLevels: Record<string, number>;
  trackLevelsStereo?: Record<string, { l: number; r: number }>;
  inputLevel: number;
  onSelectTrack: (trackId: string | null) => void;
  onSelectTracks?: (trackIds: string[], primaryId: string | null) => void;
  onSelectClip: (trackId: string, clipId: string | null, opts?: { additive?: boolean }) => void;
  onSetSelectedClips?: (clipIds: string[], primaryTrackId?: string | null, primaryClipId?: string | null) => void;
  onOpenClipEditor: (trackId: string, clipId: string) => void;
  onSeek: (beat: number) => void;
  onUpdateLoop: (startBeat: number, endBeat: number) => void;
  onAddTrack: (type: TrackType, instrument?: InstrumentKind) => void;
  onRequestAddTrack?: () => void;
  onAddGroupTrack?: (memberTrackIds?: string[]) => void;
  onAssignTrackToGroup?: (trackId: string, groupId: string | null) => void;
  onUngroupTrack?: (groupTrackId: string) => void;
  onOpenTrackFx?: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onDeleteTrack: (trackId: string) => void;
  onDeleteSelectedTracks?: (trackIds: string[]) => void;
  onDuplicateTrack: (trackId: string) => void;
  onAddClip: (trackId: string, startBeat: number, durationBeats?: number) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<TimelineClip>) => void;
  onMoveClip: (fromTrackId: string, toTrackId: string, clipId: string, nextStartBeat: number) => void;
  onSplitClip: () => void;
  onDuplicateClip: () => void;
  onDeleteClip: () => void;
  onImportAudioFile: (trackId: string | null, file: File, startBeat?: number) => void;
  onImportMidiFile?: (trackId: string | null, file: File, startBeat?: number) => void;
  onDropSample?: (sampleId: string, targetTrackId: string | null, beat: number) => void;
  onDropExternalPlugin?: (plugin: HexaExternalPlugin, targetTrackId: string) => void;
  onNotify?: (msg: string) => void;
  onSnapChange: (snap: number) => void;
  onZoomChange: (zoom: number) => void;
  onAddBars?: () => void;
  onAddKeyChange?: (beat: number, root: number, scale: ScaleId) => void;
  onUpdateKeyChange?: (id: string, patch: Partial<KeyChangeMarker>) => void;
  onDeleteKeyChange?: (id: string) => void;
  onTransposeSectionToKey?: (markerId: string) => void;
  onUpdateAutomation?: (trackId: string, lane: AutomationLane) => void;
  onMoveTrack?: (draggedTrackId: string, targetTrackId: string | null, position: 'before' | 'after' | 'into') => void;
  onRequestAddAutomation?: (trackId: string, param: AutomationParamId, currentNorm: number) => void;
  automationRevealRequest?: { trackId: string; param: AutomationParamId; nonce: number } | null;
  liveChordNotes?: Set<number>;
  sustainPedalDown?: boolean;
}

const RULER_HEIGHT = 28;
const CHORD_LANE_HEIGHT = 22;
const AUTO_LANE_HEIGHT = 60;
const HEADER_WIDTH = 228;

export const ArrangementView: React.FC<ArrangementViewProps> = ({
  project,
  prefs,
  selectedTrackId,
  selectedTrackIds = [],
  selectedClipId,
  selectedClipIds = [],
  playheadBeat,
  isRecording,
  liveTake = null,
  trackLevels,
  trackLevelsStereo,
  inputLevel,
  onSelectTrack,
  onSelectTracks,
  onSelectClip,
  onSetSelectedClips,
  onOpenClipEditor,
  onSeek,
  onUpdateLoop,
  onAddTrack,
  onRequestAddTrack,
  onAddGroupTrack,
  onAssignTrackToGroup,
  onUngroupTrack,
  onOpenTrackFx,
  onUpdateTrack,
  onDeleteTrack,
  onDeleteSelectedTracks,
  onDuplicateTrack,
  onAddClip,
  onUpdateClip,
  onMoveClip,
  onSplitClip,
  onDuplicateClip,
  onDeleteClip,
  onImportAudioFile,
  onImportMidiFile,
  onDropSample,
  onDropExternalPlugin,
  onNotify,
  onSnapChange,
  onZoomChange,
  onUpdateAutomation,
  onMoveTrack,
  onRequestAddAutomation,
  automationRevealRequest,
  liveChordNotes,
  sustainPedalDown = false,
}) => {
  const lastNonZeroSnapRef = useRef(prefs.snapBeats > 0 ? prefs.snapBeats : 0.25);
  if (prefs.snapBeats > 0) {
    lastNonZeroSnapRef.current = prefs.snapBeats;
  }
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const vScrollRef = useRef<HTMLDivElement | null>(null);
  const hTrackRef = useRef<HTMLDivElement | null>(null);
  const hThumbRef = useRef<HTMLDivElement | null>(null);
  const hDragRef = useRef<{ startX: number; startScrollLeft: number; maxScroll: number; maxThumbX: number } | null>(null);
  const rulerViewportRef = useRef<HTMLDivElement | null>(null);
  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const chordTrackRef = useRef<HTMLDivElement | null>(null);
  const lanesViewportRef = useRef<HTMLDivElement | null>(null);
  const lanesTrackRef = useRef<HTMLDivElement | null>(null);
  const playheadCapRef = useRef<HTMLDivElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const scrubBeatRef = useRef<number | null>(null);
  const scrubDirtyRef = useRef(false);
  const playheadBeatRef = useRef(playheadBeat);
  const pxPerBeatRef = useRef(prefs.zoomX);
  const onSeekRef = useRef(onSeek);
  const scrollLeftRef = useRef(0);
  const timelineWidthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetTrackRef = useRef<string | null>(null);

  // 1:1 direct middle-mouse hand-drag panning state (zero drift)
  const middlePanRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
  });
  const [isMiddlePanning, setIsMiddlePanning] = useState(false);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    kind: 'empty' | 'track' | 'clip';
    trackId?: string;
    clipId?: string;
    beat?: number;
  } | null>(null);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [trackNameDraft, setTrackNameDraft] = useState('');
  const [dragOverTrackId, setDragOverTrackId] = useState<string | null>(null);
  const [fileDropPreview, setFileDropPreview] = useState<{
    kind: Exclude<DragItemKind, 'none'> | 'vst-inst' | 'vst-fx';
    targetTrackId: string | null;
    createTrackType: 'audio' | 'midi' | null;
    beat: number;
    valid: boolean;
    label: string;
    reason?: string;
  } | null>(null);
  const fileDragDepthRef = useRef(0);
  const [expandedTrackIds, setExpandedTrackIds] = useState<Record<string, boolean>>({});
  const [openAutoLanesByTrack, setOpenAutoLanesByTrack] = useState<Record<string, AutomationParamId[]>>({});
  const [draggingTrackId, setDraggingTrackId] = useState<string | null>(null);
  const [armedDragTrackId, setArmedDragTrackId] = useState<string | null>(null);
  const [trackDropIndicator, setTrackDropIndicator] = useState<{
    targetTrackId: string | null;
    position: 'before' | 'after' | 'into';
  } | null>(null);
  const [showChords, setShowChords] = useState(true);
  const [chordSource, setChordSource] = useState<ChordSourceMode>('all');
  const [audioChords, setAudioChords] = useState<DetectedChord[]>([]);
  const [audioScanNonce, setAudioScanNonce] = useState(0);
  const [inspectChordId, setInspectChordId] = useState<string | null>(null);
  const [inspectChordPos, setInspectChordPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const clearDrag = () => {
      fileDragDepthRef.current = 0;
      setDragOverTrackId(null);
      setFileDropPreview(null);
      setDraggingTrackId(null);
      setArmedDragTrackId(null);
      setTrackDropIndicator(null);
    };
    const clearArm = () => setArmedDragTrackId(null);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    window.addEventListener('pointerup', clearArm);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('pointerup', clearArm);
    };
  }, []);

  // Reveal & stack an automation lane when requested via right-click on a VST/instrument knob
  useEffect(() => {
    if (!automationRevealRequest) return;
    const { trackId, param } = automationRevealRequest;
    setOpenAutoLanesByTrack((prev) => {
      const existing = prev[trackId] || [];
      if (existing.includes(param)) return prev;
      return { ...prev, [trackId]: [...existing, param] };
    });
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-track-header="${trackId}"]`) as HTMLElement | null;
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, [automationRevealRequest]);

  const buildFileDropPreview = (
    kind: Exclude<DragItemKind, 'none'>,
    targetTrack: Track | null,
    beat: number
  ) => {
    const cleanBeat = Math.max(0, beat);
    if (!targetTrack) {
      return {
        kind,
        targetTrackId: null,
        createTrackType: kind === 'audio' ? ('audio' as const) : kind === 'midi' ? ('midi' as const) : null,
        beat: cleanBeat,
        valid: true,
        label:
          kind === 'audio'
            ? '+ New Audio Track'
            : kind === 'midi'
            ? '+ New MIDI Track'
            : '+ New Track (Audio / MIDI)',
      };
    }

    if (targetTrack.type === 'group') {
      return {
        kind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: false,
        label: 'Group Bus (FX only)',
        reason: 'Drop files on an Audio or MIDI track',
      };
    }

    if (kind === 'audio') {
      if (targetTrack.type === 'audio') {
        return {
          kind,
          targetTrackId: targetTrack.id,
          createTrackType: null,
          beat: cleanBeat,
          valid: true,
          label: 'Drop Audio Clip',
        };
      }
      return {
        kind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: false,
        label: 'Audio Track Only',
        reason: 'Drop on an Audio track or empty space below',
      };
    }

    if (kind === 'midi') {
      if (targetTrack.type === 'midi' && targetTrack.id === selectedTrackId) {
        return {
          kind,
          targetTrackId: targetTrack.id,
          createTrackType: null,
          beat: cleanBeat,
          valid: true,
          label: 'Drop MIDI Clip',
        };
      }
      if (targetTrack.type === 'midi') {
        return {
          kind,
          targetTrackId: targetTrack.id,
          createTrackType: null,
          beat: cleanBeat,
          valid: false,
          label: 'Select Track First',
          reason: 'MIDI files can only drop on the selected MIDI track',
        };
      }
      return {
        kind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: false,
        label: 'MIDI Track Only',
        reason: 'Drop on the selected MIDI track or empty space below',
      };
    }

    // Unknown MIME during dragover (common for .mid/.flac/.m4a on some OSes)
    if (targetTrack.type === 'audio') {
      return {
        kind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: true,
        label: 'Drop Audio File',
      };
    }
    if (targetTrack.type === 'midi' && targetTrack.id === selectedTrackId) {
      return {
        kind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: true,
        label: 'Drop MIDI File',
      };
    }
    return {
      kind,
      targetTrackId: targetTrack.id,
      createTrackType: null,
      beat: cleanBeat,
      valid: false,
      label: targetTrack.type === 'midi' ? 'Select MIDI Track' : 'Audio / MIDI Track',
      reason:
        targetTrack.type === 'midi'
          ? 'Select this MIDI track first to drop a MIDI file'
          : 'Drop on an Audio track, selected MIDI track, or empty space',
    };
  };

  const isSampleDrag = (dt: DataTransfer | null) =>
    Boolean(dt && Array.from(dt.types || []).includes('application/x-hexa-sample'));

  const classifyVstDrag = (dt: DataTransfer | null): 'vst-inst' | 'vst-fx' | null => {
    if (!dt) return null;
    const types = Array.from(dt.types || []);
    if (!types.includes('application/x-hexa-vst')) return null;
    return types.includes('application/x-hexa-vst-inst') ? 'vst-inst' : 'vst-fx';
  };

  const buildVstDropPreview = (
    vstKind: 'vst-inst' | 'vst-fx',
    targetTrack: Track | null,
    beat: number
  ) => {
    const cleanBeat = Math.max(0, beat);
    if (!targetTrack) {
      return {
        kind: vstKind,
        targetTrackId: null,
        createTrackType: null,
        beat: cleanBeat,
        valid: false,
        label: vstKind === 'vst-inst' ? 'MIDI Track Only' : 'Drop VST on Track',
        reason:
          vstKind === 'vst-inst'
            ? 'Drop an Instrument VST onto a MIDI track'
            : 'Drop an FX VST onto a track row or Studio Dock',
      };
    }
    if (vstKind === 'vst-inst' && targetTrack.type !== 'midi') {
      return {
        kind: vstKind,
        targetTrackId: targetTrack.id,
        createTrackType: null,
        beat: cleanBeat,
        valid: false,
        label: 'MIDI Track Only',
        reason: `Instrument VSTs can only be dropped on a MIDI track ("${targetTrack.name}" is ${targetTrack.type})`,
      };
    }
    return {
      kind: vstKind,
      targetTrackId: targetTrack.id,
      createTrackType: null,
      beat: cleanBeat,
      valid: true,
      label:
        vstKind === 'vst-inst'
          ? `Load Instrument VST on ${targetTrack.name}`
          : `Load FX VST on ${targetTrack.name}`,
    };
  };

  const handleFileDropOnTarget = (
    e: React.DragEvent,
    targetTrack: Track | null,
    beat: number
  ) => {
    const vstRaw = e.dataTransfer?.getData('application/x-hexa-vst');
    if (vstRaw) {
      e.preventDefault();
      e.stopPropagation();
      fileDragDepthRef.current = 0;
      setDragOverTrackId(null);
      setFileDropPreview(null);
      try {
        const plugin = JSON.parse(vstRaw) as HexaExternalPlugin;
        if (!targetTrack) {
          onNotify?.(
            plugin.isInstrument
              ? 'Instrument VSTs can only be dropped onto a MIDI track.'
              : 'Drop an FX VST onto a track or Studio Dock.'
          );
          return;
        }
        if (plugin.isInstrument && targetTrack.type !== 'midi') {
          onNotify?.(`"${plugin.name}" is an Instrument VST and can only be dropped on a MIDI track.`);
          return;
        }
        onDropExternalPlugin?.(plugin, targetTrack.id);
      } catch {
        // ignore invalid payload
      }
      return;
    }

    const sampleId = e.dataTransfer?.getData('application/x-hexa-sample');
    if (sampleId && onDropSample) {
      e.preventDefault();
      e.stopPropagation();
      fileDragDepthRef.current = 0;
      setDragOverTrackId(null);
      setFileDropPreview(null);
      onDropSample(sampleId, targetTrack ? targetTrack.id : null, Math.max(0, beat));
      return;
    }

    const kind = classifyDragTransfer(e.dataTransfer);
    if (kind === 'none') return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = 0;
    setDragOverTrackId(null);
    setFileDropPreview(null);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const realKind = classifyDroppedFile(file);
    if (realKind === 'unsupported') {
      onNotify?.('Unsupported file. Drop an audio (.wav, .mp3, .ogg, .flac, .m4a) or MIDI (.mid, .midi) file.');
      return;
    }

    const cleanBeat = Math.max(0, beat);
    if (!targetTrack) {
      if (realKind === 'audio') {
        onImportAudioFile(null, file, cleanBeat);
      } else {
        onImportMidiFile?.(null, file, cleanBeat);
      }
      return;
    }

    if (realKind === 'audio') {
      if (targetTrack.type !== 'audio') {
        onNotify?.('Audio files can only be dropped on an Audio track or empty space below.');
        return;
      }
      onImportAudioFile(targetTrack.id, file, cleanBeat);
      return;
    }

    // MIDI file strictly requires dropping onto the currently selected MIDI track
    if (targetTrack.type !== 'midi') {
      onNotify?.('MIDI files can only be dropped on the selected MIDI track or empty space below.');
      return;
    }
    if (targetTrack.id !== selectedTrackId) {
      onNotify?.(`Select "${targetTrack.name}" first to drop a MIDI file on it.`);
      return;
    }
    onImportMidiFile?.(targetTrack.id, file, cleanBeat);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const onScroll = () => setContextMenu(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
    };
  }, [contextMenu]);

  const openContextMenu = (
    e: React.MouseEvent,
    menu: Omit<{ x: number; y: number; kind: 'empty' | 'track' | 'clip'; trackId?: string; clipId?: string; beat?: number }, 'x' | 'y'>
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, ...menu });
  };

  const toggleTrackExpanded = (trackId: string) => {
    setExpandedTrackIds((prev) => ({ ...prev, [trackId]: !prev[trackId] }));
  };

  const getOpenAutoLanes = (trackId: string): AutomationParamId[] =>
    openAutoLanesByTrack[trackId] || [];

  const toggleTrackAutomation = (trackId: string) => {
    setOpenAutoLanesByTrack((prev) => {
      const cur = prev[trackId] || [];
      if (cur.length > 0) {
        return { ...prev, [trackId]: [] };
      }
      const tr = project.tracks.find((t) => t.id === trackId);
      const withPts = (tr?.automation || []).filter((l) => l.points.length > 0).map((l) => l.param);
      return { ...prev, [trackId]: withPts.length > 0 ? withPts : ['volume'] };
    });
  };

  const addAutomationLane = (trackId: string, preferred?: AutomationParamId) => {
    setOpenAutoLanesByTrack((prev) => {
      const cur = prev[trackId] || [];
      if (preferred && cur.includes(preferred)) return prev;
      const nextParam =
        preferred ||
        AUTOMATION_PARAMS.find((p) => !cur.includes(p.id))?.id ||
        'volume';
      if (cur.includes(nextParam)) return prev;
      return { ...prev, [trackId]: [...cur, nextParam] };
    });
  };

  const replaceAutomationLaneParam = (
    trackId: string,
    laneIndex: number,
    nextParam: AutomationParamId
  ) => {
    setOpenAutoLanesByTrack((prev) => {
      const cur = [...(prev[trackId] || [])];
      if (cur.includes(nextParam) && cur[laneIndex] !== nextParam) return prev;
      cur[laneIndex] = nextParam;
      return { ...prev, [trackId]: cur };
    });
  };

  const closeAutomationLane = (trackId: string, param: AutomationParamId) => {
    setOpenAutoLanesByTrack((prev) => ({
      ...prev,
      [trackId]: (prev[trackId] || []).filter((p) => p !== param),
    }));
  };

  const isTrackReorderDrag = (dt: DataTransfer): boolean =>
    dt.types.includes('application/x-hexa-track') || draggingTrackId !== null;

  const getTrackDropPosition = (
    e: React.DragEvent<HTMLElement>,
    targetTrack: Track
  ): 'before' | 'after' | 'into' => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const dragged = draggingTrackId
      ? project.tracks.find((tr) => tr.id === draggingTrackId)
      : null;
    if (targetTrack.type === 'group' && dragged?.type !== 'group' && relY >= 0.25 && relY <= 0.78) {
      return 'into';
    }
    return relY < 0.5 ? 'before' : 'after';
  };

  const getOrInitAutomationLane = (track: Track, param: AutomationParamId): AutomationLane => {
    const existing = (track.automation || []).find((l) => l.param === param);
    if (existing) return existing;
    return {
      id: uid('auto'),
      param,
      enabled: true,
      points: [],
    };
  };

  const updateTrackSend = (
    track: Track,
    which: 'reverb' | 'delay',
    patch: Partial<{ enabled: boolean; amount: number }>
  ) => {
    const base: TrackSends = {
      reverb: track.sends?.reverb ?? createDefaultTrackSends().reverb,
      delay: track.sends?.delay ?? createDefaultTrackSends().delay,
    };
    onUpdateTrack(track.id, {
      sends: {
        ...base,
        [which]: {
          ...base[which],
          ...patch,
        },
      },
    });
  };

  const getHorizontalMetrics = () => {
    const vpW = lanesViewportRef.current?.clientWidth || rulerViewportRef.current?.clientWidth || 1;
    const totalW = Math.max(vpW, timelineWidthRef.current);
    const maxScroll = Math.max(0, totalW - vpW);
    const trackW = Math.max(1, (hTrackRef.current?.clientWidth || vpW) - 6);
    const ratio = Math.min(1, vpW / Math.max(1, totalW));
    const thumbW = maxScroll <= 0 ? trackW : Math.max(44, Math.min(trackW, trackW * ratio));
    const maxThumbX = Math.max(0, trackW - thumbW);
    return { vpW, totalW, maxScroll, trackW, thumbW, maxThumbX };
  };

  const applyHorizontalScroll = (nextLeft: number) => {
    const { maxScroll, thumbW, maxThumbX } = getHorizontalMetrics();
    const clamped = Math.max(0, Math.min(maxScroll, nextLeft));
    scrollLeftRef.current = clamped;
    const t = `translate3d(${-clamped}px, 0, 0)`;
    if (rulerTrackRef.current) rulerTrackRef.current.style.transform = t;
    if (chordTrackRef.current) chordTrackRef.current.style.transform = t;
    if (lanesTrackRef.current) lanesTrackRef.current.style.transform = t;
    if (hThumbRef.current) {
      const x = maxScroll > 0 ? (clamped / maxScroll) * maxThumbX : 0;
      hThumbRef.current.style.width = `${thumbW}px`;
      hThumbRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
      hThumbRef.current.style.opacity = maxScroll > 0 ? '0.92' : '0.4';
    }
  };

  const handleHThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const { maxScroll, maxThumbX } = getHorizontalMetrics();
    if (maxScroll <= 0) return;
    hDragRef.current = {
      startX: e.clientX,
      startScrollLeft: scrollLeftRef.current,
      maxScroll,
      maxThumbX: Math.max(1, maxThumbX),
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.style.backgroundColor = 'var(--accent)';
  };

  const handleHThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hDragRef.current) return;
    const dx = e.clientX - hDragRef.current.startX;
    const scrollDelta = (dx / hDragRef.current.maxThumbX) * hDragRef.current.maxScroll;
    applyHorizontalScroll(hDragRef.current.startScrollLeft + scrollDelta);
  };

  const handleHThumbPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hDragRef.current) return;
    hDragRef.current = null;
    e.currentTarget.style.backgroundColor = 'var(--text-muted)';
  };

  const handleHTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target === hThumbRef.current) return;
    const track = hTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const { maxScroll, thumbW, maxThumbX } = getHorizontalMetrics();
    if (maxScroll <= 0) return;
    const targetThumbX = Math.max(0, Math.min(maxThumbX, e.clientX - rect.left - 3 - thumbW * 0.5));
    const nextLeft = maxThumbX > 0 ? (targetThumbX / maxThumbX) * maxScroll : 0;
    applyHorizontalScroll(nextLeft);
  };

  // Route Ctrl+Wheel (smooth zoom), Alt+Wheel (smooth horizontal pan), and trackpad horizontal / Shift+Wheel
  useEffect(() => {
    const targets = [rulerViewportRef.current, lanesViewportRef.current, hTrackRef.current].filter(
      (n): n is HTMLDivElement => Boolean(n)
    );
    if (targets.length === 0) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const curZoom = pxPerBeatRef.current;
        const factor = Math.exp(-e.deltaY * 0.0022);
        const nextZoom = Math.max(24, Math.min(480, Math.round(curZoom * factor)));
        if (nextZoom !== curZoom) {
          const vp = lanesViewportRef.current || rulerViewportRef.current;
          const rect = vp?.getBoundingClientRect();
          const mouseX = rect ? Math.max(0, e.clientX - rect.left) : 0;
          const beatAtCursor = (scrollLeftRef.current + mouseX) / curZoom;
          pxPerBeatRef.current = nextZoom;
          onZoomChangeRef.current(nextZoom);
          window.requestAnimationFrame(() => {
            applyHorizontalScroll(Math.max(0, beatAtCursor * nextZoom - mouseX));
          });
        }
        return;
      }
      if (e.altKey) {
        e.preventDefault();
        const panDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        applyHorizontalScroll(scrollLeftRef.current + panDelta);
        return;
      }
      const horizontalDelta = e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY)
        ? e.deltaY
        : e.deltaX;
      if (horizontalDelta !== 0) {
        e.preventDefault();
        applyHorizontalScroll(scrollLeftRef.current + horizontalDelta);
      }
    };

    const ro = new ResizeObserver(() => {
      applyHorizontalScroll(scrollLeftRef.current);
    });
    if (lanesViewportRef.current) ro.observe(lanesViewportRef.current);
    if (hTrackRef.current) ro.observe(hTrackRef.current);

    applyHorizontalScroll(scrollLeftRef.current);

    targets.forEach((el) => el.addEventListener('wheel', onWheel, { passive: false }));
    return () => {
      targets.forEach((el) => el.removeEventListener('wheel', onWheel));
      ro.disconnect();
    };
  }, []);

  // Stop middle-mouse hand-drag pan cleanly on mouseup, blur, or unmount
  const stopMiddlePan = () => {
    const pan = middlePanRef.current;
    if (!pan.active) return;
    pan.active = false;
    document.body.style.cursor = '';
    setIsMiddlePanning(false);
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const pan = middlePanRef.current;
      if (!pan.active) return;
      e.preventDefault();
      const dx = e.clientX - pan.startX;
      const dy = e.clientY - pan.startY;
      applyHorizontalScroll(pan.startScrollLeft - dx);
      if (vScrollRef.current) {
        vScrollRef.current.scrollTop = Math.max(0, pan.startScrollTop - dy);
      }
    };
    const onUp = (e: MouseEvent) => {
      if (e.button === 1 || middlePanRef.current.active) {
        stopMiddlePan();
      }
    };
    const onBlur = () => stopMiddlePan();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onBlur);
      stopMiddlePan();
    };
  }, []);

  const startMiddlePan = (e: React.MouseEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    const pan = middlePanRef.current;
    pan.active = true;
    pan.startX = e.clientX;
    pan.startY = e.clientY;
    pan.startScrollLeft = scrollLeftRef.current;
    pan.startScrollTop = vScrollRef.current?.scrollTop ?? 0;
    document.body.style.cursor = 'grabbing';
    setIsMiddlePanning(true);
  };

  const groupTracks = project.tracks.filter((tr) => tr.type === 'group');
  const groupTrackMap = new Map(groupTracks.map((g) => [g.id, g]));
  const visibleTracks = project.tracks.filter((tr) => {
    if (tr.type === 'group' || !tr.groupId) return true;
    const parent = groupTrackMap.get(tr.groupId);
    return !parent?.collapsed;
  });

  const [dragPreview, setDragPreview] = useState<{
    clipId: string;
    sourceTrackId: string;
    targetTrackId: string;
    clipName: string;
    clipType: TimelineClip['type'];
    durationBeats: number;
    startBeat: number;
    valid: boolean;
  } | null>(null);

  const [marqueeBox, setMarqueeBox] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    hitCount: number;
  } | null>(null);

  const dragStateRef = useRef<{
    mode: 'move' | 'resize' | 'loop-start' | 'loop-end' | 'scrub' | 'marquee';
    trackId?: string;
    clipId?: string;
    clipName?: string;
    clipType?: TimelineClip['type'];
    startX: number;
    startY: number;
    startTimelineX?: number;
    startTimelineY?: number;
    additive?: boolean;
    baseClipIds?: string[];
    originBeat: number;
    originDur?: number;
    targetTrackId?: string;
    currentBeat?: number;
    valid?: boolean;
    moved?: boolean;
  } | null>(null);
  const justDraggedRef = useRef(false);

  const beatsPerBar = project.timeSignature[0];
  const furthestClipEndBeat = project.tracks.reduce((max, tr) => {
    const trMax = tr.clips.reduce((cm, c) => Math.max(cm, c.startBeat + c.durationBeats), 0);
    return Math.max(max, trMax);
  }, 0);
  const furthestClipBar = Math.ceil(furthestClipEndBeat / beatsPerBar);
  const loopEndBar = project.loopEnabled ? Math.ceil(project.loopEndBeat / beatsPerBar) : 0;
  const playheadBar = Math.ceil(
    (playheadBeat + (isRecording ? beatsPerBar * 8 : beatsPerBar * 2)) / beatsPerBar
  );
  const dragEndBar = dragPreview
    ? Math.ceil((dragPreview.startBeat + dragPreview.durationBeats) / beatsPerBar)
    : 0;
  const adaptiveBars = Math.max(
    16,
    project.totalBars,
    furthestClipBar + 4,
    loopEndBar + 2,
    playheadBar,
    dragEndBar + 2
  );
  const totalBeats = adaptiveBars * beatsPerBar;
  const pxPerBeat = prefs.zoomX;
  pxPerBeatRef.current = pxPerBeat;
  playheadBeatRef.current = playheadBeat;
  onSeekRef.current = onSeek;
  const timelineWidth = Math.max(960, totalBeats * pxPerBeat + 80);
  timelineWidthRef.current = timelineWidth;

  const applyPlayheadDomPosition = (beat: number) => {
    const t = `translate3d(${beat * pxPerBeatRef.current}px, 0, 0) translateX(-50%)`;
    if (playheadCapRef.current) playheadCapRef.current.style.transform = t;
    if (playheadLineRef.current) playheadLineRef.current.style.transform = t;
  };

  // Drive the insert marker (playhead) smoothly at 60Hz+ directly on the GPU compositor
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (scrubBeatRef.current !== null) {
        const sb = scrubBeatRef.current;
        applyPlayheadDomPosition(sb);
        if (scrubDirtyRef.current) {
          scrubDirtyRef.current = false;
          onSeekRef.current(sb);
        }
      } else {
        const beat = audioEngine.getIsPlaying()
          ? audioEngine.getSmoothPlayheadBeat()
          : playheadBeatRef.current;
        applyPlayheadDomPosition(beat);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    applyHorizontalScroll(scrollLeftRef.current);
  }, [timelineWidth, prefs.showTrackHeaders]);

  // Smooth horizontal auto-follow while recording so infinite takes stay in view
  useEffect(() => {
    if (!isRecording) return;
    const vpW = lanesViewportRef.current?.clientWidth || rulerViewportRef.current?.clientWidth || 0;
    if (vpW <= 0) return;
    const playheadX = playheadBeat * pxPerBeat;
    const rightMargin = Math.min(180, vpW * 0.22);
    if (playheadX - scrollLeftRef.current > vpW - rightMargin) {
      applyHorizontalScroll(playheadX - (vpW - rightMargin));
    }
  }, [isRecording, playheadBeat, pxPerBeat]);

  const rowHeight =
    prefs.density === 'compact' ? 54 : prefs.density === 'spacious' ? 84 : 68;
  const expandedExtraHeight = 122;
  const getMainTrackHeight = (trackId: string) =>
    expandedTrackIds[trackId] ? rowHeight + expandedExtraHeight : rowHeight;
  const getTrackHeight = (trackId: string) =>
    getMainTrackHeight(trackId) + getOpenAutoLanes(trackId).length * AUTO_LANE_HEIGHT;

  // Instantaneous MIDI chord detection (re-runs smoothly as notes are recorded or edited)
  const midiChords = React.useMemo(() => {
    if (!showChords || chordSource === 'audio') return [];
    const specificTrack =
      chordSource !== 'all' && chordSource !== 'midi'
        ? project.tracks.find((t) => t.id === chordSource)
        : undefined;
    if (specificTrack && specificTrack.type !== 'midi') return [];
    return detectChordsFromProjectMidi(project, specificTrack?.id);
  }, [
    showChords,
    chordSource,
    project.tracks,
    project.keyRoot,
    project.scaleId,
    project.keyChanges,
  ]);

  // Signature for tonal audio clips so chromagram analysis skips drums/percussion and runs only when needed
  const audioClipSignature = project.tracks
    .filter((t) => t.type === 'audio' && !t.muted && !isPercussionTrack(t))
    .map(
      (t) =>
        `${t.id}:${t.clips
          .filter((c) => !isPercussionClip(c))
          .map((c) => `${c.id}@${c.startBeat}+${c.durationBeats}#${c.audioId || ''}`)
          .join(',')}`
    )
    .join('|');
  const hasAudioClips = audioClipSignature.includes('#aud_');

  useEffect(() => {
    if (!showChords || chordSource === 'midi') {
      setAudioChords([]);
      return;
    }
    const specificTrack =
      chordSource !== 'all' && chordSource !== 'audio'
        ? project.tracks.find((t) => t.id === chordSource)
        : undefined;
    if (specificTrack && (specificTrack.type !== 'audio' || isPercussionTrack(specificTrack))) {
      setAudioChords([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const found: DetectedChord[] = [];
      for (const tr of project.tracks) {
        if (tr.type !== 'audio' || isPercussionTrack(tr)) continue;
        if (specificTrack ? tr.id !== specificTrack.id : tr.muted) continue;
        for (const clip of tr.clips) {
          if (isPercussionClip(clip) || !clip.audioId) continue;
          const buf = audioEngine.getAudioBuffer(clip.audioId);
          if (!buf) continue;
          const detected = detectChordsFromAudioBuffer(
            buf,
            clip.startBeat,
            clip.durationBeats,
            clip.audioOffsetSec || 0,
            project.bpm,
            project,
            clip.id
          );
          found.push(...detected);
        }
      }
      if (!cancelled) setAudioChords(found);
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    showChords,
    chordSource,
    audioClipSignature,
    audioScanNonce,
    project.bpm,
    project.keyRoot,
    project.scaleId,
    project.keyChanges,
  ]);

  const detectedChords = React.useMemo(() => {
    if (!showChords) return [];
    if (chordSource === 'midi') return midiChords;
    if (chordSource === 'audio') return audioChords;
    return mergeMidiAndAudioChords(midiChords, audioChords);
  }, [showChords, chordSource, midiChords, audioChords]);

  const activeChordAtPlayhead = React.useMemo(
    () => getChordAtBeat(detectedChords, playheadBeat),
    [detectedChords, playheadBeat]
  );

  const liveChordMatch = React.useMemo(() => {
    if (!liveChordNotes || liveChordNotes.size < 3) return null;
    const weights = new Array<number>(12).fill(0);
    let lowestPitch = Infinity;
    liveChordNotes.forEach((pitch) => {
      if (pitch < lowestPitch) lowestPitch = pitch;
      const pc = ((Math.round(pitch) % 12) + 12) % 12;
      weights[pc] += 1;
    });
    if (!Number.isFinite(lowestPitch)) return null;
    const keyInfo = getKeyAtBeat(project, playheadBeat);
    return identifyChordFromWeights(
      weights,
      ((Math.round(lowestPitch) % 12) + 12) % 12,
      keyInfo.root,
      keyInfo.scale,
      3
    );
  }, [liveChordNotes, project, playheadBeat]);

  const displayChord = liveChordMatch ?? activeChordAtPlayhead;

  const trackAtClientY = (clientY: number): Track | null => {
    const el = vScrollRef.current;
    if (!el || visibleTracks.length === 0) return null;
    const rect = el.getBoundingClientRect();
    const yInTimeline = clientY - rect.top + el.scrollTop;
    if (yInTimeline < 0) return visibleTracks[0];
    let acc = 0;
    for (const tr of visibleTracks) {
      const h = getTrackHeight(tr.id);
      if (yInTimeline >= acc && yInTimeline < acc + h) {
        return tr;
      }
      acc += h;
    }
    return visibleTracks[visibleTracks.length - 1];
  };

  const trackOffsetTop = (trackId: string): number => {
    let acc = 0;
    for (const tr of visibleTracks) {
      if (tr.id === trackId) return acc;
      acc += getTrackHeight(tr.id);
    }
    return 0;
  };

  const beatFromClientX = (clientX: number): number => {
    const el = lanesViewportRef.current || rulerViewportRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + scrollLeftRef.current;
    return Math.max(0, x / pxPerBeat);
  };

  const timelineCoordsFromClient = (clientX: number, clientY: number) => {
    const hEl = lanesViewportRef.current || rulerViewportRef.current;
    const vEl = vScrollRef.current;
    const hRect = hEl?.getBoundingClientRect();
    const vRect = vEl?.getBoundingClientRect();
    const x = hRect ? Math.max(0, clientX - hRect.left + scrollLeftRef.current) : 0;
    const y = vRect ? Math.max(0, clientY - vRect.top + (vEl?.scrollTop || 0)) : 0;
    return { x, y };
  };

  const findClipsInMarquee = (x1: number, y1: number, x2: number, y2: number) => {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const hits: { trackId: string; clipId: string }[] = [];
    for (const tr of visibleTracks) {
      const trTop = trackOffsetTop(tr.id) + 4;
      const trBottom = trTop + Math.max(24, getMainTrackHeight(tr.id) - 8);
      if (trBottom < minY || trTop > maxY) continue;
      for (const clip of tr.clips) {
        const cLeft = clip.startBeat * pxPerBeat;
        const cRight = cLeft + Math.max(20, clip.durationBeats * pxPerBeat);
        if (cRight >= minX && cLeft <= maxX) {
          hits.push({ trackId: tr.id, clipId: clip.id });
        }
      }
    }
    return hits;
  };

  const startScrubAt = (e: React.PointerEvent, captureEl?: HTMLElement | null) => {
    const beat = Math.max(0, beatFromClientX(e.clientX));
    scrubBeatRef.current = beat;
    scrubDirtyRef.current = false;
    applyPlayheadDomPosition(beat);
    onSeekRef.current(beat);
    if (captureEl) {
      try {
        captureEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore if element cannot capture
      }
    }
    dragStateRef.current = {
      mode: 'scrub',
      startX: e.clientX,
      startY: e.clientY,
      originBeat: beat,
    };
  };

  const handleRulerPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startScrubAt(e, e.currentTarget as HTMLElement);
  };

  const handleLoopHandleDown = (e: React.PointerEvent, which: 'loop-start' | 'loop-end') => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStateRef.current = {
      mode: which,
      startX: e.clientX,
      startY: e.clientY,
      originBeat: which === 'loop-start' ? project.loopStartBeat : project.loopEndBeat,
    };
  };

  const handleClipPointerDown = (
    e: React.PointerEvent,
    track: Track,
    clip: TimelineClip,
    mode: 'move' | 'resize'
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    justDraggedRef.current = false;
    onSelectTrack(track.id);
    onSelectClip(track.id, clip.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStateRef.current = {
      mode,
      trackId: track.id,
      clipId: clip.id,
      clipName: clip.name,
      clipType: clip.type,
      startX: e.clientX,
      startY: e.clientY,
      originBeat: clip.startBeat,
      originDur: clip.durationBeats,
      targetTrackId: track.id,
      currentBeat: clip.startBeat,
      valid: true,
      moved: false,
    };
  };

  const handleGlobalPointerMove = (e: React.PointerEvent) => {
    const d = dragStateRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const dBeats = dx / pxPerBeat;
    const effectiveSnap = e.altKey ? 0 : prefs.snapBeats;

    if (d.mode === 'scrub') {
      const beat = Math.max(0, beatFromClientX(e.clientX));
      scrubBeatRef.current = beat;
      scrubDirtyRef.current = true;
      applyPlayheadDomPosition(beat);
      return;
    }

    if (d.mode === 'loop-start') {
      const raw = d.originBeat + dBeats;
      const next = effectiveSnap > 0 ? snapValue(raw, effectiveSnap) : Math.max(0, raw);
      onUpdateLoop(Math.max(0, Math.min(project.loopEndBeat - 0.5, next)), project.loopEndBeat);
      return;
    }

    if (d.mode === 'loop-end') {
      const raw = d.originBeat + dBeats;
      const next = effectiveSnap > 0 ? snapValue(raw, effectiveSnap) : Math.max(0, raw);
      onUpdateLoop(project.loopStartBeat, Math.max(project.loopStartBeat + 0.5, next));
      return;
    }

    if (d.mode === 'move' && d.trackId && d.clipId && d.clipType) {
      if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) {
        return;
      }
      d.moved = true;
      const rawStart = d.originBeat + dBeats;
      const nextStart = Math.max(0, effectiveSnap > 0 ? snapValue(rawStart, effectiveSnap) : rawStart);
      const hoveredTrack = trackAtClientY(e.clientY);
      const targetTrackId = hoveredTrack?.id ?? d.trackId;
      const valid = (hoveredTrack?.type ?? d.clipType) === d.clipType;
      d.targetTrackId = targetTrackId;
      d.currentBeat = nextStart;
      d.valid = valid;

      setDragPreview({
        clipId: d.clipId,
        sourceTrackId: d.trackId,
        targetTrackId,
        clipName: d.clipName || 'Clip',
        clipType: d.clipType,
        durationBeats: d.originDur ?? 4,
        startBeat: nextStart,
        valid,
      });
      return;
    }

    if (d.mode === 'marquee') {
      if (!d.moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) {
        return;
      }
      d.moved = true;
      const startX = d.startTimelineX ?? 0;
      const startY = d.startTimelineY ?? 0;
      const cur = timelineCoordsFromClient(e.clientX, e.clientY);
      const hits = findClipsInMarquee(startX, startY, cur.x, cur.y);
      const hitIds = hits.map((h) => h.clipId);
      const nextIds = d.additive
        ? Array.from(new Set([...(d.baseClipIds || []), ...hitIds]))
        : hitIds;
      setMarqueeBox({
        x1: startX,
        y1: startY,
        x2: cur.x,
        y2: cur.y,
        hitCount: nextIds.length,
      });
      if (onSetSelectedClips) {
        const lastHit = hits[hits.length - 1];
        onSetSelectedClips(nextIds, lastHit?.trackId ?? null, lastHit?.clipId ?? null);
      }
      return;
    }

    if (d.mode === 'resize' && d.trackId && d.clipId && typeof d.originDur === 'number') {
      const rawDur = d.originDur + dBeats;
      const snapped = effectiveSnap > 0 ? Math.round(rawDur / effectiveSnap) * effectiveSnap : rawDur;
      onUpdateClip(d.trackId, d.clipId, {
        durationBeats: Math.max(0.25, snapped),
      });
    }
  };

  const handleGlobalPointerUp = () => {
    const d = dragStateRef.current;
    if (d && d.mode === 'marquee') {
      if (!d.moved) {
        // Simple click on empty lane: select track, clear clip selection, and place playhead
        if (d.trackId) {
          onSelectTrack(d.trackId);
          if (!d.additive) onSelectClip(d.trackId, null);
        }
        applyPlayheadDomPosition(d.originBeat);
        onSeekRef.current(d.originBeat);
      }
      setMarqueeBox(null);
      dragStateRef.current = null;
      return;
    }
    if (d && d.mode === 'scrub' && scrubBeatRef.current !== null) {
      const finalBeat = scrubBeatRef.current;
      scrubBeatRef.current = null;
      scrubDirtyRef.current = false;
      applyPlayheadDomPosition(finalBeat);
      onSeekRef.current(finalBeat);
      dragStateRef.current = null;
      return;
    }
    if (
      d &&
      d.mode === 'move' &&
      d.moved &&
      d.trackId &&
      d.clipId &&
      d.targetTrackId &&
      typeof d.currentBeat === 'number'
    ) {
      if (d.valid) {
        justDraggedRef.current = true;
        onMoveClip(d.trackId, d.targetTrackId, d.clipId, d.currentBeat);
      } else {
        justDraggedRef.current = true;
      }
    }
    dragStateRef.current = null;
    setDragPreview(null);
    setMarqueeBox(null);
  };

  const triggerAudioUpload = (trackId: string) => {
    importTargetTrackRef.current = trackId;
    fileInputRef.current?.click();
  };

  const renderClipPreview = (clip: TimelineClip, color: string) => {
    if (clip.type === 'audio' && clip.peaks && clip.peaks.length > 0) {
      const peaks = clip.peaks;
      const barCount = Math.min(peaks.length, 180);
      const step = peaks.length / barCount;
      return (
        <svg
          className="w-full h-full pointer-events-none"
          viewBox={`0 0 ${barCount} 40`}
          preserveAspectRatio="none"
        >
          <line
            x1={0}
            y1={20}
            x2={barCount}
            y2={20}
            stroke={color}
            strokeOpacity={0.2}
            strokeWidth={0.5}
          />
          {Array.from({ length: barCount }).map((_, i) => {
            const p = peaks[Math.floor(i * step)] || 0;
            const h = Math.max(1.2, p * 34);
            return (
              <rect
                key={i}
                x={i + 0.14}
                y={20 - h / 2}
                width={0.68}
                height={h}
                rx={0.22}
                fill={color}
                fillOpacity={0.86}
              />
            );
          })}
        </svg>
      );
    }

    if (!clip.notes || clip.notes.length === 0) {
      return (
        <div
          className="flex items-center justify-center w-full h-full text-[9.5px] font-medium tracking-wide pointer-events-none"
          style={{ color: 'var(--text-muted)', opacity: 0.72 }}
        >
          Empty · 2× click to edit
        </div>
      );
    }

    const pitches = clip.notes.map((n) => n.pitch);
    const minP = Math.min(...pitches) - 2;
    const maxP = Math.max(...pitches) + 2;
    const range = Math.max(8, maxP - minP);

    return (
      <svg
        className="w-full h-full pointer-events-none"
        viewBox={`0 0 ${Math.max(1, clip.durationBeats)} ${range}`}
        preserveAspectRatio="none"
      >
        {[0.25, 0.5, 0.75].map((frac) => (
          <line
            key={frac}
            x1={0}
            y1={range * frac}
            x2={Math.max(1, clip.durationBeats)}
            y2={range * frac}
            stroke="currentColor"
            strokeOpacity={0.07}
            strokeWidth={0.05}
            style={{ color: 'var(--text-primary)' }}
          />
        ))}
        {clip.notes.map((note) => {
          const y = range - (note.pitch - minP) - 1;
          return (
            <rect
              key={note.id}
              x={note.startBeat}
              y={Math.max(0, y)}
              width={Math.max(0.11, note.durationBeats * 0.94)}
              height={clip.type === 'drum' ? Math.max(0.55, range * 0.075) : Math.max(0.68, range * 0.085)}
              rx={0.09}
              fill={color}
              fillOpacity={0.55 + note.velocity * 0.45}
            />
          );
        })}
      </svg>
    );
  };

  return (
    <div
      className="flex flex-col flex-1 min-h-0 overflow-hidden select-none"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
      onPointerMove={handleGlobalPointerMove}
      onPointerUp={handleGlobalPointerUp}
      onPointerCancel={handleGlobalPointerUp}
    >
      {/* Hidden file input for audio import */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const tid = importTargetTrackRef.current;
          if (file && tid) {
            onImportAudioFile(tid, file);
          }
          e.target.value = '';
        }}
      />

      {/* Fixed Top Row: Corner Header + Measure Ruler */}
      <div
        className="flex shrink-0 border-b"
        style={{
          height: RULER_HEIGHT,
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-elevated)',
        }}
      >
        {prefs.showTrackHeaders && (
          <div
            className="flex items-center justify-between px-3 shrink-0 border-r text-[11px] font-medium"
            style={{
              width: HEADER_WIDTH,
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            <span>Tracks ({project.tracks.length})</span>
            <button
              onClick={() => setShowChords((v) => !v)}
              className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase tracking-wider cursor-pointer transition-colors border"
              style={{
                backgroundColor: showChords ? 'var(--accent-soft)' : 'transparent',
                borderColor: showChords ? 'color-mix(in srgb, var(--accent) 55%, transparent)' : 'var(--border-subtle)',
                color: showChords ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              title={showChords ? 'Hide Chord Identifier' : 'Show Chord Identifier'}
            >
              Chord ID
            </button>
          </div>
        )}

        <div
          ref={rulerViewportRef}
          onPointerDown={handleRulerPointerDown}
          className="relative flex-1 min-w-0 overflow-hidden cursor-pointer"
          style={{ backgroundColor: 'var(--bg-elevated)' }}
        >
          <div
            ref={rulerTrackRef}
            className="relative h-full will-change-transform"
            style={{
              width: timelineWidth,
              transform: `translate3d(${-scrollLeftRef.current}px, 0, 0)`,
            }}
          >
            {/* Loop Region Bracket */}
            {project.loopEnabled && (
              <div
                className="absolute top-0 bottom-0"
                style={{
                  left: project.loopStartBeat * pxPerBeat,
                  width: Math.max(12, (project.loopEndBeat - project.loopStartBeat) * pxPerBeat),
                  backgroundColor: 'var(--accent-soft)',
                  borderTop: '2px solid var(--accent)',
                }}
              >
                <div
                  onPointerDown={(e) => handleLoopHandleDown(e, 'loop-start')}
                  className="absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize hover:bg-[var(--accent)] opacity-75"
                  title="Drag loop start"
                />
                <div
                  onPointerDown={(e) => handleLoopHandleDown(e, 'loop-end')}
                  className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize hover:bg-[var(--accent)] opacity-75"
                  title="Drag loop end"
                />
              </div>
            )}

            {/* Bar numbers & tick marks (adaptive length, scales smoothly for long recordings) */}
            {Array.from({ length: adaptiveBars }).map((_, barIdx) => {
              const left = barIdx * beatsPerBar * pxPerBeat;
              // Thin out bar labels automatically when zoomed way out on very long recordings
              const barPx = beatsPerBar * pxPerBeat;
              const labelStep = barPx < 24 ? 4 : barPx < 44 ? 2 : 1;
              if (barIdx % labelStep !== 0) return null;
              return (
                <div
                  key={barIdx}
                  className="absolute top-0 bottom-0 pointer-events-none"
                  style={{ left }}
                >
                  <div
                    className="h-full w-px"
                    style={{ backgroundColor: 'var(--grid-bar)' }}
                  />
                  <span
                    className="absolute top-1 left-1.5 font-mono text-[10px] font-medium tabular-nums"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {barIdx + 1}
                  </span>
                  {pxPerBeat >= 32 &&
                    Array.from({ length: beatsPerBar - 1 }).map((__, b) => (
                      <div
                        key={b}
                        className="absolute bottom-0 w-px h-2"
                        style={{
                          left: (b + 1) * pxPerBeat,
                          backgroundColor: 'var(--border-strong)',
                        }}
                      />
                    ))}
                </div>
              );
            })}

            {/* Symmetrical Playhead Insert Marker Cap inside Ruler */}
            <div
              ref={playheadCapRef}
              className="absolute bottom-[-1px] left-0 z-30 pointer-events-none flex items-end justify-center will-change-transform"
              style={{
                transform: `translate3d(${playheadBeat * pxPerBeat}px, 0, 0) translateX(-50%)`,
                filter: `drop-shadow(0 1px 3px color-mix(in srgb, ${isRecording ? 'var(--rec-color)' : 'var(--accent)'} 45%, rgba(0,0,0,0.45)))`,
              }}
            >
              <svg width="13" height="12" viewBox="0 0 13 12" fill="none" aria-hidden="true">
                <path
                  d="M2.5 1.5H10.5C11.0523 1.5 11.5 1.94772 11.5 2.5V6.2L6.5 11.2L1.5 6.2V2.5C1.5 1.94772 1.94772 1.5 2.5 1.5Z"
                  fill={isRecording ? 'var(--rec-color)' : 'var(--accent)'}
                  stroke="rgba(0,0,0,0.45)"
                  strokeWidth="0.9"
                  strokeLinejoin="round"
                />
                <line x1="6.5" y1="3.4" x2="6.5" y2="7.1" stroke="rgba(255,255,255,0.65)" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </div>
          </div>
        </div>
      </div>

      {/* Pro Tools-style Detected Chord Track */}
      {showChords && (
        <div
          className="flex shrink-0 border-b"
          style={{
            height: CHORD_LANE_HEIGHT,
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'color-mix(in srgb, var(--bg-sunken) 82%, var(--bg-canvas))',
          }}
        >
            {prefs.showTrackHeaders && (
              <div
                className="flex items-center justify-between gap-1.5 px-2.5 shrink-0 border-r text-[9.5px]"
                style={{
                  width: HEADER_WIDTH,
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="font-mono font-semibold truncate"
                    style={{
                      color: displayChord
                        ? displayChord.inKey
                          ? getKeyColor(displayChord.root)
                          : '#e09f3e'
                        : 'var(--text-muted)',
                    }}
                    title={
                      liveChordMatch
                        ? `Live Chord${sustainPedalDown ? ' (Sustained)' : ''}: ${liveChordMatch.symbol} — ${liveChordMatch.qualityLabel} (${liveChordMatch.romanNumeral})`
                        : activeChordAtPlayhead
                        ? `Chord Identifier: ${activeChordAtPlayhead.symbol} — ${activeChordAtPlayhead.qualityLabel} (${activeChordAtPlayhead.romanNumeral})`
                        : 'Chord Identifier: play a full chord (3+ notes) to identify'
                    }
                  >
                    {displayChord ? displayChord.symbol : 'Chord ID'}
                  </span>
                  {displayChord && (
                    <span className="font-mono text-[9px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {displayChord.romanNumeral}
                    </span>
                  )}
                  {liveChordMatch && sustainPedalDown && (
                    <span
                      className="font-mono text-[8.5px] uppercase tracking-[0.04em] px-1 rounded shrink-0 border"
                      style={{
                        color: 'var(--accent)',
                        borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)',
                        backgroundColor: 'var(--accent-soft)',
                      }}
                    >
                      Sus
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <select
                    value={chordSource}
                    onChange={(e) => setChordSource(e.target.value)}
                    className="rounded border px-1 py-0 text-[9px] font-mono outline-none cursor-pointer max-w-[78px]"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                    title="Chord Identifier source"
                    aria-label="Chord Identifier source"
                  >
                    <option value="all" style={{ backgroundColor: 'var(--bg-surface)' }}>All</option>
                    <option value="midi" style={{ backgroundColor: 'var(--bg-surface)' }}>MIDI</option>
                    <option value="audio" style={{ backgroundColor: 'var(--bg-surface)' }}>Audio</option>
                    {project.tracks
                      .filter((t) => !isPercussionTrack(t))
                      .map((t) => (
                        <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--bg-surface)' }}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  {hasAudioClips && chordSource !== 'midi' && (
                    <button
                      onClick={() => setAudioScanNonce((n) => n + 1)}
                      className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title="Re-scan audio tracks in Chord Identifier"
                      aria-label="Re-scan audio in Chord Identifier"
                    >
                      <RefreshCw size={9.5} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="relative flex-1 min-w-0 overflow-hidden">
              <div
                ref={chordTrackRef}
                className="relative h-full will-change-transform"
                style={{
                  width: timelineWidth,
                  transform: `translate3d(${-scrollLeftRef.current}px, 0, 0)`,
                }}
              >
                {detectedChords.length === 0 ? (
                  <div
                    className="absolute inset-y-0 left-2 flex items-center gap-2 text-[9.5px] font-mono pointer-events-none"
                    style={{ color: liveChordMatch ? 'var(--text-primary)' : 'var(--text-muted)' }}
                  >
                    {liveChordMatch ? (
                      <>
                        <span
                          className="font-semibold"
                          style={{
                            color: liveChordMatch.inKey ? getKeyColor(liveChordMatch.root) : '#e09f3e',
                          }}
                        >
                          {liveChordMatch.symbol}
                        </span>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {liveChordMatch.qualityLabel} · {liveChordMatch.romanNumeral}
                        </span>
                        <span style={{ color: sustainPedalDown ? 'var(--accent)' : 'var(--text-muted)' }}>
                          {sustainPedalDown ? '· Sustain Pedal Hold' : '· Live'}
                        </span>
                      </>
                    ) : (
                      <span>
                        Chord Identifier — play or record full chords (3+ notes) to display them here
                      </span>
                    )}
                  </div>
                ) : (
                  detectedChords.map((chord) => {
                    const left = chord.startBeat * pxPerBeat;
                    const width = Math.max(18, (chord.endBeat - chord.startBeat) * pxPerBeat - 2);
                    const isActive = activeChordAtPlayhead?.id === chord.id;
                    const color = chord.inKey ? getKeyColor(chord.root) : '#e09f3e';
                    const showRoman = width >= 68;
                    return (
                      <button
                        key={chord.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setInspectChordId(chord.id);
                          setInspectChordPos({ x: e.clientX, y: e.clientY });
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          audioEngine.previewChord(chord.voicing);
                        }}
                        className="absolute top-[2px] bottom-[2px] px-1.5 rounded-[3px] border flex items-center justify-between gap-1 overflow-hidden cursor-pointer transition-all hover:brightness-125"
                        style={{
                          left,
                          width,
                          backgroundColor: isActive ? `${color}30` : `${color}16`,
                          borderTopColor: isActive ? color : `${color}48`,
                          borderRightColor: isActive ? color : `${color}48`,
                          borderBottomColor: isActive ? color : `${color}48`,
                          borderLeftColor: color,
                          borderLeftWidth: 2,
                          boxShadow: isActive ? `0 0 8px ${color}33` : 'none',
                        }}
                        title={`${chord.symbol} (${chord.qualityLabel} · ${chord.romanNumeral}) · Click to inspect, double-click to audition`}
                      >
                        <span className="flex items-center gap-1 min-w-0">
                          {chord.source === 'audio' && (
                            <span
                              className="w-1 h-1 rounded-full shrink-0 opacity-80"
                              style={{ backgroundColor: color }}
                              title="Detected from audio"
                            />
                          )}
                          <span
                            className="text-[10px] font-mono font-semibold truncate"
                            style={{ color: isActive ? 'var(--text-primary)' : color }}
                          >
                            {chord.symbol}
                          </span>
                        </span>
                        {showRoman && (
                          <span
                            className="text-[8.5px] font-mono shrink-0 opacity-75"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {chord.romanNumeral}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>
      )}

      {/* Unified Single Vertical Scroll Body: Track Headers + Timeline Lanes (100% locked, zero lag) */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div
          ref={vScrollRef}
          className="h-full overflow-y-auto overflow-x-hidden scrollbar-hidden overscroll-contain"
          style={{ backgroundColor: 'var(--bg-canvas)' }}
        >
          <div
            className="flex items-stretch min-h-full"
            onContextMenu={(e) => openContextMenu(e, { kind: 'empty' })}
          >
            {/* Left Track Headers (moves in lockstep with clip lanes) */}
            {prefs.showTrackHeaders && (
              <div
                onContextMenu={(e) => openContextMenu(e, { kind: 'empty' })}
                className="flex flex-col shrink-0 border-r"
                style={{
                  width: HEADER_WIDTH,
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >

            {visibleTracks.map((track) => {
              const isSelected = track.id === selectedTrackId || selectedTrackIds.includes(track.id);
              const isMultiSelected = selectedTrackIds.length > 1 && selectedTrackIds.includes(track.id);
              const isExpanded = !!expandedTrackIds[track.id];
              const isGroup = track.type === 'group';
              const parentGroup = !isGroup && track.groupId ? groupTrackMap.get(track.groupId) : undefined;
              const childCount = isGroup
                ? project.tracks.filter((tr) => tr.groupId === track.id).length
                : 0;
              const isStereo =
                (track.channelMode ?? (track.type === 'audio' ? 'mono' : 'stereo')) === 'stereo';
              const trackSends: TrackSends = {
                reverb: track.sends?.reverb ?? createDefaultTrackSends().reverb,
                delay: track.sends?.delay ?? createDefaultTrackSends().delay,
              };
              const peak = trackLevels[track.id] || 0;
              const openAutoLanes = getOpenAutoLanes(track.id);
              const isDropBefore =
                trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'before';
              const isDropAfter =
                trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'after';
              const isDropInto =
                trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'into';
              return (
                <div
                  key={track.id}
                  data-track-header={track.id}
                  draggable={Boolean(onMoveTrack) && editingTrackId !== track.id && armedDragTrackId === track.id}
                  onPointerDownCapture={(e) => {
                    const target = e.target as HTMLElement | null;
                    const blocked = Boolean(
                      target?.closest('input, button, select, textarea, [role="slider"], [data-no-track-drag]')
                    );
                    const allow = Boolean(onMoveTrack) && editingTrackId !== track.id && !blocked;
                    e.currentTarget.draggable = allow;
                    setArmedDragTrackId(allow ? track.id : null);
                  }}
                  onMouseDownCapture={(e) => {
                    const target = e.target as HTMLElement | null;
                    const blocked = Boolean(
                      target?.closest('input, button, select, textarea, [role="slider"], [data-no-track-drag]')
                    );
                    const allow = Boolean(onMoveTrack) && editingTrackId !== track.id && !blocked;
                    e.currentTarget.draggable = allow;
                    if (!allow) setArmedDragTrackId(null);
                  }}
                  onDragStart={(e) => {
                    if (!onMoveTrack || armedDragTrackId !== track.id) {
                      e.preventDefault();
                      return;
                    }
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('input, button, select, textarea, [role="slider"], [data-no-track-drag]')) {
                      e.preventDefault();
                      return;
                    }
                    e.dataTransfer.setData('application/x-hexa-track', track.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDraggingTrackId(track.id);
                  }}
                  onDragEnd={(e) => {
                    e.currentTarget.draggable = false;
                    setArmedDragTrackId(null);
                    setDraggingTrackId(null);
                    setTrackDropIndicator(null);
                  }}
                  onClick={(e) => {
                    const isAdditive = e.ctrlKey || e.metaKey;
                    if (isAdditive && onSelectTracks) {
                      const current = selectedTrackIds.length > 0
                        ? selectedTrackIds
                        : selectedTrackId
                        ? [selectedTrackId]
                        : [];
                      const exists = current.includes(track.id);
                      const next = exists
                        ? current.filter((id) => id !== track.id)
                        : [...current, track.id];
                      const safeNext = next.length > 0 ? next : [track.id];
                      onSelectTracks(safeNext, safeNext[safeNext.length - 1]);
                      return;
                    }
                    if (onSelectTracks) {
                      onSelectTracks([track.id], track.id);
                    } else {
                      onSelectTrack(track.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    if (!selectedTrackIds.includes(track.id)) {
                      if (onSelectTracks) onSelectTracks([track.id], track.id);
                      else onSelectTrack(track.id);
                    }
                    openContextMenu(e, { kind: 'track', trackId: track.id });
                  }}
                  onDragOver={(e) => {
                    if (isTrackReorderDrag(e.dataTransfer) && onMoveTrack) {
                      if (draggingTrackId === track.id) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      const pos = getTrackDropPosition(e, track);
                      setTrackDropIndicator({ targetTrackId: track.id, position: pos });
                      return;
                    }
                    if (isSampleDrag(e.dataTransfer)) {
                      e.preventDefault();
                      e.stopPropagation();
                      const preview = buildFileDropPreview('audio', track, playheadBeat);
                      e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                      setDragOverTrackId(track.id);
                      setFileDropPreview(preview);
                      return;
                    }
                    const vstKind = classifyVstDrag(e.dataTransfer);
                    if (vstKind) {
                      e.preventDefault();
                      e.stopPropagation();
                      const preview = buildVstDropPreview(vstKind, track, playheadBeat);
                      e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                      setDragOverTrackId(track.id);
                      setFileDropPreview(preview);
                      return;
                    }
                    const kind = classifyDragTransfer(e.dataTransfer);
                    if (kind === 'none') return;
                    e.preventDefault();
                    e.stopPropagation();
                    const preview = buildFileDropPreview(kind, track, playheadBeat);
                    e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                    setDragOverTrackId(track.id);
                    setFileDropPreview(preview);
                  }}
                  onDrop={(e) => {
                    const draggedId = e.dataTransfer.getData('application/x-hexa-track') || draggingTrackId;
                    if (draggedId && onMoveTrack) {
                      e.preventDefault();
                      e.stopPropagation();
                      const pos = getTrackDropPosition(e, track);
                      if (draggedId !== track.id) {
                        onMoveTrack(draggedId, track.id, pos);
                      }
                      setDraggingTrackId(null);
                      setTrackDropIndicator(null);
                      return;
                    }
                    handleFileDropOnTarget(e, track, playheadBeat);
                  }}
                  className="group relative flex flex-col justify-between shrink-0 border-b transition-[height,background-color,box-shadow] duration-150 cursor-pointer overflow-hidden"
                  style={{
                    height: getTrackHeight(track.id),
                    opacity: draggingTrackId === track.id ? 0.5 : 1,
                    backgroundColor: isDropInto
                      ? `color-mix(in srgb, ${track.color} 26%, var(--bg-elevated))`
                      : fileDropPreview?.targetTrackId === track.id
                      ? fileDropPreview.valid
                        ? 'var(--accent-soft)'
                        : 'rgba(239,75,83,0.12)'
                      : isGroup
                      ? isSelected
                        ? `color-mix(in srgb, ${track.color} 18%, var(--bg-elevated))`
                        : `color-mix(in srgb, ${track.color} 10%, var(--bg-surface))`
                      : isMultiSelected
                      ? 'color-mix(in srgb, var(--accent) 14%, var(--bg-elevated))'
                      : isSelected
                      ? 'var(--bg-elevated)'
                      : 'var(--bg-surface)',
                    borderColor: isExpanded || openAutoLanes.length > 0 ? 'var(--border-strong)' : 'var(--border-subtle)',
                    boxShadow: isDropInto
                      ? `inset 0 0 0 1.5px ${track.color}`
                      : fileDropPreview?.targetTrackId === track.id
                      ? fileDropPreview.valid
                        ? 'inset 0 0 0 1.5px var(--accent)'
                        : 'inset 0 0 0 1.5px rgba(239,75,83,0.7)'
                      : isMultiSelected
                      ? 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 65%, transparent)'
                      : track.armed
                      ? 'inset 3px 0 0 var(--rec-color)'
                      : parentGroup
                      ? `inset 3px 0 0 ${parentGroup.color}${isSelected ? '' : '99'}`
                      : isSelected
                      ? 'inset 2px 0 0 var(--accent)'
                      : 'none',
                  }}
                >
                  {/* Track Drag Reorder Indicator Lines */}
                  {isDropBefore && (
                    <div
                      className="absolute inset-x-0 top-0 h-[2.5px] z-30 pointer-events-none"
                      style={{ backgroundColor: 'var(--accent)', boxShadow: '0 0 6px var(--accent)' }}
                    />
                  )}
                  {isDropAfter && (
                    <div
                      className="absolute inset-x-0 bottom-0 h-[2.5px] z-30 pointer-events-none"
                      style={{ backgroundColor: 'var(--accent)', boxShadow: '0 0 6px var(--accent)' }}
                    />
                  )}
                  {isDropInto && (
                    <div
                      className="absolute right-2 top-1 px-1.5 py-0.5 rounded text-[9px] font-semibold pointer-events-none z-30"
                      style={{ backgroundColor: track.color, color: '#0d1014' }}
                    >
                      Drop in group
                    </div>
                  )}
                  {fileDropPreview?.targetTrackId === track.id &&
                    (fileDropPreview.kind === 'vst-inst' || fileDropPreview.kind === 'vst-fx') && (
                      <div
                        className="absolute right-2 bottom-1 px-1.5 py-0.5 rounded text-[9px] font-semibold pointer-events-none z-30 border shadow-sm"
                        style={{
                          backgroundColor: fileDropPreview.valid ? 'var(--bg-elevated)' : 'rgba(42,16,20,0.94)',
                          borderColor: fileDropPreview.valid ? 'var(--accent)' : 'rgba(239,75,83,0.85)',
                          color: fileDropPreview.valid ? 'var(--accent)' : '#ff9ca2',
                        }}
                      >
                        {fileDropPreview.valid
                          ? fileDropPreview.kind === 'vst-inst'
                            ? 'Drop VSTi'
                            : 'Drop FX VST'
                          : fileDropPreview.label}
                      </div>
                    )}

                  {/* Main Compact Header Section */}
                  <div
                    className="flex flex-col justify-between py-1.5 shrink-0"
                    style={{
                      height: rowHeight - 2,
                      paddingLeft: parentGroup ? 16 : 6,
                      paddingRight: 10,
                    }}
                  >
                    {/* Top row: Drag grip + Expand chevron + Color dot + Track name + Actions */}
                    <div className="flex items-center justify-between gap-1 min-w-0">
                      <div className="flex items-center gap-1 min-w-0 flex-1">
                        {onMoveTrack && (
                          <span
                            className="shrink-0 opacity-30 group-hover:opacity-80 cursor-grab active:cursor-grabbing transition-opacity"
                            style={{ color: 'var(--text-muted)' }}
                            title="Drag track to reorder or drop onto a group"
                          >
                            <GripVertical size={11} />
                          </span>
                        )}
                        {isGroup ? (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateTrack(track.id, { collapsed: !track.collapsed });
                            }}
                            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 transition-transform"
                            style={{
                              color: track.color,
                              transform: track.collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                            }}
                            title={track.collapsed ? 'Expand group tracks' : 'Collapse group tracks'}
                            aria-label={track.collapsed ? `Expand ${track.name}` : `Collapse ${track.name}`}
                          >
                            <ChevronDown size={12} />
                          </button>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackExpanded(track.id);
                            }}
                            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 transition-transform"
                            style={{
                              color: isExpanded ? 'var(--accent)' : 'var(--text-muted)',
                              transform: isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                            }}
                            title={isExpanded ? 'Collapse track options' : 'Expand track options'}
                            aria-label={isExpanded ? `Collapse ${track.name}` : `Expand ${track.name}`}
                            aria-expanded={isExpanded}
                          >
                            <ChevronDown size={12} />
                          </button>
                        )}
                        {isGroup ? (
                          <Layers size={12} className="shrink-0" style={{ color: track.color }} />
                        ) : (
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: track.color }}
                          />
                        )}
                      {editingTrackId === track.id ? (
                        <input
                          autoFocus
                          value={trackNameDraft}
                          onChange={(e) => setTrackNameDraft(e.target.value)}
                          onBlur={() => {
                            if (trackNameDraft.trim()) {
                              onUpdateTrack(track.id, { name: trackNameDraft.trim() });
                            }
                            setEditingTrackId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (trackNameDraft.trim()) {
                                onUpdateTrack(track.id, { name: trackNameDraft.trim() });
                              }
                              setEditingTrackId(null);
                            }
                            if (e.key === 'Escape') setEditingTrackId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="text-[12px] font-medium px-1 rounded border w-full outline-none"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            borderColor: 'var(--accent)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setTrackNameDraft(track.name);
                            setEditingTrackId(track.id);
                          }}
                          className="text-[12px] font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                          title="Double-click to rename"
                        >
                          {track.name}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrackAutomation(track.id);
                        }}
                        className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        title={openAutoLanes.length > 0 ? 'Hide automation lanes' : 'Show automation lanes'}
                        aria-label={`Toggle automation for ${track.name}`}
                        style={{
                          color: openAutoLanes.length > 0
                            ? 'var(--accent)'
                            : (track.automation?.some((l) => l.points.length > 0) ? '#e09f3e' : 'var(--text-muted)'),
                        }}
                      >
                        <Activity size={11} />
                      </button>
                      {track.type === 'audio' && (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerAudioUpload(track.id);
                            }}
                            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                            title="Import audio to this track"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Upload size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Bottom row: Controls + Volume + Meter */}
                  <div className="flex items-center gap-1.5 mt-1">
                    {/* Arm button for audio/MIDI */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { armed: !track.armed });
                      }}
                      className="w-5 h-5 flex items-center justify-center rounded text-[10px] font-bold border transition-colors cursor-pointer shrink-0"
                      title={track.type === 'audio' ? 'Arm for mic recording' : 'Arm MIDI input'}
                      style={{
                        backgroundColor: track.armed ? 'var(--rec-color)' : 'var(--bg-sunken)',
                        borderColor: track.armed ? 'var(--rec-color)' : 'var(--border-subtle)',
                        color: track.armed ? '#ffffff' : 'var(--text-muted)',
                      }}
                    >
                      {track.type === 'audio' ? <Mic size={10} /> : 'R'}
                    </button>

                    {/* Input monitor toggle for audio tracks */}
                    {track.type === 'audio' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateTrack(track.id, { monitor: !track.monitor });
                        }}
                        className="w-5 h-5 flex items-center justify-center rounded border transition-colors cursor-pointer shrink-0"
                        title="Input monitor"
                        style={{
                          backgroundColor: track.monitor ? 'var(--accent-soft)' : 'var(--bg-sunken)',
                          borderColor: track.monitor ? 'var(--accent)' : 'var(--border-subtle)',
                          color: track.monitor ? 'var(--accent)' : 'var(--text-muted)',
                        }}
                      >
                        <Headphones size={10} />
                      </button>
                    )}

                    {/* Mute */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { muted: !track.muted });
                      }}
                      className="w-5 h-5 flex items-center justify-center rounded text-[10px] font-bold border transition-colors cursor-pointer shrink-0"
                      title="Mute track"
                      style={{
                        backgroundColor: track.muted ? 'var(--mute-color)' : 'var(--bg-sunken)',
                        borderColor: track.muted ? 'var(--mute-color)' : 'var(--border-subtle)',
                        color: track.muted ? '#ffffff' : 'var(--text-secondary)',
                      }}
                    >
                      M
                    </button>

                    {/* Solo */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { solo: !track.solo });
                      }}
                      className="w-5 h-5 flex items-center justify-center rounded text-[10px] font-bold border transition-colors cursor-pointer shrink-0"
                      title="Solo track"
                      style={{
                        backgroundColor: track.solo ? 'var(--solo-color)' : 'var(--bg-sunken)',
                        borderColor: track.solo ? 'var(--solo-color)' : 'var(--border-subtle)',
                        color: track.solo ? '#161412' : 'var(--text-secondary)',
                      }}
                    >
                      S
                    </button>

                    <div className="flex items-center gap-1 flex-1 min-w-0 ml-0.5">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateTrack(track.id, { muted: !track.muted });
                        }}
                        className="shrink-0 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                        aria-label={track.muted ? 'Unmute' : 'Mute'}
                      >
                        {track.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1.2}
                        step={0.01}
                        value={track.volume}
                        draggable={false}
                        data-no-track-drag="true"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setArmedDragTrackId(null);
                        }}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setArmedDragTrackId(null);
                        }}
                        onDragStart={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => e.stopPropagation()}
                        onContextMenu={(e) => {
                          if (!onRequestAddAutomation) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onRequestAddAutomation(track.id, 'volume', Math.max(0, Math.min(1, track.volume / 1.25)));
                        }}
                        onChange={(e) =>
                          onUpdateTrack(track.id, { volume: parseFloat(e.target.value) })
                        }
                        className="daw-slider flex-1 min-w-0"
                        aria-label={`${track.name} volume`}
                        title="Volume (right-click to add automation)"
                      />
                    </div>
                  </div>

                    {/* Subtle horizontal peak meter along bottom of compact area */}
                    {(prefs.density !== 'compact' || isExpanded) && (
                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <span
                          className="text-[10px] truncate"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {isGroup
                            ? `Group · ${childCount} ${childCount === 1 ? 'track' : 'tracks'}`
                            : isRecording && liveTake?.trackId === track.id
                            ? track.type === 'audio'
                              ? 'Recording input...'
                              : 'Recording live take...'
                            : track.type === 'audio'
                            ? track.armed
                              ? 'Audio · Armed'
                              : 'Audio Track'
                            : track.instrument.presetName}
                        </span>
                        <LevelMeter
                          source={{
                            kind: 'track',
                            trackId: track.id,
                            muted: track.muted,
                            includeInput: track.type === 'audio' && track.armed,
                          }}
                          mode={isStereo ? 'stereo' : 'mono'}
                          orientation="horizontal"
                          thickness={isStereo ? 3.5 : 6}
                          length={68}
                        />
                      </div>
                    )}
                  </div>

                  {/* Expanded Track Options Drawer */}
                  {isExpanded && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex flex-col justify-between gap-1.5 mt-1.5 pt-2 pb-1 px-2 rounded border flex-1 min-h-0"
                      style={{
                        backgroundColor: 'var(--bg-sunken)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      {/* Row 1: Pan slider + dB readout + ST/MO toggle */}
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[9px] w-6 shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {Math.abs(track.pan) < 0.03
                            ? 'C'
                            : track.pan < 0
                            ? `L${Math.round(-track.pan * 100)}`
                            : `R${Math.round(track.pan * 100)}`}
                        </span>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={track.pan}
                          draggable={false}
                          data-no-track-drag="true"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setArmedDragTrackId(null);
                          }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setArmedDragTrackId(null);
                          }}
                          onDragStart={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onChange={(e) => onUpdateTrack(track.id, { pan: parseFloat(e.target.value) })}
                          onDoubleClick={() => onUpdateTrack(track.id, { pan: 0 })}
                          onContextMenu={(e) => {
                            if (!onRequestAddAutomation) return;
                            e.preventDefault();
                            e.stopPropagation();
                            onRequestAddAutomation(track.id, 'pan', Math.max(0, Math.min(1, (track.pan + 1) * 0.5)));
                          }}
                          className="daw-slider flex-1 min-w-0"
                          aria-label={`${track.name} pan`}
                          title="Pan (double-click to center, right-click to automate)"
                        />
                        <button
                          onClick={() => onUpdateTrack(track.id, { volume: 1.0 })}
                          className="font-mono text-[9px] tabular-nums hover:underline cursor-pointer shrink-0 w-11 text-right"
                          style={{ color: 'var(--text-secondary)' }}
                          title="Click to reset volume to 0 dB"
                        >
                          {gainToDb(track.volume)}dB
                        </button>
                        <button
                          onClick={() =>
                            onUpdateTrack(track.id, { channelMode: isStereo ? 'mono' : 'stereo' })
                          }
                          className="px-1 py-0.5 rounded-[2px] border font-mono text-[8px] font-semibold cursor-pointer shrink-0"
                          style={{
                            borderColor: 'var(--border-strong)',
                            backgroundColor: 'var(--bg-surface)',
                            color: isStereo ? 'var(--text-primary)' : 'var(--text-muted)',
                          }}
                          title="Toggle Stereo / Mono meter"
                        >
                          {isStereo ? 'ST' : 'MO'}
                        </button>
                      </div>

                      {/* Row 2: Reverb & Delay Sends */}
                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1 flex-1 min-w-0">
                          <button
                            onClick={() =>
                              updateTrackSend(track, 'reverb', { enabled: !trackSends.reverb.enabled })
                            }
                            className="w-4 h-4 shrink-0 rounded-[2px] font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer"
                            style={{
                              backgroundColor: trackSends.reverb.enabled ? '#8b7be8' : 'transparent',
                              borderColor: trackSends.reverb.enabled ? '#8b7be8' : 'var(--border-strong)',
                              color: trackSends.reverb.enabled ? '#fff' : 'var(--text-muted)',
                            }}
                            title="Toggle Reverb send"
                          >
                            R
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={trackSends.reverb.amount}
                            onChange={(e) =>
                              updateTrackSend(track, 'reverb', { amount: parseFloat(e.target.value) })
                            }
                            className="daw-slider flex-1 min-w-0"
                            style={{ opacity: trackSends.reverb.enabled ? 1 : 0.42 }}
                            aria-label={`${track.name} Reverb send`}
                          />
                        </div>

                        <div className="flex items-center gap-1 flex-1 min-w-0">
                          <button
                            onClick={() =>
                              updateTrackSend(track, 'delay', { enabled: !trackSends.delay.enabled })
                            }
                            className="w-4 h-4 shrink-0 rounded-[2px] font-mono text-[9px] font-bold flex items-center justify-center border cursor-pointer"
                            style={{
                              backgroundColor: trackSends.delay.enabled ? '#32a8c2' : 'transparent',
                              borderColor: trackSends.delay.enabled ? '#32a8c2' : 'var(--border-strong)',
                              color: trackSends.delay.enabled ? '#fff' : 'var(--text-muted)',
                            }}
                            title="Toggle Delay send"
                          >
                            D
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={trackSends.delay.amount}
                            onChange={(e) =>
                              updateTrackSend(track, 'delay', { amount: parseFloat(e.target.value) })
                            }
                            className="daw-slider flex-1 min-w-0"
                            style={{ opacity: trackSends.delay.enabled ? 1 : 0.42 }}
                            aria-label={`${track.name} Delay send`}
                          />
                        </div>
                      </div>

                      {/* Row 3: Bus Input & Output Audio Routing */}
                      <div className="flex items-center gap-1">
                        {!isGroup && (
                          <select
                            value={track.inputBus || 'default'}
                            onChange={(e) => onUpdateTrack(track.id, { inputBus: e.target.value })}
                            className="flex-1 min-w-0 rounded-[3px] border px-1 py-0.5 font-mono text-[8.5px] outline-none cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                            title="Track input bus"
                            aria-label={`Input bus for ${track.name}`}
                          >
                            <option value="default" style={{ backgroundColor: 'var(--bg-surface)' }}>
                              In: {track.type === 'audio' ? 'Default Mic' : 'All MIDI'}
                            </option>
                            {track.type === 'audio' ? (
                              <>
                                <option value="in-1" style={{ backgroundColor: 'var(--bg-surface)' }}>In 1 (Mono)</option>
                                <option value="in-2" style={{ backgroundColor: 'var(--bg-surface)' }}>In 2 (Mono)</option>
                                <option value="in-1-2" style={{ backgroundColor: 'var(--bg-surface)' }}>In 1-2 (Stereo)</option>
                              </>
                            ) : (
                              <option value="midi-all" style={{ backgroundColor: 'var(--bg-surface)' }}>In: USB MIDI</option>
                            )}
                            {project.tracks
                              .filter((tr) => tr.id !== track.id)
                              .map((tr) => (
                                <option key={tr.id} value={`track:${tr.id}`} style={{ backgroundColor: 'var(--bg-surface)' }}>
                                  Rec: {tr.name}
                                </option>
                              ))}
                          </select>
                        )}
                        <select
                          value={getTrackPrimaryOutputTarget(track)}
                          onChange={(e) => {
                            const nextVal = e.target.value || 'master';
                            const destTrack = project.tracks.find((tr) => tr.id === nextVal);
                            onUpdateTrack(track.id, {
                              outputTarget: nextVal,
                              groupId: destTrack?.type === 'group' ? destTrack.id : null,
                            });
                          }}
                          className="flex-1 min-w-0 rounded-[3px] border px-1 py-0.5 font-mono text-[8.5px] outline-none cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                          title="Track output destination"
                          aria-label={`Output routing for ${track.name}`}
                        >
                          <option value="master" style={{ backgroundColor: 'var(--bg-surface)' }}>Out: Master</option>
                          {project.tracks
                            .filter(
                              (dest) =>
                                dest.id !== track.id && !wouldCreateRoutingCycle(project.tracks, track.id, dest.id)
                            )
                            .map((dest) => (
                              <option key={dest.id} value={dest.id} style={{ backgroundColor: 'var(--bg-surface)' }}>
                                → {dest.name}{dest.type === 'group' ? ' (Bus)' : ''}
                              </option>
                            ))}
                        </select>
                      </div>

                      {/* Row 4: Track Color Swatches + Quick Action */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {TRACK_COLORS.slice(0, 6).map((c) => (
                            <button
                              key={c}
                              onClick={() => onUpdateTrack(track.id, { color: c })}
                              className="w-3 h-3 rounded-full cursor-pointer transition-transform hover:scale-110"
                              style={{
                                backgroundColor: c,
                                outline: track.color === c ? '1.5px solid var(--text-primary)' : 'none',
                                outlineOffset: 1,
                              }}
                              title="Change track color"
                              aria-label={`Set ${track.name} color`}
                            />
                          ))}
                        </div>
                        {track.type === 'audio' ? (
                          <button
                            onClick={() => triggerAudioUpload(track.id)}
                            className="px-1.5 py-0.5 rounded border text-[9px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              backgroundColor: 'var(--bg-surface)',
                            }}
                          >
                            Import
                          </button>
                        ) : (
                          <button
                            onClick={() => onAddClip(track.id, Math.floor(playheadBeat / beatsPerBar) * beatsPerBar, beatsPerBar)}
                            className="px-1.5 py-0.5 rounded border text-[9px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              backgroundColor: 'var(--bg-surface)',
                            }}
                          >
                            + Clip
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Stacked Multi-Lane Track Automation Headers */}
                  {openAutoLanes.map((param, laneIdx) => {
                    const lane = getOrInitAutomationLane(track, param);
                    const defNorm = getTrackParamDefaultNorm(track, param);
                    const liveNorm = evaluateAutomationLane(lane, playheadBeat);
                    const meta = getAutomationParamMeta(param);
                    const activeColor = meta.color;
                    const canAddMoreLane = openAutoLanes.length < AUTOMATION_PARAMS.length;
                    return (
                      <div
                        key={param}
                        onClick={(e) => e.stopPropagation()}
                        className="flex flex-col justify-center gap-1 px-2 border-t shrink-0"
                        style={{
                          height: AUTO_LANE_HEIGHT,
                          backgroundColor: 'color-mix(in srgb, var(--bg-sunken) 85%, var(--bg-surface))',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() =>
                              onUpdateAutomation?.(track.id, { ...lane, enabled: !lane.enabled })
                            }
                            className="w-2.5 h-2.5 rounded-full border shrink-0 cursor-pointer"
                            style={{
                              backgroundColor: lane.enabled ? activeColor : 'transparent',
                              borderColor: activeColor,
                            }}
                            title={lane.enabled ? 'Bypass automation lane' : 'Enable automation lane'}
                          />
                          <select
                            value={param}
                            onChange={(e) =>
                              replaceAutomationLaneParam(
                                track.id,
                                laneIdx,
                                e.target.value as AutomationParamId
                              )
                            }
                            className="flex-1 min-w-0 rounded border px-1 py-0.5 text-[10px] font-medium outline-none cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                            aria-label={`${track.name} automation parameter ${laneIdx + 1}`}
                          >
                            {AUTOMATION_CATEGORIES.map((cat) => (
                              <optgroup key={cat} label={cat} style={{ backgroundColor: 'var(--bg-surface)' }}>
                                {AUTOMATION_PARAMS.filter((p) => p.category === cat).map((p) => {
                                  const hasPts = (track.automation || []).some(
                                    (l) => l.param === p.id && l.points.length > 0
                                  );
                                  const usedElsewhere = openAutoLanes.includes(p.id) && p.id !== param;
                                  return (
                                    <option
                                      key={p.id}
                                      value={p.id}
                                      disabled={usedElsewhere}
                                      style={{ backgroundColor: 'var(--bg-surface)' }}
                                    >
                                      {p.label}{hasPts ? ' •' : ''}
                                    </option>
                                  );
                                })}
                              </optgroup>
                            ))}
                          </select>
                          {laneIdx === openAutoLanes.length - 1 && canAddMoreLane && (
                            <button
                              onClick={() => addAutomationLane(track.id)}
                              className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                              style={{ color: 'var(--accent)' }}
                              title="Add another automation lane"
                              aria-label={`Add automation lane to ${track.name}`}
                            >
                              <Plus size={11} />
                            </button>
                          )}
                          <button
                            onClick={() => closeAutomationLane(track.id, param)}
                            className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                            title="Hide this automation lane"
                            aria-label={`Hide ${meta.label} lane`}
                          >
                            <X size={10} />
                          </button>
                        </div>
                        <div className="flex items-center justify-between text-[9.5px] font-mono">
                          <span style={{ color: lane.enabled && liveNorm !== null ? activeColor : 'var(--text-muted)' }}>
                            {formatAutoValue(param, liveNorm ?? defNorm)}
                          </span>
                          {lane.points.length > 0 && (
                            <button
                              onClick={() =>
                                onUpdateAutomation?.(track.id, { ...lane, points: [] })
                              }
                              className="text-[9px] hover:underline cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                              title="Clear all points in this lane"
                            >
                              Clear ({lane.points.length})
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Ghost New-Track Header Preview when dragging audio/MIDI file onto empty area */}
            {fileDropPreview &&
              fileDropPreview.targetTrackId === null &&
              fileDropPreview.kind !== 'vst-inst' &&
              fileDropPreview.kind !== 'vst-fx' && (
              <div
                onDragOver={(e) => {
                  const kind = classifyDragTransfer(e.dataTransfer);
                  if (kind === 'none') return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'copy';
                  setDragOverTrackId(null);
                  setFileDropPreview(buildFileDropPreview(kind, null, playheadBeat));
                }}
                onDrop={(e) => handleFileDropOnTarget(e, null, playheadBeat)}
                className="flex items-center gap-2 px-3 shrink-0 border-b border-dashed"
                style={{
                  height: rowHeight,
                  borderColor:
                    fileDropPreview.createTrackType === 'audio' ? '#e06a5a' : 'var(--accent)',
                  backgroundColor:
                    fileDropPreview.createTrackType === 'audio'
                      ? 'rgba(224,106,90,0.14)'
                      : 'var(--accent-soft)',
                  color:
                    fileDropPreview.createTrackType === 'audio' ? '#f08a7c' : 'var(--accent)',
                }}
              >
                {fileDropPreview.createTrackType === 'audio' ? (
                  <AudioWaveform size={14} className="shrink-0" />
                ) : (
                  <Music2 size={14} className="shrink-0" />
                )}
                <div className="flex flex-col min-w-0">
                  <span className="text-[11px] font-semibold truncate">
                    {fileDropPreview.label}
                  </span>
                  <span className="text-[9.5px] opacity-80 truncate" style={{ color: 'var(--text-secondary)' }}>
                    Drop to create &amp; insert
                  </span>
                </div>
              </div>
            )}

            {/* Drop zone below track list: move track to end & ungroup */}
            <div
              onDragOver={(e) => {
                if (!isTrackReorderDrag(e.dataTransfer) || !onMoveTrack) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                setTrackDropIndicator({ targetTrackId: null, position: 'after' });
              }}
              onDrop={(e) => {
                const draggedId = e.dataTransfer.getData('application/x-hexa-track') || draggingTrackId;
                if (draggedId && onMoveTrack) {
                  e.preventDefault();
                  e.stopPropagation();
                  onMoveTrack(draggedId, null, 'after');
                  setDraggingTrackId(null);
                  setTrackDropIndicator(null);
                }
              }}
              className="flex shrink-0 border-b transition-colors"
              style={{
                borderColor:
                  trackDropIndicator?.targetTrackId === null ? 'var(--accent)' : 'var(--border-subtle)',
                backgroundColor:
                  trackDropIndicator?.targetTrackId === null ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <button
                onClick={() => (onRequestAddTrack ? onRequestAddTrack() : onAddTrack('midi', 'poly-synth'))}
                className="flex-1 flex items-center justify-center gap-1 h-10 text-[11.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <Plus size={13} />
                <span>New Track</span>
              </button>
              {onAddGroupTrack && (
                <button
                  onClick={() => onAddGroupTrack()}
                  className="flex items-center justify-center gap-1 px-2.5 h-10 text-[11px] font-medium border-l hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                  title="Create a new Group Bus track to group tracks and add shared FX"
                >
                  <Layers size={12} style={{ color: 'var(--accent)' }} />
                  <span>Group</span>
                </button>
              )}
            </div>

            {/* Empty header area below tracks: click to deselect, drop to create new track */}
            <div
              onClick={() => onSelectTrack(null)}
              onDragOver={(e) => {
                if (isSampleDrag(e.dataTransfer)) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'copy';
                  setDragOverTrackId(null);
                  setFileDropPreview(buildFileDropPreview('audio', null, playheadBeat));
                  return;
                }
                const vstKind = classifyVstDrag(e.dataTransfer);
                if (vstKind) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'none';
                  setDragOverTrackId(null);
                  setFileDropPreview(buildVstDropPreview(vstKind, null, playheadBeat));
                  return;
                }
                const kind = classifyDragTransfer(e.dataTransfer);
                if (kind === 'none') return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                setDragOverTrackId(null);
                setFileDropPreview(buildFileDropPreview(kind, null, playheadBeat));
              }}
              onDrop={(e) => handleFileDropOnTarget(e, null, playheadBeat)}
              className="flex-1 min-h-[56px]"
              title="Click empty space to deselect track, or drop an audio/MIDI file here to create a new track"
            >
              {visibleTracks.length === 0 && (
                <div className="flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-muted)] gap-2 select-none">
                  <p className="font-medium text-[var(--text-secondary)]">No tracks yet</p>
                  <p className="text-[10px] max-w-[150px] opacity-75">
                    Click + above or drop an audio / MIDI file here to start.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

            {/* Right Timeline Lanes Viewport (GPU-translated horizontally, zero vertical desync) */}
            <div
              ref={lanesViewportRef}
              onMouseDown={startMiddlePan}
              onAuxClick={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                onSelectTrack(null);
                startScrubAt(e, e.currentTarget);
              }}
              onDragEnter={(e) => {
                const kind = classifyDragTransfer(e.dataTransfer);
                if (kind === 'none') return;
                fileDragDepthRef.current++;
              }}
              onDragOver={(e) => {
                const activeSnap = e.altKey ? 0 : prefs.snapBeats;
                if (isSampleDrag(e.dataTransfer)) {
                  e.preventDefault();
                  const rawBeat = beatFromClientX(e.clientX);
                  const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                  e.dataTransfer.dropEffect = 'copy';
                  setDragOverTrackId(null);
                  setFileDropPreview(buildFileDropPreview('audio', null, beat));
                  return;
                }
                const vstKind = classifyVstDrag(e.dataTransfer);
                if (vstKind) {
                  e.preventDefault();
                  const rawBeat = beatFromClientX(e.clientX);
                  const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                  e.dataTransfer.dropEffect = 'none';
                  setDragOverTrackId(null);
                  setFileDropPreview(buildVstDropPreview(vstKind, null, beat));
                  return;
                }
                const kind = classifyDragTransfer(e.dataTransfer);
                if (kind === 'none') return;
                e.preventDefault();
                const rawBeat = beatFromClientX(e.clientX);
                const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                e.dataTransfer.dropEffect = 'copy';
                setDragOverTrackId(null);
                setFileDropPreview(buildFileDropPreview(kind, null, beat));
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  fileDragDepthRef.current = 0;
                  setDragOverTrackId(null);
                  setFileDropPreview(null);
                }
              }}
              onDrop={(e) => {
                const activeSnap = e.altKey ? 0 : prefs.snapBeats;
                const rawBeat = beatFromClientX(e.clientX);
                const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                handleFileDropOnTarget(e, null, beat);
              }}
              className="relative flex flex-col flex-1 min-w-0 overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                cursor: isMiddlePanning ? 'grabbing' : undefined,
              }}
            >
              <div
                ref={lanesTrackRef}
                className="relative flex flex-col flex-1 will-change-transform"
                style={{
                  width: timelineWidth,
                  minWidth: '100%',
                  transform: `translate3d(${-scrollLeftRef.current}px, 0, 0)`,
                }}
              >
                {/* Track Lanes */}
                <div className="relative flex-1" style={{ minHeight: visibleTracks.length === 0 ? 220 : undefined }}>
              {/* Background Vertical Grid Lines (follows active snap mode & visibility preference) */}
              {prefs.showWaveformGrid && (prefs.gridLineOpacity ?? 1) > 0 && (() => {
                const barPx = beatsPerBar * pxPerBeat;
                const snapVal = prefs.snapBeats;
                const layers: string[] = [];

                // Always draw bar lines
                layers.push(
                  `repeating-linear-gradient(to right, var(--grid-bar) 0px, var(--grid-bar) 1px, transparent 1px, transparent ${barPx}px)`
                );

                // Draw beat lines when snap is Beat or finer (or Off), and spacing is readable
                if ((snapVal === 0 || snapVal < beatsPerBar) && pxPerBeat >= 18) {
                  layers.push(
                    `repeating-linear-gradient(to right, var(--grid-beat) 0px, var(--grid-beat) 1px, transparent 1px, transparent ${pxPerBeat}px)`
                  );
                }

                // Draw active snap subdivision lines (1/8, 1/16, 1/32, 1/64, 1/128)
                if (snapVal > 0 && snapVal < 1) {
                  const subPx = snapVal * pxPerBeat;
                  if (subPx >= 3) {
                    layers.push(
                      `repeating-linear-gradient(to right, var(--grid-sub) 0px, var(--grid-sub) 1px, transparent 1px, transparent ${subPx}px)`
                    );
                  }
                }

                return (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      backgroundImage: layers.join(', '),
                      opacity: Math.max(0, Math.min(1, prefs.gridLineOpacity ?? 1)),
                    }}
                  />
                );
              })()}

              {/* Lanes & Clips */}
              {visibleTracks.map((track) => {
                const isGroup = track.type === 'group';
                const isSelectedTrack = track.id === selectedTrackId;
                const isDragTarget = dragOverTrackId === track.id;
                const isClipDropHover = dragPreview?.targetTrackId === track.id;
                const isClipCompatible = dragPreview ? !isGroup && track.type === dragPreview.clipType : false;
                return (
                  <div
                    key={track.id}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      const beat = Math.max(0, beatFromClientX(e.clientX));
                      const coords = timelineCoordsFromClient(e.clientX, e.clientY);
                      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                      dragStateRef.current = {
                        mode: 'marquee',
                        trackId: track.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        startTimelineX: coords.x,
                        startTimelineY: coords.y,
                        additive,
                        baseClipIds: selectedClipIds.length > 0 ? [...selectedClipIds] : selectedClipId ? [selectedClipId] : [],
                        originBeat: beat,
                        moved: false,
                      };
                    }}
                    onContextMenu={(e) => {
                      const rawBeat = beatFromClientX(e.clientX);
                      const beat = Math.max(0, prefs.snapBeats > 0 ? snapValue(rawBeat, prefs.snapBeats) : rawBeat);
                      onSelectTrack(track.id);
                      onSelectClip(track.id, null);
                      openContextMenu(e, { kind: 'empty', trackId: track.id, beat });
                    }}
                    onDoubleClick={(e) => {
                      if (track.type === 'audio' || isGroup) return;
                      const rawBeat = beatFromClientX(e.clientX);
                      const beat = Math.max(0, prefs.snapBeats > 0 ? snapValue(rawBeat, prefs.snapBeats) : rawBeat);
                      onAddClip(track.id, beat, beatsPerBar);
                    }}
                    onDragOver={(e) => {
                      const activeSnap = e.altKey ? 0 : prefs.snapBeats;
                      if (isSampleDrag(e.dataTransfer)) {
                        e.preventDefault();
                        e.stopPropagation();
                        const rawBeat = beatFromClientX(e.clientX);
                        const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                        const preview = buildFileDropPreview('audio', track, beat);
                        e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                        setDragOverTrackId(track.id);
                        setFileDropPreview(preview);
                        return;
                      }
                      const vstKind = classifyVstDrag(e.dataTransfer);
                      if (vstKind) {
                        e.preventDefault();
                        e.stopPropagation();
                        const rawBeat = beatFromClientX(e.clientX);
                        const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                        const preview = buildVstDropPreview(vstKind, track, beat);
                        e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                        setDragOverTrackId(track.id);
                        setFileDropPreview(preview);
                        return;
                      }
                      const kind = classifyDragTransfer(e.dataTransfer);
                      if (kind === 'none') return;
                      e.preventDefault();
                      e.stopPropagation();
                      const rawBeat = beatFromClientX(e.clientX);
                      const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                      const preview = buildFileDropPreview(kind, track, beat);
                      e.dataTransfer.dropEffect = preview.valid ? 'copy' : 'none';
                      setDragOverTrackId(track.id);
                      setFileDropPreview(preview);
                    }}
                    onDrop={(e) => {
                      const activeSnap = e.altKey ? 0 : prefs.snapBeats;
                      const rawBeat = beatFromClientX(e.clientX);
                      const beat = Math.max(0, activeSnap > 0 ? snapValue(rawBeat, activeSnap) : rawBeat);
                      handleFileDropOnTarget(e, track, beat);
                    }}
                    className="relative flex flex-col border-b transition-[height,background-color,box-shadow] duration-150"
                    style={{
                      height: getTrackHeight(track.id),
                      borderColor: expandedTrackIds[track.id] || getOpenAutoLanes(track.id).length > 0 ? 'var(--border-strong)' : 'var(--border-subtle)',
                      backgroundColor:
                        fileDropPreview?.targetTrackId === track.id
                          ? fileDropPreview.valid
                            ? 'var(--accent-soft)'
                            : 'rgba(239,75,83,0.10)'
                          : isDragTarget
                          ? 'var(--accent-soft)'
                          : isClipDropHover && isClipCompatible
                          ? 'var(--accent-soft)'
                          : isClipDropHover && !isClipCompatible
                          ? 'rgba(239,75,83,0.08)'
                          : dragPreview && !isClipCompatible
                          ? 'rgba(0,0,0,0.14)'
                          : isSelectedTrack
                          ? 'rgba(255,255,255,0.025)'
                          : 'transparent',
                      boxShadow:
                        trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'before'
                          ? 'inset 0 2.5px 0 var(--accent)'
                          : trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'after'
                          ? 'inset 0 -2.5px 0 var(--accent)'
                          : trackDropIndicator?.targetTrackId === track.id && trackDropIndicator.position === 'into'
                          ? `inset 0 0 0 1.5px ${track.color}`
                          : fileDropPreview?.targetTrackId === track.id
                          ? fileDropPreview.valid
                            ? 'inset 0 0 0 1.5px var(--accent)'
                            : 'inset 0 0 0 1.5px rgba(239,75,83,0.68)'
                          : isClipDropHover
                          ? isClipCompatible
                            ? 'inset 0 0 0 1px var(--accent)'
                            : 'inset 0 0 0 1px rgba(239,75,83,0.55)'
                          : 'none',
                    }}
                  >
                    {isGroup && (
                      <div
                        className="absolute left-3 flex items-center gap-2 text-[11px] pointer-events-none"
                        style={{ top: 0, height: getMainTrackHeight(track.id), color: 'var(--text-muted)' }}
                      >
                        <Layers size={12} style={{ color: track.color, opacity: 0.8 }} />
                        <span>
                          Group Bus · {project.tracks.filter((tr) => tr.groupId === track.id).length} routed track(s) · Open Plug-ins to process together
                        </span>
                      </div>
                    )}
                    {track.type === 'audio' && track.clips.length === 0 && !(isRecording && liveTake?.trackId === track.id) && (
                      <div
                        className="absolute left-3 flex items-center text-[11px] pointer-events-none"
                        style={{ top: 0, height: getMainTrackHeight(track.id), color: 'var(--text-muted)' }}
                      >
                        Drop an audio file here or arm and press Record
                      </div>
                    )}

                    {/* Live growing audio take preview */}
                    {isRecording && liveTake && liveTake.trackId === track.id && liveTake.type === 'audio' && (() => {
                      const recStart = liveTake.startBeat;
                      const recDur = Math.max(0.25, playheadBeat - recStart);
                      return (
                        <div
                          className="absolute top-1 bottom-1 rounded-[5px] overflow-hidden border pointer-events-none flex flex-col z-20"
                          style={{
                            left: recStart * pxPerBeat,
                            width: Math.max(24, recDur * pxPerBeat),
                            backgroundColor: 'rgba(239, 75, 83, 0.14)',
                            borderColor: 'var(--rec-color)',
                            boxShadow: '0 0 0 1px rgba(239, 75, 83, 0.45), 0 4px 14px rgba(0,0,0,0.35)',
                          }}
                        >
                          <div
                            className="flex items-center gap-1.5 px-1.5 h-[19px] shrink-0"
                            style={{
                              backgroundColor: 'rgba(239, 75, 83, 0.35)',
                              borderBottom: '1px solid rgba(239, 75, 83, 0.5)',
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full animate-pulse shrink-0"
                              style={{ backgroundColor: '#ffffff' }}
                            />
                            <span className="text-[10px] font-semibold text-white truncate">
                              Recording Take
                            </span>
                          </div>
                          <div className="flex-1 min-h-0 px-0.5 py-0.5">
                            <LiveAudioTakeWaveform pxPerBeat={pxPerBeat} />
                          </div>
                        </div>
                      );
                    })()}

                    {track.clips.map((clip) => {
                      const isClipSelected =
                        clip.id === selectedClipId || selectedClipIds.includes(clip.id);
                      const isLiveTakeClip = isRecording && liveTake?.clipId === clip.id;
                      const isBeingDragged = dragPreview?.clipId === clip.id;
                      const clipLeft = clip.startBeat * pxPerBeat;
                      const clipWidth = Math.max(20, clip.durationBeats * pxPerBeat);
                      const clipColor = isLiveTakeClip ? '#ef4b53' : clip.color || track.color;
                      const barsDur = clip.durationBeats / beatsPerBar;
                      const barsLabel = Number.isInteger(barsDur) ? `${barsDur}b` : `${clip.durationBeats.toFixed(1)}bt`;
                      const metaLabel =
                        clip.type === 'audio'
                          ? `${(clip.audioDurationSec ?? (clip.durationBeats * 60) / project.bpm).toFixed(1)}s`
                          : clip.notes && clip.notes.length > 0
                          ? `${clip.notes.length}n · ${barsLabel}`
                          : barsLabel;
                      const gainPct = typeof clip.gain === 'number' && Math.abs(clip.gain - 1) > 0.02
                        ? `${Math.round(clip.gain * 100)}%`
                        : null;

                      return (
                        <div
                          key={clip.id}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            if (justDraggedRef.current) {
                              justDraggedRef.current = false;
                              return;
                            }
                            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                              onSelectTrack(track.id);
                              onSelectClip(track.id, clip.id, { additive: true });
                              return;
                            }
                            // Clicking or dragging the clip body smoothly moves the insert marker (playhead)
                            startScrubAt(e, e.currentTarget);
                          }}
                          onContextMenu={(e) => {
                            onSelectTrack(track.id);
                            if (!selectedClipIds.includes(clip.id)) {
                              onSelectClip(track.id, clip.id);
                            }
                            openContextMenu(e, { kind: 'clip', trackId: track.id, clipId: clip.id });
                          }}
                          className="group/clip absolute top-[4px] rounded-[6px] overflow-hidden border flex flex-col transition-[box-shadow,border-color,background-color]"
                          style={{
                            left: clipLeft,
                            width: clipWidth,
                            height: Math.max(24, getMainTrackHeight(track.id) - 8),
                            backgroundColor: isLiveTakeClip
                              ? 'rgba(239, 75, 83, 0.14)'
                              : isClipSelected
                              ? `color-mix(in srgb, ${clipColor} 20%, var(--bg-elevated))`
                              : `color-mix(in srgb, ${clipColor} 10%, var(--bg-surface))`,
                            borderColor: isLiveTakeClip
                              ? 'var(--rec-color)'
                              : isClipSelected
                              ? 'var(--text-primary)'
                              : `color-mix(in srgb, ${clipColor} 46%, var(--border-subtle))`,
                            boxShadow: isLiveTakeClip
                              ? '0 0 0 1px rgba(239, 75, 83, 0.7), 0 4px 14px rgba(0,0,0,0.34)'
                              : isClipSelected
                              ? `0 0 0 1.5px ${clipColor}, 0 6px 16px rgba(0,0,0,0.36)`
                              : '0 1px 3px rgba(0,0,0,0.22)',
                            opacity: isBeingDragged ? 0.32 : track.muted ? 0.45 : 1,
                            zIndex: isLiveTakeClip ? 20 : isClipSelected ? 5 : 1,
                          }}
                        >
                          {/* Clean Clip Header bar — drag to move, Ctrl+Click to multi-select, double-click to edit */}
                          <div
                            onClick={(e) => {
                              e.stopPropagation();
                              if (justDraggedRef.current) {
                                justDraggedRef.current = false;
                                return;
                              }
                              onSelectTrack(track.id);
                              onSelectClip(track.id, clip.id, {
                                additive: e.shiftKey || e.metaKey || e.ctrlKey,
                              });
                            }}
                            onPointerDown={(e) => handleClipPointerDown(e, track, clip, 'move')}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              onOpenClipEditor(track.id, clip.id);
                            }}
                            title="Click to select · Ctrl+Click to multi-select · Drag to move · Double-click to open editor"
                            className="flex items-center justify-between gap-1.5 px-2 h-[19px] shrink-0 cursor-grab active:cursor-grabbing hover:brightness-110 transition-[filter]"
                            style={{
                              backgroundColor: isLiveTakeClip
                                ? 'rgba(239, 75, 83, 0.38)'
                                : isClipSelected
                                ? `color-mix(in srgb, ${clipColor} 40%, transparent)`
                                : `color-mix(in srgb, ${clipColor} 22%, transparent)`,
                              borderBottom: `1px solid color-mix(in srgb, ${clipColor} 28%, transparent)`,
                            }}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {isLiveTakeClip && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full animate-pulse shrink-0"
                                  style={{ backgroundColor: '#ffffff' }}
                                />
                              )}
                              <span
                                className="text-[10.5px] font-semibold truncate tracking-[0.01em]"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {clip.name}
                              </span>
                            </div>
                            {clipWidth >= 82 && (
                              <span
                                className="font-mono text-[9px] tabular-nums shrink-0 whitespace-nowrap"
                                style={{ color: 'var(--text-secondary)', opacity: 0.85 }}
                              >
                                {gainPct ? `${gainPct} · ${metaLabel}` : metaLabel}
                              </span>
                            )}
                          </div>

                          {/* Clip Waveform / MIDI Preview — clicking places the insert marker */}
                          <div
                            className="flex-1 min-h-0 px-1 py-0.5 cursor-text"
                            title="Click to move insert marker · Drag on empty lane to box-select"
                          >
                            <div className="w-full h-full pointer-events-none">
                              {renderClipPreview(clip, clipColor)}
                            </div>
                          </div>

                          {/* Right resize handle */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => handleClipPointerDown(e, track, clip, 'resize')}
                            className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize flex items-center justify-center opacity-0 group-hover/clip:opacity-100 hover:bg-[var(--accent-soft)] transition-opacity"
                            title="Drag to resize clip"
                          >
                            <span
                              className="w-[2px] h-4 rounded-full"
                              style={{ backgroundColor: 'var(--text-primary)', opacity: 0.65 }}
                            />
                          </div>
                        </div>
                      );
                    })}

                    {/* Stacked Multi-Lane Track Automation (directly under clip lane) */}
                    {getOpenAutoLanes(track.id).length > 0 && (
                      <div className="mt-auto shrink-0 flex flex-col">
                        {getOpenAutoLanes(track.id).map((param) => {
                          const lane = getOrInitAutomationLane(track, param);
                          const defNorm = getTrackParamDefaultNorm(track, param);
                          return (
                            <div key={param} style={{ height: AUTO_LANE_HEIGHT }}>
                              <AutomationLaneView
                                lane={lane}
                                param={param}
                                defaultNorm={defNorm}
                                height={AUTO_LANE_HEIGHT}
                                timelineWidth={timelineWidth}
                                pxPerBeat={pxPerBeat}
                                snapBeats={prefs.snapBeats}
                                beatsPerBar={beatsPerBar}
                                playheadBeat={playheadBeat}
                                onChangePoints={(nextPoints) =>
                                  onUpdateAutomation?.(track.id, { ...lane, points: nextPoints })
                                }
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* File & VST Drag & Drop Placement Preview */}
              {fileDropPreview && (() => {
                const isVstPreview =
                  fileDropPreview.kind === 'vst-inst' || fileDropPreview.kind === 'vst-fx';
                const isNewTrack = fileDropPreview.targetTrackId === null;
                const targetTrack = isNewTrack
                  ? null
                  : project.tracks.find((t) => t.id === fileDropPreview.targetTrackId) || null;
                if (isVstPreview) {
                  const totalExistingHeight = visibleTracks.reduce(
                    (sum, tr) => sum + getTrackHeight(tr.id),
                    0
                  );
                  const laneTop = targetTrack ? trackOffsetTop(targetTrack.id) : totalExistingHeight;
                  const laneHeight = targetTrack ? getMainTrackHeight(targetTrack.id) : rowHeight;
                  const left = Math.max(12, fileDropPreview.beat * pxPerBeat);
                  return (
                    <div
                      className="absolute z-40 rounded-md border px-2.5 py-1.5 pointer-events-none flex items-center gap-2 shadow-lg backdrop-blur-[2px]"
                      style={{
                        top: laneTop + Math.max(6, (laneHeight - 30) / 2),
                        left,
                        maxWidth: 340,
                        backgroundColor: fileDropPreview.valid
                          ? 'color-mix(in srgb, var(--bg-elevated) 94%, var(--accent))'
                          : 'rgba(42,16,20,0.95)',
                        borderColor: fileDropPreview.valid ? 'var(--accent)' : 'rgba(239,75,83,0.85)',
                        color: fileDropPreview.valid ? 'var(--text-primary)' : '#ff9ca2',
                      }}
                    >
                      <span
                        className="px-1 py-0.5 rounded-[3px] font-mono text-[8.5px] font-bold uppercase shrink-0"
                        style={{
                          backgroundColor: fileDropPreview.valid
                            ? 'var(--accent-soft)'
                            : 'rgba(239,75,83,0.22)',
                          color: fileDropPreview.valid ? 'var(--accent)' : '#ff9ca2',
                        }}
                      >
                        {fileDropPreview.kind === 'vst-inst' ? 'VSTi' : 'FX'}
                      </span>
                      <span className="text-[10.5px] font-medium truncate">
                        {fileDropPreview.reason || fileDropPreview.label}
                      </span>
                    </div>
                  );
                }
                const totalExistingHeight = visibleTracks.reduce(
                  (sum, tr) => sum + getTrackHeight(tr.id),
                  0
                );
                const top = targetTrack ? trackOffsetTop(targetTrack.id) + 4 : totalExistingHeight + 4;
                const laneTop = targetTrack ? trackOffsetTop(targetTrack.id) : totalExistingHeight;
                const laneHeight = targetTrack ? getMainTrackHeight(targetTrack.id) : rowHeight;
                const clipHeight = Math.max(32, laneHeight - 8);
                const left = fileDropPreview.beat * pxPerBeat;
                const width = Math.max(132, beatsPerBar * pxPerBeat);
                const barNum = Math.floor(fileDropPreview.beat / beatsPerBar) + 1;
                const beatNum = Math.floor(fileDropPreview.beat % beatsPerBar) + 1;
                const posLabel = `Bar ${barNum}.${beatNum}`;
                const accentHex = !fileDropPreview.valid
                  ? '#ef4b53'
                  : fileDropPreview.createTrackType === 'audio' ||
                    targetTrack?.type === 'audio' ||
                    fileDropPreview.kind === 'audio'
                  ? '#e06a5a'
                  : 'var(--accent)';
                const isAudioPreview =
                  fileDropPreview.createTrackType === 'audio' ||
                  fileDropPreview.kind === 'audio' ||
                  (fileDropPreview.kind === 'unknown' && targetTrack?.type === 'audio');

                return (
                  <>
                    {/* Ghost new-track row backdrop when dropping onto empty space */}
                    {isNewTrack && (
                      <div
                        className="relative w-full border-b border-dashed pointer-events-none"
                        style={{
                          height: rowHeight,
                          borderColor: accentHex,
                          backgroundColor: isAudioPreview
                            ? 'rgba(224,106,90,0.08)'
                            : 'var(--accent-soft)',
                        }}
                      />
                    )}

                    {/* Snapped vertical placement marker line */}
                    <div
                      className="absolute left-0 z-40 pointer-events-none"
                      style={{
                        top: laneTop,
                        height: laneHeight,
                        width: 2,
                        transform: `translate3d(${left}px, 0, 0)`,
                        backgroundColor: accentHex,
                        boxShadow: `0 0 8px ${accentHex}`,
                      }}
                    />

                    {/* Ghost clip placement preview */}
                    <div
                      className="absolute z-40 rounded-[6px] border-2 border-dashed pointer-events-none flex flex-col overflow-hidden backdrop-blur-[2px]"
                      style={{
                        top,
                        left,
                        width,
                        height: clipHeight,
                        backgroundColor: !fileDropPreview.valid
                          ? 'rgba(239,75,83,0.16)'
                          : isAudioPreview
                          ? 'rgba(224,106,90,0.18)'
                          : 'color-mix(in srgb, var(--accent) 18%, transparent)',
                        borderColor: accentHex,
                        boxShadow: '0 8px 24px rgba(0,0,0,0.42)',
                      }}
                    >
                      <div
                        className="flex items-center justify-between gap-1.5 px-2 h-[20px] shrink-0 text-[10px] font-semibold"
                        style={{
                          backgroundColor: !fileDropPreview.valid
                            ? 'rgba(239,75,83,0.42)'
                            : isAudioPreview
                            ? 'rgba(224,106,90,0.36)'
                            : 'color-mix(in srgb, var(--accent) 36%, transparent)',
                          color: '#ffffff',
                        }}
                      >
                        <span className="flex items-center gap-1 min-w-0 truncate">
                          {isAudioPreview ? (
                            <AudioWaveform size={10} className="shrink-0" />
                          ) : (
                            <Music2 size={10} className="shrink-0" />
                          )}
                          <span className="truncate">{fileDropPreview.label}</span>
                        </span>
                        <span className="font-mono text-[9px] opacity-90 shrink-0">{posLabel}</span>
                      </div>

                      <div className="relative flex-1 min-h-0 flex items-center px-2 overflow-hidden">
                        {fileDropPreview.reason ? (
                          <span className="text-[9.5px] font-medium truncate" style={{ color: '#ffb8bc' }}>
                            {fileDropPreview.reason}
                          </span>
                        ) : isAudioPreview ? (
                          <div className="flex items-center gap-[2px] w-full h-[60%] opacity-55">
                            {[24, 48, 72, 38, 86, 60, 42, 92, 64, 34, 78, 52, 68, 30, 82, 58, 44, 70, 36, 56].map((h, i) => (
                              <span
                                key={i}
                                className="flex-1 rounded-full"
                                style={{ height: `${h}%`, backgroundColor: accentHex }}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="relative w-full h-full opacity-55">
                            {[
                              { l: '4%', t: '62%', w: '22%' },
                              { l: '28%', t: '40%', w: '18%' },
                              { l: '28%', t: '68%', w: '18%' },
                              { l: '50%', t: '24%', w: '26%' },
                              { l: '50%', t: '52%', w: '26%' },
                              { l: '80%', t: '38%', w: '16%' },
                            ].map((n, i) => (
                              <span
                                key={i}
                                className="absolute h-[5px] rounded-[2px]"
                                style={{ left: n.l, top: n.t, width: n.w, backgroundColor: accentHex }}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}

              {/* Marquee Click-and-Hold Box Multi-Select Overlay */}
              {marqueeBox && (
                <div
                  className="absolute pointer-events-none z-50 rounded-[4px] border"
                  style={{
                    left: Math.min(marqueeBox.x1, marqueeBox.x2),
                    top: Math.min(marqueeBox.y1, marqueeBox.y2),
                    width: Math.max(2, Math.abs(marqueeBox.x2 - marqueeBox.x1)),
                    height: Math.max(2, Math.abs(marqueeBox.y2 - marqueeBox.y1)),
                    backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                    borderColor: 'var(--accent)',
                    boxShadow: 'inset 0 0 0 0.5px rgba(255,255,255,0.18)',
                  }}
                >
                  {marqueeBox.hitCount > 0 && (
                    <span
                      className="absolute right-1.5 bottom-1 px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-contrast)',
                      }}
                    >
                      {marqueeBox.hitCount} selected
                    </span>
                  )}
                </div>
              )}

              {/* Cross-track Drag Preview Ghost */}
              {dragPreview && (() => {
                const targetTrack = project.tracks.find((t) => t.id === dragPreview.targetTrackId);
                if (!targetTrack) return null;
                const top = trackOffsetTop(targetTrack.id) + 4;
                const height = getTrackHeight(targetTrack.id) - 8;
                const left = dragPreview.startBeat * pxPerBeat;
                const width = Math.max(20, dragPreview.durationBeats * pxPerBeat);
                const ghostColor = dragPreview.valid ? targetTrack.color : '#ef4b53';
                return (
                  <div
                    className="absolute z-40 rounded-[5px] border-[1.5px] pointer-events-none flex flex-col overflow-hidden"
                    style={{
                      top,
                      left,
                      width,
                      height,
                      backgroundColor: dragPreview.valid
                        ? `${ghostColor}30`
                        : 'rgba(239,75,83,0.18)',
                      borderColor: ghostColor,
                      borderStyle: dragPreview.valid ? 'solid' : 'dashed',
                      boxShadow: `0 6px 18px rgba(0,0,0,0.42)`,
                    }}
                  >
                    <div
                      className="flex items-center justify-between px-1.5 h-[19px] shrink-0 text-[10px] font-semibold"
                      style={{
                        backgroundColor: dragPreview.valid ? `${ghostColor}55` : 'rgba(239,75,83,0.4)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span className="truncate">{dragPreview.clipName}</span>
                      {!dragPreview.valid && (
                        <span className="font-mono text-[8px] uppercase tracking-wider shrink-0 ml-1">
                          {dragPreview.clipType} only
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Symmetrical Centered Playhead Line */}
              <div
                ref={playheadLineRef}
                className="absolute top-0 bottom-0 left-0 z-30 pointer-events-none will-change-transform"
                style={{
                  width: 1,
                  transform: `translate3d(${playheadBeat * pxPerBeat}px, 0, 0) translateX(-50%)`,
                  backgroundColor: isRecording ? 'var(--rec-color)' : 'var(--accent)',
                  boxShadow: `0 0 4px color-mix(in srgb, ${isRecording ? 'var(--rec-color)' : 'var(--accent)'} 48%, transparent)`,
                }}
              />
              </div>
              </div>

              {visibleTracks.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none select-none z-10">
                  <div
                    className="flex flex-col items-center justify-center px-10 py-8 border border-dashed rounded-xl text-center gap-2 max-w-[440px] w-full"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                    }}
                  >
                    <Music2 size={22} className="opacity-65" style={{ color: 'var(--text-secondary)' }} />
                    <p className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Drop Audio or MIDI Files Here
                    </p>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      Drop audio (.wav, .mp3) or MIDI (.mid) anywhere to automatically create a track
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Floating auto-hiding vertical scrollbar (no track bar, fades out when idle) */}
        <FloatingScrollbar containerRef={vScrollRef} topOffset={4} bottomOffset={4} rightOffset={3} />

        {/* Floating Snap & Zoom HUD — anchors to bottom-right of timeline and adapts automatically when Studio Bar resizes */}
        <div
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute bottom-3 right-3.5 z-40 flex items-center gap-2 px-2.5 h-8 rounded-full border backdrop-blur-md shadow-lg select-none transition-all duration-150"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 84%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow: '0 6px 20px rgba(0, 0, 0, 0.32)',
          }}
        >
          {/* Snap ON/OFF toggle button + resolution selector */}
          <div className="flex items-center gap-1.5 text-[10.5px]">
            <button
              type="button"
              onClick={() => {
                if (prefs.snapBeats > 0) {
                  lastNonZeroSnapRef.current = prefs.snapBeats;
                  onSnapChange(0);
                } else {
                  onSnapChange(lastNonZeroSnapRef.current || 0.25);
                }
              }}
              className="px-2 py-0.5 rounded-full border uppercase tracking-wider font-semibold cursor-pointer transition-colors"
              style={{
                backgroundColor: prefs.snapBeats > 0 ? 'var(--accent-soft)' : 'transparent',
                borderColor: prefs.snapBeats > 0 ? 'var(--accent)' : 'var(--border-subtle)',
                color: prefs.snapBeats > 0 ? 'var(--accent)' : 'var(--text-muted)',
              }}
              title={prefs.snapBeats > 0 ? 'Click to turn Snap OFF · Hold Alt while dragging for free move' : 'Click to turn Snap ON'}
            >
              {prefs.snapBeats > 0 ? 'Snap' : 'Snap Off'}
            </button>
            <select
              value={prefs.snapBeats}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (next > 0) lastNonZeroSnapRef.current = next;
                onSnapChange(next);
              }}
              className="rounded-full border px-2 py-0.5 text-[10.5px] font-mono outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
                color: prefs.snapBeats > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              aria-label="Timeline snap resolution"
            >
              <option value={0}>Off</option>
              <option value={beatsPerBar}>1 Bar</option>
              <option value={1}>1/4</option>
              <option value={0.5}>1/8</option>
              <option value={0.25}>1/16</option>
              <option value={0.125}>1/32</option>
              <option value={0.0625}>1/64</option>
              <option value={0.03125}>1/128</option>
            </select>
          </div>

          <span
            aria-hidden="true"
            className="h-3.5 w-px"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />

          {/* Zoom controls */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => onZoomChange(Math.max(24, prefs.zoomX - (prefs.zoomX > 160 ? 40 : 10)))}
              className="p-1 rounded-full hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              aria-label="Zoom out"
              title="Zoom out"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ZoomOut size={12.5} />
            </button>
            <input
              type="range"
              min={24}
              max={480}
              value={prefs.zoomX}
              onChange={(e) => onZoomChange(Number(e.target.value))}
              className="daw-slider w-16 hidden sm:block"
              aria-label="Timeline horizontal zoom"
            />
            <button
              onClick={() => onZoomChange(Math.min(480, prefs.zoomX + (prefs.zoomX >= 160 ? 40 : 10)))}
              className="p-1 rounded-full hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              aria-label="Zoom in"
              title="Zoom in"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ZoomIn size={12.5} />
            </button>
          </div>
        </div>

        {/* Hand cursor mode hint removed: cursor switches directly to grab/grabbing during 1:1 drag */}
      </div>

      {/* Persistent Always-Visible Custom Horizontal Timeline Scrollbar */}
      <div
        className="flex shrink-0 border-t select-none"
        style={{
          height: 12,
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-sunken)',
        }}
      >
        {prefs.showTrackHeaders && (
          <div
            className="shrink-0 border-r"
            style={{
              width: HEADER_WIDTH,
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface)',
            }}
          />
        )}
        <div
          ref={hTrackRef}
          onPointerDown={handleHTrackPointerDown}
          className="relative flex-1 min-w-0 h-full px-[3px] flex items-center cursor-pointer"
          role="scrollbar"
          aria-orientation="horizontal"
          aria-label="Timeline horizontal scroll"
        >
          <div
            ref={hThumbRef}
            onPointerDown={handleHThumbPointerDown}
            onPointerMove={handleHThumbPointerMove}
            onPointerUp={handleHThumbPointerUp}
            onPointerCancel={handleHThumbPointerUp}
            className="h-[6px] rounded-full cursor-grab active:cursor-grabbing hover:brightness-125 transition-colors will-change-transform"
            style={{
              width: 120,
              opacity: 0.92,
              backgroundColor: 'var(--text-muted)',
            }}
          />
        </div>
      </div>

      {/* Right-Click Context Menu */}
      {contextMenu && (() => {
        const menuW = 216;
        const estH = contextMenu.kind === 'clip' ? 168 : contextMenu.kind === 'track' ? 310 : 265;
        const left = Math.min(contextMenu.x, Math.max(8, window.innerWidth - menuW - 8));
        const top = Math.min(contextMenu.y, Math.max(8, window.innerHeight - estH - 8));
        const targetTrack = contextMenu.trackId
          ? project.tracks.find((t) => t.id === contextMenu.trackId) || null
          : null;
        const close = () => setContextMenu(null);

        const importAudioAction = () => {
          const audioTarget =
            (targetTrack?.type === 'audio' ? targetTrack : null) ||
            project.tracks.find((t) => t.id === selectedTrackId && t.type === 'audio') ||
            project.tracks.find((t) => t.type === 'audio');
          close();
          if (audioTarget) triggerAudioUpload(audioTarget.id);
          else onAddTrack('audio');
        };

        const addTrackSection = (
          <>
            <div
              className="px-2.5 pt-1 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.12em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Add Track
            </div>
            <button
              onClick={() => {
                onAddTrack('audio');
                close();
              }}
              className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              style={{ color: 'var(--text-primary)' }}
            >
              <AudioWaveform size={13} style={{ color: '#e06a5a' }} />
              <span>Audio / Recording Track</span>
            </button>
            {(['poly-synth', 'electric-piano', 'bass-synth', 'warm-pad'] as InstrumentKind[]).map(
              (kind) => (
                <button
                  key={kind}
                  onClick={() => {
                    onAddTrack('midi', kind);
                    close();
                  }}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Music size={13} style={{ color: 'var(--accent)' }} />
                  <span>{INSTRUMENT_LABELS[kind]}</span>
                </button>
              )
            )}
            <button
              onClick={() => {
                onAddTrack('drum', 'drum-kit');
                close();
              }}
              className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              style={{ color: 'var(--text-primary)' }}
            >
              <Drum size={13} style={{ color: '#e09f3e' }} />
              <span>Drum Kit</span>
            </button>
            {onAddGroupTrack && (
              <button
                onClick={() => {
                  onAddGroupTrack();
                  close();
                }}
                className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                style={{ color: 'var(--text-primary)' }}
              >
                <Layers size={13} style={{ color: '#8b7be8' }} />
                <span>Group Track (Bus FX)</span>
              </button>
            )}
          </>
        );

        return (
          <>
            <div
              className="fixed inset-0 z-[90]"
              onClick={close}
              onContextMenu={(e) => {
                e.preventDefault();
                close();
              }}
            />
            <div
              role="menu"
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              className="fixed z-[100] p-1 rounded-lg border backdrop-blur-md shadow-2xl select-none"
              style={{
                left,
                top,
                width: menuW,
                backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
                borderColor: 'var(--border-strong)',
                boxShadow: '0 14px 36px rgba(0, 0, 0, 0.48)',
              }}
            >
              {contextMenu.kind === 'clip' && contextMenu.trackId && contextMenu.clipId ? (
                <>
                  <button
                    onClick={() => {
                      const tid = contextMenu.trackId!;
                      const cid = contextMenu.clipId!;
                      close();
                      onOpenClipEditor(tid, cid);
                    }}
                    className="flex items-center justify-between w-full px-2.5 py-1.5 text-[11.5px] font-medium rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Music size={12.5} style={{ color: 'var(--accent)' }} />
                      Open Editor
                    </span>
                    <span className="text-[9.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                      2× click
                    </span>
                  </button>
                  <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                  <button
                    onClick={() => {
                      close();
                      onSplitClip();
                    }}
                    className="flex items-center justify-between w-full px-2.5 py-1.5 text-[11.5px] rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Scissors size={12.5} style={{ color: 'var(--text-secondary)' }} />
                      Split at Playhead
                    </span>
                  </button>
                  <button
                    onClick={() => {
                      close();
                      onDuplicateClip();
                    }}
                    className="flex items-center justify-between w-full px-2.5 py-1.5 text-[11.5px] rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Copy size={12.5} style={{ color: 'var(--text-secondary)' }} />
                      Duplicate
                    </span>
                    <span className="text-[9.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                      ⌘D
                    </span>
                  </button>
                  <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                  <button
                    onClick={() => {
                      close();
                      onDeleteClip();
                    }}
                    className="flex items-center justify-between w-full px-2.5 py-1.5 text-[11.5px] rounded hover:bg-[rgba(239,75,83,0.16)] cursor-pointer transition-colors"
                    style={{ color: '#f06a71' }}
                  >
                    <span className="flex items-center gap-2">
                      <Trash2 size={12.5} />
                      Delete
                    </span>
                    <span className="text-[9.5px] font-mono opacity-80">Del</span>
                  </button>
                </>
              ) : (
                <>
                  {addTrackSection}
                  <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                  {targetTrack && targetTrack.type !== 'audio' && (
                    <button
                      onClick={() => {
                        const beat = contextMenu.beat ?? Math.floor(playheadBeat / beatsPerBar) * beatsPerBar;
                        close();
                        onAddClip(targetTrack.id, beat, beatsPerBar);
                      }}
                      className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Plus size={12.5} style={{ color: 'var(--accent)' }} />
                      <span>New Pattern on {targetTrack.name}</span>
                    </button>
                  )}
                  <button
                    onClick={importAudioAction}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Upload size={12.5} style={{ color: 'var(--text-secondary)' }} />
                    <span>Import Audio File…</span>
                  </button>
                  {contextMenu.kind === 'track' && targetTrack && (
                    <>
                      <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                      {onOpenTrackFx && (
                        <button
                          onClick={() => {
                            close();
                            onOpenTrackFx(targetTrack.id);
                          }}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <Sparkles size={12.5} style={{ color: 'var(--accent)' }} />
                          <span>{targetTrack.type === 'group' ? 'Open Group Plug-ins…' : 'Open Track Plug-ins…'}</span>
                        </button>
                      )}
                      {targetTrack.type === 'group' ? (
                        onUngroupTrack && (
                          <button
                            onClick={() => {
                              close();
                              onUngroupTrack(targetTrack.id);
                            }}
                            className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <Layers size={12.5} style={{ color: '#8b7be8' }} />
                            <span>Ungroup Tracks</span>
                          </button>
                        )
                      ) : (
                        <>
                          {onAddGroupTrack && (
                            <button
                              onClick={() => {
                                close();
                                onAddGroupTrack([targetTrack.id]);
                              }}
                              className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              <Layers size={12.5} style={{ color: '#8b7be8' }} />
                              <span>Group This Track</span>
                            </button>
                          )}
                          {onAssignTrackToGroup && groupTracks.map((grp) => (
                            <button
                              key={grp.id}
                              onClick={() => {
                                close();
                                onAssignTrackToGroup(targetTrack.id, grp.id);
                              }}
                              className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                              style={{
                                color:
                                  targetTrack.groupId === grp.id ? grp.color : 'var(--text-secondary)',
                              }}
                            >
                              <Layers size={11.5} style={{ color: grp.color }} />
                              <span>
                                {targetTrack.groupId === grp.id ? `In ${grp.name}` : `Move to ${grp.name}`}
                              </span>
                            </button>
                          ))}
                          {onAssignTrackToGroup && targetTrack.groupId && (
                            <button
                              onClick={() => {
                                close();
                                onAssignTrackToGroup(targetTrack.id, null);
                              }}
                              className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <Layers size={11.5} />
                              <span>Remove from Group</span>
                            </button>
                          )}
                        </>
                      )}
                      <button
                        onClick={() => {
                          close();
                          toggleTrackAutomation(targetTrack.id);
                        }}
                        className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Activity size={12.5} style={{ color: 'var(--accent)' }} />
                        <span>{getOpenAutoLanes(targetTrack.id).length > 0 ? 'Hide Automation Lanes' : 'Show Automation Lanes'}</span>
                      </button>
                      <button
                        onClick={() => {
                          close();
                          addAutomationLane(targetTrack.id);
                        }}
                        className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Plus size={12.5} style={{ color: 'var(--accent)' }} />
                        <span>Add Automation Lane</span>
                      </button>
                      <button
                        onClick={() => {
                          close();
                          onDuplicateTrack(targetTrack.id);
                        }}
                        className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Copy size={12.5} style={{ color: 'var(--text-secondary)' }} />
                        <span>Duplicate Track</span>
                      </button>
                      {onAddGroupTrack && selectedTrackIds.length > 1 && (
                        <button
                          onClick={() => {
                            const memberIds = selectedTrackIds.filter((id) => {
                              const t = project.tracks.find((tr) => tr.id === id);
                              return t && t.type !== 'group';
                            });
                            close();
                            if (memberIds.length > 0) onAddGroupTrack(memberIds);
                          }}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <Layers size={12.5} style={{ color: '#8b7be8' }} />
                          <span>Group Selected Tracks ({selectedTrackIds.length})</span>
                        </button>
                      )}
                      {onDeleteSelectedTracks && selectedTrackIds.length > 1 && project.tracks.length > selectedTrackIds.length && (
                        <button
                          onClick={() => {
                            const ids = [...selectedTrackIds];
                            close();
                            onDeleteSelectedTracks(ids);
                          }}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[rgba(239,75,83,0.16)] cursor-pointer transition-colors"
                          style={{ color: '#f06a71' }}
                        >
                          <Trash2 size={12.5} />
                          <span>Delete Selected Tracks ({selectedTrackIds.length})</span>
                        </button>
                      )}
                      {project.tracks.length > 1 && (
                        <button
                          onClick={() => {
                            close();
                            onDeleteTrack(targetTrack.id);
                          }}
                          className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[11.5px] text-left rounded hover:bg-[rgba(239,75,83,0.16)] cursor-pointer transition-colors"
                          style={{ color: '#f06a71' }}
                        >
                          <Trash2 size={12.5} />
                          <span>Delete Track</span>
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </>
        );
      })()}

      {/* Detected Chord Inspector Popover */}
      {inspectChordId && inspectChordPos && (() => {
        const ch = detectedChords.find((c) => c.id === inspectChordId);
        if (!ch) return null;
        const left = Math.min(inspectChordPos.x, Math.max(8, window.innerWidth - 248));
        const top = Math.min(inspectChordPos.y + 8, Math.max(8, window.innerHeight - 210));
        const keyAtChord = getKeyAtBeat(project, ch.startBeat + 0.05);
        const useFlats = prefersFlats(keyAtChord.root, keyAtChord.scale);
        const noteList = ch.pitchClasses.map((pc) => formatPitchClass(pc, useFlats)).join(' · ');
        const barStart = Math.floor(ch.startBeat / beatsPerBar) + 1;
        const barEnd = Math.max(barStart, Math.ceil(ch.endBeat / beatsPerBar));
        const accentColor = ch.inKey ? getKeyColor(ch.root) : '#e09f3e';

        return (
          <>
            <div
              className="fixed inset-0 z-[90]"
              onClick={() => {
                setInspectChordId(null);
                setInspectChordPos(null);
              }}
            />
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed z-[100] w-60 p-3 rounded-lg border shadow-2xl select-none"
              style={{
                left,
                top,
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[16px] font-mono font-bold leading-none" style={{ color: accentColor }}>
                      {ch.symbol}
                    </span>
                    <span
                      className="text-[9.5px] font-mono px-1.5 py-0.5 rounded border"
                      style={{
                        borderColor: `${accentColor}55`,
                        backgroundColor: `${accentColor}16`,
                        color: 'var(--text-primary)',
                      }}
                    >
                      {ch.romanNumeral}
                    </span>
                  </div>
                  <div className="text-[10.5px] mt-1" style={{ color: 'var(--text-secondary)' }}>
                    {ch.qualityLabel}
                  </div>
                </div>
                <span
                  className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded"
                  style={{
                    backgroundColor: 'var(--bg-sunken)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {ch.source}
                </span>
              </div>

              <div
                className="flex flex-col gap-1 text-[10px] font-mono py-2 mb-2 border-y"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-muted)' }}>Notes</span>
                  <span style={{ color: 'var(--text-primary)' }}>{noteList}</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-muted)' }}>Bars</span>
                  <span>{barStart === barEnd ? `Bar ${barStart}` : `Bars ${barStart}–${barEnd}`}</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--text-muted)' }}>Key ({formatKeyName(keyAtChord.root, keyAtChord.scale, true)})</span>
                  <span style={{ color: ch.inKey ? '#34b37e' : '#e09f3e' }}>
                    {ch.inKey ? 'Diatonic' : 'Non-diatonic'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => audioEngine.previewChord(ch.voicing)}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: accentColor,
                    color: 'var(--text-primary)',
                  }}
                >
                  <Play size={11} />
                  Audition
                </button>
                <button
                  onClick={() => {
                    onSeek(ch.startBeat);
                    setInspectChordId(null);
                    setInspectChordPos(null);
                  }}
                  className="px-2.5 py-1.5 rounded-md border text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-sunken)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Jump
                </button>
              </div>
            </div>
          </>
        );
      })()}
    </div>
  );
};
