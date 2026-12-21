import React from 'react';
import { X, RotateCcw } from 'lucide-react';
import { AccentId, DensityId, ThemeId, WorkspacePreferences } from '../types/daw';
import { DEFAULT_PREFERENCES } from '../data/starterProject';

interface CustomizeModalProps {
  prefs: WorkspacePreferences;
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

export const CustomizeModal: React.FC<CustomizeModalProps> = ({ prefs, onChange, onClose }) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-lg border shadow-xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            Customize Interface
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

        <div className="p-4 space-y-5">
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

          {/* Track Density */}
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

          {/* Workspace Panels */}
          <div className="space-y-2">
            <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              Visible Panels & Grid
            </div>
            <div className="grid grid-cols-2 gap-2">
              {[
                { key: 'showTrackHeaders', label: 'Track Headers' },
                { key: 'showBrowser', label: 'Sounds Browser' },
                { key: 'showBottomDock', label: 'Bottom Studio Dock' },
                { key: 'showWaveformGrid', label: 'Timeline Grid Lines' },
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
        </div>

        <div
          className="flex items-center justify-between px-4 py-3 border-t"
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
