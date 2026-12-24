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
  listSamples?: () => Promise<HexaPersistedSampleEntry[]>;
  saveSamples?: (items: HexaPersistedSampleEntry[]) => Promise<{ ok: boolean; samples?: HexaPersistedSampleEntry[]; error?: string }>;
  readAudioFile?: (filePath: string) => Promise<HexaAudioFileReadResult>;
  pickAudioFiles?: () => Promise<{ ok: boolean; canceled?: boolean; files: HexaAudioFileReadResult[] }>;
  relocateSample?: (sampleName?: string) => Promise<HexaAudioFileReadResult>;
}

interface HexaPersistedSampleEntry {
  id: string;
  name: string;
  category: string;
  source: 'builtin' | 'user';
  filePath?: string;
  durationSec: number;
  bpm?: number;
  missing?: boolean;
  addedAt?: number;
}

interface HexaAudioFileReadResult {
  ok: boolean;
  canceled?: boolean;
  missing?: boolean;
  name?: string;
  fileName?: string;
  filePath?: string;
  bytes?: Uint8Array;
  error?: string;
}

type HexaExternalPluginFormat = 'VST2' | 'VST3' | 'AU' | 'AAX';

interface HexaPluginFormatFlags {
  vst2: boolean;
  vst3: boolean;
  au: boolean;
  aax: boolean;
}

interface HexaExternalPlugin {
  id: string;
  name: string;
  format: HexaExternalPluginFormat;
  vendor: string;
  filePath: string;
  source: 'system' | 'custom' | 'dependency';
  enabled: boolean;
  sizeBytes: number;
  isInstrument?: boolean;
  category?: 'Instrument' | 'FX' | string;
}

interface HexaPluginsState {
  enabledFormats: HexaPluginFormatFlags;
  customPaths: string[];
  customLocations: Array<{ path: string; exists: boolean }>;
  standardLocations: Array<{ path: string; formats: string[]; source: string; exists: boolean }>;
  plugins: HexaExternalPlugin[];
  lastScannedAt: number | null;
}

interface HexaPluginsBridge {
  getState: () => Promise<HexaPluginsState>;
  scan: () => Promise<{ ok: boolean; state: HexaPluginsState }>;
  setFormats: (formats: Partial<HexaPluginFormatFlags>) => Promise<{ ok: boolean; state: HexaPluginsState }>;
  addFolder: () => Promise<{ ok: boolean; canceled?: boolean; state?: HexaPluginsState }>;
  addFile: () => Promise<{ ok: boolean; canceled?: boolean; state?: HexaPluginsState }>;
  removeFolder: (folderPath: string) => Promise<{ ok: boolean; state: HexaPluginsState }>;
  togglePlugin: (id: string, enabled: boolean) => Promise<{ ok: boolean; state: HexaPluginsState }>;
  updatePluginMeta?: (
    idOrPath: string,
    meta: { isInstrument?: boolean; verified?: boolean }
  ) => Promise<{ ok: boolean; state: HexaPluginsState }>;
}

interface HexaSystemStats {
  cpuPercent: number;
  ramUsedMB: number;
  ramTotalMB: number;
  ramPercent: number;
  appMemoryMB: number;
}

interface HexaSystemBridge {
  getStats: () => Promise<HexaSystemStats>;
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
  mirrorManifestUrl?: string;
  activeMirrorLabel?: string;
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
    mirrorManifestUrl?: string;
    autoCheck?: boolean;
  }) => Promise<{ ok: boolean; error?: string; state: HexaUpdateState }>;
  onStateChange: (callback: (state: HexaUpdateState) => void) => () => void;
  onOpenUpdates: (callback: () => void) => () => void;
}

interface HexaVstStatus {
  ok?: boolean;
  available: boolean;
  running: boolean;
  backend?: string;
  backends?: string[];
  binaryPath?: string | null;
  activeInstances?: number;
  platform: string;
  arch: string;
  capabilities?: string[];
  reason?: string | null;
}

interface HexaVstParamInfo {
  id: number;
  name: string;
  label?: string;
  value: number;
  defaultValue?: number;
  stepCount?: number;
}

