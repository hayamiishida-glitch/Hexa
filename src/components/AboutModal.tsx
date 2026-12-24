import React from 'react';
import { X, RefreshCw, ExternalLink } from 'lucide-react';

interface AboutModalProps {
  appVersion: string;
  updateAvailable?: boolean;
  onCheckUpdates?: () => void;
  onOpenReleasePage?: () => void;
  onClose: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  appVersion,
  updateAvailable = false,
  onCheckUpdates,
  onOpenReleasePage,
  onClose,
}) => {
  const isDesktop = typeof window !== 'undefined' && Boolean(window.hexaUpdater || window.hexaStorage);

  return (
    <div
      className="fixed inset-0 z-[170] flex items-center justify-center p-4 select-none"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.56)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[390px] rounded-xl border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-hexa-title"
      >
        {/* Top bar */}
        <div
          className="flex items-center justify-between px-4 py-2.5 border-b"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
            About HEXA
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Close About"
          >
            <X size={14} />
          </button>
        </div>

        {/* Body featuring the new HEXA logo */}
        <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
          <div
            className="w-24 h-24 rounded-2xl border flex items-center justify-center p-2 shadow-lg"
            style={{
              backgroundColor: '#ffffff',
              borderColor: 'var(--border-strong)',
            }}
          >
            <img
              src="./logo.png"
              alt="HEXA Logo"
              width={80}
              height={80}
              draggable={false}
              className="w-full h-full object-contain"
            />
          </div>

          <div className="space-y-1">
            <h2
              id="about-hexa-title"
              className="text-[24px] font-bold tracking-[0.14em] leading-none"
              style={{ color: 'var(--text-primary)' }}
            >
              HEXA
            </h2>
            <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Digital Audio Workstation
            </p>
          </div>

          <div
            className="w-full rounded-lg border divide-y text-[12px]"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span style={{ color: 'var(--text-muted)' }}>Version</span>
              <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                v{appVersion}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <span style={{ color: 'var(--text-muted)' }}>Developer</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                Qikoi · Solo Dev
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <span style={{ color: 'var(--text-muted)' }}>Runtime</span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                {isDesktop ? 'Desktop App' : 'Preview Mode'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full">
            {onCheckUpdates && (
              <button
                type="button"
                onClick={() => {
                  onCheckUpdates();
                }}
                className="flex-1 h-9 rounded-md text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-90"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                <RefreshCw size={12} />
                <span>{updateAvailable ? 'Update Available' : 'Check for Updates'}</span>
              </button>
            )}
            {onOpenReleasePage && (
              <button
                type="button"
                onClick={onOpenReleasePage}
                className="h-9 px-3 rounded-md border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <ExternalLink size={12} />
                <span>Releases</span>
              </button>
            )}
          </div>

          <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
            Built with passion by Qikoi (Solo Dev)
          </p>
        </div>
      </div>
    </div>
  );
};
