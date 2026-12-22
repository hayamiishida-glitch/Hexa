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
} from 'lucide-react';
import { AccentId, DensityId, ThemeId, WorkspacePreferences } from '../types/daw';
import { DEFAULT_PREFERENCES } from '../data/starterProject';
import { audioEngine, AudioHardwareInfo } from '../audio/engine';

interface CustomizeModalProps {
  prefs: WorkspacePreferences;
  onChange: (patch: Partial<WorkspacePreferences>) => void;
  onClose: () => void;
}

type PrefTab = 'general' | 'appearance' | 'audio';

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

export const CustomizeModal: React.FC<CustomizeModalProps> = ({ prefs, onChange, onClose }) => {
  const [tab, setTab] = useState<PrefTab>('general');
  const [hwInfo, setHwInfo] = useState<AudioHardwareInfo | null>(null);
  const [hwLoading, setHwLoading] = useState(false);
  const [hwMessage, setHwMessage] = useState<string | null>(null);

  const refreshDevices = useCallback(async (requestPermission = false) => {
    setHwLoading(true);
    setHwMessage(null);
    try {
      const info = await audioEngine.listAudioDevices(requestPermission);
      setHwInfo(info);
      if (requestPermission && !info.hasLabels) {
        setHwMessage('Microphone permission was denied or unavailable. Browser shows generic names.');
      }
    } catch {
      setHwMessage('Unable to enumerate audio hardware devices in this browser.');
    } finally {
      setHwLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'audio') return;
    void refreshDevices(false);
    const md = navigator.mediaDevices;
    const onDeviceChange = () => void refreshDevices(false);
    md?.addEventListener?.('devicechange', onDeviceChange);
    return () => {
      md?.removeEventListener?.('devicechange', onDeviceChange);
    };
  }, [tab, refreshDevices]);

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
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.52)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            Preferences
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Tabs */}
        <div
          className="flex items-center gap-1 px-3 pt-2.5 pb-2 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          {(
            [
              { id: 'general', label: 'General', icon: Sliders },
              { id: 'appearance', label: 'Appearance', icon: Palette },
              { id: 'audio', label: 'Audio', icon: Volume2 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  boxShadow: active ? 'inset 0 0 0 1px var(--border-strong)' : 'none',
                }}
              >
                <Icon size={13} style={{ color: active ? 'var(--accent)' : undefined }} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="p-4 space-y-5 overflow-y-auto flex-1">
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
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  Select your audio interface hardware and routing buses.
                </div>
                <button
                  onClick={() => void refreshDevices(true)}
                  disabled={hwLoading}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0"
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
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-4 py-3 border-t shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <button
            onClick={() => onChange(DEFAULT_PREFERENCES)}
            className="flex items-center gap-1.5 text-[12px] font-medium hover:underline cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <RotateCcw size={12} />
            <span>Reset defaults</span>
          </button>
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
