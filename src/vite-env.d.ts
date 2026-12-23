/// <reference types="vite/client" />

interface HexaWindowBridge {
  isDesktop: boolean;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  forceClose?: () => Promise<void>;
  onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
  onCloseRequested?: (callback: () => void) => () => void;
}

interface HexaStorageFolderStats {
  fileCount: number;
  totalBytes: number;
}

interface HexaStorageConfig {
  defaultBaseDir: string;
  projectsDir: string;
  presetsDir: string;
  cacheDir: string;
  defaults: {
    baseDir: string;
    projectsDir: string;
    presetsDir: string;
    cacheDir: string;
  };
  stats: {
    projects: HexaStorageFolderStats;
    presets: HexaStorageFolderStats;
    cache: HexaStorageFolderStats;
  };
}

interface HexaSavedProjectEntry {
  id: string;
  name: string;
  fileName: string;
  filePath?: string;
  bpm: number;
  timeSignature: [number, number];
  trackCount: number;
  clipCount: number;
  updatedAt: number;
  sizeBytes?: number;
  source?: 'desktop' | 'browser';
}

interface HexaCustomPresetEntry {
  id: string;
  name: string;
  scope: 'instrument' | 'effect';
  category: string;
  data: unknown;
  createdAt: number;
}

interface HexaStorageBridge {
  getConfig: () => Promise<HexaStorageConfig>;
  scanStartup: () => Promise<{
    ok: boolean;
    version: string;
    config: HexaStorageConfig;
    projectCount: number;
    presetCount: number;
    cacheBytes: number;
  }>;
  listProjects: () => Promise<HexaSavedProjectEntry[]>;
  saveProject: (project: unknown) => Promise<{ ok: boolean; filePath?: string; fileName?: string; updatedAt?: number; error?: string }>;
  loadProject: (filePath: string) => Promise<{ ok: boolean; project?: unknown; filePath?: string; error?: string }>;
  deleteProject: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  listPresets: () => Promise<HexaCustomPresetEntry[]>;
  savePreset: (preset: HexaCustomPresetEntry) => Promise<{ ok: boolean; preset?: HexaCustomPresetEntry; filePath?: string; error?: string }>;
  deletePreset: (id: string, scope: 'instrument' | 'effect') => Promise<{ ok: boolean; error?: string }>;
  pickFolder: (kind: 'projects' | 'presets' | 'cache', moveExisting?: boolean) => Promise<{
    ok: boolean;
    canceled?: boolean;
    movedCount?: number;
    config?: HexaStorageConfig;
    error?: string;
  }>;
  resetFolders: () => Promise<{ ok: boolean; config: HexaStorageConfig }>;
  openFolder: (kind: 'base' | 'projects' | 'presets' | 'cache') => Promise<{ ok: boolean; path?: string; error?: string }>;
  clearCache: () => Promise<{ ok: boolean; removed: number; config: HexaStorageConfig }>;
}

type HexaUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'unconfigured';

interface HexaUpdateState {
  status: HexaUpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  downloadPercent: number;
  transferredBytes: number;
  totalBytes: number;
  downloadedFilePath: string | null;
  checksumVerified: boolean;
  platform: string;
  arch: string;
  githubRepo: string;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  error: string | null;
}

interface HexaUpdaterBridge {
  getState: () => Promise<HexaUpdateState>;
  checkForUpdates: () => Promise<HexaUpdateState>;
  downloadUpdate: () => Promise<HexaUpdateState>;
  installUpdate: () => Promise<{ ok: boolean; mode?: string; error?: string }>;
  openReleasePage: () => Promise<{ ok: boolean }>;
  updateConfig: (cfg: {
    githubRepo?: string;
    autoCheck?: boolean;
  }) => Promise<{ ok: boolean; error?: string; state: HexaUpdateState }>;
  onStateChange: (callback: (state: HexaUpdateState) => void) => () => void;
  onOpenUpdates: (callback: () => void) => () => void;
}

interface Window {
  hexaWindow?: HexaWindowBridge;
  hexaUpdater?: HexaUpdaterBridge;
  hexaStorage?: HexaStorageBridge;
}
