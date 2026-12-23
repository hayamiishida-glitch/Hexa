/// <reference types="vite/client" />

interface HexaWindowBridge {
  isDesktop: boolean;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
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
}
