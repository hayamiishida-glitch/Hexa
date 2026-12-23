import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { audioEngine } from '../audio/engine';
import { listCustomPresets, listLibraryProjects } from '../utils/storage';

interface SplashScreenProps {
  appVersion: string;
  onComplete: (summary: {
    projects: HexaSavedProjectEntry[];
    presetCount: number;
    storageConfig: HexaStorageConfig | null;
  }) => void;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ appVersion, onComplete }) => {
  const [progress, setProgress] = useState(8);
  const [statusText, setStatusText] = useState('Initializing Hexa Studio…');
  const [detailText, setDetailText] = useState('Preparing audio workstation');
  const [fading, setFading] = useState(false);

  // Pre-interface update prompt state
  const [updatePrompt, setUpdatePrompt] = useState<HexaUpdateState | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);

  const doneRef = useRef(false);
  const appVersionRef = useRef(appVersion);
  appVersionRef.current = appVersion;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const summaryRef = useRef<{
    projects: HexaSavedProjectEntry[];
    presetCount: number;
    storageConfig: HexaStorageConfig | null;
  }>({ projects: [], presetCount: 0, storageConfig: null });

  const proceedToApp = () => {
    if (doneRef.current) return;
    setUpdatePrompt(null);
    setFading(true);
    window.setTimeout(() => {
      if (doneRef.current) return;
      doneRef.current = true;
      onCompleteRef.current(summaryRef.current);
    }, 200);
  };

  // Subscribe to updater state changes while the splash update prompt is active
  useEffect(() => {
    if (!window.hexaUpdater?.onStateChange) return;
    const unsub = window.hexaUpdater.onStateChange((state) => {
      setUpdatePrompt((prev) => {
        if (!prev) return prev;
        if (state.status === 'error') {
          setUpdateError(state.error || 'Update failed. You can skip and open Hexa.');
          setIsInstalling(false);
        }
        return state;
      });
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let failsafeTimer: number | null = window.setTimeout(() => {
      if (!cancelled && !doneRef.current) {
        doneRef.current = true;
        onCompleteRef.current(summaryRef.current);
      }
    }, 10000);

    const clearFailsafe = () => {
      if (failsafeTimer !== null) {
        window.clearTimeout(failsafeTimer);
        failsafeTimer = null;
      }
    };

    const finishSplash = (summary: {
      projects: HexaSavedProjectEntry[];
      presetCount: number;
      storageConfig: HexaStorageConfig | null;
    }) => {
      clearFailsafe();
      summaryRef.current = summary;
      if (cancelled || doneRef.current) return;
      doneRef.current = true;
      onCompleteRef.current(summary);
    };

    const runStartupScan = async () => {
      try {
        // Step 1: Core audio subsystem capability check
        setStatusText('Checking audio engine…');
        setDetailText('Web Audio API · Stereo bus & FX graph');
        setProgress(15);
        const hasAudioCtx =
          typeof window !== 'undefined' &&
          (typeof window.AudioContext !== 'undefined' ||
            typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== 'undefined');
        await wait(160);
        if (cancelled) return;
        setDetailText(hasAudioCtx ? 'Audio engine ready' : 'Audio engine running in compatibility mode');

        // Step 2: Pre-interface update check (desktop app only, bounded ~3.5s)
        let pendingUpdate: HexaUpdateState | null = null;
        if (window.hexaUpdater?.checkForUpdates) {
          setStatusText('Checking for updates…');
          setDetailText('Connecting to Hexa releases');
          setProgress(30);
          try {
            const res = await withTimeout(window.hexaUpdater.checkForUpdates(), 3500, null);
            if (res && (res.status === 'available' || res.status === 'downloaded')) {
              pendingUpdate = res;
              setDetailText(`New version v${res.latestVersion || ''} available`);
            } else if (res?.status === 'not-available') {
              setDetailText(`Up to date (v${res.currentVersion || appVersionRef.current})`);
            } else {
              setDetailText('Continuing offline');
            }
          } catch {
            setDetailText('Continuing offline');
          }
          await wait(160);
          if (cancelled) return;
        }

        // Step 3: Scan local Hexa Studio folders (Projects, Presets, Cache)
        setStatusText('Scanning Hexa Studio folders…');
        setProgress(48);
        let storageConfig: HexaStorageConfig | null = null;
        if (window.hexaStorage) {
          try {
            const scan = await withTimeout(window.hexaStorage.scanStartup(), 2500, null);
            if (scan?.config) {
              storageConfig = scan.config;
              setDetailText(`${scan.config.projectsDir}`);
            } else {
              setDetailText('Using default workspace storage');
            }
          } catch {
            setDetailText('Using default workspace storage');
          }
        } else {
          setDetailText('Documents/Hexa Studio (Browser Library)');
        }
        await wait(160);
        if (cancelled) return;

        // Step 4: Load saved projects & custom VST presets index
        setStatusText('Scanning saved projects and VST presets…');
        setProgress(70);
        const [projects, presets] = await Promise.all([
          withTimeout(listLibraryProjects(), 2000, [] as HexaSavedProjectEntry[]),
          withTimeout(listCustomPresets(), 2000, []),
        ]);
        setDetailText(
          `${projects.length} project${projects.length === 1 ? '' : 's'} · ${presets.length} custom preset${presets.length === 1 ? '' : 's'}`
        );
        await wait(160);
        if (cancelled) return;

        // Step 5: Probe audio hardware devices
        setStatusText('Scanning audio devices…');
        setProgress(86);
        try {
          const hw = await withTimeout(audioEngine.listAudioDevices(false), 1800, null);
          if (hw) {
            setDetailText(
              `${hw.inputs.length} input${hw.inputs.length === 1 ? '' : 's'} · ${hw.outputs.length} output${hw.outputs.length === 1 ? '' : 's'}`
            );
          } else {
            setDetailText('Using system default audio hardware');
          }
        } catch {
          setDetailText('Using system default audio hardware');
        }
        await wait(140);
        if (cancelled) return;

        const summary = {
          projects,
          presetCount: presets.length,
          storageConfig,
        };
        summaryRef.current = summary;

        // If a newer release was detected during splash check, pause BEFORE opening interface
        if (pendingUpdate) {
          clearFailsafe();
          setProgress(100);
          setStatusText('Update available');
          setDetailText(`Hexa v${pendingUpdate.latestVersion || 'new'} is ready`);
          setUpdatePrompt(pendingUpdate);
          return;
        }

        // Step 6: Verify bundled fonts & finish
        setStatusText('Finalizing workspace…');
        setProgress(100);
        if (document.fonts?.ready) {
          try {
            await withTimeout(document.fonts.ready, 350, undefined);
          } catch {
            // ignore
          }
        }
        setDetailText('Ready');
        await wait(160);
        if (cancelled) return;

        setFading(true);
        await wait(200);
        finishSplash(summary);
      } catch {
        finishSplash({ projects: [], presetCount: 0, storageConfig: null });
      }
    };

    void runStartupScan();
    return () => {
      cancelled = true;
      clearFailsafe();
    };
  }, []);

  const handleUpdateNow = async () => {
    if (!window.hexaUpdater || !updatePrompt) return;
    setUpdateError(null);

    try {
      if (updatePrompt.status === 'downloaded') {
        setIsInstalling(true);
        const res = await window.hexaUpdater.installUpdate();
        if (!res.ok) {
          setIsInstalling(false);
          setUpdateError(res.error || 'Could not launch installer.');
        }
        return;
      }

      const dlState = await window.hexaUpdater.downloadUpdate();
      setUpdatePrompt(dlState);
      if (dlState.status === 'downloaded') {
        setIsInstalling(true);
        const res = await window.hexaUpdater.installUpdate();
        if (!res.ok) {
          setIsInstalling(false);
          setUpdateError(res.error || 'Could not launch installer.');
        }
      } else if (dlState.status === 'error') {
        setUpdateError(dlState.error || 'Download failed.');
      }
    } catch (err) {
      setIsInstalling(false);
      setUpdateError(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const isDownloading = updatePrompt?.status === 'downloading';
  const isDownloaded = updatePrompt?.status === 'downloaded';

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center select-none transition-opacity duration-200"
      style={{
        backgroundColor: '#0e1014',
        opacity: fading ? 0 : 1,
      }}
      aria-label="Hexa Studio is loading"
    >
      <div
        className="w-[460px] max-w-[92vw] rounded-xl border p-8 flex flex-col justify-between"
        style={{
          backgroundColor: '#15181e',
          borderColor: '#2a303b',
          boxShadow: '0 28px 80px rgba(0, 0, 0, 0.65)',
        }}
      >
        {/* Header / Brand Mark */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src="./logo.png"
              alt="Hexa"
              width={44}
              height={44}
              draggable={false}
              className="w-[44px] h-[44px] rounded-[10px] object-cover shrink-0 border border-white/10"
            />
            <div>
              <h1
                className="text-[28px] font-bold tracking-tight leading-none"
                style={{ color: '#f2f4f8' }}
              >
                Hexa
              </h1>
              <div
                className="text-[12px] mt-1.5"
                style={{ color: '#8f98a8' }}
              >
                Digital Audio Workstation
              </div>
            </div>
          </div>

          <span
            className="font-mono text-[11px] tabular-nums pt-1"
            style={{ color: '#788292' }}
          >
            v{appVersion}
          </span>
        </div>

        {/* Inline Update Available Prompt (Before Opening Interface) */}
        {updatePrompt ? (
          <div className="mt-8 space-y-4">
            <div
              className="rounded-lg border p-3.5 space-y-2.5"
              style={{
                backgroundColor: '#101319',
                borderColor: updateError ? 'rgba(224, 106, 90, 0.5)' : 'rgba(50, 168, 194, 0.4)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {isDownloaded ? (
                    <CheckCircle2 size={15} style={{ color: '#34b37e' }} className="shrink-0" />
                  ) : (
                    <Download size={15} style={{ color: '#32a8c2' }} className="shrink-0" />
                  )}
                  <span className="text-[13px] font-semibold truncate" style={{ color: '#f2f4f8' }}>
                    {isDownloaded
                      ? `Ready to install v${updatePrompt.latestVersion}`
                      : `Update available: v${updatePrompt.latestVersion}`}
                  </span>
                </div>
                <span className="font-mono text-[10px] shrink-0" style={{ color: '#788292' }}>
                  v{updatePrompt.currentVersion} → v{updatePrompt.latestVersion}
                </span>
              </div>

              {updatePrompt.releaseNotes && (
                <div
                  className="max-h-24 overflow-y-auto text-[11px] leading-relaxed whitespace-pre-wrap pr-1"
                  style={{ color: '#9aa3b2' }}
                >
                  {updatePrompt.releaseNotes.slice(0, 600)}
                </div>
              )}

              {isDownloading && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[10.5px] font-mono" style={{ color: '#8f98a8' }}>
                    <span>Downloading update…</span>
                    <span>
                      {updatePrompt.downloadPercent}% ({formatBytes(updatePrompt.transferredBytes)} /{' '}
                      {formatBytes(updatePrompt.totalBytes)})
                    </span>
                  </div>
                  <div
                    className="w-full h-1.5 rounded-full overflow-hidden"
                    style={{ backgroundColor: '#252a34' }}
                  >
                    <div
                      className="h-full transition-all duration-150"
                      style={{
                        width: `${Math.min(100, Math.max(2, updatePrompt.downloadPercent))}%`,
                        backgroundColor: '#32a8c2',
                      }}
                    />
                  </div>
                </div>
              )}

              {updateError && (
                <div className="flex items-start gap-1.5 text-[11px] pt-1" style={{ color: '#e06a5a' }}>
                  <AlertCircle size={13} className="shrink-0 mt-0.5" />
                  <span>{updateError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={proceedToApp}
                disabled={isDownloading || isInstalling}
                className="flex-1 h-9 rounded-md border text-[12px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors hover:bg-white/5"
                style={{
                  borderColor: '#2a303b',
                  color: '#c9d0db',
                  backgroundColor: 'transparent',
                }}
              >
                Skip & Open Hexa
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleUpdateNow();
                }}
                disabled={isDownloading || isInstalling}
                className="flex-1 h-9 rounded-md text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: '#32a8c2',
                  color: '#061418',
                }}
              >
                {isDownloading || isInstalling ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    <span>{isInstalling ? 'Launching installer…' : 'Downloading…'}</span>
                  </>
                ) : (
                  <>
                    <Download size={13} />
                    <span>{isDownloaded ? 'Install & Restart' : 'Update Now'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          /* Clean horizontal scan progress */
          <div className="mt-14 space-y-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span
                className="text-[12.5px] font-medium truncate"
                style={{ color: '#e6e9f0' }}
              >
                {statusText}
              </span>
              <span
                className="font-mono text-[11px] tabular-nums shrink-0"
                style={{ color: '#8f98a8' }}
              >
                {progress}%
              </span>
            </div>

            <div
              className="w-full h-[3px] rounded-full overflow-hidden"
              style={{ backgroundColor: '#252a34' }}
            >
              <div
                className="h-full transition-all duration-200 ease-out"
                style={{
                  width: `${progress}%`,
                  backgroundColor: '#32a8c2',
                }}
              />
            </div>

            <div
              className="text-[11px] font-mono truncate min-h-[16px]"
              style={{ color: '#757f90' }}
            >
              {detailText}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
