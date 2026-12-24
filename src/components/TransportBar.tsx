import React, { useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Circle,
  SkipBack,
  SkipForward,
  Repeat,
  Upload,
  SlidersHorizontal,
  Download,
  FolderOpen,
  Music2,
  Plus,
  ChevronDown,
  RefreshCw,
  Home,
  Save,
  Keyboard,
  Cpu,
  HardDrive,
  Info,
} from 'lucide-react';
import { ProjectData, ScaleId, WorkspacePreferences } from '../types/daw';
import { beatsToSeconds, formatBarBeatTick, formatTimeMMSS, NOTE_NAMES } from '../utils/music';
import { formatKeyName, getKeyAtBeat, SCALE_DEFINITIONS } from '../utils/theory';
import { DetectedMidiDevice } from '../utils/midiControllers';

const MetronomeIcon: React.FC<{ size?: number; active?: boolean }> = ({ size = 14, active }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.85"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9.5 3.2h5l4.2 16.4a1.2 1.2 0 0 1-1.16 1.5H6.46a1.2 1.2 0 0 1-1.16-1.5L9.5 3.2Z" />
    <path d="M6.6 16.8h10.8" opacity="0.55" />
    <line x1="12" y1="16.8" x2={active ? '18.8' : '16.5'} y2={active ? '5.4' : '7.8'} />
    <rect
      x={active ? '14.3' : '13.1'}
      y={active ? '8.4' : '10.1'}
      width="3.2"
      height="2.4"
      rx="0.4"
      fill="currentColor"
      stroke="none"
      transform={`rotate(${active ? 31 : 27} ${active ? '15.9' : '14.7'} ${active ? '9.6' : '11.3'})`}
    />
  </svg>
);

interface TransportBarProps {
  project: ProjectData;
  prefs: WorkspacePreferences;
  isPlaying: boolean;
  isRecording: boolean;
  playheadBeat: number;
  isMaximized?: boolean;
  cpuPercent?: number;
  ramUsedMB?: number;
  ramTotalMB?: number;
  midiDevices?: DetectedMidiDevice[];
  onWindowClose?: () => void;
  onWindowMinimize?: () => void;
  onWindowMaximize?: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onJumpToStart: () => void;
  onJumpToEnd: () => void;
  onToggleRecord: () => void;
  onToggleLoop: () => void;
  onToggleMetronome: () => void;
  onBpmChange: (bpm: number) => void;
  onTimeSigChange: (ts: [number, number]) => void;
  onKeyChange?: (root: number, scale: ScaleId) => void;
  onAddKeyChangeAtPlayhead?: (root: number, scale: ScaleId) => void;
  onProjectNameChange: (name: string) => void;
  onOpenCustomize: () => void;
  onOpenMidiPrefs?: () => void;
  onOpenShortcuts?: () => void;
  onOpenUpdates?: () => void;
  onOpenAbout?: () => void;
  updateAvailable?: boolean;
  appVersion?: string;
  onOpenExport: () => void;
  onOpenProjectMenu: () => void;
  onOpenStartScreen?: () => void;
  onSaveProject?: () => void;
  onImportAudio?: () => void;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  project,
  prefs,
  isPlaying,
  isRecording,
  playheadBeat,
  isMaximized = false,
  cpuPercent = 0,
  ramUsedMB = 0,
  ramTotalMB = 0,
  midiDevices = [],
  onWindowClose,
  onWindowMinimize,
  onWindowMaximize,
  onTogglePlay,
  onStop,
  onJumpToStart,
  onJumpToEnd,
  onToggleRecord,
  onToggleLoop,
  onToggleMetronome,
  onBpmChange,
  onTimeSigChange,
  onKeyChange,
  onAddKeyChangeAtPlayhead,
  onProjectNameChange,
  onOpenCustomize,
  onOpenMidiPrefs,
  onOpenShortcuts,
  onOpenUpdates,
  onOpenAbout,
  updateAvailable = false,
  appVersion,
  onOpenExport,
  onOpenProjectMenu,
  onOpenStartScreen,
  onSaveProject,
  onImportAudio,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(project.name);
  const [showKeyMenu, setShowKeyMenu] = useState(false);
  const [showHexaMenu, setShowHexaMenu] = useState(false);

