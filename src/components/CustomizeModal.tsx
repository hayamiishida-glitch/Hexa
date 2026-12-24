import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  X,
  RotateCcw,
  Sliders,
  Palette,
  Volume2,
  Mic,
  RefreshCw,
  AlertCircle,
  Download,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  FolderOpen,
  HardDrive,
  Trash2,
  Puzzle,
  Keyboard,
  FolderPlus,
  Search,
  Radio,
  Activity,
  ShieldAlert,
  Info,
  Upload,
  VolumeX,
  Save,
  Bell,
  Copy,
  Check,
  Terminal,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { AccentId, DensityId, ProjectData, ThemeId, WorkspacePreferences } from '../types/daw';
import { DEFAULT_PREFERENCES } from '../data/starterProject';
import { audioEngine, AudioHardwareInfo } from '../audio/engine';
import {
  DetectedMidiDevice,
  MIDI_CONTROLLER_COMPATIBILITY_LIST,
  MidiNoteEvent,
  midiManager,
} from '../utils/midiControllers';
import {
  CrashLogEntry,
  RecoverySnapshot,
  clearCrashLog,
  clearRecoverySnapshot,
  downloadProjectBackupJson,
  getCrashLog,
  loadRecoverySnapshot,
  saveRecoverySnapshot,
} from '../utils/crashRecovery';

export type PrefTab =
  | 'general'
  | 'appearance'
  | 'audio'
  | 'plugins'
  | 'midi'
  | 'storage'
  | 'recovery'
  | 'updates';

