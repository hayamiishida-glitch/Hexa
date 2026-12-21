import React from 'react';
import { LevelMeter } from './LevelMeter';

interface MasterOutputBarProps {
  volume: number;
  peakL: number;
  peakR: number;
  peakHoldL: number;
  peakHoldR: number;
  muted: boolean;
  compact?: boolean;
  onVolumeChange: (val: number) => void;
  onToggleMute: () => void;
  onOpenMasterFx: () => void;
  onResetPeaks: () => void;
}

export const MasterOutputBar: React.FC<MasterOutputBarProps> = ({
  muted,
  compact = false,
  onResetPeaks,
}) => {
  // Ultra-clean horizontal preview when dock is hidden
  if (compact) {
    return (
      <div
        className="flex items-center justify-end px-4 h-8 shrink-0 border-t select-none"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <LevelMeter
          source={{ kind: 'master', muted }}
          mode="stereo"
          orientation="horizontal"
          thickness={4}
          length={210}
          useAccentLow
          onReset={onResetPeaks}
        />
      </div>
    );
  }

  // Ultra-clean vertical stereo preview pinned on lower right
  return (
    <aside
      aria-label="Master Stereo Output"
      className="flex flex-col items-center shrink-0 w-[44px] h-full border-l py-3 px-2 select-none"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-stretch justify-center flex-1 min-h-0 w-full">
        <LevelMeter
          source={{ kind: 'master', muted }}
          mode="stereo"
          orientation="vertical"
          thickness={8}
          length="100%"
          showLabels
          showScaleTicks
          useAccentLow
          onReset={onResetPeaks}
        />
      </div>
    </aside>
  );
};
