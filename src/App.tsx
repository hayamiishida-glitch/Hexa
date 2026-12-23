/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Sliders, Piano, AudioLines, LayoutGrid, ChevronDown } from 'lucide-react';
import {
  AutomationLane,
  AutomationParamId,
  DockTab,
  InstrumentKind,
  InstrumentParams,
  KeyChangeMarker,
  MasterEffects,
  ProjectData,
  ScaleId,
  SendBuses,
  TimelineClip,
  TRACK_COLORS,
  Track,
  TrackEffects,
  TrackType,
  WorkspacePreferences,
} from './types/daw';
import {
  createBlankProject,
  createStarterProject,
  DEFAULT_PREFERENCES,
} from './data/starterProject';
import {
  createDefaultEffects,
  createDefaultSendBuses,
  createDefaultTrackSends,
  getDefaultInstrument,
  INSTRUMENT_LABELS,
  INSTRUMENT_PRESETS,
} from './data/presets';
import { PIANO_KEY_BINDINGS, secondsToBeats, uid } from './utils/music';
import {
  classifyDragTransfer,
  classifyDroppedFile,
  DragItemKind,
  parseMidiFile,
} from './utils/midiImport';
import {
  formatKeyName,
  getAutomationParamMeta,
  getKeyAtBeat,
  getSortedKeyChanges,
  transposePitchBetweenKeys,
} from './utils/theory';
import {
  deleteProjectFromLibrary,
  listLibraryProjects,
  loadPrefsFromStorage,
  loadProjectFromLibrary,
  loadProjectFromStorage,
  savePrefsToStorage,
  saveProjectToLibrary,
  saveProjectToStorage,
} from './utils/storage';
import { audioEngine, MeterSnapshot } from './audio/engine';
import { TransportBar } from './components/TransportBar';
import { BrowserPanel } from './components/BrowserPanel';
import { ArrangementView } from './components/ArrangementView';
import { PianoRollEditor } from './components/PianoRollEditor';
import { InstrumentPanel } from './components/InstrumentPanel';
import { EffectsRack } from './components/EffectsRack';
import { MixerView } from './components/MixerView';
import { MasterOutputBar } from './components/MasterOutputBar';
import { CustomizeModal, PrefTab } from './components/CustomizeModal';
import { ExportModal } from './components/ExportModal';
import { ProjectModal } from './components/ProjectModal';
import { SplashScreen } from './components/SplashScreen';
import { StartupPage } from './components/StartupPage';

const APP_VERSION_FALLBACK = '0.2.0-alpha.1';
const MIN_BOTTOM_DOCK_HEIGHT = 348;
const MAX_BOTTOM_DOCK_HEIGHT = 600;

