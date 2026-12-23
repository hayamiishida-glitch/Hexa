import React, { useMemo, useRef, useState } from 'react';
import {
  FilePlus2,
  FolderOpen,
  PlayCircle,
  Search,
  Settings2,
  Trash2,
  HardDrive,
  ArrowRight,
  Clock,
  X,
} from 'lucide-react';
import { ProjectData } from '../types/daw';
import { importDawProjectFile } from '../utils/dawproject';

interface StartupPageProps {
  projects: HexaSavedProjectEntry[];
  storageConfig: HexaStorageConfig | null;
  appVersion: string;
  hasActiveProject?: boolean;
  activeProjectName?: string;
  onReturnToActive?: () => void;
  onCreateBlank: () => void;
  onOpenStarter: () => void;
  onOpenProject: (entry: HexaSavedProjectEntry) => Promise<void>;
  onDeleteProject: (entry: HexaSavedProjectEntry) => Promise<void>;
  onImportProjectFile: (project: ProjectData) => void;
  onOpenStorageSettings: () => void;
  onOpenFolder?: (kind: 'base' | 'projects' | 'presets' | 'cache') => void;
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export const StartupPage: React.FC<StartupPageProps> = ({
  projects,
  storageConfig,
  appVersion,
  hasActiveProject = false,
  activeProjectName,
  onReturnToActive,
  onCreateBlank,
  onOpenStarter,
  onOpenProject,
  onDeleteProject,
  onImportProjectFile,
  onOpenStorageSettings,
  onOpenFolder,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.fileName.toLowerCase().includes(q)
    );
  }, [projects, query]);

  const handleFileChange = async (file: File) => {
    setErrorMsg(null);
    try {
      const loaded = await importDawProjectFile(file);
      onImportProjectFile(loaded);
    } catch {
      setErrorMsg('Could not open file. Select a valid .dawproject or .json session.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col select-none overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".dawproject,.json,application/zip,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileChange(f);
          e.target.value = '';
        }}
      />

      {/* Minimal Top Bar */}
      <div
        className="flex items-center justify-between px-8 h-14 border-b shrink-0"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 2L20.66 7V17L12 22L3.34 17V7L12 2Z"
              fill="color-mix(in srgb, var(--accent) 18%, transparent)"
              stroke="var(--accent)"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path
              d="M12 6.8L16.5 9.4V14.6L12 17.2L7.5 14.6V9.4L12 6.8Z"
              fill="var(--accent)"
              fillOpacity="0.9"
            />
          </svg>
          <span className="text-[16px] font-bold tracking-tight">Hexa Studio</span>
          <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            v{appVersion}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenStorageSettings}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Settings2 size={13} />
            <span>Storage & Preferences</span>
          </button>

          {hasActiveProject && onReturnToActive && (
            <button
              type="button"
              onClick={onReturnToActive}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <span>Back to {activeProjectName || 'Session'}</span>
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Main Two-Column Hub */}
      <div className="flex-1 min-h-0 flex justify-center overflow-y-auto">
        <div className="w-full max-w-[1140px] px-8 py-10 grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-10 items-start">
          {/* Left Column: Actions & Local Folder */}
          <div className="space-y-8">
            <div className="space-y-2">
              <h1
                className="text-[28px] font-bold tracking-tight leading-tight"
                style={{ color: 'var(--text-primary)', textWrap: 'balance' }}
              >
                Start a session
              </h1>
              <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Create a fresh arrangement or reopen a saved project from your Hexa Studio folder.
              </p>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={onCreateBlank}
                className="flex items-center justify-between w-full px-4 py-3 rounded-lg text-[13.5px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                <span className="flex items-center gap-2.5">
                  <FilePlus2 size={16} />
                  <span>New Blank Project</span>
                </span>
                <ArrowRight size={15} />
              </button>

              <button
                type="button"
                onClick={onOpenStarter}
                className="flex items-center gap-2.5 w-full px-4 py-2.5 rounded-lg border text-[13px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] transition-colors text-left"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <PlayCircle size={15} style={{ color: 'var(--accent)' }} />
                <span>Load Starter Demo</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-2.5 w-full px-4 py-2.5 rounded-lg border text-[13px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] transition-colors text-left"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <FolderOpen size={15} style={{ color: 'var(--text-secondary)' }} />
                <span>Open .dawproject / .json File…</span>
              </button>
            </div>

            {errorMsg && (
              <div
                className="px-3 py-2 rounded-md border text-[12px]"
                style={{
                  backgroundColor: 'rgba(239, 75, 83, 0.1)',
                  borderColor: 'rgba(239, 75, 83, 0.4)',
                  color: '#f28b90',
                }}
              >
                {errorMsg}
              </div>
            )}

            {/* Quiet Storage Summary */}
            <div
              className="pt-5 border-t space-y-2.5"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="flex items-center gap-1.5 text-[12px] font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <HardDrive size={13} style={{ color: 'var(--text-muted)' }} />
                  <span>Workspace folder</span>
                </span>
                <button
                  type="button"
                  onClick={onOpenStorageSettings}
                  className="text-[11.5px] font-medium hover:underline cursor-pointer"
                  style={{ color: 'var(--accent)' }}
                >
                  Change location
                </button>
              </div>
              <div
                className="text-[11.5px] font-mono break-all leading-relaxed"
                style={{ color: 'var(--text-muted)' }}
              >
                {storageConfig?.projectsDir || 'Documents/Hexa Studio/Projects'}
              </div>
              {onOpenFolder && storageConfig && (
                <button
                  type="button"
                  onClick={() => onOpenFolder('projects')}
                  className="text-[11.5px] font-medium hover:underline cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Open Projects folder
                </button>
              )}
            </div>
          </div>

          {/* Right Column: Recent Projects List */}
          <div
            className="rounded-xl border overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div
              className="flex items-center justify-between gap-4 px-5 py-3.5 border-b"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Saved Projects
                </h2>
                <span className="font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {projects.length}
                </span>
              </div>

              <div className="relative w-56 max-w-full">
                <Search
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter projects…"
                  className="w-full rounded-md border pl-8 pr-3 py-1.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: 'var(--bg-sunken)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="px-6 py-16 text-center space-y-3">
                <div className="text-[13.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {query.trim() ? 'No projects match your filter.' : 'No saved projects yet.'}
                </div>
                <p className="text-[12px] max-w-xs mx-auto" style={{ color: 'var(--text-muted)' }}>
                  {query.trim()
                    ? 'Try a different search term or clear the filter.'
                    : 'Create a new blank project or load the starter demo. Saved sessions appear here automatically.'}
                </p>
                {!query.trim() && (
                  <button
                    type="button"
                    onClick={onCreateBlank}
                    className="inline-flex items-center gap-1.5 mt-1 px-4 py-2 rounded-md text-[12px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                  >
                    <FilePlus2 size={13} />
                    <span>Create First Project</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {filtered.map((entry) => {
                  const isConfirming = pendingDeleteId === entry.id;
                  const isOpening = loadingId === entry.id;
                  return (
                    <div
                      key={entry.filePath || entry.id}
                      className="group flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-[var(--bg-hover)] transition-colors"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={async () => {
                          setErrorMsg(null);
                          setLoadingId(entry.id);
                          try {
                            await onOpenProject(entry);
                          } catch {
                            setErrorMsg(`Could not open "${entry.name}".`);
                          } finally {
                            setLoadingId(null);
                          }
                        }}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="text-[13.5px] font-semibold truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {entry.name}
                          </span>
                          {isOpening && (
                            <span className="text-[11px] font-mono" style={{ color: 'var(--accent)' }}>
                              Opening…
                            </span>
                          )}
                        </div>
                        <div
                          className="flex flex-wrap items-center gap-2 text-[11.5px] mt-1 font-mono tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span>{entry.bpm} BPM</span>
                          <span aria-hidden="true">·</span>
                          <span>{entry.timeSignature[0]}/{entry.timeSignature[1]}</span>
                          <span aria-hidden="true">·</span>
                          <span>{entry.trackCount} track{entry.trackCount === 1 ? '' : 's'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock size={10} />
                            {formatRelativeTime(entry.updatedAt)}
                          </span>
                          {entry.sizeBytes ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatFileSize(entry.sizeBytes)}</span>
                            </>
                          ) : null}
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        {isConfirming ? (
                          <>
                            <button
                              type="button"
                              onClick={async () => {
                                await onDeleteProject(entry);
                                setPendingDeleteId(null);
                              }}
                              className="px-2.5 py-1 rounded text-[11.5px] font-semibold cursor-pointer"
                              style={{ backgroundColor: '#ef4b53', color: '#ffffff' }}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDeleteId(null)}
                              className="px-2.5 py-1 rounded border text-[11.5px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setLoadingId(entry.id);
                                void onOpenProject(entry).finally(() => setLoadingId(null));
                              }}
                              className="px-3 py-1 rounded-md border text-[11.5px] font-medium cursor-pointer opacity-80 group-hover:opacity-100 hover:bg-[var(--bg-surface)]"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDeleteId(entry.id)}
                              className="p-1.5 rounded hover:bg-[rgba(239,75,83,0.14)] cursor-pointer opacity-40 group-hover:opacity-100 transition-opacity"
                              style={{ color: 'var(--text-muted)' }}
                              title="Delete project"
                              aria-label={`Delete ${entry.name}`}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
