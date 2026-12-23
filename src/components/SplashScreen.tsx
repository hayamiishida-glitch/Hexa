import React, { useEffect, useRef, useState } from 'react';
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

export const SplashScreen: React.FC<SplashScreenProps> = ({ appVersion, onComplete }) => {
  const [progress, setProgress] = useState(8);
  const [statusText, setStatusText] = useState('Initializing Hexa Studio…');
  const [detailText, setDetailText] = useState('Preparing audio workstation');
  const [fading, setFading] = useState(false);
  const doneRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    let cancelled = false;

    const finishSplash = (summary: {
      projects: HexaSavedProjectEntry[];
      presetCount: number;
      storageConfig: HexaStorageConfig | null;
    }) => {
      if (cancelled || doneRef.current) return;
      doneRef.current = true;
      onCompleteRef.current(summary);
    };

    // Absolute failsafe so startup splash can never stall indefinitely
    const failsafeTimer = window.setTimeout(() => {
      finishSplash({ projects: [], presetCount: 0, storageConfig: null });
    }, 6000);

    const runStartupScan = async () => {
      try {
        // Step 1: Core audio subsystem capability check
        setStatusText('Checking audio engine…');
        setDetailText('Web Audio API · Stereo bus & FX graph');
        setProgress(18);
        const hasAudioCtx =
          typeof window !== 'undefined' &&
          (typeof window.AudioContext !== 'undefined' ||
            typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== 'undefined');
        await wait(200);
        if (cancelled) return;
        setDetailText(hasAudioCtx ? 'Audio engine ready' : 'Audio engine running in compatibility mode');

        // Step 2: Scan local Hexa Studio folders (Projects, Presets, Cache)
        setStatusText('Scanning Hexa Studio folders…');
        setProgress(40);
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
        await wait(200);
        if (cancelled) return;

        // Step 3: Load saved projects & custom VST presets index
        setStatusText('Scanning saved projects and VST presets…');
        setProgress(64);
        const [projects, presets] = await Promise.all([
          withTimeout(listLibraryProjects(), 2000, [] as HexaSavedProjectEntry[]),
          withTimeout(listCustomPresets(), 2000, []),
        ]);
        setDetailText(
          `${projects.length} project${projects.length === 1 ? '' : 's'} · ${presets.length} custom preset${presets.length === 1 ? '' : 's'}`
        );
        await wait(220);
        if (cancelled) return;

        // Step 4: Probe audio hardware devices
        setStatusText('Scanning audio devices…');
        setProgress(82);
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
        await wait(180);
        if (cancelled) return;

        // Step 5: Verify bundled fonts & finish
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
        await wait(180);
        if (cancelled) return;

        setFading(true);
        await wait(200);
        finishSplash({
          projects,
          presetCount: presets.length,
          storageConfig,
        });
      } catch {
        finishSplash({ projects: [], presetCount: 0, storageConfig: null });
      }
    };

    void runStartupScan();
    return () => {
      cancelled = true;
      window.clearTimeout(failsafeTimer);
    };
  }, []);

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
              src="./assets/aistudio/centered_logo_icon_482c1a72.png"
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

        {/* Ableton-style clean horizontal scan progress */}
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
      </div>
    </div>
  );
};