export default function App() {
  const [project, setProject] = useState<ProjectData>(
    () => loadProjectFromStorage() || createStarterProject()
  );
  const [prefs, setPrefs] = useState<WorkspacePreferences>(() => {
    const merged = {
      ...DEFAULT_PREFERENCES,
      ...(loadPrefsFromStorage() || {}),
    };
    return {
      ...merged,
      bottomDockHeight: Math.max(
        MIN_BOTTOM_DOCK_HEIGHT,
        Math.min(MAX_BOTTOM_DOCK_HEIGHT, merged.bottomDockHeight || DEFAULT_PREFERENCES.bottomDockHeight)
      ),
    };
  });

  const [history, setHistory] = useState<{ past: ProjectData[]; future: ProjectData[] }>({
    past: [],
    future: [],
  });

  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    () => project.tracks[0]?.id || null
  );
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>(() =>
    project.tracks[0]?.id ? [project.tracks[0].id] : []
  );
  const [selectedClipId, setSelectedClipId] = useState<string | null>(
    () => project.tracks[0]?.clips[0]?.id || null
  );
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>(() => {
    const first = project.tracks[0]?.clips[0]?.id;
    return first ? [first] : [];
  });
  const [dockTab, setDockTab] = useState<DockTab>('editor');
  const [fxTarget, setFxTarget] = useState<'track' | 'master'>('track');
  const [automationRevealRequest, setAutomationRevealRequest] = useState<{
    trackId: string;
    param: AutomationParamId;
    nonce: number;
  } | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [playheadBeat, setPlayheadBeat] = useState(0);
  const [octave, setOctave] = useState(4);
  const [activeNotes, setActiveNotes] = useState<Set<number>>(new Set());

  const [masterMuted, setMasterMuted] = useState(false);

  const [meters, setMeters] = useState<MeterSnapshot>({
    masterPeak: 0,
    masterPeakL: 0,
    masterPeakR: 0,
    peakHoldL: 0,
    peakHoldR: 0,
    sendReverbPeak: 0,
    sendReverbPeakL: 0,
    sendReverbPeakR: 0,
    sendDelayPeak: 0,
    masterWaveform: [],
    tracks: {},
    trackLevelsStereo: {},
    inputLevel: 0,
  });

  const [showCustomize, setShowCustomize] = useState(false);
  const [customizeTab, setCustomizeTab] = useState<PrefTab>('general');
  const [updateState, setUpdateState] = useState<HexaUpdateState | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const [isWindowMinimized, setIsWindowMinimized] = useState(false);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [showStartupPage, setShowStartupPage] = useState(false);
  const [hasOpenedWorkspace, setHasOpenedWorkspace] = useState(false);
  const [libraryProjects, setLibraryProjects] = useState<HexaSavedProjectEntry[]>([]);
  const [storageConfig, setStorageConfig] = useState<HexaStorageConfig | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [appDragKind, setAppDragKind] = useState<Exclude<DragItemKind, 'none'> | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const historyRef = useRef(history);
  historyRef.current = history;
  const selectedTrackIdRef = useRef(selectedTrackId);
  selectedTrackIdRef.current = selectedTrackId;
  const playheadRef = useRef(playheadBeat);
  playheadRef.current = playheadBeat;
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const [liveTake, setLiveTake] = useState<{
    trackId: string;
    type: 'audio' | 'midi' | 'drum';
    startBeat: number;
    clipId?: string;
  } | null>(null);
  const liveTakeRef = useRef(liveTake);
  liveTakeRef.current = liveTake;
  const isStartingRecordRef = useRef(false);
  const recordingNoteStartRef = useRef<Map<number, { startBeat: number; trackId: string }>>(new Map());
  const midiRecordClipRef = useRef<{ trackId: string; clipId: string; startBeat: number } | null>(null);
  const dockResizeRef = useRef<{ startY: number; startH: number } | null>(null);
  const [isResizingDock, setIsResizingDock] = useState(false);
  const globalAudioFileRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const heldQwertyRef = useRef<Set<string>>(new Set());
  const [clipboardClip, setClipboardClip] = useState<TimelineClip | null>(null);
  const clipboardClipRef = useRef<TimelineClip | null>(null);
  clipboardClipRef.current = clipboardClip;
  const savedFileHandleRef = useRef<{
    createWritable: () => Promise<{ write: (data: Blob | string) => Promise<void>; close: () => Promise<void> }>;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Ensure the app-wide file-drag hint always clears after drop or cancelled drag
  useEffect(() => {
    const clear = () => setAppDragKind(null);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, []);

  // Keep macOS maximize control synced with native desktop window or browser fullscreen state
  useEffect(() => {
    if (window.hexaWindow?.isDesktop) {
      window.hexaWindow.isMaximized().then((m) => setIsWindowMaximized(Boolean(m))).catch(() => {});
      const offMax = window.hexaWindow.onMaximizeChange((m) => setIsWindowMaximized(Boolean(m)));
      const offClose = window.hexaWindow.onCloseRequested?.(() => {
        setShowCloseConfirm(true);
      });
      return () => {
        offMax?.();
        offClose?.();
      };
    }
    const onFsChange = () => {
      setIsWindowMaximized(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const refreshLibraryProjects = useCallback(async () => {
    try {
      const list = await listLibraryProjects();
      setLibraryProjects(list);
    } catch {
      // Ignore refresh failure
    }
    if (window.hexaStorage) {
      try {
        const cfg = await window.hexaStorage.getConfig();
        setStorageConfig(cfg);
      } catch {
        // Ignore config read failure
      }
    }
  }, []);

  const handleSaveCurrentProjectToLibrary = useCallback(async () => {
    const snap = projectRef.current;
    saveProjectToStorage(snap);
    const res = await saveProjectToLibrary(snap);
    await refreshLibraryProjects();
    if (res.ok) {
      showToast(
        window.hexaStorage
          ? `Saved "${snap.name}" to Hexa Studio/Projects`
          : `Saved "${snap.name}" to Hexa Studio library`
      );
    } else {
      showToast(res.error || 'Could not save project file');
    }
  }, [refreshLibraryProjects, showToast]);

  // Subscribe to GitHub Releases desktop updater when running inside Electron
  useEffect(() => {
    const bridge = window.hexaUpdater;
    if (!bridge) return;
    bridge.getState().then((s) => setUpdateState(s)).catch(() => {});
    const offState = bridge.onStateChange((s) => setUpdateState(s));
    const offOpen = bridge.onOpenUpdates(() => {
      setCustomizeTab('updates');
      setShowCustomize(true);
    });
    return () => {
      offState();
      offOpen();
    };
  }, []);

  // Apply theme & accent onto root element
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', prefs.theme);
    root.setAttribute('data-accent', prefs.accent);
    if (prefs.theme === 'light') {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
    savePrefsToStorage(prefs);
  }, [prefs]);

  // Persist project & sync Web Audio engine
  useEffect(() => {
    audioEngine.syncProject(
      masterMuted
        ? { ...project, master: { ...project.master, volume: 0 } }
        : project
    );
    const id = window.setTimeout(() => {
      saveProjectToStorage(project);
    }, 350);
    return () => window.clearTimeout(id);
  }, [project, masterMuted]);

  // Sync metronome flag
  useEffect(() => {
    audioEngine.setMetronome(prefs.metronomeEnabled);
  }, [prefs.metronomeEnabled]);

  // Sync audio hardware preferences
  useEffect(() => {
    audioEngine.setAudioPreferences({
      inputDeviceId: prefs.audioInputDeviceId,
      outputDeviceId: prefs.audioOutputDeviceId,
      inputBus: prefs.audioInputBus,
      outputBus: prefs.audioOutputBus,
    });
  }, [
    prefs.audioInputDeviceId,
    prefs.audioOutputDeviceId,
    prefs.audioInputBus,
    prefs.audioOutputBus,
  ]);

  // Restore audio buffers from IndexedDB on initial mount
  useEffect(() => {
    const audioIds: string[] = [];
    projectRef.current.tracks.forEach((tr) => {
      tr.clips.forEach((c) => {
        if (c.type === 'audio' && c.audioId) audioIds.push(c.audioId);
      });
    });
    if (audioIds.length > 0) {
      Promise.all(audioIds.map((id) => audioEngine.restoreAudioBuffer(id))).catch(() => {});
    }
  }, []);

  // Register engine beat callback
  useEffect(() => {
    audioEngine.setBeatCallback((beat) => {
      setPlayheadBeat(beat);
    });
  }, []);

  // React state metering loop only needed for the Instrument panel oscilloscope waveform;
  // all volume meters subscribe directly to audioEngine.subscribeMeters() at 60fps+.
  useEffect(() => {
    if (!prefs.showBottomDock || dockTab !== 'instrument') return;
    let rafId = 0;
    const tick = () => {
      const snap = audioEngine.getMeterSnapshot();
      setMeters((prev) => {
        const hasSignal =
          snap.masterPeak > 0.002 ||
          snap.peakHoldL > 0.002 ||
          snap.peakHoldR > 0.002 ||
          snap.sendReverbPeak > 0.002 ||
          snap.sendDelayPeak > 0.002 ||
          snap.inputLevel > 0.002;
        const hadSignal =
          prev.masterPeak > 0.002 ||
          prev.peakHoldL > 0.002 ||
          prev.peakHoldR > 0.002 ||
          prev.sendReverbPeak > 0.002 ||
          prev.sendDelayPeak > 0.002 ||
          prev.inputLevel > 0.002;
        if (!hasSignal && !hadSignal && !isPlaying && !isRecording) {
          return prev;
        }
        return snap;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, isRecording, prefs.showBottomDock, dockTab]);

  // Safe monitor sync for armed audio track
  useEffect(() => {
    const anyMonitor = project.tracks.some((t) => t.type === 'audio' && t.armed && t.monitor);
    if (anyMonitor) {
      audioEngine.ensureMicAccess().then((ok) => {
        if (ok) audioEngine.setMonitor(true);
      });
    } else {
      audioEngine.setMonitor(false);
    }
  }, [project.tracks]);

  // Commit project mutation with undo history (keep updaters pure — never nest setState)
  const mutateProject = useCallback((updater: (prev: ProjectData) => ProjectData, recordUndo = true) => {
    const prev = projectRef.current;
    const rawNext = updater(prev);
    if (rawNext === prev) return;
    const bpb = rawNext.timeSignature[0] || 4;
    let furthestEnd = 0;
    for (const tr of rawNext.tracks) {
      for (const c of tr.clips) {
        const end = c.startBeat + c.durationBeats;
        if (end > furthestEnd) furthestEnd = end;
      }
    }
    const loopEndBar = rawNext.loopEnabled ? Math.ceil(rawNext.loopEndBeat / bpb) : 0;
    const neededBars = Math.max(
      16,
      rawNext.totalBars,
      Math.ceil(furthestEnd / bpb) + 4,
      loopEndBar + 2
    );
    const next = { ...rawNext, totalBars: neededBars, updatedAt: Date.now() };
    projectRef.current = next;
    setProject(next);
    if (recordUndo) {
      const nextHistory = {
        past: [...historyRef.current.past.slice(-39), prev],
        future: [],
      };
      historyRef.current = nextHistory;
      setHistory(nextHistory);
    }
  }, []);

  const handleUndo = useCallback(() => {
    const h = historyRef.current;
    if (h.past.length === 0) return;
    const previous = h.past[h.past.length - 1];
    const nextHistory = {
      past: h.past.slice(0, -1),
      future: [projectRef.current, ...h.future.slice(0, 39)],
    };
    projectRef.current = previous;
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    setProject(previous);
  }, []);

  const handleRedo = useCallback(() => {
    const h = historyRef.current;
    if (h.future.length === 0) return;
    const next = h.future[0];
    const nextHistory = {
      past: [...h.past, projectRef.current],
      future: h.future.slice(1),
    };
    projectRef.current = next;
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    setProject(next);
  }, []);

  // Live MIDI/Drum take clip grows dynamically with playhead while recording
  useEffect(() => {
    if (!isRecording || !midiRecordClipRef.current) return;
    const rec = midiRecordClipRef.current;
    const bpb = projectRef.current.timeSignature[0] || 4;
    const elapsedBeats = playheadBeat - rec.startBeat;
    const needed = Math.max(bpb, Math.ceil((elapsedBeats + 1) / bpb) * bpb);
    const track = projectRef.current.tracks.find((t) => t.id === rec.trackId);
    const clip = track?.clips.find((c) => c.id === rec.clipId);
    if (!clip || needed <= clip.durationBeats) return;
    mutateProject(
      (p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id !== rec.trackId
            ? tr
            : {
                ...tr,
                clips: tr.clips.map((c) =>
                  c.id !== rec.clipId ? c : { ...c, durationBeats: needed }
                ),
              }
        ),
      }),
      false
    );
  }, [isRecording, playheadBeat, mutateProject]);

  // Finalize an active MIDI/Drum live take: flush held notes, snap length, prune empty takes
  const finalizeMidiLiveTake = useCallback(() => {
    const recClip = midiRecordClipRef.current;
    if (!recClip) return;
    midiRecordClipRef.current = null;

    const endBeat = playheadRef.current;
    const flushedNotes: {
      id: string;
      pitch: number;
      startBeat: number;
      durationBeats: number;
      velocity: number;
    }[] = [];

    recordingNoteStartRef.current.forEach((recStart, pitch) => {
      if (recStart.trackId === recClip.trackId) {
        const relStart = Math.max(0, recStart.startBeat - recClip.startBeat);
        const dur = Math.max(0.18, endBeat - recStart.startBeat);
        flushedNotes.push({
          id: uid('n'),
          pitch,
          startBeat: relStart,
          durationBeats: dur,
          velocity: 0.82,
        });
      }
      audioEngine.noteOff(recStart.trackId, pitch);
    });
    recordingNoteStartRef.current.clear();
    setActiveNotes(new Set());

    const track = projectRef.current.tracks.find((t) => t.id === recClip.trackId);
    const existingClip = track?.clips.find((c) => c.id === recClip.clipId);
    if (!existingClip) return;

    const allNotes = [...(existingClip.notes || []), ...flushedNotes];
    if (allNotes.length === 0) {
      // Remove empty ghost clip so failed/cancelled takes don't clutter the timeline
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) =>
            tr.id !== recClip.trackId
              ? tr
              : { ...tr, clips: tr.clips.filter((c) => c.id !== recClip.clipId) }
          ),
        }),
        false
      );
      setSelectedClipId(null);
      return;
    }

    const bpb = projectRef.current.timeSignature[0] || 4;
    const lastNoteEnd = allNotes.reduce(
      (max, n) => Math.max(max, n.startBeat + n.durationBeats),
      0
    );
    const finalDur = Math.max(bpb, Math.ceil(lastNoteEnd / 2) * 2);

    mutateProject((p) => ({
      ...p,
      tracks: p.tracks.map((tr) =>
        tr.id !== recClip.trackId
          ? tr
          : {
              ...tr,
              clips: tr.clips.map((c) =>
                c.id !== recClip.clipId
                  ? c
                  : {
                      ...c,
                      notes: allNotes,
                      durationBeats: finalDur,
                    }
              ),
            }
      ),
    }));
    setSelectedClipId(recClip.clipId);
    showToast(`Saved live take (${allNotes.length} note${allNotes.length === 1 ? '' : 's'})`);
  }, [mutateProject, showToast]);

  const stopRecordingSession = useCallback(() => {
    isRecordingRef.current = false;
    setIsRecording(false);
    setLiveTake(null);

    if (midiRecordClipRef.current) {
      finalizeMidiLiveTake();
    }

    audioEngine.stopAudioRecording().then((res) => {
      if (!res) return;
      const durBeats = Math.max(0.5, secondsToBeats(res.durationSec, projectRef.current.bpm));
      const existingCount =
        projectRef.current.tracks.find((t) => t.id === res.trackId)?.clips.length || 0;
      const newClip: TimelineClip = {
        id: uid('clip'),
        trackId: res.trackId,
        name: `Take ${existingCount + 1}`,
        type: 'audio',
        startBeat: res.startBeat,
        durationBeats: durBeats,
        audioId: res.audioId,
        audioOffsetSec: 0,
        audioDurationSec: res.durationSec,
        peaks: res.peaks,
        gain: 1,
      };
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === res.trackId ? { ...tr, clips: [...tr.clips, newClip] } : tr
        ),
      }));
      setSelectedTrackId(res.trackId);
      setSelectedClipId(newClip.id);
      showToast('Recorded audio take added to timeline');
    });
  }, [finalizeMidiLiveTake, mutateProject, showToast]);

  // Transport actions
  const handleTogglePlay = useCallback(() => {
    audioEngine.ensureContext();
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
      if (isRecordingRef.current) {
        stopRecordingSession();
      }
    } else {
      audioEngine.play(playheadRef.current);
      setIsPlaying(true);
    }
  }, [isPlaying, stopRecordingSession]);

  const handleStop = useCallback(() => {
    if (isRecordingRef.current) {
      stopRecordingSession();
    }
    audioEngine.stop();
    setIsPlaying(false);
    setPlayheadBeat(0);
  }, [stopRecordingSession]);

  const handleToggleRecord = useCallback(async () => {
    if (isStartingRecordRef.current) return;
    audioEngine.ensureContext();
    if (isRecordingRef.current) {
      audioEngine.pause();
      setIsPlaying(false);
      stopRecordingSession();
      return;
    }

    const tracks = projectRef.current.tracks;
    if (tracks.length === 0) {
      showToast('Add a track before recording.');
      return;
    }

    // Smart target selection:
    // 1. Selected track if armed
    // 2. First armed track (preferring audio if none selected)
    // 3. Selected track (auto-arm it)
    // 4. First audio track, else first track
    const selected = tracks.find((t) => t.id === selectedTrackIdRef.current) || null;
    const targetTrack =
      (selected?.armed ? selected : null) ||
      tracks.find((t) => t.armed) ||
      selected ||
      tracks.find((t) => t.type === 'audio') ||
      tracks[0];

    if (targetTrack.type === 'audio') {
      isStartingRecordRef.current = true;
      try {
        const startBeat = playheadRef.current;
        const ok = await audioEngine.startAudioRecording(targetTrack.id, startBeat);
        if (!ok) {
          showToast('Microphone unavailable — allow mic access to record audio.');
          return;
        }
        // Re-sync exact start beat right after mic permission resolves
        const syncedStart = playheadRef.current;
        audioEngine.setRecordStartBeat(syncedStart);

        if (!targetTrack.armed) {
          mutateProject(
            (p) => ({
              ...p,
              tracks: p.tracks.map((tr) =>
                tr.id === targetTrack.id ? { ...tr, armed: true } : tr
              ),
            }),
            false
          );
        }
        selectedTrackIdRef.current = targetTrack.id;
        setSelectedTrackId(targetTrack.id);
        isRecordingRef.current = true;
        setIsRecording(true);
        setLiveTake({ trackId: targetTrack.id, type: 'audio', startBeat: syncedStart });
        audioEngine.play(syncedStart);
        setIsPlaying(true);
        showToast(`Recording audio on ${targetTrack.name}`);
      } finally {
        isStartingRecordRef.current = false;
      }
      return;
    }

    // MIDI / Drum live take recording
    const startBeat = Math.max(0, Math.floor(playheadRef.current));
    const bpb = projectRef.current.timeSignature[0] || 4;
    const clipId = uid('clip');
    const takeNum = targetTrack.clips.filter((c) => c.name.startsWith('Live Take')).length + 1;
    const newClip: TimelineClip = {
      id: clipId,
      trackId: targetTrack.id,
      name: `Live Take ${takeNum}`,
      type: targetTrack.type === 'drum' ? 'drum' : 'midi',
      startBeat,
      durationBeats: Math.max(bpb, Math.ceil((playheadRef.current - startBeat + 1) / bpb) * bpb),
      notes: [],
    };
    midiRecordClipRef.current = { trackId: targetTrack.id, clipId, startBeat };
    recordingNoteStartRef.current.clear();

    mutateProject(
      (p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === targetTrack.id
            ? { ...tr, armed: true, clips: [...tr.clips, newClip] }
            : tr
        ),
      }),
      false
    );
    selectedTrackIdRef.current = targetTrack.id;
    setSelectedTrackId(targetTrack.id);
    setSelectedClipId(clipId);
    isRecordingRef.current = true;
    setIsRecording(true);
    setLiveTake({
      trackId: targetTrack.id,
      type: targetTrack.type === 'drum' ? 'drum' : 'midi',
      startBeat,
      clipId,
    });
    audioEngine.play(playheadRef.current);
    setIsPlaying(true);
    showToast(`Live take on ${targetTrack.name} — play keys A–; or MIDI controller`);
  }, [mutateProject, showToast, stopRecordingSession]);

  // Live note on/off (mouse, QWERTY, or external Web MIDI)
  const triggerNoteOn = useCallback(
    (pitch: number, velocity = 0.82) => {
      const targetId =
        isRecordingRef.current && midiRecordClipRef.current
          ? midiRecordClipRef.current.trackId
          : selectedTrackIdRef.current;
      const track = projectRef.current.tracks.find((t) => t.id === targetId);
      if (!track || track.type === 'audio') return;
      audioEngine.noteOn(track, pitch, velocity);
      setActiveNotes((prev) => {
        const next = new Set(prev);
        next.add(pitch);
        return next;
      });
      if (isRecordingRef.current && midiRecordClipRef.current?.trackId === track.id) {
        recordingNoteStartRef.current.set(pitch, {
          startBeat: playheadRef.current,
          trackId: track.id,
        });
      }
    },
    []
  );

  const triggerNoteOff = useCallback(
    (pitch: number) => {
      const recStart = recordingNoteStartRef.current.get(pitch);
      const trackId = recStart?.trackId || selectedTrackIdRef.current;
      if (trackId) {
        audioEngine.noteOff(trackId, pitch);
      }
      setActiveNotes((prev) => {
        if (!prev.has(pitch)) return prev;
        const next = new Set(prev);
        next.delete(pitch);
        return next;
      });

      const recClip = midiRecordClipRef.current;
      if (recStart && recClip && recStart.trackId === recClip.trackId) {
        recordingNoteStartRef.current.delete(pitch);
        const relStart = Math.max(0, recStart.startBeat - recClip.startBeat);
        const dur = Math.max(0.18, playheadRef.current - recStart.startBeat);
        const bpb = projectRef.current.timeSignature[0] || 4;
        mutateProject(
          (p) => ({
            ...p,
            tracks: p.tracks.map((tr) =>
              tr.id !== recClip.trackId
                ? tr
                : {
                    ...tr,
                    clips: tr.clips.map((c) =>
                      c.id !== recClip.clipId
                        ? c
                        : {
                            ...c,
                            durationBeats: Math.max(
                              c.durationBeats,
                              Math.ceil((relStart + dur) / bpb) * bpb
                            ),
                            notes: [
                              ...(c.notes || []),
                              {
                                id: uid('n'),
                                pitch,
                                startBeat: relStart,
                                durationBeats: dur,
                                velocity: 0.82,
                              },
                            ],
                          }
                    ),
                  }
            ),
          }),
          false
        );
      }
    },
    [mutateProject]
  );

  // Optional Web MIDI hardware controller support
  useEffect(() => {
    const nav = navigator as Navigator & {
      requestMIDIAccess?: () => Promise<{
        inputs: Map<string, { onmidimessage: ((e: { data: Uint8Array | null }) => void) | null }>;
      }>;
    };
    if (!nav.requestMIDIAccess) return;
    let active = true;
    nav
      .requestMIDIAccess()
      .then((access) => {
        if (!active) return;
        access.inputs.forEach((input) => {
          input.onmidimessage = (ev) => {
            if (!ev.data || ev.data.length < 3) return;
            const [status, note, velocity] = ev.data;
            const cmd = status & 0xf0;
            if (cmd === 0x90 && velocity > 0) {
              triggerNoteOn(note, velocity / 127);
            } else if (cmd === 0x80 || (cmd === 0x90 && velocity === 0)) {
              triggerNoteOff(note);
            }
          };
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [triggerNoteOn, triggerNoteOff]);

  // Track & Clip Operations
  const handleAddTrack = useCallback(
    (type: TrackType, instrumentKind: InstrumentKind = 'poly-synth', presetIndex = 0) => {
      const color = TRACK_COLORS[projectRef.current.tracks.length % TRACK_COLORS.length];
      const trackId = uid('trk');
      const preset =
        type === 'audio'
          ? getDefaultInstrument('poly-synth')
          : { ...(INSTRUMENT_PRESETS[instrumentKind]?.[presetIndex] || getDefaultInstrument(instrumentKind)) };

      const clipId = uid('clip');
      const newTrack: Track = {
        id: trackId,
        name:
          type === 'audio'
            ? `Audio ${projectRef.current.tracks.filter((t) => t.type === 'audio').length + 1}`
            : preset.presetName || INSTRUMENT_LABELS[instrumentKind],
        type,
        channelMode: type === 'audio' ? 'mono' : 'stereo',
        color,
        volume: 0.8,
        pan: 0,
        muted: false,
        solo: false,
        armed: type === 'audio',
        monitor: false,
        instrument: preset,
        effects: createDefaultEffects(),
        sends: createDefaultTrackSends(),
        clips:
          type === 'audio'
            ? []
            : [
                {
                  id: clipId,
                  trackId,
                  name: type === 'drum' ? 'Pattern 1' : 'Clip 1',
                  type: type === 'drum' ? 'drum' : 'midi',
                  startBeat: 0,
                  durationBeats: projectRef.current.timeSignature[0],
                  notes: [],
                },
              ],
      };

      mutateProject((p) => ({ ...p, tracks: [...p.tracks, newTrack] }));
      setSelectedTrackId(trackId);
      setSelectedClipId(type === 'audio' ? null : clipId);
      if (type !== 'audio') {
        setDockTab('editor');
      }
    },
    [mutateProject]
  );

  const handleUpdateTrack = useCallback(
    (trackId: string, patch: Partial<Track>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) => (tr.id === trackId ? { ...tr, ...patch } : tr)),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleAddGroupTrack = useCallback(
    (memberTrackIds?: string[]) => {
      const groupId = uid('grp');
      const existingGroups = projectRef.current.tracks.filter((t) => t.type === 'group').length;
      const groupTrack: Track = {
        id: groupId,
        name: `Group ${existingGroups + 1}`,
        type: 'group',
        channelMode: 'stereo',
        color: '#8b7be8',
        volume: 1.0,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('poly-synth'),
        effects: createDefaultEffects(),
        sends: createDefaultTrackSends(),
        clips: [],
        collapsed: false,
      };

      const memberSet = new Set(
        (memberTrackIds || []).filter((id) => {
          const t = projectRef.current.tracks.find((tr) => tr.id === id);
          return t && t.type !== 'group';
        })
      );

      mutateProject((p) => {
        if (memberSet.size === 0) {
          return { ...p, tracks: [...p.tracks, groupTrack] };
        }
        const firstIdx = p.tracks.findIndex((tr) => memberSet.has(tr.id));
        const updated = p.tracks.map((tr) =>
          memberSet.has(tr.id) ? { ...tr, groupId } : tr
        );
        const insertAt = firstIdx >= 0 ? firstIdx : updated.length;
        updated.splice(insertAt, 0, groupTrack);
        return { ...p, tracks: updated };
      });
      setSelectedTrackId(groupId);
      setSelectedClipId(null);
      setSelectedClipIds([]);
      setFxTarget('track');
      setDockTab('effects');
      setPrefs((p) => ({ ...p, showBottomDock: true }));
      showToast(
        memberSet.size > 0
          ? `Created ${groupTrack.name} — add Group FX in Studio Dock`
          : `Created ${groupTrack.name} bus — assign tracks via right-click or Mixer`
      );
    },
    [mutateProject, showToast]
  );

  const handleAssignTrackToGroup = useCallback(
    (trackId: string, groupId: string | null) => {
      mutateProject((p) => {
        const target = p.tracks.find((tr) => tr.id === trackId);
        if (!target || target.type === 'group') return p;
        const validGroup = groupId
          ? p.tracks.find((tr) => tr.id === groupId && tr.type === 'group')
          : null;
        return {
          ...p,
          tracks: p.tracks.map((tr) =>
            tr.id === trackId ? { ...tr, groupId: validGroup ? validGroup.id : null } : tr
          ),
        };
      });
    },
    [mutateProject]
  );

  const handleUngroupTrack = useCallback(
    (groupTrackId: string) => {
      mutateProject((p) => {
        const remaining = p.tracks
          .filter((tr) => tr.id !== groupTrackId)
          .map((tr) => (tr.groupId === groupTrackId ? { ...tr, groupId: null } : tr));
        if (selectedTrackId === groupTrackId) {
          setSelectedTrackId(remaining[0]?.id || null);
        }
        return { ...p, tracks: remaining };
      });
      showToast('Ungrouped tracks');
    },
    [mutateProject, selectedTrackId, showToast]
  );

  const handleMoveTrack = useCallback(
    (
      draggedTrackId: string,
      targetTrackId: string | null,
      position: 'before' | 'after' | 'into'
    ) => {
      if (targetTrackId && draggedTrackId === targetTrackId) return;
      let feedbackMessage: string | null = null;

      mutateProject((p) => {
        const dragged = p.tracks.find((tr) => tr.id === draggedTrackId);
        if (!dragged) return p;

        // Collect moving block: a group moves together with all of its member tracks
        const isGroupDrag = dragged.type === 'group';
        const movingIds = new Set<string>([dragged.id]);
        if (isGroupDrag) {
          for (const tr of p.tracks) {
            if (tr.groupId === dragged.id) movingIds.add(tr.id);
          }
        }

        if (targetTrackId && movingIds.has(targetTrackId)) return p;
        const target = targetTrackId
          ? p.tracks.find((tr) => tr.id === targetTrackId) || null
          : null;
        if (targetTrackId && !target) return p;
        if (isGroupDrag && target && (position === 'into' || target.groupId)) {
          // Do not nest a group inside another group
          if (position === 'into') return p;
        }

        const movingTracks = p.tracks.filter((tr) => movingIds.has(tr.id));
        const remaining = p.tracks.filter((tr) => !movingIds.has(tr.id));

        if (!target) {
          // Dropped on empty footer area: move to end and ungroup if single track
          const updatedMoving = isGroupDrag
            ? movingTracks
            : movingTracks.map((tr) => ({ ...tr, groupId: null }));
          if (!isGroupDrag && dragged.groupId) {
            feedbackMessage = `Moved "${dragged.name}" out of group`;
          }
          return { ...p, tracks: [...remaining, ...updatedMoving] };
        }

        if (position === 'into' && target.type === 'group' && !isGroupDrag) {
          const nextRemaining = remaining.map((tr) =>
            tr.id === target.id ? { ...tr, collapsed: false } : tr
          );
          // Insert after the group's existing last member (or right after the group header)
          let insertIdx = nextRemaining.findIndex((tr) => tr.id === target.id) + 1;
          for (let i = insertIdx; i < nextRemaining.length; i++) {
            if (nextRemaining[i].groupId === target.id) {
              insertIdx = i + 1;
            }
          }
          const updatedMoving = movingTracks.map((tr) => ({ ...tr, groupId: target.id }));
          nextRemaining.splice(insertIdx, 0, ...updatedMoving);
          if (dragged.groupId !== target.id) {
            feedbackMessage = `Moved "${dragged.name}" into ${target.name}`;
          }
          return { ...p, tracks: nextRemaining };
        }

        let targetIdx = remaining.findIndex((tr) => tr.id === target.id);
        if (targetIdx < 0) return p;

        let insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
        let nextGroupId: string | null = isGroupDrag ? null : target.groupId || null;

        if (target.type === 'group' && position === 'after') {
          if (isGroupDrag) {
            // Skip past target group's member block so groups never split another group
            let endIdx = targetIdx + 1;
            while (endIdx < remaining.length && remaining[endIdx].groupId === target.id) {
              endIdx++;
            }
            insertIdx = endIdx;
          } else {
            // Dropping right below a group header places the track at the top of that group
            nextGroupId = target.id;
          }
        }

        const nextRemaining =
          !isGroupDrag && nextGroupId === target.id && target.type === 'group' && target.collapsed
            ? remaining.map((tr) => (tr.id === target.id ? { ...tr, collapsed: false } : tr))
            : [...remaining];

        const updatedMoving = isGroupDrag
          ? movingTracks
          : movingTracks.map((tr) => ({ ...tr, groupId: nextGroupId }));
        nextRemaining.splice(insertIdx, 0, ...updatedMoving);

        if (!isGroupDrag && dragged.groupId !== nextGroupId) {
          if (nextGroupId) {
            const grp = nextRemaining.find((tr) => tr.id === nextGroupId);
            if (grp) feedbackMessage = `Moved "${dragged.name}" into ${grp.name}`;
          } else if (dragged.groupId) {
            feedbackMessage = `Moved "${dragged.name}" out of group`;
          }
        }

        return { ...p, tracks: nextRemaining };
      });

      if (feedbackMessage) {
        showToast(feedbackMessage);
      }
    },
    [mutateProject, showToast]
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      mutateProject((p) => {
        if (p.tracks.length <= 1) return p;
        const remaining = p.tracks
          .filter((tr) => tr.id !== trackId)
          .map((tr) => (tr.groupId === trackId ? { ...tr, groupId: null } : tr));
        if (selectedTrackId === trackId) {
          const nextId = remaining[0]?.id || null;
          setSelectedTrackId(nextId);
          setSelectedTrackIds(nextId ? [nextId] : []);
          setSelectedClipId(remaining[0]?.clips[0]?.id || null);
          setSelectedClipIds(remaining[0]?.clips[0]?.id ? [remaining[0].clips[0].id] : []);
        } else {
          setSelectedTrackIds((prev) => prev.filter((id) => id !== trackId));
        }
        return { ...p, tracks: remaining };
      });
    },
    [mutateProject, selectedTrackId]
  );

  const handleDeleteSelectedTracks = useCallback(
    (trackIds: string[]) => {
      if (trackIds.length === 0) return;
      const dropSet = new Set(trackIds);
      mutateProject((p) => {
        const remaining = p.tracks
          .filter((tr) => !dropSet.has(tr.id))
          .map((tr) => (tr.groupId && dropSet.has(tr.groupId) ? { ...tr, groupId: null } : tr));
        if (remaining.length === 0) return p;
        const nextId = remaining[0]?.id || null;
        setSelectedTrackId(nextId);
        setSelectedTrackIds(nextId ? [nextId] : []);
        setSelectedClipId(remaining[0]?.clips[0]?.id || null);
        setSelectedClipIds(remaining[0]?.clips[0]?.id ? [remaining[0].clips[0].id] : []);
        return { ...p, tracks: remaining };
      });
      showToast(`Deleted ${trackIds.length} tracks`);
    },
    [mutateProject, showToast]
  );

  const handleDuplicateTrack = useCallback(
    (trackId: string) => {
      mutateProject((p) => {
        const src = p.tracks.find((tr) => tr.id === trackId);
        if (!src) return p;
        const newId = uid('trk');
        const copy: Track = {
          ...src,
          id: newId,
          name: `${src.name} Copy`,
          clips: src.clips.map((c) => ({ ...c, id: uid('clip'), trackId: newId })),
        };
        const idx = p.tracks.findIndex((t) => t.id === trackId);
        const tracks = [...p.tracks];
        tracks.splice(idx + 1, 0, copy);
        setSelectedTrackId(newId);
        return { ...p, tracks };
      });
    },
    [mutateProject]
  );

  const handleAddClip = useCallback(
    (trackId: string, startBeat: number, durationBeats?: number) => {
      const track = projectRef.current.tracks.find((t) => t.id === trackId);
      if (!track || track.type === 'audio') return;
      const newClip: TimelineClip = {
        id: uid('clip'),
        trackId,
        name: track.type === 'drum' ? 'New Pattern' : 'New Clip',
        type: track.type === 'drum' ? 'drum' : 'midi',
        startBeat,
        durationBeats: durationBeats || projectRef.current.timeSignature[0],
        notes: [],
      };
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === trackId ? { ...tr, clips: [...tr.clips, newClip] } : tr
        ),
      }));
      setSelectedTrackId(trackId);
      setSelectedClipId(newClip.id);
      setDockTab('editor');
    },
    [mutateProject]
  );

  const handleUpdateClip = useCallback(
    (trackId: string, clipId: string, patch: Partial<TimelineClip>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) =>
            tr.id !== trackId
              ? tr
              : {
                  ...tr,
                  clips: tr.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
                }
          ),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleMoveClip = useCallback(
    (fromTrackId: string, toTrackId: string, clipId: string, nextStartBeat: number) => {
      const clampedBeat = Math.max(0, nextStartBeat);
      const fromTrack = projectRef.current.tracks.find((tr) => tr.id === fromTrackId);
      const toTrack = projectRef.current.tracks.find((tr) => tr.id === toTrackId);
      const clip = fromTrack?.clips.find((c) => c.id === clipId);
      if (!fromTrack || !toTrack || !clip) return;
      // Strict compatibility: MIDI -> MIDI, Drum -> Drum, Audio -> Audio
      if (clip.type !== toTrack.type) {
        showToast(
          clip.type === 'audio'
            ? 'Audio clips can only move to audio tracks'
            : clip.type === 'drum'
            ? 'Drum patterns can only move to drum tracks'
            : 'MIDI patterns can only move to MIDI tracks'
        );
        return;
      }
      if (fromTrackId === toTrackId && Math.abs(clip.startBeat - clampedBeat) < 0.001) {
        return;
      }

      mutateProject((p) => {
        const src = p.tracks.find((tr) => tr.id === fromTrackId);
        const dst = p.tracks.find((tr) => tr.id === toTrackId);
        const target = src?.clips.find((c) => c.id === clipId);
        if (!src || !dst || !target || target.type !== dst.type) return p;

        if (fromTrackId === toTrackId) {
          return {
            ...p,
            tracks: p.tracks.map((tr) =>
              tr.id !== fromTrackId
                ? tr
                : {
                    ...tr,
                    clips: tr.clips.map((c) =>
                      c.id === clipId ? { ...c, startBeat: clampedBeat } : c
                    ),
                  }
            ),
          };
        }

        const movedClip: TimelineClip = {
          ...target,
          trackId: toTrackId,
          startBeat: clampedBeat,
          color: undefined,
        };
        return {
          ...p,
          tracks: p.tracks.map((tr) => {
            if (tr.id === fromTrackId) {
              return { ...tr, clips: tr.clips.filter((c) => c.id !== clipId) };
            }
            if (tr.id === toTrackId) {
              return { ...tr, clips: [...tr.clips, movedClip] };
            }
            return tr;
          }),
        };
      }, true);

      setSelectedTrackId(toTrackId);
      setSelectedClipId(clipId);
    },
    [mutateProject, showToast]
  );

  const handleSplitClip = useCallback(() => {
    if (!selectedTrackId || !selectedClipId) return;
    const cutBeat = playheadRef.current;
    const curTrack = projectRef.current.tracks.find((t) => t.id === selectedTrackId);
    const curClip = curTrack?.clips.find((c) => c.id === selectedClipId);
    if (!curTrack || !curClip) return;
    if (cutBeat <= curClip.startBeat + 0.25 || cutBeat >= curClip.startBeat + curClip.durationBeats - 0.25) {
      showToast('Place playhead inside the selected clip to split');
      return;
    }
    mutateProject((p) => {
      const track = p.tracks.find((t) => t.id === selectedTrackId);
      const clip = track?.clips.find((c) => c.id === selectedClipId);
      if (!track || !clip) return p;
      const clipEnd = clip.startBeat + clip.durationBeats;
      if (cutBeat <= clip.startBeat + 0.25 || cutBeat >= clipEnd - 0.25) {
        return p;
      }

      const leftDur = cutBeat - clip.startBeat;
      const rightDur = clipEnd - cutBeat;

      const leftClip: TimelineClip = {
        ...clip,
        durationBeats: leftDur,
        notes: clip.notes?.filter((n) => n.startBeat < leftDur),
      };

      const rightClip: TimelineClip = {
        ...clip,
        id: uid('clip'),
        name: `${clip.name} (2)`,
        startBeat: cutBeat,
        durationBeats: rightDur,
        audioOffsetSec:
          clip.type === 'audio'
            ? (clip.audioOffsetSec || 0) + (leftDur * 60) / p.bpm
            : undefined,
        notes: clip.notes
          ?.filter((n) => n.startBeat >= leftDur)
          .map((n) => ({ ...n, id: uid('n'), startBeat: n.startBeat - leftDur })),
      };

      setSelectedClipId(rightClip.id);
      return {
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id !== selectedTrackId
            ? tr
            : {
                ...tr,
                clips: tr.clips.flatMap((c) => (c.id === clip.id ? [leftClip, rightClip] : [c])),
              }
        ),
      };
    });
  }, [mutateProject, selectedClipId, selectedTrackId, showToast]);

  const handleDuplicateClip = useCallback(() => {
    if (!selectedTrackId || !selectedClipId) return;
    mutateProject((p) => {
      const track = p.tracks.find((t) => t.id === selectedTrackId);
      const clip = track?.clips.find((c) => c.id === selectedClipId);
      if (!track || !clip) return p;
      const copy: TimelineClip = {
        ...clip,
        id: uid('clip'),
        startBeat: clip.startBeat + clip.durationBeats,
        notes: clip.notes?.map((n) => ({ ...n, id: uid('n') })),
      };
      setSelectedClipId(copy.id);
      return {
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === selectedTrackId ? { ...tr, clips: [...tr.clips, copy] } : tr
        ),
      };
    });
  }, [mutateProject, selectedClipId, selectedTrackId]);

  const handleDeleteClip = useCallback(() => {
    const idsToDelete = new Set(
      selectedClipIds.length > 0 ? selectedClipIds : selectedClipId ? [selectedClipId] : []
    );
    if (idsToDelete.size === 0) return;
    mutateProject((p) => ({
      ...p,
      tracks: p.tracks.map((tr) => ({
        ...tr,
        clips: tr.clips.filter((c) => !idsToDelete.has(c.id)),
      })),
    }));
    setSelectedClipId(null);
    setSelectedClipIds([]);
  }, [mutateProject, selectedClipId, selectedClipIds]);

  const handleSelectAllClips = useCallback(() => {
    const allIds: string[] = [];
    let firstTrackId: string | null = null;
    for (const tr of projectRef.current.tracks) {
      for (const c of tr.clips) {
        if (!firstTrackId) firstTrackId = tr.id;
        allIds.push(c.id);
      }
    }
    if (allIds.length === 0) {
      showToast('No clips to select');
      return;
    }
    setSelectedClipIds(allIds);
    setSelectedClipId(allIds[0]);
    if (firstTrackId) setSelectedTrackId(firstTrackId);
    showToast(`Selected ${allIds.length} ${allIds.length === 1 ? 'clip' : 'clips'}`);
  }, [showToast]);

  const handleCopyClip = useCallback(() => {
    if (!selectedTrackId || !selectedClipId) {
      showToast('Select a clip to copy');
      return;
    }
    const track = projectRef.current.tracks.find((t) => t.id === selectedTrackId);
    const clip = track?.clips.find((c) => c.id === selectedClipId);
    if (!clip) return;
    const cloned: TimelineClip = {
      ...clip,
      notes: clip.notes?.map((n) => ({ ...n })),
      peaks: clip.peaks ? [...clip.peaks] : undefined,
    };
    setClipboardClip(cloned);
    clipboardClipRef.current = cloned;
    showToast(`Copied "${clip.name}"`);
  }, [selectedClipId, selectedTrackId, showToast]);

  const handlePasteClip = useCallback(() => {
    const src = clipboardClipRef.current;
    if (!src) {
      showToast('Clipboard is empty — copy a clip with Ctrl+C first');
      return;
    }
    const proj = projectRef.current;
    const targetTrack =
      proj.tracks.find((t) => t.id === selectedTrackIdRef.current && t.type === src.type) ||
      proj.tracks.find((t) => t.id === src.trackId) ||
      proj.tracks.find((t) => t.type === src.type);
    if (!targetTrack) {
      showToast(`No compatible ${src.type} track found to paste into`);
      return;
    }
    const pasteBeat = Math.max(
      0,
      prefs.snapBeats > 0
        ? Math.round(playheadRef.current / prefs.snapBeats) * prefs.snapBeats
        : playheadRef.current
    );
    const pasted: TimelineClip = {
      ...src,
      id: uid('clip'),
      trackId: targetTrack.id,
      startBeat: pasteBeat,
      notes: src.notes?.map((n) => ({ ...n, id: uid('n') })),
      peaks: src.peaks ? [...src.peaks] : undefined,
    };
    mutateProject((p) => ({
      ...p,
      totalBars: Math.max(
        p.totalBars,
        Math.ceil((pasteBeat + pasted.durationBeats) / (p.timeSignature[0] || 4)) + 2
      ),
      tracks: p.tracks.map((tr) =>
        tr.id === targetTrack.id ? { ...tr, clips: [...tr.clips, pasted] } : tr
      ),
    }));
    setSelectedTrackId(targetTrack.id);
    setSelectedClipId(pasted.id);
    showToast(`Pasted "${pasted.name}"`);
  }, [mutateProject, prefs.snapBeats, showToast]);

  const handleQuickSave = useCallback(async () => {
    saveProjectToStorage(projectRef.current);
    const libRes = await saveProjectToLibrary(projectRef.current);
    await refreshLibraryProjects();
    if (savedFileHandleRef.current) {
      try {
        const writable = await savedFileHandleRef.current.createWritable();
        await writable.write(JSON.stringify({ ...projectRef.current, updatedAt: Date.now() }, null, 2));
        await writable.close();
        showToast('Saved changes to file & Hexa Studio');
        return;
      } catch {
        // Fallback to local library confirmation if handle permissions lapsed
      }
    }
    if (libRes.ok) {
      showToast(
        window.hexaStorage
          ? `Saved "${projectRef.current.name}" to Hexa Studio/Projects`
          : `Saved "${projectRef.current.name}" to Hexa Studio library`
      );
    } else {
      showToast('Project saved locally');
    }
  }, [refreshLibraryProjects, showToast]);

  const handleImportAudioFile = useCallback(
    async (trackId: string | null, file: File, startBeat?: number) => {
      try {
        const result = await audioEngine.loadAudioFile(file);
        const durBeats = Math.max(1, secondsToBeats(result.durationSec, projectRef.current.bpm));
        const clipStart = Math.max(0, startBeat ?? playheadRef.current);
        const clipName = file.name.replace(/\.[^/.]+$/, '');

        if (!trackId) {
          const newTrackId = uid('trk');
          const color = TRACK_COLORS[projectRef.current.tracks.length % TRACK_COLORS.length];
          const newClip: TimelineClip = {
            id: uid('clip'),
            trackId: newTrackId,
            name: clipName,
            type: 'audio',
            startBeat: clipStart,
            durationBeats: durBeats,
            audioId: result.audioId,
            audioOffsetSec: 0,
            audioDurationSec: result.durationSec,
            peaks: result.peaks,
            gain: 1,
          };
          const newTrack: Track = {
            id: newTrackId,
            name: clipName || `Audio ${projectRef.current.tracks.filter((t) => t.type === 'audio').length + 1}`,
            type: 'audio',
            channelMode: 'stereo',
            color,
            volume: 0.85,
            pan: 0,
            muted: false,
            solo: false,
            armed: false,
            monitor: false,
            instrument: getDefaultInstrument('poly-synth'),
            effects: createDefaultEffects(),
            sends: createDefaultTrackSends(),
            clips: [newClip],
          };
          mutateProject((p) => ({
            ...p,
            totalBars: Math.max(
              p.totalBars,
              Math.ceil((clipStart + durBeats) / p.timeSignature[0]) + 2
            ),
            tracks: [...p.tracks, newTrack],
          }));
          setSelectedTrackId(newTrackId);
          setSelectedClipId(newClip.id);
          showToast(`Created audio track "${newTrack.name}"`);
          return;
        }

        const targetTrack = projectRef.current.tracks.find((t) => t.id === trackId);
        if (!targetTrack || targetTrack.type !== 'audio') {
          showToast('Audio files can only be dropped on an Audio track or empty space.');
          return;
        }

        const newClip: TimelineClip = {
          id: uid('clip'),
          trackId,
          name: clipName,
          type: 'audio',
          startBeat: clipStart,
          durationBeats: durBeats,
          audioId: result.audioId,
          audioOffsetSec: 0,
          audioDurationSec: result.durationSec,
          peaks: result.peaks,
          gain: 1,
        };
        mutateProject((p) => ({
          ...p,
          totalBars: Math.max(
            p.totalBars,
            Math.ceil((clipStart + durBeats) / p.timeSignature[0]) + 2
          ),
          tracks: p.tracks.map((tr) =>
            tr.id === trackId ? { ...tr, clips: [...tr.clips, newClip] } : tr
          ),
        }));
        setSelectedTrackId(trackId);
        setSelectedClipId(newClip.id);
        showToast(`Imported ${file.name}`);
      } catch {
        showToast('Could not decode audio file. Try WAV, MP3, or OGG.');
      }
    },
    [mutateProject, showToast]
  );

  const handleImportMidiFile = useCallback(
    async (trackId: string | null, file: File, startBeat?: number) => {
      try {
        const parsed = await parseMidiFile(file);
        if (parsed.notes.length === 0) {
          showToast('No playable notes found in that MIDI file.');
          return;
        }
        const bpb = projectRef.current.timeSignature[0] || 4;
        const clipStart = Math.max(0, startBeat ?? playheadRef.current);
        const clipDur = Math.max(bpb, Math.ceil(parsed.durationBeats / bpb) * bpb);

        if (!trackId) {
          const newTrackId = uid('trk');
          const color = TRACK_COLORS[projectRef.current.tracks.length % TRACK_COLORS.length];
          const clipId = uid('clip');
          const newClip: TimelineClip = {
            id: clipId,
            trackId: newTrackId,
            name: parsed.name,
            type: 'midi',
            startBeat: clipStart,
            durationBeats: clipDur,
            notes: parsed.notes,
          };
          const newTrack: Track = {
            id: newTrackId,
            name: parsed.name || `MIDI ${projectRef.current.tracks.filter((t) => t.type === 'midi').length + 1}`,
            type: 'midi',
            channelMode: 'stereo',
            color,
            volume: 0.8,
            pan: 0,
            muted: false,
            solo: false,
            armed: false,
            monitor: false,
            instrument: getDefaultInstrument('poly-synth'),
            effects: createDefaultEffects(),
            sends: createDefaultTrackSends(),
            clips: [newClip],
          };
          mutateProject((p) => ({
            ...p,
            totalBars: Math.max(p.totalBars, Math.ceil((clipStart + clipDur) / bpb) + 2),
            tracks: [...p.tracks, newTrack],
          }));
          setSelectedTrackId(newTrackId);
          setSelectedClipId(clipId);
          setDockTab('editor');
          showToast(`Created MIDI track "${newTrack.name}" (${parsed.notes.length} notes)`);
          return;
        }

        const targetTrack = projectRef.current.tracks.find((t) => t.id === trackId);
        if (!targetTrack || targetTrack.type !== 'midi' || targetTrack.id !== selectedTrackIdRef.current) {
          showToast('MIDI files can only be dropped on the selected MIDI track or empty space.');
          return;
        }

        const clipId = uid('clip');
        const newClip: TimelineClip = {
          id: clipId,
          trackId,
          name: parsed.name,
          type: 'midi',
          startBeat: clipStart,
          durationBeats: clipDur,
          notes: parsed.notes,
        };
        mutateProject((p) => ({
          ...p,
          totalBars: Math.max(p.totalBars, Math.ceil((clipStart + clipDur) / bpb) + 2),
          tracks: p.tracks.map((tr) =>
            tr.id === trackId ? { ...tr, clips: [...tr.clips, newClip] } : tr
          ),
        }));
        setSelectedTrackId(trackId);
        setSelectedClipId(clipId);
        setDockTab('editor');
        showToast(`Imported MIDI "${parsed.name}" (${parsed.notes.length} notes)`);
      } catch {
        showToast('Could not read MIDI file. Make sure it is a valid .mid / .midi file.');
      }
    },
    [mutateProject, showToast]
  );

  // Instrument & Effects updates
  const handleUpdateInstrument = useCallback(
    (trackId: string, patch: Partial<InstrumentParams>) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) =>
            tr.id === trackId
              ? { ...tr, instrument: { ...tr.instrument, ...patch } }
              : tr
          ),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleSelectInstrumentKind = useCallback(
    (trackId: string, kind: InstrumentKind) => {
      const preset = getDefaultInstrument(kind);
      mutateProject((p) => ({
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.id === trackId
            ? {
                ...tr,
                type: kind === 'drum-kit' ? 'drum' : 'midi',
                instrument: preset,
                clips: tr.clips.map((c) =>
                  c.type === 'audio' ? c : { ...c, type: kind === 'drum-kit' ? 'drum' : 'midi' }
                ),
              }
            : tr
        ),
      }));
    },
    [mutateProject]
  );

  const handleUpdateTrackEffects = useCallback(
    (trackId: string, effects: TrackEffects) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) => (tr.id === trackId ? { ...tr, effects } : tr)),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleUpdateMasterEffects = useCallback(
    (patch: Partial<MasterEffects>) => {
      mutateProject((p) => ({ ...p, master: { ...p.master, ...patch } }), false);
    },
    [mutateProject]
  );

  const handleUpdateSendBuses = useCallback(
    (patch: Partial<SendBuses>) => {
      mutateProject((p) => {
        const current = p.sends ?? createDefaultSendBuses();
        return {
          ...p,
          sends: {
            reverb: patch.reverb ?? current.reverb,
            delay: patch.delay ?? current.delay,
          },
        };
      }, false);
    },
    [mutateProject]
  );

  // Key / Scale & mid-song key-change automation handlers
  const handleKeyChange = useCallback(
    (keyRoot: number, scaleId: ScaleId) => {
      mutateProject((p) => ({ ...p, keyRoot, scaleId }));
      showToast(`Project key set to ${formatKeyName(keyRoot, scaleId)}`);
    },
    [mutateProject, showToast]
  );

  const handleAddKeyChange = useCallback(
    (beat: number, root: number, scale: ScaleId) => {
      const cleanBeat = Math.max(0.25, beat);
      mutateProject((p) => {
        const nextMarkers = [
          ...(p.keyChanges || []).filter((m) => Math.abs(m.beat - cleanBeat) > 0.2),
          { id: uid('kc'), beat: cleanBeat, root, scale },
        ].sort((a, b) => a.beat - b.beat);
        return { ...p, keyChanges: nextMarkers };
      });
      const bpb = projectRef.current.timeSignature[0] || 4;
      showToast(`Added key change (${formatKeyName(root, scale, true)}) at Bar ${Math.floor(cleanBeat / bpb) + 1}`);
    },
    [mutateProject, showToast]
  );

  const handleUpdateKeyChange = useCallback(
    (id: string, patch: Partial<KeyChangeMarker>) => {
      mutateProject(
        (p) => ({
          ...p,
          keyChanges: (p.keyChanges || [])
            .map((m) => (m.id === id ? { ...m, ...patch } : m))
            .sort((a, b) => a.beat - b.beat),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleDeleteKeyChange = useCallback(
    (id: string) => {
      mutateProject((p) => ({
        ...p,
        keyChanges: (p.keyChanges || []).filter((m) => m.id !== id),
      }));
      showToast('Removed key change marker');
    },
    [mutateProject, showToast]
  );

  const handleTransposeSectionToKey = useCallback(
    (markerId: string) => {
      mutateProject((p) => {
        const markers = getSortedKeyChanges(p);
        const idx = markers.findIndex((m) => m.id === markerId);
        if (idx < 0) return p;
        const target = markers[idx];
        const prevKey = getKeyAtBeat(p, Math.max(0, target.beat - 0.01));
        const endBeat = markers[idx + 1]?.beat ?? Number.POSITIVE_INFINITY;
        let transposedCount = 0;

        const tracks = p.tracks.map((tr) => {
          if (tr.type !== 'midi') return tr;
          return {
            ...tr,
            clips: tr.clips.map((c) => {
              if (!c.notes || c.notes.length === 0) return c;
              const notes = c.notes.map((n) => {
                const absBeat = c.startBeat + n.startBeat;
                if (absBeat < target.beat - 0.001 || absBeat >= endBeat - 0.001) return n;
                const nextPitch = transposePitchBetweenKeys(
                  n.pitch,
                  prevKey.root,
                  prevKey.scale,
                  target.root,
                  target.scale
                );
                if (nextPitch !== n.pitch) transposedCount++;
                return { ...n, pitch: nextPitch };
              });
              return { ...c, notes };
            }),
          };
        });
        showToast(
          transposedCount > 0
            ? `Transposed ${transposedCount} note${transposedCount === 1 ? '' : 's'} into ${formatKeyName(target.root, target.scale, true)}`
            : `All notes in this section already fit ${formatKeyName(target.root, target.scale, true)}`
        );
        return { ...p, tracks };
      });
    },
    [mutateProject, showToast]
  );

  const handleUpdateAutomation = useCallback(
    (trackId: string, lane: AutomationLane) => {
      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) => {
            if (tr.id !== trackId) return tr;
            const existing = tr.automation || [];
            const idx = existing.findIndex((l) => l.param === lane.param);
            const nextAuto =
              idx >= 0
                ? existing.map((l, i) => (i === idx ? lane : l))
                : [...existing, lane];
            return { ...tr, automation: nextAuto };
          }),
        }),
        false
      );
    },
    [mutateProject]
  );

  const handleRequestAddAutomation = useCallback(
    (trackId: string, param: AutomationParamId, currentNorm: number) => {
      const targetTrack = projectRef.current.tracks.find((tr) => tr.id === trackId);
      if (!targetTrack) return;
      const clampedVal = Math.max(0, Math.min(1, Number.isFinite(currentNorm) ? currentNorm : 0.5));
      const meta = getAutomationParamMeta(param);

      mutateProject(
        (p) => ({
          ...p,
          tracks: p.tracks.map((tr) => {
            if (tr.id !== trackId) return tr;
            const existing = tr.automation || [];
            const idx = existing.findIndex((l) => l.param === param);
            if (idx >= 0) {
              const lane = existing[idx];
              if (lane.points.length > 0 && lane.enabled) return tr;
              const nextLane: AutomationLane = {
                ...lane,
                enabled: true,
                points:
                  lane.points.length > 0
                    ? lane.points
                    : [{ id: uid('ap'), beat: 0, value: clampedVal }],
              };
              return {
                ...tr,
                automation: existing.map((l, i) => (i === idx ? nextLane : l)),
              };
            }
            const newLane: AutomationLane = {
              id: uid('auto'),
              param,
              enabled: true,
              points: [{ id: uid('ap'), beat: 0, value: clampedVal }],
            };
            return { ...tr, automation: [...existing, newLane] };
          }),
        }),
        true
      );

      setSelectedTrackId(trackId);
      setAutomationRevealRequest({ trackId, param, nonce: Date.now() });
      showToast(`Added "${meta.label}" automation to ${targetTrack.name}`);
    },
    [mutateProject, showToast]
  );

  // Global keyboard shortcuts + playable QWERTY synth keyboard
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === 'a') {
        e.preventDefault();
        handleSelectAllClips();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'c') {
        e.preventDefault();
        handleCopyClip();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'p') {
        e.preventDefault();
        handlePasteClip();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'e') {
        e.preventDefault();
        handleSplitClip();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 's') {
        e.preventDefault();
        void handleQuickSave();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === 'd') {
        e.preventDefault();
        handleDuplicateClip();
        return;
      }
      if (e.key === 'Escape') {
        setSelectedClipId(null);
        setSelectedClipIds([]);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        handleStop();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (selectedClipIds.length > 0 || selectedClipId) {
          e.preventDefault();
          handleDeleteClip();
        }
        return;
      }

      // Playable virtual instrument keys (Ableton-style A–;)
      if (!e.repeat && !e.metaKey && !e.ctrlKey && key in PIANO_KEY_BINDINGS) {
        const offset = PIANO_KEY_BINDINGS[key];
        const baseMidi = (octave + 1) * 12;
        const pitch = baseMidi + offset;
        if (!heldQwertyRef.current.has(key)) {
          heldQwertyRef.current.add(key);
          triggerNoteOn(pitch, 0.8);
          return;
        }
      }

      if (key === 'r' && !e.metaKey && !e.ctrlKey) {
        handleToggleRecord();
      } else if (key === 'm' && !e.metaKey && !e.ctrlKey) {
        setPrefs((p) => ({ ...p, metronomeEnabled: !p.metronomeEnabled }));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key in PIANO_KEY_BINDINGS && heldQwertyRef.current.has(key)) {
        heldQwertyRef.current.delete(key);
        const baseMidi = (octave + 1) * 12;
        triggerNoteOff(baseMidi + PIANO_KEY_BINDINGS[key]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    handleCopyClip,
    handleDeleteClip,
    handleDuplicateClip,
    handlePasteClip,
    handleQuickSave,
    handleRedo,
    handleSelectAllClips,
    handleSplitClip,
    handleStop,
    handleTogglePlay,
    handleToggleRecord,
    handleUndo,
    mutateProject,
    octave,
    selectedClipId,
    selectedClipIds,
    triggerNoteOff,
    triggerNoteOn,
  ]);

  // Dock vertical resize handler (locked to minimum height so plugins never crush or crop)
  const handleDockResizeDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dockResizeRef.current = {
      startY: e.clientY,
      startH: Math.max(MIN_BOTTOM_DOCK_HEIGHT, prefs.bottomDockHeight),
    };
    setIsResizingDock(true);
  };
  const handleDockResizeMove = (e: React.PointerEvent) => {
    if (!dockResizeRef.current) return;
    const dy = dockResizeRef.current.startY - e.clientY;
    const nextH = Math.max(
      MIN_BOTTOM_DOCK_HEIGHT,
      Math.min(MAX_BOTTOM_DOCK_HEIGHT, dockResizeRef.current.startH + dy)
    );
    setPrefs((p) => ({ ...p, bottomDockHeight: nextH }));
  };
  const handleDockResizeUp = () => {
    if (dockResizeRef.current) {
      dockResizeRef.current = null;
      setIsResizingDock(false);
    }
  };

  const selectedTrack = project.tracks.find((t) => t.id === selectedTrackId) || null;
  const selectedClip = selectedTrack?.clips.find((c) => c.id === selectedClipId) || null;

  return (
    <div
      className="flex flex-col h-screen w-screen overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
      onPointerMove={handleDockResizeMove}
      onPointerUp={handleDockResizeUp}
      onDragOver={(e) => {
        const kind = classifyDragTransfer(e.dataTransfer);
        if (kind === 'none') return;
        e.preventDefault();
        setAppDragKind(kind);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setAppDragKind(null);
        }
      }}
      onDrop={(e) => {
        const kind = classifyDragTransfer(e.dataTransfer);
        if (kind === 'none') return;
        e.preventDefault();
        setAppDragKind(null);
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        const realKind = classifyDroppedFile(file);
        if (realKind === 'unsupported') {
          showToast('Unsupported file. Drop an audio (.wav, .mp3, .ogg, .flac, .m4a) or MIDI (.mid, .midi) file.');
          return;
        }
        const sel = projectRef.current.tracks.find((t) => t.id === selectedTrackIdRef.current) || null;
        if (!sel) {
          // No track selected: automatically create the matching track type at the playhead
          if (realKind === 'audio') handleImportAudioFile(null, file, playheadRef.current);
          else handleImportMidiFile(null, file, playheadRef.current);
          return;
        }
        if (realKind === 'audio') {
          if (sel.type === 'audio') handleImportAudioFile(sel.id, file, playheadRef.current);
          else showToast('Drop audio on an Audio track, or on empty space below tracks to create a new Audio track.');
          return;
        }
        if (sel.type === 'midi') {
          handleImportMidiFile(sel.id, file, playheadRef.current);
        } else {
          showToast('MIDI files can only be dropped on a selected MIDI track or empty space below tracks.');
        }
      }}
    >
      {/* Hidden global audio import input */}
      <input
        ref={globalAudioFileRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const targetAudio =
            project.tracks.find((t) => t.id === selectedTrackId && t.type === 'audio') ||
            project.tracks.find((t) => t.type === 'audio');
          handleImportAudioFile(targetAudio ? targetAudio.id : null, f);
          e.target.value = '';
        }}
      />

      {/* Top Transport & Workspace Bar */}
      <TransportBar
        project={project}
        prefs={prefs}
        isPlaying={isPlaying}
        isRecording={isRecording}
        playheadBeat={playheadBeat}
        isMaximized={isWindowMaximized}
        onWindowClose={() => setShowCloseConfirm(true)}
        onWindowMinimize={() => {
          if (window.hexaWindow?.isDesktop) {
            window.hexaWindow.minimize().catch(() => {});
          } else {
            setIsWindowMinimized(true);
          }
        }}
        onWindowMaximize={() => {
          if (window.hexaWindow?.isDesktop) {
            window.hexaWindow.toggleMaximize().then((m) => setIsWindowMaximized(Boolean(m))).catch(() => {});
            return;
          }
          if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen?.().catch(() => {
              setIsWindowMaximized((v) => !v);
            });
          } else {
            document.exitFullscreen?.().catch(() => {
              setIsWindowMaximized(false);
            });
          }
        }}
        onTogglePlay={handleTogglePlay}
        onStop={handleStop}
        onToggleRecord={handleToggleRecord}
        onToggleLoop={() =>
          mutateProject((p) => ({ ...p, loopEnabled: !p.loopEnabled }), false)
        }
        onToggleMetronome={() =>
          setPrefs((p) => ({ ...p, metronomeEnabled: !p.metronomeEnabled }))
        }
        onBpmChange={(bpm) => mutateProject((p) => ({ ...p, bpm }), false)}
        onTimeSigChange={(timeSignature) =>
          mutateProject((p) => ({ ...p, timeSignature }), false)
        }
        onKeyChange={handleKeyChange}
        onAddKeyChangeAtPlayhead={(root, scale) => {
          const bpb = project.timeSignature[0] || 4;
          const barBeat = Math.max(bpb, Math.round(playheadBeat / bpb) * bpb);
          handleAddKeyChange(barBeat, root, scale);
        }}
        onProjectNameChange={(name) => mutateProject((p) => ({ ...p, name }), false)}
        onToggleBottomDock={() =>
          setPrefs((p) => ({ ...p, showBottomDock: !p.showBottomDock }))
        }
        onToggleBrowser={() => setPrefs((p) => ({ ...p, showBrowser: !p.showBrowser }))}
        onOpenCustomize={() => {
          setCustomizeTab('general');
          setShowCustomize(true);
        }}
        onOpenUpdates={
          window.hexaUpdater
            ? () => {
                setCustomizeTab('updates');
                setShowCustomize(true);
              }
            : undefined
        }
        updateAvailable={
          updateState?.status === 'available' || updateState?.status === 'downloaded'
        }
        appVersion={updateState?.currentVersion || APP_VERSION_FALLBACK}
        onOpenExport={() => setShowExport(true)}
        onOpenProjectMenu={() => setShowProject(true)}
        onOpenStartScreen={() => {
          void refreshLibraryProjects();
          setShowStartupPage(true);
        }}
        onSaveProject={() => {
          void handleSaveCurrentProjectToLibrary();
        }}
        onImportAudio={() => globalAudioFileRef.current?.click()}
      />

      {/* Main Studio Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Animated Left Side Panel (Browser) */}
        <div
          aria-hidden={!prefs.showBrowser}
          className="shrink-0 overflow-hidden will-change-[width,opacity]"
          style={{
            width: prefs.showBrowser ? 224 : 0,
            opacity: prefs.showBrowser ? 1 : 0,
            pointerEvents: prefs.showBrowser ? 'auto' : 'none',
            transition:
              'width 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 190ms ease',
          }}
        >
          <div
            className="w-56 h-full flex flex-col will-change-transform"
            style={{
              transform: prefs.showBrowser ? 'translate3d(0, 0, 0)' : 'translate3d(-18px, 0, 0)',
              transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <BrowserPanel
              selectedTrackType={selectedTrack?.type || null}
              onAddTrackWithPreset={(type, kind, presetIdx) =>
                handleAddTrack(type, kind, presetIdx)
              }
              onApplyPresetToSelected={(kind, presetIdx) => {
                if (!selectedTrack) return;
                const preset = INSTRUMENT_PRESETS[kind]?.[presetIdx];
                if (preset) {
                  handleUpdateInstrument(selectedTrack.id, preset);
                  setDockTab('instrument');
                  setPrefs((p) => ({ ...p, showBottomDock: true }));
                }
              }}
              onOpenEffect={(fxId) => {
                if (selectedTrack) {
                  const existingChain = selectedTrack.effects.chain ?? [];
                  const nextChain = existingChain.includes(fxId) ? existingChain : [...existingChain, fxId];
                  handleUpdateTrackEffects(selectedTrack.id, {
                    ...selectedTrack.effects,
                    chain: nextChain,
                    [fxId]: {
                      ...selectedTrack.effects[fxId],
                      enabled: true,
                    },
                  });
                  setFxTarget('track');
                } else {
                  setFxTarget('master');
                }
                setDockTab('effects');
                setPrefs((p) => ({ ...p, showBottomDock: true }));
              }}
            />
          </div>
        </div>

        {/* Right Primary Column: Arrangement + Resizable Dock */}
        <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
          <ArrangementView
            project={project}
            prefs={prefs}
            selectedTrackId={selectedTrackId}
            selectedTrackIds={selectedTrackIds}
            selectedClipId={selectedClipId}
            selectedClipIds={selectedClipIds}
            playheadBeat={playheadBeat}
            isRecording={isRecording}
            liveTake={liveTake}
            trackLevels={meters.tracks}
            trackLevelsStereo={meters.trackLevelsStereo}
            inputLevel={meters.inputLevel}
            onSelectTracks={(trackIds, primaryId) => {
              setSelectedTrackIds(trackIds);
              setSelectedTrackId(primaryId);
            }}
            onSetSelectedClips={(clipIds, primaryTrackId, primaryClipId) => {
              setSelectedClipIds(clipIds);
              setSelectedClipId(primaryClipId ?? (clipIds[clipIds.length - 1] || null));
              if (primaryTrackId !== undefined && primaryTrackId !== null) {
                setSelectedTrackId(primaryTrackId);
              }
            }}
            onSelectTrack={(id) => {
              setSelectedTrackId(id);
              setSelectedTrackIds(id ? [id] : []);
              if (!id) {
                setSelectedClipId(null);
                setSelectedClipIds([]);
                return;
              }
              const tr = project.tracks.find((t) => t.id === id);
              if (tr?.type === 'group') {
                setFxTarget('track');
                setSelectedClipId(null);
                setSelectedClipIds([]);
                if (dockTab === 'editor' || dockTab === 'instrument') {
                  setDockTab('effects');
                }
                return;
              }
              if (prefs.highlightTrackToArm) {
                mutateProject(
                  (p) => ({
                    ...p,
                    tracks: p.tracks.map((t) => ({
                      ...t,
                      armed: t.id === id,
                    })),
                  }),
                  false
                );
              }
              if (tr && !tr.clips.some((c) => c.id === selectedClipId)) {
                const nextCid = tr.clips[0]?.id || null;
                setSelectedClipId(nextCid);
                setSelectedClipIds(nextCid ? [nextCid] : []);
              }
            }}
            onSelectClip={(tid, cid, opts) => {
              setSelectedTrackId(tid);
              setSelectedTrackIds([tid]);
              if (!cid) {
                setSelectedClipId(null);
                setSelectedClipIds([]);
                return;
              }
              if (opts?.additive) {
                setSelectedClipIds((prev) => {
                  const exists = prev.includes(cid);
                  const next = exists ? prev.filter((id) => id !== cid) : [...prev, cid];
                  setSelectedClipId(next[next.length - 1] || null);
                  return next;
                });
              } else {
                setSelectedClipId(cid);
                setSelectedClipIds([cid]);
              }
            }}
            onOpenClipEditor={(tid, cid) => {
              setSelectedTrackId(tid);
              setSelectedTrackIds([tid]);
              setSelectedClipId(cid);
              setSelectedClipIds([cid]);
              setPrefs((p) => ({ ...p, showBottomDock: true }));
              setDockTab('editor');
            }}
            onSeek={(beat) => {
              audioEngine.setPlayheadBeat(beat);
              setPlayheadBeat(beat);
            }}
            onUpdateLoop={(loopStartBeat, loopEndBeat) =>
              mutateProject((p) => ({ ...p, loopStartBeat, loopEndBeat }), false)
            }
            onAddTrack={(type, kind) => handleAddTrack(type, kind)}
            onAddGroupTrack={handleAddGroupTrack}
            onAssignTrackToGroup={handleAssignTrackToGroup}
            onUngroupTrack={handleUngroupTrack}
            onOpenTrackFx={(trackId) => {
              setSelectedTrackId(trackId);
              setFxTarget('track');
              setDockTab('effects');
              setPrefs((p) => ({ ...p, showBottomDock: true }));
            }}
            onUpdateTrack={handleUpdateTrack}
            onDeleteTrack={handleDeleteTrack}
            onDeleteSelectedTracks={handleDeleteSelectedTracks}
            onDuplicateTrack={handleDuplicateTrack}
            onMoveTrack={handleMoveTrack}
            onAddClip={handleAddClip}
            onUpdateClip={handleUpdateClip}
            onMoveClip={handleMoveClip}
            onSplitClip={handleSplitClip}
            onDuplicateClip={handleDuplicateClip}
            onDeleteClip={handleDeleteClip}
            onImportAudioFile={handleImportAudioFile}
            onImportMidiFile={handleImportMidiFile}
            onNotify={showToast}
            onSnapChange={(snapBeats) => setPrefs((p) => ({ ...p, snapBeats }))}
            onZoomChange={(zoomX) => setPrefs((p) => ({ ...p, zoomX }))}
            onAddBars={() =>
              mutateProject((p) => ({ ...p, totalBars: p.totalBars + 8 }), false)
            }
            onAddKeyChange={handleAddKeyChange}
            onUpdateKeyChange={handleUpdateKeyChange}
            onDeleteKeyChange={handleDeleteKeyChange}
            onTransposeSectionToKey={handleTransposeSectionToKey}
            onUpdateAutomation={handleUpdateAutomation}
            onRequestAddAutomation={handleRequestAddAutomation}
            automationRevealRequest={automationRevealRequest}
          />

          {/* Animated Bottom Studio Area: Resizable Dock + Compact Stereo Master Output Bar */}
          <div
            className="relative shrink-0 overflow-hidden will-change-[height]"
            style={{
              height: prefs.showBottomDock
                ? Math.max(MIN_BOTTOM_DOCK_HEIGHT, prefs.bottomDockHeight)
                : 32,
              minHeight: prefs.showBottomDock ? MIN_BOTTOM_DOCK_HEIGHT : 32,
              transition: isResizingDock
                ? 'none'
                : 'height 280ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {/* Full Studio Dock Layer */}
            <div
              aria-hidden={!prefs.showBottomDock}
              className="absolute inset-x-0 top-0 flex flex-col border-t overflow-hidden will-change-[transform,opacity]"
              style={{
                height: Math.max(MIN_BOTTOM_DOCK_HEIGHT, prefs.bottomDockHeight),
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                opacity: prefs.showBottomDock ? 1 : 0,
                transform: prefs.showBottomDock
                  ? 'translate3d(0, 0, 0)'
                  : 'translate3d(0, 14px, 0)',
                pointerEvents: prefs.showBottomDock ? 'auto' : 'none',
                transition: isResizingDock
                  ? 'none'
                  : 'opacity 200ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              {/* Drag resize bar */}
              <div
                onPointerDown={handleDockResizeDown}
                className="h-1 w-full cursor-ns-resize hover:bg-[var(--accent)] opacity-30 hover:opacity-100 transition-opacity shrink-0"
                title="Drag to resize studio dock"
              />

              <div className="flex flex-1 min-h-0 overflow-hidden gap-px" style={{ backgroundColor: 'var(--border-subtle)' }}>
                {/* Main Studio Dock */}
                <div
                  className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden"
                  style={{ backgroundColor: 'var(--bg-surface)' }}
                >
                  {/* Dock Tab Strip */}
                  <div
                    className="flex items-center justify-between px-2.5 h-9 shrink-0 border-b"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-0.5 h-full">
                      {[
                        {
                          id: 'editor' as DockTab,
                          label:
                            selectedTrack?.type === 'drum'
                              ? 'Sequencer'
                              : selectedTrack?.type === 'audio'
                              ? 'Clip Editor'
                              : 'Piano Roll',
                          icon: LayoutGrid,
                        },
                        { id: 'instrument' as DockTab, label: 'Instrument', icon: Piano },
                        { id: 'effects' as DockTab, label: 'Effects', icon: AudioLines },
                        { id: 'mixer' as DockTab, label: 'Mixer', icon: Sliders },
                      ].map((tab) => {
                        const Icon = tab.icon;
                        const active = dockTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            onClick={() => setDockTab(tab.id)}
                            className="relative flex items-center gap-1.5 px-3 h-full text-[11px] font-medium tracking-wide transition-colors cursor-pointer whitespace-nowrap hover:text-[var(--text-primary)]"
                            style={{
                              backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                              color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                            }}
                          >
                            <Icon size={12} style={{ color: active ? 'var(--accent)' : undefined }} />
                            <span>{tab.label}</span>
                            {active && (
                              <span
                                className="absolute bottom-0 left-0 right-0 h-[1.5px]"
                                style={{ backgroundColor: 'var(--accent)' }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-3">
                      {selectedTrack && (
                        <div className="hidden sm:flex items-center gap-2 text-[11px]">
                          <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: selectedTrack.color }}
                            />
                            <span className="font-medium">{selectedTrack.name}</span>
                          </span>
                          <span
                            className="font-mono text-[9px] uppercase tracking-wider"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {selectedTrack.type}
                          </span>
                        </div>
                      )}
                      <button
                        onClick={() => setPrefs((p) => ({ ...p, showBottomDock: false }))}
                        className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        style={{ color: 'var(--text-muted)' }}
                        aria-label="Hide studio dock"
                        title="Hide studio dock"
                      >
                        <ChevronDown size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Active Dock Content */}
                  <div className="flex-1 min-h-0 overflow-hidden">
                    {dockTab === 'editor' && (
                      <PianoRollEditor
                        project={project}
                        track={selectedTrack}
                        clip={selectedClip}
                        playheadBeat={playheadBeat}
                        bpm={project.bpm}
                        onUpdateClip={handleUpdateClip}
                        onCreateClip={(tid) => handleAddClip(tid, Math.floor(playheadBeat / 4) * 4, 4)}
                      />
                    )}
                    {dockTab === 'instrument' && (
                      <InstrumentPanel
                        track={selectedTrack}
                        masterWaveform={meters.masterWaveform}
                        octave={octave}
                        activeNotes={activeNotes}
                        onOctaveChange={setOctave}
                        onUpdateInstrument={handleUpdateInstrument}
                        onSelectInstrumentKind={handleSelectInstrumentKind}
                        onApplyPreset={(tid, preset) => handleUpdateInstrument(tid, preset)}
                        onNoteOn={(pitch) => triggerNoteOn(pitch, 0.82)}
                        onNoteOff={(pitch) => triggerNoteOff(pitch)}
                        onAddAutomation={handleRequestAddAutomation}
                        onNotify={showToast}
                      />
                    )}
                    {dockTab === 'effects' && (
                      <EffectsRack
                        target={fxTarget}
                        track={selectedTrack}
                        master={project.master}
                        onSelectTarget={setFxTarget}
                        onUpdateTrackEffects={handleUpdateTrackEffects}
                        onUpdateMasterEffects={handleUpdateMasterEffects}
                        onAddAutomation={handleRequestAddAutomation}
                        onNotify={showToast}
                      />
                    )}
                    {dockTab === 'mixer' && (
                      <MixerView
                        project={project}
                        selectedTrackId={selectedTrackId}
                        trackLevels={meters.tracks}
                        trackLevelsStereo={meters.trackLevelsStereo}
                        sendReverbPeak={meters.sendReverbPeak}
                        sendReverbPeakL={meters.sendReverbPeakL}
                        sendReverbPeakR={meters.sendReverbPeakR}
                        sendDelayPeak={meters.sendDelayPeak}
                        masterPeakL={meters.masterPeakL}
                        masterPeakR={meters.masterPeakR}
                        masterMuted={masterMuted}
                        onSelectTrack={setSelectedTrackId}
                        onUpdateTrack={handleUpdateTrack}
                        onUpdateSends={handleUpdateSendBuses}
                        onUpdateMaster={handleUpdateMasterEffects}
                        onToggleMasterMute={() => setMasterMuted((m) => !m)}
                        onOpenFx={(target, tid) => {
                          if (tid) setSelectedTrackId(tid);
                          setFxTarget(target);
                          setDockTab('effects');
                        }}
                      />
                    )}
                  </div>
                </div>

                {/* Dedicated Persistent Separate Master Stereo Output Bar */}
                <MasterOutputBar
                  volume={project.master.volume}
                  peakL={meters.masterPeakL}
                  peakR={meters.masterPeakR}
                  peakHoldL={meters.peakHoldL}
                  peakHoldR={meters.peakHoldR}
                  muted={masterMuted}
                  onVolumeChange={(volume) => {
                    if (masterMuted && volume > 0) setMasterMuted(false);
                    handleUpdateMasterEffects({ volume });
                  }}
                  onToggleMute={() => setMasterMuted((m) => !m)}
                  onOpenMasterFx={() => {
                    setFxTarget('master');
                    setDockTab('effects');
                  }}
                  onResetPeaks={() => audioEngine.resetPeakHold()}
                />
              </div>
            </div>

            {/* Compact Master Bar Layer (fades in smoothly when Studio Bar is minimized) */}
            <div
              aria-hidden={prefs.showBottomDock}
              className="absolute inset-x-0 bottom-0 h-8 will-change-opacity"
              style={{
                opacity: prefs.showBottomDock ? 0 : 1,
                pointerEvents: prefs.showBottomDock ? 'none' : 'auto',
                transition: 'opacity 180ms ease',
              }}
            >
              <MasterOutputBar
                compact
                volume={project.master.volume}
                peakL={meters.masterPeakL}
                peakR={meters.masterPeakR}
                peakHoldL={meters.peakHoldL}
                peakHoldR={meters.peakHoldR}
                muted={masterMuted}
                onVolumeChange={(volume) => {
                  if (masterMuted && volume > 0) setMasterMuted(false);
                  handleUpdateMasterEffects({ volume });
                }}
                onToggleMute={() => setMasterMuted((m) => !m)}
                onOpenMasterFx={() => {
                  setPrefs((p) => ({ ...p, showBottomDock: true }));
                  setFxTarget('master');
                  setDockTab('effects');
                }}
                onResetPeaks={() => audioEngine.resetPeakHold()}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Floating hint when dragging a file anywhere over the app window */}
      {appDragKind && (
        <div
          className="fixed top-14 left-1/2 -translate-x-1/2 z-[95] px-3.5 py-1.5 rounded-full border backdrop-blur-md shadow-xl text-[11.5px] font-medium pointer-events-none flex items-center gap-2"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 92%, transparent)',
            borderColor: appDragKind === 'audio' ? '#e06a5a' : 'var(--accent)',
            color: 'var(--text-primary)',
          }}
        >
          <span
            className="w-2 h-2 rounded-full"
            style={{ backgroundColor: appDragKind === 'audio' ? '#e06a5a' : 'var(--accent)' }}
          />
          <span>
            {appDragKind === 'audio'
              ? 'Drop audio on an Audio track, or empty space to create a new Audio track'
              : appDragKind === 'midi'
              ? 'Drop MIDI on the selected MIDI track, or empty space to create a new MIDI track'
              : 'Drop audio or MIDI file on a matching track or empty space below tracks'}
          </span>
        </div>
      )}

      {/* Transient Feedback Toast */}
      {toast && (
        <div
          className="fixed bottom-16 right-36 z-50 px-3.5 py-2 rounded-md border text-[12px] font-medium shadow-lg pointer-events-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          }}
        >
          {toast}
        </div>
      )}

      {/* Modals */}
      {showCustomize && (
        <CustomizeModal
          prefs={prefs}
          initialTab={customizeTab}
          updateState={updateState}
          onCheckUpdates={() => {
            window.hexaUpdater?.checkForUpdates().catch(() => {});
          }}
          onDownloadUpdate={() => {
            window.hexaUpdater?.downloadUpdate().catch(() => {});
          }}
          onInstallUpdate={() => {
            saveProjectToStorage(projectRef.current);
            window.hexaUpdater?.installUpdate().then((res) => {
              if (res && !res.ok && res.error) showToast(res.error);
            }).catch(() => {});
          }}
          onOpenReleasePage={() => {
            window.hexaUpdater?.openReleasePage().catch(() => {});
          }}
          onUpdateConfig={async (cfg) => {
            if (!window.hexaUpdater) return { ok: false, error: 'Updater unavailable' };
            const res = await window.hexaUpdater.updateConfig(cfg);
            if (res?.state) setUpdateState(res.state);
            return { ok: Boolean(res?.ok), error: res?.error };
          }}
          onChange={(patch) => setPrefs((p) => ({ ...p, ...patch }))}
          onClose={() => {
            setShowCustomize(false);
            void refreshLibraryProjects();
          }}
        />
      )}
      {showExport && <ExportModal project={project} onClose={() => setShowExport(false)} />}
      {showProject && (
        <ProjectModal
          project={project}
          onSaveToLibrary={handleSaveCurrentProjectToLibrary}
          onNewBlank={() => {
            handleStop();
            const fresh = createBlankProject();
            projectRef.current = fresh;
            historyRef.current = { past: [], future: [] };
            setProject(fresh);
            const firstTrack = fresh.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = fresh.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast('Created new blank project');
          }}
          onLoadStarter={() => {
            handleStop();
            const demo = createStarterProject();
            projectRef.current = demo;
            historyRef.current = { past: [], future: [] };
            setProject(demo);
            const firstTrack = demo.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = demo.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast('Loaded starter demo session');
          }}
          onImportJson={(loaded) => {
            handleStop();
            projectRef.current = loaded;
            historyRef.current = { past: [], future: [] };
            setProject(loaded);
            const firstTrack = loaded.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = loaded.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast(`Opened ${loaded.name}`);
          }}
          onClose={() => setShowProject(false)}
        />
      )}

      {/* macOS-style Minimized Window Dock Overlay */}
      {isWindowMinimized && (
        <div
          className="fixed inset-0 z-[140] flex items-end justify-center pb-6 backdrop-blur-md"
          style={{ backgroundColor: 'rgba(6, 8, 11, 0.72)' }}
          onClick={() => setIsWindowMinimized(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center gap-3 px-4 py-2.5 rounded-2xl border shadow-2xl select-none"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.55)',
            }}
          >
            <div className="flex items-center gap-2 pr-1">
              <button
                type="button"
                onClick={() => {
                  setIsWindowMinimized(false);
                  setShowCloseConfirm(true);
                }}
                aria-label="Close window"
                className="w-3 h-3 rounded-full cursor-pointer"
                style={{ backgroundColor: '#ff5f57' }}
              />
              <button
                type="button"
                onClick={() => setIsWindowMinimized(false)}
                aria-label="Restore window"
                className="w-3 h-3 rounded-full cursor-pointer"
                style={{ backgroundColor: '#febc2e' }}
              />
              <button
                type="button"
                onClick={() => {
                  setIsWindowMinimized(false);
                  document.documentElement.requestFullscreen?.().catch(() => {});
                }}
                aria-label="Maximize window"
                className="w-3 h-3 rounded-full cursor-pointer"
                style={{ backgroundColor: '#28c840' }}
              />
            </div>
            <span className="h-4 w-px" style={{ backgroundColor: 'var(--border-strong)' }} />
            <div className="flex items-center gap-2">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M12 2L20.66 7V17L12 22L3.34 17V7L12 2Z"
                  fill="color-mix(in srgb, var(--accent) 22%, transparent)"
                  stroke="var(--accent)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                Hexa — {project.name}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsWindowMinimized(false)}
              className="ml-2 px-3 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              Restore
            </button>
          </div>
        </div>
      )}

      {/* Startup Hub Page */}
      {!showSplash && showStartupPage && (
        <StartupPage
          projects={libraryProjects}
          storageConfig={storageConfig}
          appVersion={updateState?.currentVersion || APP_VERSION_FALLBACK}
          hasActiveProject={hasOpenedWorkspace}
          activeProjectName={project.name}
          onReturnToActive={() => setShowStartupPage(false)}
          onCreateBlank={() => {
            handleStop();
            const fresh = createBlankProject();
            projectRef.current = fresh;
            historyRef.current = { past: [], future: [] };
            setProject(fresh);
            const firstTrack = fresh.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = fresh.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast('Created new blank project');
          }}
          onOpenStarter={() => {
            handleStop();
            const demo = createStarterProject();
            projectRef.current = demo;
            historyRef.current = { past: [], future: [] };
            setProject(demo);
            const firstTrack = demo.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = demo.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast('Loaded starter demo session');
          }}
          onOpenProject={async (entry) => {
            const res = await loadProjectFromLibrary(entry);
            if (!res.ok || !res.project) {
              showToast(res.error || `Could not open "${entry.name}"`);
              return;
            }
            const loaded = res.project;
            handleStop();
            projectRef.current = loaded;
            historyRef.current = { past: [], future: [] };
            setProject(loaded);
            const firstTrack = loaded.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = loaded.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast(`Opened "${loaded.name}"`);
          }}
          onDeleteProject={async (entry) => {
            const res = await deleteProjectFromLibrary(entry);
            await refreshLibraryProjects();
            showToast(res.ok ? `Deleted "${entry.name}"` : res.error || `Could not delete "${entry.name}"`);
          }}
          onImportProjectFile={(loaded) => {
            handleStop();
            projectRef.current = loaded;
            historyRef.current = { past: [], future: [] };
            setProject(loaded);
            const firstTrack = loaded.tracks[0]?.id || null;
            setSelectedTrackId(firstTrack);
            setSelectedTrackIds(firstTrack ? [firstTrack] : []);
            const firstClip = loaded.tracks[0]?.clips[0]?.id || null;
            setSelectedClipId(firstClip);
            setSelectedClipIds(firstClip ? [firstClip] : []);
            setHistory({ past: [], future: [] });
            setHasOpenedWorkspace(true);
            setShowStartupPage(false);
            showToast(`Opened "${loaded.name}"`);
          }}
          onOpenStorageSettings={() => {
            setCustomizeTab('storage');
            setShowCustomize(true);
          }}
          onOpenFolder={(kind) => {
            window.hexaStorage?.openFolder(kind).catch(() => {});
          }}
        />
      )}

      {/* Ableton-style Startup Loading Splash Screen */}
      {showSplash && (
        <SplashScreen
          appVersion={updateState?.currentVersion || APP_VERSION_FALLBACK}
          onComplete={({ projects, storageConfig: cfg }) => {
            setLibraryProjects(projects);
            if (cfg) setStorageConfig(cfg);
            setShowSplash(false);
            setShowStartupPage(true);
          }}
        />
      )}

      {/* Close Window Confirmation Dialog (Save & Quit / Quit / Cancel) */}
      {showCloseConfirm && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center p-4 backdrop-blur-sm"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)' }}
          onClick={() => setShowCloseConfirm(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border p-5 text-center shadow-2xl select-none"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-surface) 95%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.62)',
            }}
          >
            <div className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              Quit Hexa Studio?
            </div>
            <p className="text-[12px] mt-1.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Do you want to save <span style={{ color: 'var(--text-primary)' }}>“{project.name}”</span> before quitting?
            </p>
            <div className="flex flex-col gap-2 mt-4">
              <button
                type="button"
                onClick={async () => {
                  handleStop();
                  saveProjectToStorage(projectRef.current);
                  await saveProjectToLibrary(projectRef.current);
                  setShowCloseConfirm(false);
                  if (window.hexaWindow?.forceClose) {
                    window.hexaWindow.forceClose().catch(() => {});
                    return;
                  }
                  try {
                    window.close();
                  } catch {
                    // ignore
                  }
                  showToast('Project saved — you can safely close this tab');
                }}
                className="w-full py-2 rounded-lg text-[12px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Save &amp; Quit
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(false)}
                  className="flex-1 py-1.5 rounded-lg border text-[12px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleStop();
                    setShowCloseConfirm(false);
                    if (window.hexaWindow?.forceClose) {
                      window.hexaWindow.forceClose().catch(() => {});
                      return;
                    }
                    try {
                      window.close();
                    } catch {
                      // ignore
                    }
                    showToast('Closed without saving');
                  }}
                  className="flex-1 py-1.5 rounded-lg border text-[12px] font-semibold cursor-pointer hover:opacity-90"
                  style={{
                    backgroundColor: 'rgba(239, 75, 83, 0.16)',
                    borderColor: 'rgba(239, 75, 83, 0.5)',
                    color: '#ff7b82',
                  }}
                >
                  Quit
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {updateState &&
        (updateState.status === 'available' || updateState.status === 'downloaded') &&
        updateState.latestVersion &&
        dismissedUpdateVersion !== updateState.latestVersion &&
        !showCustomize && (
          <div
            className="fixed bottom-4 right-4 z-[90] w-72 p-3 rounded-xl border shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--accent)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.5)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {updateState.status === 'downloaded'
                    ? `Hexa v${updateState.latestVersion} ready`
                    : `Hexa v${updateState.latestVersion} available`}
                </div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {updateState.status === 'downloaded'
                    ? 'Save your session and launch the installer.'
                    : `Current version: v${updateState.currentVersion}`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDismissedUpdateVersion(updateState.latestVersion)}
                className="text-[11px] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                aria-label="Dismiss update notice"
              >
                Later
              </button>
            </div>
            <div className="flex items-center gap-2 mt-2.5">
              <button
                type="button"
                onClick={() => {
                  setCustomizeTab('updates');
                  setShowCustomize(true);
                }}
                className="flex-1 py-1.5 rounded-md text-[11.5px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                {updateState.status === 'downloaded' ? 'Install Update' : 'Review & Update'}
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