  React.useEffect(() => {
    if (!showHexaMenu && !showKeyMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowHexaMenu(false);
        setShowKeyMenu(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showHexaMenu, showKeyMenu]);

  const beatsPerBar = project.timeSignature[0];
  const currentSec = beatsToSeconds(playheadBeat, project.bpm);
  const activeKey = getKeyAtBeat(project, playheadBeat);

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed) onProjectNameChange(trimmed);
    else setTitleDraft(project.name);
  };

  return (
    <header
      className="app-drag-region flex items-center justify-between gap-4 px-3 h-12 shrink-0 select-none border-b"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Left Zone: Hexa Brand Logo Menu + Project Name */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        <div className="relative shrink-0">
          <button
            onClick={() => setShowHexaMenu((v) => !v)}
            className="flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            style={{
              backgroundColor: showHexaMenu ? 'var(--bg-elevated)' : 'transparent',
            }}
            aria-haspopup="menu"
            aria-expanded={showHexaMenu}
            title="Hexa menu — Project & Export"
          >
            <span
              className="text-[14px] font-bold tracking-[0.14em] whitespace-nowrap"
              style={{ color: 'var(--text-primary)' }}
            >
              HEXA
            </span>
            {updateAvailable && (
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--accent)' }}
                title="Update available"
                aria-label="Update available"
              />
            )}
            <ChevronDown
              size={12}
              style={{
                color: 'var(--text-muted)',
                transform: showHexaMenu ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 140ms ease',
              }}
            />
          </button>

          {showHexaMenu && (
            <>
              <div
                className="app-no-drag fixed inset-0 z-[80]"
                onClick={() => setShowHexaMenu(false)}
              />
              <div
                role="menu"
                className="app-no-drag absolute left-0 top-full mt-2 z-[90] w-56 p-1.5 rounded-lg border backdrop-blur-md shadow-2xl select-none"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--bg-surface) 94%, transparent)',
                  borderColor: 'var(--border-strong)',
                  boxShadow: '0 14px 36px rgba(0, 0, 0, 0.48)',
                }}
              >
                <div
                  className="px-2.5 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] flex items-center justify-between"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span>Hexa Studio</span>
                  <span className="font-mono text-[9px] opacity-75">
                    {appVersion ? `v${appVersion}` : 'v0.2 Alpha'}
                  </span>
                </div>
                {onOpenStartScreen && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShowHexaMenu(false);
                      onOpenStartScreen();
                    }}
                    className="flex items-center gap-2.5 w-full px-2.5 py-2 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Home size={14} style={{ color: 'var(--accent)' }} />
                    <div className="flex flex-col min-w-0">
                      <span className="leading-tight">Start Screen / Projects…</span>
                      <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                        Browse saved Hexa Studio projects
                      </span>
                    </div>
                  </button>
                )}
                {onSaveProject && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShowHexaMenu(false);
                      onSaveProject();
                    }}
                    className="flex items-center gap-2.5 w-full px-2.5 py-2 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Save size={14} style={{ color: 'var(--text-secondary)' }} />
                    <div className="flex flex-col min-w-0">
                      <span className="leading-tight">Save Project</span>
                      <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                        Save to Documents/Hexa Studio (Ctrl+S)
                      </span>
                    </div>
                  </button>
                )}
                <button
                  role="menuitem"
                  onClick={() => {
                    setShowHexaMenu(false);
                    onOpenProjectMenu();
                  }}
                  className="flex items-center gap-2.5 w-full px-2.5 py-2 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <FolderOpen size={14} style={{ color: 'var(--text-secondary)' }} />
                  <div className="flex flex-col min-w-0">
                    <span className="leading-tight">Project…</span>
                    <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                      New, open & save .dawproject
                    </span>
                  </div>
                </button>
                {onImportAudio && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShowHexaMenu(false);
                      onImportAudio();
                    }}
                    className="flex items-center gap-2.5 w-full px-2.5 py-2 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Upload size={14} style={{ color: 'var(--text-secondary)' }} />
                    <div className="flex flex-col min-w-0">
                      <span className="leading-tight">Import Audio…</span>
                      <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                        Add WAV, MP3, or OGG clip
                      </span>
                    </div>
                  </button>
                )}
                <button
                  role="menuitem"
                  onClick={() => {
                    setShowHexaMenu(false);
                    onOpenExport();
                  }}
                  className="flex items-center gap-2.5 w-full px-2.5 py-2 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Download size={14} style={{ color: 'var(--accent)' }} />
                  <div className="flex flex-col min-w-0">
                    <span className="leading-tight">Export Audio…</span>
                    <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                      Render stereo WAV mixdown
                    </span>
                  </div>
                </button>
                <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                {onOpenUpdates && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShowHexaMenu(false);
                      onOpenUpdates();
                    }}
                    className="flex items-center justify-between gap-2 w-full px-2.5 py-1.5 rounded-md text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                    style={{ color: updateAvailable ? 'var(--accent)' : 'var(--text-secondary)' }}
                  >
                    <span className="flex items-center gap-2.5">
                      <RefreshCw size={13} />
                      <span>{updateAvailable ? 'Update Available…' : 'Check for Updates…'}</span>
                    </span>
                    {updateAvailable && (
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                    )}
                  </button>
                )}
                <button
                  role="menuitem"
                  onClick={() => {
                    setShowHexaMenu(false);
                    onOpenCustomize();
                  }}
                  className="flex items-center gap-2.5 w-full px-2.5 py-1.5 rounded-md text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <SlidersHorizontal size={13} />
                  <span>Preferences…</span>
                </button>
                {onOpenAbout && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShowHexaMenu(false);
                      onOpenAbout();
                    }}
                    className="flex items-center gap-2.5 w-full px-2.5 py-1.5 rounded-md text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors text-left"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <Info size={13} />
                    <span>About HEXA…</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <span
          aria-hidden="true"
          className="h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-strong)' }}
        />

        {editingTitle ? (
          <input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTitle();
              if (e.key === 'Escape') {
                setTitleDraft(project.name);
                setEditingTitle(false);
              }
            }}
            className="text-[13px] font-medium px-1.5 py-0.5 rounded border w-36 outline-none"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--accent)',
              color: 'var(--text-primary)',
            }}
          />
        ) : (
          <button
            onClick={() => {
              setTitleDraft(project.name);
              setEditingTitle(true);
            }}
            className="text-[13px] font-medium truncate max-w-[140px] hover:underline whitespace-nowrap shrink-0"
            style={{ color: 'var(--text-secondary)' }}
            title="Click to rename project"
          >
            {project.name}
          </button>
        )}

      </div>

      {/* Center Zone: Primary Transport + Clock + BPM */}
      <div className="flex items-center gap-2.5 shrink-0">
        {/* Transport buttons: Start, Stop, Play/Pause, End, Record */}
        <div
          role="group"
          aria-label="Transport controls"
          className="flex items-center gap-0.5 p-0.5 rounded-md border"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={onJumpToStart}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            title="Go to start of project"
            aria-label="Go to start of project"
            style={{ color: 'var(--text-secondary)' }}
          >
            <SkipBack size={13.5} />
          </button>
          <button
            type="button"
            onClick={onStop}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            title={isPlaying || isRecording ? 'Stop playback' : 'Return to start (Enter)'}
            aria-label="Stop"
            style={{ color: isPlaying || isRecording ? 'var(--text-primary)' : 'var(--text-secondary)' }}
          >
            <Square size={11.5} fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            className="p-1.5 rounded transition-colors cursor-pointer"
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            style={{
              backgroundColor: isPlaying ? 'var(--accent)' : 'transparent',
              color: isPlaying ? 'var(--accent-contrast)' : 'var(--text-primary)',
            }}
          >
            {isPlaying ? <Pause size={13.5} fill="currentColor" /> : <Play size={13.5} fill="currentColor" />}
          </button>
          <button
            type="button"
            onClick={onJumpToEnd}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            title="Go to end of project"
            aria-label="Go to end of project"
            style={{ color: 'var(--text-secondary)' }}
          >
            <SkipForward size={13.5} />
          </button>
          <span
            aria-hidden="true"
            className="h-3.5 w-px mx-0.5"
            style={{ backgroundColor: 'var(--border-subtle)' }}
          />
          <button
            type="button"
            onClick={onToggleRecord}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            title="Record armed or selected track (R)"
            aria-label="Record"
            style={{
              backgroundColor: isRecording ? 'var(--rec-color)' : 'transparent',
              color: isRecording ? '#ffffff' : 'var(--rec-color)',
            }}
          >
            <Circle size={12} fill="currentColor" />
          </button>
        </div>

        {/* Loop, Metronome & Project Key alongside Record / Play / Stop */}
        <div
          className="flex items-center gap-1 p-0.5 rounded-md border"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            onClick={onToggleLoop}
            className="p-1.5 rounded border transition-colors cursor-pointer"
            title="Toggle loop region"
            aria-label="Toggle loop"
            style={{
              backgroundColor: project.loopEnabled ? 'var(--accent-soft)' : 'transparent',
              borderColor: project.loopEnabled ? 'var(--accent)' : 'transparent',
              color: project.loopEnabled ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            <Repeat size={14} />
          </button>
          <button
            onClick={onToggleMetronome}
            className="p-1.5 rounded border transition-colors cursor-pointer"
            title="Toggle metronome click (M)"
            aria-label="Toggle metronome"
            style={{
              backgroundColor: prefs.metronomeEnabled ? 'var(--accent-soft)' : 'transparent',
              borderColor: prefs.metronomeEnabled ? 'var(--accent)' : 'transparent',
              color: prefs.metronomeEnabled ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            <MetronomeIcon size={14} active={prefs.metronomeEnabled} />
          </button>

          <span
            aria-hidden="true"
            className="h-3.5 w-px mx-0.5"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />

          {/* Active Musical Key / Scale Selector */}
          <div className="relative">
            <button
              onClick={() => setShowKeyMenu((v) => !v)}
              className="flex items-center gap-1 px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-[11.5px] font-mono font-medium tracking-[-0.015em] whitespace-nowrap cursor-pointer transition-colors"
              style={{
                color: activeKey.source === 'marker' ? '#b3a6f7' : 'var(--text-primary)',
              }}
              title="Project Key & Scale (click to change or add mid-song key change)"
              aria-label="Key and scale"
            >
              <Music2 size={11} style={{ color: activeKey.source === 'marker' ? '#8b7be8' : 'var(--accent)' }} />
              <span>{formatKeyName(activeKey.root, activeKey.scale, true)}</span>
            </button>

            {showKeyMenu && (
              <>
                <div
                  className="app-no-drag fixed inset-0 z-[80]"
                  onClick={() => setShowKeyMenu(false)}
                />
                <div
                  className="app-no-drag absolute left-0 top-full mt-2 z-[90] w-60 p-3 rounded-lg border shadow-2xl select-none"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                      Project Key
                    </span>
                    {activeKey.source === 'marker' && (
                      <span className="text-[9.5px] font-mono" style={{ color: '#8b7be8' }}>
                        Changed at playhead
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-6 gap-1 mb-2.5">
                    {NOTE_NAMES.map((note, idx) => {
                      const isRoot = (project.keyRoot ?? 0) === idx;
                      return (
                        <button
                          key={note}
                          onClick={() => onKeyChange?.(idx, project.scaleId ?? 'major')}
                          className="py-1 rounded text-[11px] font-mono font-semibold border cursor-pointer transition-colors"
                          style={{
                            backgroundColor: isRoot ? 'var(--accent)' : 'var(--bg-sunken)',
                            borderColor: isRoot ? 'var(--accent)' : 'var(--border-subtle)',
                            color: isRoot ? 'var(--accent-contrast)' : 'var(--text-primary)',
                          }}
                        >
                          {note}
                        </button>
                      );
                    })}
                  </div>

                  <label className="flex items-center justify-between gap-2 text-[11px] mb-2.5" style={{ color: 'var(--text-secondary)' }}>
                    <span>Scale</span>
                    <select
                      value={project.scaleId ?? 'major'}
                      onChange={(e) => onKeyChange?.(project.keyRoot ?? 0, e.target.value as ScaleId)}
                      className="flex-1 rounded border px-2 py-1 text-[11px] font-mono outline-none cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-sunken)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {SCALE_DEFINITIONS.map((sc) => (
                        <option key={sc.id} value={sc.id} style={{ backgroundColor: 'var(--bg-surface)' }}>
                          {sc.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  {onAddKeyChangeAtPlayhead && (
                    <button
                      onClick={() => {
                        const nextRoot = ((activeKey.root + 2) % 12);
                        onAddKeyChangeAtPlayhead(nextRoot, activeKey.scale);
                        setShowKeyMenu(false);
                      }}
                      className="flex items-center justify-center gap-1.5 w-full py-1.5 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Plus size={12} style={{ color: '#8b7be8' }} />
                      <span>Add Key Change at Bar {Math.floor(playheadBeat / beatsPerBar) + 1}</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Position & Time Display */}
        <div
          className="hidden sm:flex items-center gap-2.5 px-2.5 py-1 rounded-md border font-mono"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <span
            className="text-[13px] font-semibold tracking-[0.01em] tabular-nums whitespace-nowrap"
            style={{ color: 'var(--text-primary)' }}
            title="Bars.Beats.Sixteenths"
          >
            {formatBarBeatTick(playheadBeat, beatsPerBar)}
          </span>
          <span
            className="text-[11px] font-medium tabular-nums whitespace-nowrap"
            style={{ color: 'var(--text-muted)' }}
          >
            {formatTimeMMSS(currentSec)}
          </span>
        </div>

        {/* BPM & Time Signature */}
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-md border"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <input
            type="number"
            min={40}
            max={240}
            value={project.bpm}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              if (!isNaN(val)) onBpmChange(Math.max(40, Math.min(240, val)));
            }}
            aria-label="Tempo BPM"
            className="w-10 bg-transparent text-right font-mono text-[13px] font-semibold tabular-nums outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <span
            className="text-[9.5px] font-semibold uppercase tracking-[0.08em] whitespace-nowrap"
            style={{ color: 'var(--text-muted)' }}
          >
            BPM
          </span>
          <span
            aria-hidden="true"
            className="h-3.5 w-px mx-0.5"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />
          <select
            value={`${project.timeSignature[0]}/${project.timeSignature[1]}`}
            onChange={(e) => {
              const [n, d] = e.target.value.split('/').map(Number);
              onTimeSigChange([n, d]);
            }}
            aria-label="Time signature"
            className="bg-transparent font-mono text-[12px] font-medium outline-none cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <option value="4/4" style={{ backgroundColor: 'var(--bg-surface)' }}>4/4</option>
            <option value="3/4" style={{ backgroundColor: 'var(--bg-surface)' }}>3/4</option>
            <option value="6/8" style={{ backgroundColor: 'var(--bg-surface)' }}>6/8</option>
          </select>
        </div>
      </div>

      {/* Right Zone: Real-time System CPU, RAM, Connected MIDI Controller & Shortcuts */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Live CPU & RAM meter */}
        <div
          className="hidden md:flex items-center gap-2 px-2 py-1 rounded-md border font-mono text-[10.5px] tabular-nums"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
          title={`Hexa CPU: ${cpuPercent.toFixed(0)}%${ramUsedMB > 0 ? ` · Hexa RAM: ${ramUsedMB >= 1024 ? `${(ramUsedMB / 1024).toFixed(2)} GB` : `${ramUsedMB} MB`}` : ''}`}
        >
          <span className="flex items-center gap-1" style={{ color: cpuPercent > 75 ? '#f06a71' : 'var(--text-secondary)' }}>
            <Cpu size={11} style={{ color: cpuPercent > 75 ? '#f06a71' : 'var(--accent)' }} />
            <span>{Math.round(cpuPercent)}%</span>
          </span>
          {ramUsedMB > 0 && (
            <>
              <span className="h-3 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
              <span className="flex items-center gap-1">
                <HardDrive size={11} style={{ color: 'var(--text-muted)' }} />
                <span>
                  {ramUsedMB >= 1024 ? `${(ramUsedMB / 1024).toFixed(1)}G` : `${ramUsedMB}M`}
                </span>
              </span>
            </>
          )}
        </div>

        {/* Connected MIDI Controller indicator */}
        {(() => {
          const midiInputs = midiDevices.filter((d) => d.direction === 'input' && d.state === 'connected');
          const primary = midiInputs[0];
          return (
            <button
              type="button"
              onClick={onOpenMidiPrefs ?? onOpenCustomize}
              className="flex items-center gap-1.5 px-2 py-1 rounded-md border text-[10.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] transition-colors max-w-[155px]"
              style={{
                backgroundColor: primary ? 'var(--accent-soft)' : 'var(--bg-sunken)',
                borderColor: primary ? 'var(--accent)' : 'var(--border-subtle)',
                color: primary ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              title={
                primary
                  ? `Connected MIDI: ${midiInputs.map((d) => d.name).join(', ')} (Click for MIDI compatibility & settings)`
                  : 'No MIDI controller connected (Click to view supported MIDI controllers)'
              }
            >
              <Keyboard size={12} style={{ color: primary ? 'var(--accent)' : 'var(--text-muted)' }} className="shrink-0" />
              <span className="truncate">
                {primary
                  ? midiInputs.length > 1
                    ? `${primary.name} +${midiInputs.length - 1}`
                    : primary.name
                  : 'No MIDI'}
              </span>
            </button>
          );
        })()}

        {/* Shortcuts Reference modal button */}
        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            className="flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-mono font-semibold cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title="Keyboard & Mouse Shortcuts (Shift+?)"
            aria-label="Keyboard shortcuts"
          >
            <span>?</span>
          </button>
        )}

        <span
          aria-hidden="true"
          className="h-4 w-px mx-1 shrink-0"
          style={{ backgroundColor: 'var(--border-strong)' }}
        />

        {/* Window Controls on Right Side (Minimize / Maximize / Close) */}
        <div
          className="group/win flex items-center gap-2 pl-0.5 pr-0.5 shrink-0"
          role="group"
          aria-label="Window controls"
        >
          <button
            type="button"
            onClick={onWindowMinimize}
            aria-label="Minimize window"
            title="Minimize"
            className="w-3 h-3 rounded-full flex items-center justify-center cursor-pointer transition-all active:brightness-90 focus:outline-none"
            style={{
              backgroundColor: '#febc2e',
              boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.24)',
            }}
          >
            <svg
              width="6"
              height="6"
              viewBox="0 0 8 8"
              className="opacity-0 group-hover/win:opacity-100 transition-opacity duration-100"
              aria-hidden="true"
            >
              <path
                d="M1.2 4H6.8"
                stroke="#7a4e00"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <button
            type="button"
            onClick={onWindowMaximize}
            aria-label={isMaximized ? 'Exit fullscreen' : 'Maximize window'}
            title={isMaximized ? 'Restore' : 'Maximize'}
            className="w-3 h-3 rounded-full flex items-center justify-center cursor-pointer transition-all active:brightness-90 focus:outline-none"
            style={{
              backgroundColor: '#28c840',
              boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.24)',
            }}
          >
            <svg
              width="6"
              height="6"
              viewBox="0 0 8 8"
              className="opacity-0 group-hover/win:opacity-100 transition-opacity duration-100"
              aria-hidden="true"
            >
              {isMaximized ? (
                <path
                  d="M1.4 3.4H3.4V1.4M6.6 4.6H4.6V6.6"
                  fill="none"
                  stroke="#004a0b"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : (
                <path
                  d="M1.5 2.5L5.5 6.5M5.5 2.5H6.5V6.5H2.5V5.5"
                  fill="#004a0b"
                  stroke="none"
                />
              )}
            </svg>
          </button>
          <button
            type="button"
            onClick={onWindowClose}
            aria-label="Close window"
            title="Close"
            className="w-3 h-3 rounded-full flex items-center justify-center cursor-pointer transition-all active:brightness-90 focus:outline-none"
            style={{
              backgroundColor: '#ff5f57',
              boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.24)',
            }}
          >
            <svg
              width="6"
              height="6"
              viewBox="0 0 8 8"
              className="opacity-0 group-hover/win:opacity-100 transition-opacity duration-100"
              aria-hidden="true"
            >
              <path
                d="M1.4 1.4L6.6 6.6M6.6 1.4L1.4 6.6"
                stroke="#4d0000"
                strokeWidth="1.45"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
};