interface HexaVstLoadResult {
  ok: boolean;
  instanceId?: number;
  format?: string;
  name?: string;
  vendor?: string;
  isInstrument?: boolean;
  hasEditor?: boolean;
  numInputs?: number;
  numOutputs?: number;
  latencySamples?: number;
  stateRestored?: boolean;
  params?: HexaVstParamInfo[];
  error?: string;
}

interface HexaVstMidiEvent {
  deltaFrames: number;
  status: number;
  data1: number;
  data2: number;
  flags?: number;
}

interface HexaDiagnosticEntry {
  timestamp: number;
  time: string;
  category: string;
  message: string;
}

interface HexaAudioDeviceState {
  ok: boolean;
  deviceOpen?: boolean;
  currentType?: string;
  currentInput?: string;
  currentOutput?: string;
  isExclusive?: boolean;
  isSharedMode?: boolean;
  sampleRate?: number;
  bufferSize?: number;
  actualSampleRate?: number;
  actualBufferSize?: number;
  requestedSampleRate?: number;
  requestedBufferSize?: number;
  actualInputChannels?: number;
  actualOutputChannels?: number;
  sampleRates?: number[];
  bufferSizes?: number[];
  hasControlPanel?: boolean;
  inputLatencySamples?: number;
  outputLatencySamples?: number;
  pluginPdcSamples?: number;
  roundTripLatencySamples?: number;
  roundTripLatencyMs?: number;
  callbackAttached?: boolean;
  asioCompiled?: boolean;
  installedAsioDrivers?: string[];
  deviceTypes?: Array<{ type: string; inputs: string[]; outputs: string[] }>;
  midiInputs?: Array<{ name: string; id: string }>;
  error?: string;
}

interface HexaVstBridge {
  getStatus: () => Promise<HexaVstStatus>;
  loadPlugin: (opts: {
    path: string;
    format?: string;
    sampleRate?: number;
    blockSize?: number;
    initialStateBase64?: string;
  }) => Promise<HexaVstLoadResult>;
  unloadPlugin: (instanceId: number) => Promise<{ ok: boolean; error?: string }>;
  processBlock: (opts: {
    instanceId: number;
    numFrames: number;
    midi?: HexaVstMidiEvent[];
    samplePos?: number;
    bpm?: number;
    isPlaying?: boolean;
    left: Float32Array;
    right: Float32Array;
  }) => Promise<{ ok: boolean; frames?: number; left?: Float32Array; right?: Float32Array; error?: string }>;
  sendMidi: (instanceId: number, events: HexaVstMidiEvent[]) => Promise<{ ok: boolean; error?: string }>;
  setParam: (instanceId: number, paramId: number, value: number) => Promise<{ ok: boolean; error?: string }>;
  getParams: (instanceId: number) => Promise<{ ok: boolean; params: HexaVstParamInfo[]; error?: string }>;
  openEditor: (instanceId: number) => Promise<{ ok: boolean; width?: number; height?: number; error?: string }>;
  closeEditor: (instanceId: number) => Promise<{ ok: boolean; error?: string }>;
  getState: (instanceId: number) => Promise<{ ok: boolean; byteLength?: number; stateBase64?: string; error?: string }>;
  setState: (instanceId: number, stateBase64: string) => Promise<{ ok: boolean; latencySamples?: number; params?: HexaVstParamInfo[]; error?: string }>;
  scanNativePlugins?: (folders?: string[]) => Promise<{ ok: boolean; plugins: unknown[]; error?: string }>;
  listAudioDevices?: () => Promise<HexaAudioDeviceState>;
  listMidiDevices?: () => Promise<{ ok: boolean; inputs?: Array<{ name: string; id: string; direction: string }>; outputs?: Array<{ name: string; id: string; direction: string }>; error?: string }>;
  setAudioDevice?: (opts: {
    deviceType?: string;
    inputDevice?: string;
    outputDevice?: string;
    preferredDeviceHint?: string;
    sampleRate?: number;
    bufferSize?: number;
    inputChannels?: number;
    outputChannels?: number;
  }) => Promise<HexaAudioDeviceState>;
  openAudioControlPanel?: () => Promise<{ ok: boolean; error?: string }>;
  setLiveTrack?: (
    instanceId: number,
    enabled: boolean,
    monitor?: boolean
  ) => Promise<{ ok: boolean; instanceId?: number; liveEnabled?: boolean; pluginPdcSamples?: number; error?: string }>;
  setNativeMonitor?: (enabled: boolean) => Promise<{ ok: boolean; monitorEnabled?: boolean; error?: string }>;
  startNativeRecording?: (filePath: string) => Promise<{
    ok: boolean;
    filePath?: string;
    sampleRate?: number;
    channels?: number;
    inputLatencySamples?: number;
    outputLatencySamples?: number;
    pluginPdcSamples?: number;
    error?: string;
  }>;
  stopNativeRecording?: () => Promise<{
    ok: boolean;
    filePath?: string;
    recordedFrames?: number;
    sampleRate?: number;
    durationSec?: number;
    latencyCompSamples?: number;
    latencyCompMs?: number;
    error?: string;
  }>;
  getNativeMeters?: () => Promise<{
    ok: boolean;
    inL?: number;
    inR?: number;
    outL?: number;
    outR?: number;
    monitorEnabled?: boolean;
    recording?: boolean;
    recordedSamples?: number;
    pluginPdcSamples?: number;
  }>;
  getDiagnostics?: () => Promise<{
    ok: boolean;
    entries: HexaDiagnosticEntry[];
    nativeEntries?: string[];
  }>;
  onDeviceReset?: (callback: (payload: HexaAudioDeviceState) => void) => () => void;
  onDiagnostic?: (callback: (entry: HexaDiagnosticEntry) => void) => () => void;
}