interface CustomizeModalProps {
  prefs: WorkspacePreferences;
  initialTab?: PrefTab;
  appVersion?: string;
  project?: ProjectData | null;
  updateState?: HexaUpdateState | null;
  pluginsState?: HexaPluginsState | null;
  midiDevices?: DetectedMidiDevice[];
  lastMidiEvent?: MidiNoteEvent | null;
  onPluginsStateChange?: (next: HexaPluginsState) => void;
  onCheckUpdates?: () => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenReleasePage?: () => void;
  onOpenAbout?: () => void;
  onPanicAllNotesOff?: () => void;
  onResetPreferences?: () => void;
  onNotify?: (msg: string) => void;
  onUpdateConfig?: (cfg: {
    githubRepo?: string;
    mirrorManifestUrl?: string;
    autoCheck?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onChange: (patch: Partial<WorkspacePreferences>) => void;
  onClose: () => void;
}

const THEMES: { id: ThemeId; name: string; bg: string; panel: string; border: string }[] = [
  { id: 'graphite', name: 'Graphite', bg: '#121418', panel: '#181b21', border: '#373d4a' },
  { id: 'light', name: 'Studio Light', bg: '#f2f4f7', panel: '#ffffff', border: '#c4cbd6' },
  { id: 'analog', name: 'Warm Analog', bg: '#161412', panel: '#1d1a17', border: '#413a33' },
  { id: 'slate', name: 'Nordic Slate', bg: '#0f141b', panel: '#151c26', border: '#324156' },
];

const ACCENTS: { id: AccentId; name: string; color: string }[] = [
  { id: 'cyan', name: 'Cyan', color: '#32a8c2' },
  { id: 'amber', name: 'Amber', color: '#e09f3e' },
  { id: 'emerald', name: 'Emerald', color: '#34b37e' },
  { id: 'coral', name: 'Coral', color: '#e06a5a' },
  { id: 'violet', name: 'Violet', color: '#8b7be8' },
];

const DENSITIES: { id: DensityId; name: string }[] = [
  { id: 'compact', name: 'Compact' },
  { id: 'standard', name: 'Standard' },
  { id: 'spacious', name: 'Spacious' },
];

function buildInputBuses(maxChannels: number): { id: string; label: string }[] {
  const ch = Math.max(1, Math.min(16, maxChannels));
  const buses: { id: string; label: string }[] = [];
  for (let i = 1; i <= ch; i++) {
    buses.push({ id: `in-${i}`, label: `Input ${i} (Mono)` });
  }
  for (let i = 1; i + 1 <= ch; i += 2) {
    buses.push({ id: `in-${i}-${i + 1}`, label: `Inputs ${i}–${i + 1} (Stereo)` });
  }
  return buses;
}

function buildOutputBuses(maxChannels: number): { id: string; label: string }[] {
  const ch = Math.max(2, Math.min(16, maxChannels));
  const buses: { id: string; label: string }[] = [
    { id: 'mono-1', label: 'Output 1 (Mono)' },
  ];
  for (let i = 1; i + 1 <= ch; i += 2) {
    buses.push({
      id: `out-${i}-${i + 1}`,
      label: `Outputs ${i}–${i + 1} (Stereo${i === 1 ? ' Main' : ''})`,
    });
  }
  if (ch >= 4) {
    buses.push({ id: 'quad-1-4', label: `Outputs 1–4 (Quad)` });
  }
  return buses;
}

function formatBytesMB(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export const CustomizeModal: React.FC<CustomizeModalProps> = ({
  prefs,
  initialTab = 'general',
  appVersion,
  project = null,
  updateState = null,
  pluginsState: propPluginsState = null,
  midiDevices: propMidiDevices = [],
  lastMidiEvent = null,
  onPluginsStateChange,
  onCheckUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenReleasePage,
  onOpenAbout,
  onPanicAllNotesOff,
  onResetPreferences,
  onNotify,
  onUpdateConfig,
  onChange,
  onClose,
}) => {
  const [tab, setTab] = useState<PrefTab>(initialTab);
  const [hwInfo, setHwInfo] = useState<AudioHardwareInfo | null>(null);
  const [hwLoading, setHwLoading] = useState(false);
  const [hwMessage, setHwMessage] = useState<string | null>(null);
  const [streamSynced, setStreamSynced] = useState(true);
  const [streamSyncing, setStreamSyncing] = useState(false);
  const [repoDraft, setRepoDraft] = useState(updateState?.githubRepo ?? '');
  const [repoFeedback, setRepoFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [mirrorDraft, setMirrorDraft] = useState(updateState?.mirrorManifestUrl ?? '');
  const [mirrorFeedback, setMirrorFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [storageCfg, setStorageCfg] = useState<HexaStorageConfig | null>(null);
  const [storageMsg, setStorageMsg] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState<string | null>(null);
  const [soundBanksState, setSoundBanksState] = useState<HexaSoundBanksState | null>(null);
  const [sbProgress, setSbProgress] = useState<HexaSoundBankProgress | null>(null);
  const [sbBusy, setSbBusy] = useState(false);
  const [localPluginsState, setLocalPluginsState] = useState<HexaPluginsState | null>(propPluginsState);
  const [pluginBusy, setPluginBusy] = useState(false);
  const [pluginSearch, setPluginSearch] = useState('');
  const [midiSearch, setMidiSearch] = useState('');
  const [localMidiDevices, setLocalMidiDevices] = useState<DetectedMidiDevice[]>(propMidiDevices);
  const [confirmReset, setConfirmReset] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [testToneBusy, setTestToneBusy] = useState(false);
  const [recoverySnap, setRecoverySnap] = useState<RecoverySnapshot | null>(() => loadRecoverySnapshot());
  const [crashLogs, setCrashLogs] = useState<CrashLogEntry[]>(() => getCrashLog());
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagEntries, setDiagEntries] = useState<
    Array<{ timestamp: number; time: string; category: string; message: string }>
  >([]);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const importPrefsInputRef = React.useRef<HTMLInputElement | null>(null);

  const pluginsState = propPluginsState ?? localPluginsState;
  const setPlugins = useCallback(
    (next: HexaPluginsState) => {
      setLocalPluginsState(next);
      onPluginsStateChange?.(next);
    },
    [onPluginsStateChange]
  );

  useEffect(() => {
    if (propPluginsState) setLocalPluginsState(propPluginsState);
  }, [propPluginsState]);

  useEffect(() => {
    if (propMidiDevices.length > 0) setLocalMidiDevices(propMidiDevices);
  }, [propMidiDevices]);

  useEffect(() => {
    if (updateState?.githubRepo !== undefined) {
      setRepoDraft(updateState.githubRepo);
    }
  }, [updateState?.githubRepo]);

  useEffect(() => {
    if (updateState?.mirrorManifestUrl !== undefined) {
      setMirrorDraft(updateState.mirrorManifestUrl);
    }
  }, [updateState?.mirrorManifestUrl]);

  useEffect(() => {
    if (tab !== 'storage') return;
    if (window.hexaStorage) {
      window.hexaStorage.getConfig().then(setStorageCfg).catch(() => {});
    }
    if (window.hexaSoundBanks) {
      window.hexaSoundBanks.list().then(setSoundBanksState).catch(() => {});
      return window.hexaSoundBanks.onProgress((p) => {
        setSbProgress(p);
        if (p.stage === 'done' || p.stage === 'error' || p.stage === 'canceled') {
          setSbBusy(false);
          window.hexaSoundBanks?.list().then(setSoundBanksState).catch(() => {});
        }
      });
    }
  }, [tab]);

  useEffect(() => {
    if (tab !== 'plugins' || !window.hexaPlugins) return;
    window.hexaPlugins.getState().then(setPlugins).catch(() => {});
  }, [tab, setPlugins]);

  useEffect(() => {
    if (tab !== 'recovery') return;
    setRecoverySnap(loadRecoverySnapshot());
    setCrashLogs(getCrashLog());
  }, [tab]);

  const handlePlayTestTone = useCallback(() => {
    if (testToneBusy) return;
    setTestToneBusy(true);
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setHwMessage('Audio output is unavailable in this environment.');
        setTestToneBusy(false);
        return;
      }
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, ctx.currentTime);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.58);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.6);
      window.setTimeout(() => {
        void ctx.close().catch(() => {});
        setTestToneBusy(false);
      }, 650);
    } catch {
      setHwMessage('Could not play test tone.');
      setTestToneBusy(false);
    }
  }, [testToneBusy]);

  const handleExportSettings = useCallback(() => {
    try {
      const blob = new Blob([JSON.stringify(prefs, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'hexa-preferences.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSettingsMsg('Exported preferences to hexa-preferences.json.');
      onNotify?.('Exported preferences JSON');
    } catch {
      setSettingsMsg('Failed to export preferences.');
    }
  }, [prefs, onNotify]);

  const handleImportSettingsFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<WorkspacePreferences>;
        if (!parsed || typeof parsed !== 'object') {
          setSettingsMsg('Invalid preferences file.');
          return;
        }
        onChange(parsed);
        setSettingsMsg(`Imported preferences from ${file.name}.`);
        onNotify?.('Imported preferences');
      } catch {
        setSettingsMsg('Could not parse JSON preferences file.');
      }
    },
    [onChange, onNotify]
  );

  useEffect(() => {
    if (tab !== 'midi') return;
    let unsub: (() => void) | undefined;
    midiManager.init().then(() => {
      setLocalMidiDevices(midiManager.getDevices());
      unsub = midiManager.subscribeDevices(setLocalMidiDevices);
    }).catch(() => {});
    return () => unsub?.();
  }, [tab]);

  const refreshDevices = useCallback(async (requestPermission = false) => {
    setHwLoading(true);
    setHwMessage(null);
    try {
      const info = await audioEngine.listAudioDevices(requestPermission);
      setHwInfo(info);
      setStreamSynced(info.synced);
      if (requestPermission && !info.hasLabels) {
        setHwMessage('Microphone permission was denied or unavailable. Browser shows generic names.');
      }
    } catch {
      setHwMessage('Unable to enumerate audio hardware devices in this browser.');
    } finally {
      setHwLoading(false);
    }
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    try {
      const entries = await audioEngine.getDiagnostics();
      setDiagEntries(entries);
    } finally {
      setDiagLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'audio') return;
    void refreshDevices(false);
    void refreshDiagnostics();
    const unsubHw = audioEngine.subscribeHardwareState((info) => {
      setHwInfo(info);
      setStreamSynced(info.synced);
      void refreshDiagnostics();
    });
    const md = navigator.mediaDevices;
    let debounceTimer: number | null = null;
    const onDeviceChange = () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refreshDevices(false);
      }, 350);
    };
    md?.addEventListener?.('devicechange', onDeviceChange);
    return () => {
      unsubHw();
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      md?.removeEventListener?.('devicechange', onDeviceChange);
    };
  }, [tab, refreshDevices, refreshDiagnostics]);

  const inputBuses = useMemo(
    () => buildInputBuses(hwInfo?.maxInputChannels ?? 2),
    [hwInfo?.maxInputChannels]
  );
  const outputBuses = useMemo(
    () => buildOutputBuses(hwInfo?.maxOutputChannels ?? 2),
    [hwInfo?.maxOutputChannels]
  );

  const gridPct = Math.round((prefs.gridLineOpacity ?? 1) * 100);

  return (
    <div
      className="fixed inset-0 z-[140] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.52)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] max-h-[700px] rounded-xl border shadow-2xl overflow-hidden flex flex-col"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={importPrefsInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImportSettingsFile(f);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h2 className="text-[14px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              Settings
            </h2>
            <span className="text-[11px] font-mono uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {tab}
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Two-Pane Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Category Rail */}
          <aside
            className="w-48 shrink-0 border-r flex flex-col justify-between p-2.5 overflow-y-auto"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            <div className="space-y-4">
              {(
                [
                  {
                    group: 'Workspace',
                    items: [
                      { id: 'general', label: 'General', icon: Sliders },
                      { id: 'appearance', label: 'Appearance', icon: Palette },
                    ],
                  },
                  {
                    group: 'Engine',
                    items: [
                      { id: 'audio', label: 'Audio', icon: Volume2 },
                      { id: 'plugins', label: 'Plugins', icon: Puzzle },
                      { id: 'midi', label: 'MIDI', icon: Keyboard },
                    ],
                  },
                  {
                    group: 'System',
                    items: [
                      { id: 'storage', label: 'Storage', icon: HardDrive },
                      { id: 'recovery', label: 'Recovery', icon: ShieldAlert },
                      { id: 'updates', label: 'Updates', icon: Download },
                    ],
                  },
                ] as const
              ).map((section) => (
                <div key={section.group} className="space-y-0.5">
                  <div
                    className="px-2.5 pb-1 text-[9.5px] font-semibold uppercase tracking-[0.12em]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {section.group}
                  </div>
                  {section.items.map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    const showDot =
                      (item.id === 'updates' &&
                        (updateState?.status === 'available' || updateState?.status === 'downloaded')) ||
                      (item.id === 'recovery' && crashLogs.length > 0);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTab(item.id)}
                        className="relative flex items-center justify-between gap-2 w-full px-2.5 py-1.5 rounded-md text-[12px] font-medium cursor-pointer transition-colors text-left"
                        style={{
                          backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                          color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                          boxShadow: active ? 'inset 0 0 0 1px var(--border-strong)' : 'none',
                        }}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Icon size={13.5} style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }} />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {showDot && (
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: item.id === 'recovery' ? '#e09f3e' : 'var(--accent)' }}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* Bottom About Shortcut */}
            <div className="pt-3 mt-3 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
              {onOpenAbout && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAbout();
                  }}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Info size={13.5} style={{ color: 'var(--text-muted)' }} />
                  <span>About HEXA</span>
                </button>
              )}
              <div className="px-2.5 text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                HEXA {appVersion ? `v${appVersion}` : ''} · Qikoi
              </div>
            </div>
          </aside>

          {/* Content Pane */}
          <div className="p-5 space-y-5 overflow-y-auto flex-1 min-w-0">
          {tab === 'general' && (
            <>
              {/* Track Behavior */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Track Behavior
                </div>
                <label
                  className="flex items-start justify-between gap-3 px-3 py-2.5 rounded-md border cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: prefs.highlightTrackToArm ? 'var(--accent)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      Highlight Track to Arm
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      Automatically arm a track for recording whenever you select or highlight it.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs.highlightTrackToArm)}
                    onChange={(e) => onChange({ highlightTrackToArm: e.target.checked })}
                    className="accent-[var(--accent)] mt-1 shrink-0 w-4 h-4"
                  />
                </label>
              </div>

              {/* Timeline Grid Lines & Visibility */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Timeline Grid Lines
                  </span>
                  <label className="flex items-center gap-1.5 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-primary)' }}>
                    <input
                      type="checkbox"
                      checked={prefs.showWaveformGrid}
                      onChange={(e) => onChange({ showWaveformGrid: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>Show grid</span>
                  </label>
                </div>
                <div
                  className="p-3 rounded-md border space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    opacity: prefs.showWaveformGrid ? 1 : 0.5,
                  }}
                >
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span style={{ color: 'var(--text-secondary)' }}>Grid Line Visibility</span>
                    <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {gridPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    disabled={!prefs.showWaveformGrid}
                    value={gridPct}
                    onChange={(e) => onChange({ gridLineOpacity: Number(e.target.value) / 100 })}
                    className="daw-slider w-full"
                    aria-label="Grid line visibility"
                  />
                  <div className="flex justify-between text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                    <span>0% (Hidden)</span>
                    <span>50%</span>
                    <span>100% (Full)</span>
                  </div>
                </div>
              </div>

              {/* Track Row Density */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Track Row Density
                </div>
                <div
                  className="flex p-1 rounded-md border gap-1"
                  style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
                >
                  {DENSITIES.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => onChange({ density: d.id })}
                      className="flex-1 py-1.5 rounded text-[12px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: prefs.density === d.id ? 'var(--bg-surface)' : 'transparent',
                        color: prefs.density === d.id ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      {d.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* Visible Panels */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Visible Panels
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { key: 'showTrackHeaders', label: 'Track Headers' },
                    { key: 'showBrowser', label: 'Side bar' },
                    { key: 'showBottomDock', label: 'Bottom Studio Dock' },
                    { key: 'followPlayhead', label: 'Follow Playhead' },
                  ].map((item) => {
                    const checked = Boolean(prefs[item.key as keyof WorkspacePreferences]);
                    return (
                      <label
                        key={item.key}
                        className="flex items-center gap-2 px-2.5 py-2 rounded-md border text-[12px] cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onChange({ [item.key]: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        <span>{item.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Auto-Save Interval */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Auto-Save Interval
                  </div>
                  <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                    {(prefs.autoSaveIntervalMinutes ?? 5) === 0
                      ? 'Disabled'
                      : `Every ${prefs.autoSaveIntervalMinutes ?? 5} min`}
                  </span>
                </div>
                <select
                  aria-label="Auto-Save Interval"
                  value={prefs.autoSaveIntervalMinutes ?? 5}
                  onChange={(e) =>
                    onChange({ autoSaveIntervalMinutes: Number(e.target.value) })
                  }
                  className="w-full h-9 px-2.5 rounded-md border text-[12px] outline-none cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value={0}>Off</option>
                  <option value={1}>Every 1 min</option>
                  <option value={5}>Every 5 min (Recommended)</option>
                  <option value={10}>Every 10 min</option>
                  <option value={15}>Every 15 min</option>
                  <option value={30}>Every 30 min</option>
                </select>
                <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  Automatically saves your active project to your Hexa library without interrupting playback.
                </p>
              </div>

              {/* Metronome & Recording Count-In */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Metronome & Count-In
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: prefs.metronomeEnabled ? 'var(--accent)' : 'var(--border-subtle)',
                    }}
                  >
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      Metronome Click
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(prefs.metronomeEnabled)}
                      onChange={(e) => onChange({ metronomeEnabled: e.target.checked })}
                      className="accent-[var(--accent)] w-4 h-4"
                    />
                  </label>
                  <label
                    className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <span className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      Count-In
                    </span>
                    <select
                      aria-label="Recording Count-In Bars"
                      value={prefs.countInBars ?? 0}
                      onChange={(e) => onChange({ countInBars: Number(e.target.value) })}
                      className="rounded border px-2 py-1 text-[11.5px] font-mono outline-none cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-sunken)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value={0}>Off</option>
                      <option value={1}>1 Bar</option>
                      <option value={2}>2 Bars</option>
                      <option value={4}>4 Bars</option>
                    </select>
                  </label>
                </div>
              </div>

              {/* Settings Backup & Transfer */}
              <div
                className="p-3.5 rounded-lg border space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  Preferences Backup
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportSettings}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Download size={12} />
                    <span>Export Settings (.json)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => importPrefsInputRef.current?.click()}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Upload size={12} />
                    <span>Import Settings (.json)</span>
                  </button>
                </div>
                {settingsMsg && (
                  <div className="text-[11px]" style={{ color: 'var(--accent)' }}>
                    {settingsMsg}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'appearance' && (
            <>
              {/* Theme */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Theme
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {THEMES.map((t) => {
                    const active = prefs.theme === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => onChange({ theme: t.id })}
                        className="flex items-center gap-2.5 p-2 rounded-md border text-left transition-colors cursor-pointer"
                        style={{
                          borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        }}
                      >
                        <div
                          className="w-8 h-6 rounded border shrink-0 overflow-hidden flex"
                          style={{ backgroundColor: t.bg, borderColor: t.border }}
                        >
                          <div className="w-3 h-full" style={{ backgroundColor: t.panel }} />
                        </div>
                        <span className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {t.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Accent Color */}
              <div className="space-y-2">
                <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Accent Color
                </div>
                <div className="flex items-center gap-2">
                  {ACCENTS.map((a) => {
                    const active = prefs.accent === a.id;
                    return (
                      <button
                        key={a.id}
                        onClick={() => onChange({ accent: a.id })}
                        className="flex items-center gap-1.5 flex-1 justify-center py-1.5 rounded-md border text-[11px] font-medium cursor-pointer"
                        style={{
                          borderColor: active ? a.color : 'var(--border-subtle)',
                          backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-sunken)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: a.color }}
                        />
                        <span className="hidden sm:inline">{a.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {tab === 'audio' && (
            <div className="space-y-4">
              {/* Header action row */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  Select your audio interface hardware, routing buses, and test output.
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handlePlayTestTone}
                    disabled={testToneBusy}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                    title="Play a brief 440 Hz sine wave to test speakers or headphones"
                  >
                    <Bell size={11} style={{ color: 'var(--accent)' }} />
                    <span>{testToneBusy ? 'Playing…' : 'Test Tone'}</span>
                  </button>
                  {onPanicAllNotesOff && (
                    <button
                      type="button"
                      onClick={() => {
                        onPanicAllNotesOff();
                        onNotify?.('Sent All Notes & Pedal Off');
                      }}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'rgba(224,106,90,0.45)',
                        color: '#e06a5a',
                      }}
                      title="Stop all sounding notes and reset sustain pedal"
                    >
                      <VolumeX size={11} />
                      <span>Panic Off</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      void refreshDevices(true).then(() => refreshDiagnostics());
                    }}
                    disabled={hwLoading || streamSyncing}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <RefreshCw size={11} className={hwLoading ? 'animate-spin' : ''} />
                    <span>{hwInfo?.hasLabels ? 'Refresh Devices' : 'Detect Hardware'}</span>
                  </button>
                </div>
              </div>

              {hwMessage && (
                <div
                  className="flex items-center gap-2 px-3 py-2 rounded-md border text-[11px]"
                  style={{
                    backgroundColor: 'rgba(224,159,62,0.12)',
                    borderColor: 'rgba(224,159,62,0.4)',
                    color: '#e09f3e',
                  }}
                >
                  <AlertCircle size={13} className="shrink-0" />
                  <span>{hwMessage}</span>
                </div>
              )}

              {/* Audio Driver / ASIO */}
              {(() => {
                const selectedDriver = prefs.audioDriverType || 'auto';
                const driverOptions = hwInfo?.driverTypes ?? [];
                const installedAsio = hwInfo?.installedAsioDrivers ?? [];
                const hasAsioType = driverOptions.some((d) => d.type.toLowerCase() === 'asio');
                return (
                  <div
                    className="p-3 rounded-lg border space-y-2.5"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        <Activity size={13} style={{ color: 'var(--accent)' }} />
                        <span>Audio Driver (ASIO / Native)</span>
                      </div>
                      {hwInfo?.hasControlPanel && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await audioEngine.openAudioControlPanel();
                            if (!res.ok && res.error) {
                              setHwMessage(res.error);
                            } else {
                              setHwMessage(null);
                              const fresh = await audioEngine.listAudioDevices(false);
                              setHwInfo(fresh);
                            }
                          }}
                          className="px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          Open Control Panel
                        </button>
                      )}
                    </div>

                    <label className="block space-y-1">
                      <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        Driver Protocol
                      </span>
                      <select
                        aria-label="Audio Driver Protocol"
                        value={selectedDriver}
                        onChange={async (e) => {
                          const nextDriver = e.target.value;
                          onChange({ audioDriverType: nextDriver, audioNativeDevice: 'auto' });
                          setStreamSyncing(true);
                          setHwMessage(null);
                          try {
                            const res = await audioEngine.applyStreamingSettings({
                              driverType: nextDriver,
                              nativeDevice: 'auto',
                              sampleRate: prefs.audioSampleRate || hwInfo?.sampleRate || 48000,
                              bufferSize: prefs.audioBufferSize || hwInfo?.bufferSize || 256,
                              safeMode: prefs.audioSafeMode ?? false,
                            });
                            setStreamSynced(res.synced);
                            if (res.message) setHwMessage(res.message);
                            const fresh = await audioEngine.listAudioDevices(false);
                            setHwInfo(fresh);
                            void refreshDiagnostics();
                          } finally {
                            setStreamSyncing(false);
                          }
                        }}
                        className="w-full rounded-md border px-2.5 py-1.5 text-[12px] outline-none cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="auto">System Default (Low-Latency Auto)</option>
                        {driverOptions.map((d) => {
                          const label =
                            d.type.toLowerCase() === 'asio'
                              ? 'ASIO (Lowest Latency — Direct Hardware)'
                              : d.type.toLowerCase().includes('exclusive')
                                ? `${d.type} (Low Latency)`
                                : d.type.toLowerCase() === 'windows audio'
                                  ? `${d.type} (Shared Mode)`
                                  : d.type;
                          return (
                            <option key={d.type} value={d.type}>
                              {label}
                            </option>
                          );
                        })}
                        {!hasAsioType && installedAsio.length > 0 && (
                          <option value="ASIO" disabled>
                            ASIO (SDK required in native build)
                          </option>
                        )}
                      </select>
                    </label>

                    {(() => {
                      const activeTypeKey = selectedDriver !== 'auto' ? selectedDriver : (hwInfo?.driverName || '');
                      const matchedType = driverOptions.find(
                        (d) => d.type.toLowerCase() === activeTypeKey.toLowerCase()
                      );
                      const candidateDevices =
                        matchedType && matchedType.outputs.length > 0
                          ? matchedType.outputs
                          : activeTypeKey.toLowerCase() === 'asio'
                            ? installedAsio
                            : [];
                      if (candidateDevices.length === 0) return null;
                      const currentNativeChoice =
                        prefs.audioNativeDevice && prefs.audioNativeDevice !== 'auto' && candidateDevices.includes(prefs.audioNativeDevice)
                          ? prefs.audioNativeDevice
                          : hwInfo?.nativeOutputDevice && candidateDevices.includes(hwInfo.nativeOutputDevice)
                            ? hwInfo.nativeOutputDevice
                            : 'auto';
                      return (
                        <label className="block space-y-1">
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {activeTypeKey.toLowerCase() === 'asio' ? 'ASIO Hardware Driver' : 'Native Hardware Device'}
                          </span>
                          <select
                            aria-label="Hardware Driver Device"
                            value={currentNativeChoice}
                            disabled={streamSyncing}
                            onChange={async (e) => {
                              const nextNative = e.target.value;
                              onChange({ audioNativeDevice: nextNative });
                              setStreamSyncing(true);
                              setHwMessage(null);
                              try {
                                const res = await audioEngine.applyStreamingSettings({
                                  driverType: selectedDriver,
                                  nativeDevice: nextNative,
                                  sampleRate: prefs.audioSampleRate || hwInfo?.sampleRate || 48000,
                                  bufferSize: prefs.audioBufferSize || hwInfo?.bufferSize || 256,
                                  safeMode: prefs.audioSafeMode ?? false,
                                });
                                setStreamSynced(res.synced);
                                if (res.message) setHwMessage(res.message);
                                const fresh = await audioEngine.listAudioDevices(false);
                                setHwInfo(fresh);
                                void refreshDiagnostics();
                              } finally {
                                setStreamSyncing(false);
                              }
                            }}
                            className="w-full rounded-md border px-2.5 py-1.5 text-[12px] outline-none cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-sunken)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            <option value="auto">Auto-Select Working Device (Matched to Interface)</option>
                            {candidateDevices.map((devName) => (
                              <option key={devName} value={devName}>
                                {devName}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })()}

                    {hwInfo && (
                      <div
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono pt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>
                          Bound Out: <span style={{ color: 'var(--text-secondary)' }}>{hwInfo.boundOutputLabel || 'System Default'}</span>
                        </span>
                        <span>
                          Actual:{' '}
                          <span style={{ color: 'var(--text-secondary)' }}>
                            {Math.round(hwInfo.actualSampleRate || hwInfo.sampleRate)} Hz / {hwInfo.actualBufferSize || hwInfo.bufferSize} smp
                          </span>
                          {(hwInfo.actualInputChannels || hwInfo.actualOutputChannels) ? (
                            <span style={{ color: 'var(--text-muted)' }}>
                              {' '}({hwInfo.actualInputChannels ?? hwInfo.maxInputChannels}in/{hwInfo.actualOutputChannels ?? hwInfo.maxOutputChannels}out)
                            </span>
                          ) : null}
                        </span>
                        {hwInfo.deviceOpen === false ? (
                          <span style={{ color: '#e06a5a' }}>Device Closed</span>
                        ) : hwInfo.callbackAttached ? (
                          <span style={{ color: '#34b37e' }}>HW Live</span>
                        ) : null}
                        {hwInfo.isExclusive && (
                          <span style={{ color: '#34b37e' }}>Exclusive</span>
                        )}
                        {!hwInfo.isExclusive && hwInfo.isSharedMode && (
                          <span style={{ color: '#e09f3e' }}>Shared Mode</span>
                        )}
                      </div>
                    )}

                    {(hwInfo?.sampleRateMismatch || hwInfo?.bufferSizeMismatch || hwInfo?.deviceOpen === false) && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border text-[10.5px]"
                        style={{
                          backgroundColor: hwInfo?.deviceOpen === false ? 'rgba(224,106,90,0.1)' : 'rgba(224,159,62,0.1)',
                          borderColor: hwInfo?.deviceOpen === false ? 'rgba(224,106,90,0.38)' : 'rgba(224,159,62,0.35)',
                          color: hwInfo?.deviceOpen === false ? '#e06a5a' : '#e09f3e',
                        }}
                      >
                        <span>
                          {hwInfo?.deviceOpen === false
                            ? 'Audio hardware device is not open. Click RE-SYNC or choose another driver/device.'
                            : [
                                hwInfo?.sampleRateMismatch
                                  ? `Sample rate mismatch: requested ${hwInfo.requestedSampleRate} Hz, hardware ${Math.round(hwInfo.actualSampleRate || hwInfo.sampleRate)} Hz`
                                  : null,
                                hwInfo?.bufferSizeMismatch
                                  ? `Buffer mismatch: requested ${hwInfo.requestedBufferSize} smp, hardware ${hwInfo.actualBufferSize || hwInfo.bufferSize} smp`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                        </span>
                        {(hwInfo?.sampleRateMismatch || hwInfo?.bufferSizeMismatch) && (
                          <button
                            type="button"
                            onClick={async () => {
                              const targetRate = Math.round(hwInfo.actualSampleRate || hwInfo.sampleRate || 48000);
                              const targetBuf = Math.round(hwInfo.actualBufferSize || hwInfo.bufferSize || 256);
                              onChange({
                                audioSampleRate: targetRate,
                                audioBufferSize: targetBuf,
                              });
                              setStreamSyncing(true);
                              try {
                                const res = await audioEngine.applyStreamingSettings({
                                  sampleRate: targetRate,
                                  bufferSize: targetBuf,
                                });
                                setStreamSynced(res.synced);
                                const fresh = await audioEngine.listAudioDevices(false);
                                setHwInfo(fresh);
                                void refreshDiagnostics();
                              } finally {
                                setStreamSyncing(false);
                              }
                            }}
                            className="px-2 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer hover:bg-[var(--bg-hover)] shrink-0"
                            style={{ borderColor: 'rgba(224,159,62,0.55)', color: '#e09f3e', backgroundColor: 'var(--bg-surface)' }}
                          >
                            Match Hardware ({Math.round(hwInfo.actualSampleRate || hwInfo.sampleRate)} Hz / {hwInfo.actualBufferSize || hwInfo.bufferSize})
                          </button>
                        )}
                      </div>
                    )}

                    {hwInfo?.outputQueueWarning && (
                      <div
                        className="px-2.5 py-1.5 rounded-md border text-[10.5px] leading-relaxed"
                        style={{
                          backgroundColor: 'rgba(224,159,62,0.08)',
                          borderColor: 'rgba(224,159,62,0.3)',
                          color: '#e09f3e',
                        }}
                      >
                        {hwInfo.outputQueueWarning}
                      </div>
                    )}

                    {installedAsio.length > 0 && (
                      <div className="text-[10.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                        Detected ASIO drivers: <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>{installedAsio.join(', ')}</span>
                        {!hwInfo?.asioCompiled && (
                          <span>
                            {' '}— this build was compiled without Steinberg ASIO SDK headers (set ASIO_SDK_PATH when building HexaNativeHost to enable direct ASIO).
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Input Hardware & Bus */}
              <div
                className="p-3 rounded-lg border space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center gap-2 text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  <Mic size={13} style={{ color: 'var(--rec-color)' }} />
                  <span>Audio Input Hardware</span>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Input Device
                  </span>
                  <select
                    value={prefs.audioInputDeviceId || 'default'}
                    onChange={(e) => {
                      const deviceId = e.target.value;
                      onChange({ audioInputDeviceId: deviceId });
                      audioEngine.setAudioPreferences({ inputDeviceId: deviceId });
                    }}
                    className="w-full rounded-md border px-2.5 py-1.5 text-[12px] outline-none cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="default">System Default Input</option>
                    {(hwInfo?.inputs ?? []).map((dev) => (
                      <option key={dev.deviceId} value={dev.deviceId}>
                        {dev.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Input Bus ({hwInfo?.maxInputChannels ?? 2} ch detected)
                  </span>
                  <select
                    value={prefs.audioInputBus || inputBuses[0]?.id || 'in-1'}
                    onChange={(e) => {
                      const bus = e.target.value;
                      onChange({ audioInputBus: bus });
                      audioEngine.setAudioPreferences({ inputBus: bus });
                    }}
                    className="w-full rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {inputBuses.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Output Hardware & Bus */}
              <div
                className="p-3 rounded-lg border space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center gap-2 text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  <Volume2 size={13} style={{ color: 'var(--accent)' }} />
                  <span>Audio Output Hardware</span>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Output Device
                  </span>
                  <select
                    value={prefs.audioOutputDeviceId || 'default'}
                    onChange={async (e) => {
                      const deviceId = e.target.value;
                      onChange({ audioOutputDeviceId: deviceId });
                      const res = await audioEngine.applyOutputDevice(deviceId);
                      if (!res.ok && res.reason) setHwMessage(res.reason);
                      else setHwMessage(null);
                    }}
                    className="w-full rounded-md border px-2.5 py-1.5 text-[12px] outline-none cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="default">System Default Output</option>
                    {(hwInfo?.outputs ?? []).map((dev) => (
                      <option key={dev.deviceId} value={dev.deviceId}>
                        {dev.label}
                      </option>
                    ))}
                  </select>
                </label>

                {hwInfo && !hwInfo.supportsSinkId && (
                  <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Output device switching uses browser `setSinkId` and follows your OS default here.
                  </div>
                )}

                <label className="block space-y-1">
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Output Bus ({hwInfo?.maxOutputChannels ?? 2} ch available)
                  </span>
                  <select
                    value={prefs.audioOutputBus || outputBuses[1]?.id || 'out-1-2'}
                    onChange={(e) => {
                      const bus = e.target.value;
                      onChange({ audioOutputBus: bus });
                      audioEngine.setAudioPreferences({ outputBus: bus });
                    }}
                    className="w-full rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {outputBuses.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Streaming Settings */}
              {(() => {
                const sampleRate = prefs.audioSampleRate || hwInfo?.sampleRate || 48000;
                const bufferSize = prefs.audioBufferSize || hwInfo?.bufferSize || 256;
                const liveSampleRate =
                  hwInfo?.callbackAttached && hwInfo.actualSampleRate
                    ? Math.round(hwInfo.actualSampleRate)
                    : sampleRate;
                const liveBufferSize =
                  hwInfo?.callbackAttached && hwInfo.actualBufferSize
                    ? Math.round(hwInfo.actualBufferSize)
                    : bufferSize;
                const driverType = prefs.audioDriverType || 'auto';
                const safeMode = prefs.audioSafeMode ?? false;
                const clockSource = prefs.audioClockSource || 'usb-internal';
                const inCh = prefs.audioInputChannels || Math.min(2, hwInfo?.maxInputChannels ?? 2) || 2;
                const outCh = prefs.audioOutputChannels || Math.min(2, hwInfo?.maxOutputChannels ?? 2) || 2;
                const latency = audioEngine.computeRoundTripLatency(liveSampleRate, liveBufferSize, safeMode);

                const availableSampleRates = Array.from(
                  new Set([
                    ...(hwInfo?.supportedSampleRates && hwInfo.supportedSampleRates.length > 0
                      ? hwInfo.supportedSampleRates
                      : [44100, 48000, 88200, 96000, 192000]),
                    sampleRate,
                  ])
                ).sort((a, b) => a - b);

                const availableBufferSizes = Array.from(
                  new Set([
                    ...(hwInfo?.supportedBufferSizes && hwInfo.supportedBufferSizes.length > 0
                      ? hwInfo.supportedBufferSizes
                      : [64, 128, 256, 512, 1024, 2048]),
                    bufferSize,
                  ])
                ).sort((a, b) => a - b);

                const updateStreaming = async (patch: Partial<WorkspacePreferences>) => {
                  onChange(patch);
                  setStreamSyncing(true);
                  setHwMessage(null);
                  try {
                    const res = await audioEngine.applyStreamingSettings({
                      sampleRate: patch.audioSampleRate ?? sampleRate,
                      bufferSize: patch.audioBufferSize ?? bufferSize,
                      driverType: patch.audioDriverType ?? driverType,
                      nativeDevice: patch.audioNativeDevice ?? prefs.audioNativeDevice ?? 'auto',
                      safeMode: patch.audioSafeMode ?? safeMode,
                      clockSource: patch.audioClockSource ?? clockSource,
                      inputChannels: patch.audioInputChannels ?? inCh,
                      outputChannels: patch.audioOutputChannels ?? outCh,
                    });
                    setStreamSynced(res.synced);
                    if (res.message) setHwMessage(res.message);
                    const fresh = await audioEngine.listAudioDevices(false);
                    setHwInfo(fresh);
                    void refreshDiagnostics();
                  } finally {
                    setStreamSyncing(false);
                  }
                };

                return (
                  <>
                    <div
                      className="p-3 rounded-lg border space-y-3"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          <Activity size={13} style={{ color: 'var(--accent)' }} />
                          <span>Streaming Settings</span>
                        </div>
                        {hwInfo?.driverName && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border" style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sunken)' }}>
                            {hwInfo.driverName}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-[1.25fr_0.95fr] gap-x-4 gap-y-2.5 items-center">
                        {/* Left column: Sample Rate, Buffer Size, Clock Source */}
                        <div className="space-y-2">
                          <label className="flex items-center gap-2.5">
                            <span className="w-24 shrink-0 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                              Sample Rate
                            </span>
                            <select
                              aria-label="Sample Rate"
                              value={sampleRate}
                              onChange={(e) => void updateStreaming({ audioSampleRate: Number(e.target.value) })}
                              className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {availableSampleRates.map((sr) => (
                                <option key={sr} value={sr}>
                                  {sr}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="flex items-center gap-2.5">
                            <span className="w-24 shrink-0 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                              Buffer Size
                            </span>
                            <select
                              aria-label="Buffer Size"
                              value={bufferSize}
                              onChange={(e) => void updateStreaming({ audioBufferSize: Number(e.target.value) })}
                              className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {availableBufferSizes.map((bs) => (
                                <option key={bs} value={bs}>
                                  {bs}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="flex items-center gap-2.5">
                            <span className="w-24 shrink-0 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                              Clock Source
                            </span>
                            <select
                              aria-label="Clock Source"
                              value={clockSource}
                              onChange={(e) => void updateStreaming({ audioClockSource: e.target.value })}
                              className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              <option value="usb-internal">USB Internal</option>
                              <option value="internal">Internal</option>
                              <option value="word-clock">Word Clock</option>
                              <option value="spdif">S/PDIF</option>
                            </select>
                          </label>
                        </div>

                        {/* Right column: In channels, Out channels, SYNCED status button */}
                        <div className="space-y-2">
                          <label className="flex items-center gap-2.5">
                            <span className="w-9 shrink-0 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                              In:
                            </span>
                            <select
                              aria-label="Input Channels"
                              value={inCh}
                              onChange={(e) => void updateStreaming({ audioInputChannels: Number(e.target.value) })}
                              className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {[1, 2, 4, 8].map((ch) => (
                                <option key={ch} value={ch}>
                                  {ch} ch
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="flex items-center gap-2.5">
                            <span className="w-9 shrink-0 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                              Out:
                            </span>
                            <select
                              aria-label="Output Channels"
                              value={outCh}
                              onChange={(e) => void updateStreaming({ audioOutputChannels: Number(e.target.value) })}
                              className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {[1, 2, 4, 8].map((ch) => (
                                <option key={ch} value={ch}>
                                  {ch} ch
                                </option>
                              ))}
                            </select>
                          </label>

                          <div className="flex items-center gap-2.5 pt-0.5">
                            <span className="w-9 shrink-0" />
                            <button
                              type="button"
                              disabled={streamSyncing}
                              onClick={() => void updateStreaming({})}
                              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md border text-[11.5px] font-semibold tracking-wider uppercase cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-60"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: streamSynced ? 'rgba(52,179,126,0.45)' : 'var(--border-strong)',
                                color: streamSynced ? '#34b37e' : 'var(--text-primary)',
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: streamSynced ? '#34b37e' : '#e09f3e' }}
                              />
                              <span>{streamSyncing ? 'SYNCING…' : streamSynced ? 'SYNCED' : 'RE-SYNC'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Latency Information */}
                    <div
                      className="p-3 rounded-lg border space-y-2.5"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Latency Information
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <span style={{ color: 'var(--text-secondary)' }}>Round-Trip Latency:</span>
                        <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {latency.ms.toFixed(1)}ms ({latency.samples} samples)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                        {latency.hardwareMs > 0 && (
                          <span>Driver I/O: {latency.hardwareMs.toFixed(1)}ms</span>
                        )}
                        {latency.pluginPdcSamples > 0 && (
                          <span>
                            Plugin PDC: {latency.pluginPdcMs.toFixed(1)}ms ({latency.pluginPdcSamples} smp)
                          </span>
                        )}
                        {(latency.baseMs > 0 || latency.outputMs > 0) && (
                          <span style={{ color: latency.outputMs > 30 ? '#e09f3e' : 'var(--text-muted)' }}>
                            Engine: {latency.baseMs.toFixed(1)}ms base + {latency.outputMs.toFixed(1)}ms out
                          </span>
                        )}
                        <span>VST Bridge: {latency.vstMs.toFixed(1)}ms</span>
                        <span>
                          Record Align: −{latency.recordCompMs.toFixed(1)}ms (−{latency.recordCompSamples} smp)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <label className="flex items-center gap-2 text-[12px] cursor-pointer" style={{ color: 'var(--text-primary)' }}>
                          <input
                            type="checkbox"
                            checked={safeMode}
                            onChange={(e) => void updateStreaming({ audioSafeMode: e.target.checked })}
                            className="accent-[var(--accent)] w-3.5 h-3.5"
                          />
                          <span>Safe Mode</span>
                        </label>
                        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          {safeMode
                            ? 'Balanced hint + 512/3-block VST staging guard active to prevent dropouts.'
                            : 'Minimum latency active (128/1-block, no extra staging). Live armed/monitored tracks run natively on ASIO/Exclusive.'}
                        </span>
                      </div>
                    </div>

                    {/* Engine & VST Diagnostic Log */}
                    <div
                      className="p-3 rounded-lg border space-y-2"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next = !diagOpen;
                            setDiagOpen(next);
                            if (next) void refreshDiagnostics();
                          }}
                          className="flex items-center gap-1.5 text-[12px] font-semibold cursor-pointer text-left"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {diagOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <Terminal size={13} style={{ color: 'var(--accent)' }} />
                          <span>Engine &amp; VST Diagnostic Log</span>
                          <span
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: 'var(--bg-sunken)', color: 'var(--text-muted)' }}
                          >
                            {diagEntries.length}
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void refreshDiagnostics()}
                            disabled={diagLoading}
                            className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            <RefreshCw size={10.5} className={diagLoading ? 'animate-spin' : ''} />
                            <span>Refresh</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const text =
                                diagEntries.length === 0
                                  ? '[No diagnostic entries recorded]'
                                  : diagEntries
                                      .map((e) => `[${e.time}] [${e.category}] ${e.message}`)
                                      .join('\n');
                              void navigator.clipboard
                                ?.writeText(text)
                                .then(() => {
                                  setDiagCopied(true);
                                  onNotify?.('Copied Engine & VST diagnostic log');
                                  window.setTimeout(() => setDiagCopied(false), 1800);
                                })
                                .catch(() => {
                                  onNotify?.('Clipboard unavailable');
                                });
                            }}
                            className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                              color: diagCopied ? '#34b37e' : 'var(--text-primary)',
                            }}
                          >
                            {diagCopied ? <Check size={10.5} /> : <Copy size={10.5} />}
                            <span>{diagCopied ? 'Copied' : 'Copy Log'}</span>
                          </button>
                        </div>
                      </div>

                      {diagOpen && (
                        <div
                          className="max-h-48 overflow-y-auto rounded-md border p-2 font-mono text-[10.5px] leading-relaxed space-y-1"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {diagEntries.length === 0 ? (
                            <div style={{ color: 'var(--text-muted)' }}>
                              No engine or VST events recorded yet. Change sample rate/buffer, load a VST, or click RE-SYNC to capture telemetry.
                            </div>
                          ) : (
                            diagEntries
                              .slice()
                              .reverse()
                              .map((entry, idx) => (
                                <div key={`${entry.timestamp}-${idx}`} className="break-words">
                                  <span style={{ color: 'var(--text-muted)' }}>[{entry.time}]</span>{' '}
                                  <span style={{ color: 'var(--accent)' }}>[{entry.category}]</span>{' '}
                                  <span>{entry.message}</span>
                                </div>
                              ))
                          )}
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {tab === 'plugins' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    VST / Plugin Scanner
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Scans system plugin directories, app dependencies, and custom folders for VST3, VST2, AU, and AAX.
                  </div>
                </div>
                {window.hexaPlugins && (
                  <button
                    type="button"
                    disabled={pluginBusy}
                    onClick={async () => {
                      if (!window.hexaPlugins) return;
                      setPluginBusy(true);
                      try {
                        const res = await window.hexaPlugins.scan();
                        if (res?.state) setPlugins(res.state);
                      } finally {
                        setPluginBusy(false);
                      }
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11.5px] font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                    }}
                  >
                    <RefreshCw size={12} className={pluginBusy ? 'animate-spin' : ''} />
                    <span>{pluginBusy ? 'Scanning…' : 'Scan Plugins'}</span>
                  </button>
                )}
              </div>

              {!window.hexaPlugins ? (
                <div
                  className="p-4 rounded-lg border text-[12px] space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Desktop Plugin Scanner Ready in Hexa Desktop
                  </div>
                  <p className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    Local disk scanning for VST2 (.dll / .vst), VST3 (.vst3), AU (.component), and AAX (.aaxplugin) runs
                    in the installed Hexa desktop app. All built-in Hexa Instruments and FX (including Reverse FX) are
                    active in every mode.
                  </p>
                </div>
              ) : (
                <>
                  {/* Format Toggles */}
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Enabled Plugin Formats
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          { key: 'vst3', label: 'VST3', ext: '.vst3' },
                          { key: 'vst2', label: 'VST2', ext: '.dll / .vst' },
                          { key: 'au', label: 'AU', ext: '.component' },
                          { key: 'aax', label: 'AAX', ext: '.aaxplugin' },
                        ] as const
                      ).map((fmt) => {
                        const checked = pluginsState?.enabledFormats?.[fmt.key] ?? true;
                        return (
                          <label
                            key={fmt.key}
                            className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border cursor-pointer"
                            style={{
                              backgroundColor: checked ? 'var(--accent-soft)' : 'var(--bg-sunken)',
                              borderColor: checked ? 'var(--accent)' : 'var(--border-subtle)',
                            }}
                          >
                            <div className="min-w-0">
                              <div className="text-[11.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                                {fmt.label}
                              </div>
                              <div className="text-[9.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                                {fmt.ext}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={pluginBusy}
                              onChange={async (e) => {
                                if (!window.hexaPlugins) return;
                                setPluginBusy(true);
                                try {
                                  const res = await window.hexaPlugins.setFormats({
                                    [fmt.key]: e.target.checked,
                                  });
                                  if (res?.state) setPlugins(res.state);
                                } finally {
                                  setPluginBusy(false);
                                }
                              }}
                              className="accent-[var(--accent)]"
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Custom Locations */}
                  <div
                    className="p-3 rounded-lg border space-y-2.5"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Custom Plugin Locations
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={pluginBusy}
                          onClick={async () => {
                            if (!window.hexaPlugins) return;
                            setPluginBusy(true);
                            try {
                              const res = await window.hexaPlugins.addFile();
                              if (res?.state) setPlugins(res.state);
                            } finally {
                              setPluginBusy(false);
                            }
                          }}
                          className="flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <FolderPlus size={12} style={{ color: 'var(--accent)' }} />
                          <span>Add Plugin File…</span>
                        </button>
                        <button
                          type="button"
                          disabled={pluginBusy}
                          onClick={async () => {
                            if (!window.hexaPlugins) return;
                            setPluginBusy(true);
                            try {
                              const res = await window.hexaPlugins.addFolder();
                              if (res?.state) setPlugins(res.state);
                            } finally {
                              setPluginBusy(false);
                            }
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <FolderPlus size={12} style={{ color: 'var(--accent)' }} />
                          <span>Add Folder…</span>
                        </button>
                      </div>
                    </div>

                    {(pluginsState?.customLocations ?? []).length === 0 ? (
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        No custom VST folders added yet. Click “Add Folder…” to include any custom plugin directory.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {pluginsState?.customLocations.map((loc) => (
                          <div
                            key={loc.path}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-[11px] font-mono"
                            style={{
                              backgroundColor: 'var(--bg-sunken)',
                              borderColor: 'var(--border-subtle)',
                              color: loc.exists ? 'var(--text-secondary)' : '#e09f3e',
                            }}
                          >
                            <span className="truncate">{loc.path}</span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!window.hexaPlugins) return;
                                setPluginBusy(true);
                                try {
                                  const res = await window.hexaPlugins.removeFolder(loc.path);
                                  if (res?.state) setPlugins(res.state);
                                } finally {
                                  setPluginBusy(false);
                                }
                              }}
                              className="p-0.5 rounded hover:bg-[rgba(239,75,83,0.16)] cursor-pointer shrink-0"
                              style={{ color: '#f06a71' }}
                              title="Remove custom folder"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* System & Dependency Locations */}
                    <details className="pt-1">
                      <summary
                        className="text-[10.5px] font-medium cursor-pointer select-none"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Standard OS &amp; Dependency Paths ({(pluginsState?.standardLocations ?? []).filter((l) => l.exists).length} active)
                      </summary>
                      <div className="mt-2 space-y-1 max-h-28 overflow-y-auto">
                        {(pluginsState?.standardLocations ?? []).map((loc) => (
                          <div
                            key={loc.path}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded text-[10px] font-mono"
                            style={{
                              backgroundColor: 'var(--bg-sunken)',
                              color: loc.exists ? 'var(--text-secondary)' : 'var(--text-muted)',
                              opacity: loc.exists ? 1 : 0.6,
                            }}
                          >
                            <span className="truncate">{loc.path}</span>
                            <span className="shrink-0">
                              {loc.formats.join('/')} · {loc.exists ? 'Found' : 'Missing'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </details>
                  </div>

                  {/* Discovered Plugins List */}
                  <div
                    className="p-3 rounded-lg border space-y-2.5"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Discovered Plugins ({pluginsState?.plugins.length ?? 0})
                      </span>
                      <div
                        className="flex items-center gap-1.5 px-2 py-1 rounded border w-44"
                        style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
                      >
                        <Search size={11} style={{ color: 'var(--text-muted)' }} />
                        <input
                          value={pluginSearch}
                          onChange={(e) => setPluginSearch(e.target.value)}
                          placeholder="Filter plugins…"
                          className="w-full bg-transparent text-[11px] outline-none"
                          style={{ color: 'var(--text-primary)' }}
                        />
                      </div>
                    </div>

                    {(() => {
                      const q = pluginSearch.trim().toLowerCase();
                      const filtered = (pluginsState?.plugins ?? []).filter(
                        (p) =>
                          !q ||
                          p.name.toLowerCase().includes(q) ||
                          p.vendor.toLowerCase().includes(q) ||
                          p.format.toLowerCase().includes(q) ||
                          (p.isInstrument ? 'instrument vsti' : 'fx effect').includes(q)
                      );
                      if (filtered.length === 0) {
                        return (
                          <div className="text-[11px] py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                            {(pluginsState?.plugins.length ?? 0) === 0
                              ? 'No external plugins found yet. Click “Scan Plugins” or add your custom VST folder.'
                              : 'No discovered plugins match your filter.'}
                          </div>
                        );
                      }
                      return (
                        <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                          {filtered.map((plug) => (
                            <label
                              key={plug.id}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-sunken)',
                                borderColor: plug.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                                opacity: plug.enabled ? 1 : 0.6,
                              }}
                              title={plug.filePath}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className="px-1 py-0.5 rounded font-mono text-[9px] font-bold"
                                    style={{
                                      backgroundColor: 'var(--accent-soft)',
                                      color: 'var(--accent)',
                                    }}
                                  >
                                    {plug.format}
                                  </span>
                                  <span
                                    className="px-1 py-0.5 rounded font-mono text-[9px] font-bold uppercase border"
                                    style={{
                                      backgroundColor: plug.isInstrument
                                        ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                                        : 'rgba(50,168,194,0.14)',
                                      borderColor: plug.isInstrument
                                        ? 'color-mix(in srgb, var(--accent) 45%, transparent)'
                                        : 'rgba(50,168,194,0.38)',
                                      color: plug.isInstrument ? 'var(--accent)' : '#32a8c2',
                                    }}
                                  >
                                    {plug.isInstrument ? 'VSTi' : 'FX'}
                                  </span>
                                  <span className="text-[11.5px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                    {plug.name}
                                  </span>
                                </div>
                                <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                  {plug.vendor} · {plug.filePath}
                                </div>
                              </div>
                              <input
                                type="checkbox"
                                checked={plug.enabled}
                                onChange={async (e) => {
                                  if (!window.hexaPlugins) return;
                                  const res = await window.hexaPlugins.togglePlugin(plug.id, e.target.checked);
                                  if (res?.state) setPlugins(res.state);
                                }}
                                className="accent-[var(--accent)] shrink-0"
                              />
                            </label>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'midi' && (
            <div className="space-y-4">
              {/* Connected Controllers */}
              <div
                className="p-3 rounded-lg border space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Connected MIDI Controllers
                    </div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      Plug in any class-compliant USB MIDI keyboard or pad controller to play &amp; record live.
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        midiManager.reconnect().then(() => setLocalMidiDevices(midiManager.getDevices())).catch(() => {});
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                      }}
                      title="Request MIDI permission & reconnect USB controllers"
                    >
                      <RefreshCw size={11} />
                      <span>Connect MIDI</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        midiManager.init().then(() => setLocalMidiDevices(midiManager.getDevices())).catch(() => {});
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <RefreshCw size={11} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>

                {lastMidiEvent && (
                  <div
                    className="flex items-center justify-between px-2.5 py-1.5 rounded border font-mono text-[10.5px]"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <Radio size={11} style={{ color: 'var(--accent)' }} />
                      <span>Last Signal: {lastMidiEvent.deviceName}</span>
                    </span>
                    <span>
                      {lastMidiEvent.type === 'cc'
                        ? `CC #${lastMidiEvent.ccNumber} = ${Math.round((lastMidiEvent.ccValue ?? 0) * 127)}`
                        : `${lastMidiEvent.type.toUpperCase()} Note ${lastMidiEvent.note} · Vel ${Math.round(lastMidiEvent.velocity * 127)}`}
                    </span>
                  </div>
                )}

                {(() => {
                  const inputs = (propMidiDevices.length ? propMidiDevices : localMidiDevices).filter(
                    (d) => d.direction === 'input'
                  );
                  if (inputs.length === 0) {
                    return (
                      <div
                        className="px-3 py-3 rounded border text-[11.5px]"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        No external MIDI controller detected right now. You can also play notes using your computer
                        keyboard (<span className="font-mono">A–;</span>) or click keys in the Instrument tab.
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1.5">
                      {inputs.map((dev) => (
                        <div
                          key={dev.id}
                          className="p-2.5 rounded border space-y-1"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            borderColor: dev.state === 'connected' ? 'var(--accent)' : 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {dev.name}
                            </span>
                            <span
                              className="px-1.5 py-0.5 rounded font-mono text-[9.5px] font-semibold shrink-0"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                            >
                              {dev.matchedProfile ? dev.matchedProfile.compatibility : 'USB MIDI Ready'}
                            </span>
                          </div>
                          {dev.matchedProfile && (
                            <div className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
                              {dev.matchedProfile.setupTip}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>

              {/* Supported / Recommended Controllers Compatibility Guide */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Compatible MIDI Controllers Reference
                  </div>
                  <div
                    className="flex items-center gap-1.5 px-2 py-1 rounded border w-44"
                    style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
                  >
                    <Search size={11} style={{ color: 'var(--text-muted)' }} />
                    <input
                      value={midiSearch}
                      onChange={(e) => setMidiSearch(e.target.value)}
                      placeholder="Search brand / model…"
                      className="w-full bg-transparent text-[11px] outline-none"
                      style={{ color: 'var(--text-primary)' }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MIDI_CONTROLLER_COMPATIBILITY_LIST.filter((c) => {
                    const q = midiSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      c.brand.toLowerCase().includes(q) ||
                      c.model.toLowerCase().includes(q) ||
                      c.formFactor.toLowerCase().includes(q)
                    );
                  }).map((ctrl) => (
                    <div
                      key={ctrl.id}
                      className="p-2.5 rounded-lg border space-y-1.5"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {ctrl.brand} · {ctrl.model}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {ctrl.formFactor}
                          </div>
                        </div>
                        <span
                          className="px-1.5 py-0.5 rounded font-mono text-[9px] shrink-0"
                          style={{ backgroundColor: 'var(--bg-sunken)', color: 'var(--accent)' }}
                        >
                          {ctrl.compatibility}
                        </span>
                      </div>
                      <div className="text-[10px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                        {ctrl.setupTip}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'storage' && (
            <div className="space-y-4">
              <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                By default, Hexa stores saved projects, custom VST presets, and cache files inside{' '}
                <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                  Documents/Hexa Studio
                </span>
                . You can relocate any folder and move existing files automatically.
              </div>

              {storageMsg && (
                <div
                  className="px-3 py-2 rounded-md border text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {storageMsg}
                </div>
              )}

              {!window.hexaStorage ? (
                <div
                  className="p-4 rounded-lg border text-[12px] leading-relaxed space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Default location: Documents/Hexa Studio
                  </div>
                  <p className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    Folder relocation and direct PC disk access are enabled in the installed Hexa desktop app.
                    In the web preview, projects and custom presets are saved locally in your browser storage.
                  </p>
                </div>
              ) : (
                <>
                  {(
                    [
                      {
                        kind: 'projects',
                        label: 'Projects Folder',
                        desc: 'Saved .hexa.json project sessions',
                        dir: storageCfg?.projectsDir || '',
                        stats: storageCfg?.stats.projects,
                      },
                      {
                        kind: 'presets',
                        label: 'Custom VST Presets Folder',
                        desc: 'Saved instrument and effect customizations',
                        dir: storageCfg?.presetsDir || '',
                        stats: storageCfg?.stats.presets,
                      },
                      {
                        kind: 'cache',
                        label: 'Cache Folder',
                        desc: 'Temporary audio & workspace cache',
                        dir: storageCfg?.cacheDir || '',
                        stats: storageCfg?.stats.cache,
                      },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.kind}
                      className="p-3 rounded-lg border space-y-2"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {item.label}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {item.desc}
                            {item.stats
                              ? ` · ${item.stats.fileCount} file${item.stats.fileCount === 1 ? '' : 's'} · ${formatBytesMB(item.stats.totalBytes)}`
                              : ''}
                          </div>
                        </div>
                      </div>

                      <div
                        className="px-2.5 py-1.5 rounded border font-mono text-[11px] break-all"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {item.dir || 'Loading…'}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={storageBusy !== null}
                          onClick={async () => {
                            if (!window.hexaStorage) return;
                            setStorageBusy(item.kind);
                            setStorageMsg(null);
                            try {
                              const res = await window.hexaStorage.pickFolder(item.kind, true);
                              if (res.ok && res.config) {
                                setStorageCfg(res.config);
                                setStorageMsg(
                                  res.movedCount
                                    ? `Updated ${item.label} and copied ${res.movedCount} existing file(s).`
                                    : `Updated ${item.label}.`
                                );
                              } else if (res.error) {
                                setStorageMsg(res.error);
                              }
                            } finally {
                              setStorageBusy(null);
                            }
                          }}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <FolderOpen size={12} style={{ color: 'var(--accent)' }} />
                          <span>{storageBusy === item.kind ? 'Moving…' : 'Change & Move…'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            void window.hexaStorage?.openFolder(item.kind);
                          }}
                          className="px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          Open Folder
                        </button>

                        {item.kind === 'cache' && (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.hexaStorage) return;
                              const res = await window.hexaStorage.clearCache();
                              if (res.ok) {
                                setStorageCfg(res.config);
                                setStorageMsg(`Cleared ${res.removed} cached item(s).`);
                              }
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[rgba(239,75,83,0.12)]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: '#f06a71',
                            }}
                          >
                            <Trash2 size={11} />
                            <span>Clear Cache</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.hexaStorage) return;
                        const res = await window.hexaStorage.resetFolders();
                        if (res.ok) {
                          setStorageCfg(res.config);
                          setStorageMsg('Restored default Documents/Hexa Studio locations.');
                        }
                      }}
                      className="flex items-center gap-1.5 text-[11.5px] font-medium hover:underline cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <RotateCcw size={11} />
                      <span>Reset folders to Documents/Hexa Studio</span>
                    </button>
                  </div>

                  {/* Offline Studio SoundBanks */}
                  {window.hexaSoundBanks && (
                    <div
                      className="p-3 rounded-lg border space-y-2.5"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            Offline Studio SoundBanks
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            FluidR3 GM (MIT) + GeneralUser GS offline SoundFonts synced from Hugging Face Hub or GitHub fallback
                          </div>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums shrink-0" style={{ color: 'var(--text-secondary)' }}>
                          {soundBanksState ? `${soundBanksState.banks.length} bank(s)` : 'Scanning…'}
                        </span>
                      </div>

                      {soundBanksState && soundBanksState.banks.length > 0 && (
                        <div
                          className="rounded border divide-y"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {soundBanksState.banks.map((bank) => (
                            <div
                              key={bank.filePath}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {bank.fileName}
                                </span>
                                <span className="ml-2 font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                                  {bank.scope === 'system' ? 'ProgramData' : 'Documents'}
                                </span>
                              </div>
                              <span className="font-mono tabular-nums shrink-0" style={{ color: 'var(--text-secondary)' }}>
                                {formatBytesMB(bank.sizeBytes)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {sbProgress && (sbProgress.stage === 'downloading' || sbProgress.stage === 'extracting' || sbProgress.stage === 'error') && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums" style={{ color: sbProgress.stage === 'error' ? '#e09f3e' : 'var(--text-secondary)' }}>
                            <span className="truncate">{sbProgress.message}</span>
                            {sbProgress.stage !== 'error' && <span>{sbProgress.percent}%</span>}
                          </div>
                          {sbProgress.stage !== 'error' && (
                            <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-sunken)' }}>
                              <div
                                className="h-full transition-all duration-150"
                                style={{
                                  width: `${Math.max(4, sbProgress.percent)}%`,
                                  backgroundColor: 'var(--accent)',
                                }}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {!sbBusy ? (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.hexaSoundBanks) return;
                              setSbBusy(true);
                              setSbProgress(null);
                              const customUrl = updateState?.mirrorManifestUrl || undefined;
                              const res = await window.hexaSoundBanks.downloadCorePack(customUrl);
                              setSbBusy(false);
                              if (res.ok && res.state) {
                                setSoundBanksState(res.state);
                                setStorageMsg('Downloaded and extracted Offline Studio SoundBanks.');
                              } else if (!res.canceled && res.error) {
                                setStorageMsg(res.error);
                              }
                            }}
                            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer"
                            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                          >
                            <Download size={12} />
                            <span>Download Core Pack (~175 MB)</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              void window.hexaSoundBanks?.cancelDownload();
                              setSbBusy(false);
                            }}
                            className="px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                              color: '#f06a71',
                            }}
                          >
                            Cancel Download
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={sbBusy}
                          onClick={async () => {
                            const res = await window.hexaSoundBanks?.importLocalFile();
                            if (res?.ok && res.state) {
                              setSoundBanksState(res.state);
                              setStorageMsg(`Imported ${res.imported || 1} SoundFont file(s).`);
                            }
                          }}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <Upload size={12} />
                          <span>Import .sf2…</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            void window.hexaSoundBanks?.openFolder();
                          }}
                          className="px-2.5 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          Open Folder
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === 'recovery' && (
            <div className="space-y-4">
              {/* Toggle */}
              <label
                className="flex items-start justify-between gap-3 px-3.5 py-3 rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: prefs.crashRecoveryEnabled !== false ? 'var(--accent)' : 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Crash Prevention & Session Recovery
                  </div>
                  <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Automatically saves a recovery snapshot periodically and before an unexpected error or crash. Prompts you to restore on next launch.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.crashRecoveryEnabled !== false}
                  onChange={(e) => onChange({ crashRecoveryEnabled: e.target.checked })}
                  className="accent-[var(--accent)] mt-1 shrink-0 w-4 h-4"
                />
              </label>

              {/* Current Recovery Snapshot */}
              <div
                className="p-3.5 rounded-lg border space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Latest Recovery Snapshot
                  </div>
                  {recoverySnap && (
                    <span className="text-[10.5px] font-mono uppercase" style={{ color: 'var(--text-muted)' }}>
                      {recoverySnap.reason}
                    </span>
                  )}
                </div>

                {recoverySnap ? (
                  <div className="space-y-1 text-[12px]">
                    <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      {recoverySnap.projectName}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {recoverySnap.trackCount} track{recoverySnap.trackCount === 1 ? '' : 's'} · {recoverySnap.clipCount} clip{recoverySnap.clipCount === 1 ? '' : 's'} · Saved {new Date(recoverySnap.savedAt).toLocaleString()}
                    </div>
                    {recoverySnap.errorSummary && (
                      <div className="text-[11px] font-mono" style={{ color: '#e09f3e' }}>
                        Last error: {recoverySnap.errorSummary}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    No recovery snapshot stored yet.
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {project && (
                    <button
                      type="button"
                      onClick={() => {
                        const ok = saveRecoverySnapshot(project, 'manual');
                        if (ok) {
                          setRecoverySnap(loadRecoverySnapshot());
                          onNotify?.('Saved recovery snapshot');
                        }
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Save size={12} />
                      <span>Save Snapshot Now</span>
                    </button>
                  )}
                  {(recoverySnap?.project || project) && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = recoverySnap?.project || project;
                        if (target) downloadProjectBackupJson(target, 'backup');
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Download size={12} />
                      <span>Download Backup (.json)</span>
                    </button>
                  )}
                  {recoverySnap && (
                    <button
                      type="button"
                      onClick={() => {
                        clearRecoverySnapshot();
                        setRecoverySnap(null);
                      }}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'transparent',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Trash2 size={12} />
                      <span>Clear Snapshot</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Crash & Error Log */}
              <div
                className="p-3.5 rounded-lg border space-y-2.5"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Error & Crash Log
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {crashLogs.length}
                    </span>
                  </div>
                  {crashLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        clearCrashLog();
                        setCrashLogs([]);
                      }}
                      className="text-[11px] font-medium hover:underline cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Clear Log
                    </button>
                  )}
                </div>

                {crashLogs.length === 0 ? (
                  <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    No errors recorded. HEXA is running cleanly.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto divide-y rounded-md border" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sunken)' }}>
                    {crashLogs.map((entry) => (
                      <div key={entry.id} className="px-3 py-2 space-y-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono">
                          <span className="uppercase" style={{ color: '#e09f3e' }}>
                            {entry.source}
                          </span>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {new Date(entry.timestamp).toLocaleString()}
                          </span>
                        </div>
                        <div className="text-[11.5px] font-mono break-words" style={{ color: 'var(--text-primary)' }}>
                          {entry.message}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'updates' && (
            <div className="space-y-4">
              {!updateState ? (
                <div
                  className="p-4 rounded-lg border text-[12px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Automatic release updates are active in the installed Windows and macOS Hexa desktop app.
                </div>
              ) : (
                <>
                  {/* Status Card */}
                  <div
                    className="p-3.5 rounded-lg border space-y-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor:
                        updateState.status === 'available' || updateState.status === 'downloaded'
                          ? 'var(--accent)'
                          : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {updateState.status === 'checking' && (
                            <RefreshCw size={14} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                          )}
                          {updateState.status === 'not-available' && (
                            <CheckCircle2 size={14} className="shrink-0" style={{ color: '#34b37e' }} />
                          )}
                          {(updateState.status === 'available' || updateState.status === 'downloaded') && (
                            <Download size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />
                          )}
                          {(updateState.status === 'error' || updateState.status === 'unconfigured') && (
                            <AlertCircle size={14} className="shrink-0" style={{ color: '#e09f3e' }} />
                          )}
                          <span>
                            {updateState.status === 'checking' && 'Checking for updates…'}
                            {updateState.status === 'not-available' && 'Hexa is up to date'}
                            {updateState.status === 'available' && `Update available: v${updateState.latestVersion}`}
                            {updateState.status === 'downloading' && `Downloading v${updateState.latestVersion}…`}
                            {updateState.status === 'downloaded' && `Ready to install v${updateState.latestVersion}`}
                            {updateState.status === 'unconfigured' && 'Release source not set'}
                            {updateState.status === 'error' && 'Update check failed'}
                            {updateState.status === 'idle' && 'Check for new Hexa releases'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono mt-1 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          Installed: v{updateState.currentVersion}
                          {updateState.latestVersion && updateState.latestVersion !== updateState.currentVersion
                            ? `  →  Latest: v${updateState.latestVersion}`
                            : ''}
                          {`  (${updateState.platform === 'win32' ? 'Windows' : updateState.platform === 'darwin' ? 'macOS' : updateState.platform} ${updateState.arch})`}
                          {updateState.activeMirrorLabel ? `  •  ${updateState.activeMirrorLabel}` : ''}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={onCheckUpdates}
                        disabled={updateState.status === 'checking' || updateState.status === 'downloading'}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <RefreshCw size={12} className={updateState.status === 'checking' ? 'animate-spin' : ''} />
                        <span>Check Now</span>
                      </button>
                    </div>

                    {updateState.error && (
                      <div
                        className="text-[11.5px] px-2.5 py-2 rounded-md border"
                        style={{
                          backgroundColor: 'rgba(224,159,62,0.1)',
                          borderColor: 'rgba(224,159,62,0.35)',
                          color: '#e09f3e',
                        }}
                      >
                        {updateState.error}
                      </div>
                    )}

                    {updateState.status === 'downloading' && (
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] font-mono" style={{ color: 'var(--text-secondary)' }}>
                          <span>
                            {formatBytesMB(updateState.transferredBytes)}
                            {updateState.totalBytes > 0 ? ` / ${formatBytesMB(updateState.totalBytes)}` : ''}
                          </span>
                          <span>{updateState.downloadPercent}%</span>
                        </div>
                        <div
                          className="w-full h-2 rounded-full overflow-hidden"
                          style={{ backgroundColor: 'var(--bg-sunken)' }}
                        >
                          <div
                            className="h-full transition-all duration-150"
                            style={{
                              width: `${Math.max(4, updateState.downloadPercent)}%`,
                              backgroundColor: 'var(--accent)',
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {updateState.status === 'downloaded' && (
                      <div className="flex items-center justify-between gap-2 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                        <span className="flex items-center gap-1.5">
                          {updateState.checksumVerified && (
                            <ShieldCheck size={13} style={{ color: '#34b37e' }} />
                          )}
                          <span>
                            {updateState.platform === 'darwin'
                              ? 'Installer ready. Opening it mounts the DMG so you can drag Hexa to Applications.'
                              : 'Installer ready. Launching it will close Hexa and install the update.'}
                            {updateState.checksumVerified ? ' (SHA-256 verified)' : ''}
                          </span>
                        </span>
                      </div>
                    )}

                    {updateState.releaseNotes && (updateState.status === 'available' || updateState.status === 'downloading' || updateState.status === 'downloaded') && (
                      <div
                        className="text-[11px] leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto px-2.5 py-2 rounded-md border"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {updateState.releaseNotes.slice(0, 1200)}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {updateState.status === 'available' && updateState.assetName && (
                        <button
                          type="button"
                          onClick={onDownloadUpdate}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                        >
                          <Download size={13} />
                          <span>
                            Download Update
                            {updateState.assetSize ? ` (${formatBytesMB(updateState.assetSize)})` : ''}
                          </span>
                        </button>
                      )}
                      {updateState.status === 'downloaded' && (
                        <button
                          type="button"
                          onClick={onInstallUpdate}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                        >
                          <Download size={13} />
                          <span>
                            {updateState.platform === 'darwin' ? 'Open Installer (.dmg)' : 'Install & Restart'}
                          </span>
                        </button>
                      )}
                      {(updateState.releaseUrl || updateState.githubRepo) && (
                        <button
                          type="button"
                          onClick={onOpenReleasePage}
                          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <ExternalLink size={12} />
                          <span>View on GitHub</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Auto-check toggle */}
                  <label
                    className="flex items-start justify-between gap-3 px-3 py-2.5 rounded-md border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: updateState.autoCheck ? 'var(--accent)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        Check for updates automatically
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        Quietly checks GitHub Releases shortly after launching Hexa.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(updateState.autoCheck)}
                      onChange={(e) => {
                        void onUpdateConfig?.({ autoCheck: e.target.checked });
                      }}
                      className="accent-[var(--accent)] mt-1 shrink-0 w-4 h-4"
                    />
                  </label>

                  {/* GitHub Repo Source */}
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      GitHub Release Source
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={repoDraft}
                        onChange={(e) => {
                          setRepoDraft(e.target.value);
                          setRepoFeedback(null);
                        }}
                        placeholder="owner/repository"
                        className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!onUpdateConfig) return;
                          const res = await onUpdateConfig({ githubRepo: repoDraft });
                          if (res.ok) {
                            setRepoFeedback({ kind: 'ok', text: 'Saved.' });
                          } else {
                            setRepoFeedback({ kind: 'err', text: res.error || 'Invalid repository.' });
                          }
                        }}
                        className="px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        Save
                      </button>
                    </div>
                    {repoFeedback ? (
                      <div
                        className="text-[11px]"
                        style={{ color: repoFeedback.kind === 'ok' ? '#34b37e' : '#e09f3e' }}
                      >
                        {repoFeedback.text}
                      </div>
                    ) : (
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        Filled automatically when built on GitHub Actions. Override only if using a fork.
                      </div>
                    )}
                  </div>

                  {/* Forkable Mirror Manifest (mirrors.json) */}
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      Forkable Mirror Manifest (mirrors.json)
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="url"
                        value={mirrorDraft}
                        onChange={(e) => {
                          setMirrorDraft(e.target.value);
                          setMirrorFeedback(null);
                        }}
                        placeholder="https://huggingface.co/datasets/.../resolve/main/mirrors.json"
                        className="flex-1 rounded-md border px-2.5 py-1.5 text-[12px] font-mono outline-none"
                        style={{
                          backgroundColor: 'var(--bg-sunken)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!onUpdateConfig) return;
                          const res = await onUpdateConfig({ mirrorManifestUrl: mirrorDraft });
                          if (res.ok) {
                            setMirrorFeedback({
                              kind: 'ok',
                              text: mirrorDraft.trim() ? 'Mirror saved.' : 'Reverted to built-in Hugging Face + GitHub mirrors.',
                            });
                          } else {
                            setMirrorFeedback({ kind: 'err', text: res.error || 'Invalid HTTPS mirrors.json URL.' });
                          }
                        }}
                        className="px-3 py-1.5 rounded-md border text-[11.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        Save
                      </button>
                    </div>
                    {mirrorFeedback ? (
                      <div
                        className="text-[11px]"
                        style={{ color: mirrorFeedback.kind === 'ok' ? '#34b37e' : '#e09f3e' }}
                      >
                        {mirrorFeedback.text}
                      </div>
                    ) : (
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        Leave blank to use Hugging Face Hub primary + GitHub fallback automatically, or point to your own forked HTTPS mirrors.json.
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-5 py-3 border-t shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2">
            {confirmReset ? (
              <>
                <span className="text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                  Reset all settings?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (onResetPreferences) {
                      onResetPreferences();
                    } else {
                      onChange(DEFAULT_PREFERENCES);
                    }
                    setConfirmReset(false);
                    setSettingsMsg('Preferences reset to defaults.');
                  }}
                  className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                  style={{ backgroundColor: '#ef4b53', color: '#ffffff' }}
                >
                  Confirm Reset
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="flex items-center gap-1.5 text-[12px] font-medium hover:underline cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <RotateCcw size={12} />
                <span>Reset defaults</span>
              </button>
            )}
          </div>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