interface HexaInstalledPack {
  id: string;
  name: string;
  folderPath: string;
  audioCount: number;
  totalBytes: number;
}

interface HexaPackProgress {
  stage: 'downloading' | 'extracting' | 'indexing' | 'done' | 'error' | 'canceled';
  packName: string;
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  extractedCount?: number;
  message: string;
}

interface HexaPackResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  packName?: string;
  folderPath?: string;
  samples?: Array<{
    filePath: string;
    name: string;
    relativePath: string;
    sizeBytes: number;
  }>;
}

interface HexaPacksBridge {
  getPacksDir: () => Promise<string>;
  listInstalledPacks: () => Promise<HexaInstalledPack[]>;
  openPacksFolder: () => Promise<{ ok: boolean; error?: string; path?: string }>;
  downloadFromUrl: (url: string, packName?: string) => Promise<HexaPackResult>;
  cancelDownload: () => Promise<{ ok: boolean }>;
  importLocalZip: () => Promise<HexaPackResult>;
  onProgress: (callback: (payload: HexaPackProgress) => void) => () => void;
}

interface HexaSoundBankEntry {
  id: string;
  name: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  ext: string;
  scope: 'system' | 'user';
}

interface HexaSoundBanksState {
  ok: boolean;
  userDir: string;
  systemDir: string;
  banks: HexaSoundBankEntry[];
  corePack: {
    name: string;
    fileName: string;
    bytes: number;
    sha256: string;
    mirrors: Array<{ id?: string; label?: string; url: string }>;
  } | null;
}

interface HexaSoundBankProgress {
  stage: 'downloading' | 'extracting' | 'done' | 'error' | 'canceled';
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  mirrorLabel: string;
  message: string;
}

interface HexaSoundBanksBridge {
  list: () => Promise<HexaSoundBanksState>;
  downloadCorePack: (customManifestUrl?: string) => Promise<{
    ok: boolean;
    canceled?: boolean;
    error?: string;
    state?: HexaSoundBanksState;
  }>;
  cancelDownload: () => Promise<{ ok: boolean }>;
  importLocalFile: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    imported?: number;
    state?: HexaSoundBanksState;
  }>;
  openFolder: () => Promise<{ ok: boolean; error?: string; path?: string }>;
  onProgress: (callback: (payload: HexaSoundBankProgress) => void) => () => void;
}

interface Window {
  hexaWindow?: HexaWindowBridge;
  hexaUpdater?: HexaUpdaterBridge;
  hexaStorage?: HexaStorageBridge;
  hexaPlugins?: HexaPluginsBridge;
  hexaVst?: HexaVstBridge;
  hexaSystem?: HexaSystemBridge;
  hexaPacks?: HexaPacksBridge;
  hexaSoundBanks?: HexaSoundBanksBridge;
}
