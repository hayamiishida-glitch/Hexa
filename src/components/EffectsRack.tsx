import React from 'react';
import { Power, RotateCcw } from 'lucide-react';
import { MasterEffects, Track, TrackEffects } from '../types/daw';
import { createDefaultEffects } from '../data/presets';
import { Knob } from './Knob';

interface EffectsRackProps {
  target: 'track' | 'master';
  track: Track | null;
  master: MasterEffects;
  onSelectTarget: (t: 'track' | 'master') => void;
  onUpdateTrackEffects: (trackId: string, effects: TrackEffects) => void;
  onUpdateMasterEffects: (patch: Partial<MasterEffects>) => void;
}

function buildEqCurvePath(low: number, mid: number, high: number, width = 156, height = 44): string {
  const pts: string[] = [];
  const samples = 24;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples; // 0..1 log frequency
    const lowContrib = low * Math.pow(Math.max(0, 1 - t * 2.1), 1.8);
    const midContrib = mid * Math.exp(-Math.pow((t - 0.52) / 0.22, 2));
    const highContrib = high * Math.pow(Math.max(0, (t - 0.52) / 0.48), 1.8);
    const totalDb = Math.max(-14, Math.min(14, lowContrib + midContrib + highContrib));
    const x = t * width;
    const y = height / 2 - (totalDb / 14) * (height / 2 - 4);
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

export const EffectsRack: React.FC<EffectsRackProps> = ({
  target,
  track,
  master,
  onSelectTarget,
  onUpdateTrackEffects,
  onUpdateMasterEffects,
}) => {
  const activeTarget = target === 'master' || !track ? 'master' : 'track';

  const renderToggle = (enabled: boolean, onToggle: () => void, label: string) => (
    <button
      onClick={onToggle}
      className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer"
      style={{
        backgroundColor: enabled ? 'var(--accent-soft)' : 'var(--bg-sunken)',
        color: enabled ? 'var(--accent)' : 'var(--text-muted)',
      }}
      title={`${enabled ? 'Bypass' : 'Enable'} ${label}`}
    >
      <Power size={10} />
      <span>{enabled ? 'On' : 'Off'}</span>
    </button>
  );

  const fx = activeTarget === 'track' && track ? track.effects : null;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header strip */}
      <div
        className="flex items-center justify-between px-3 h-8 shrink-0 border-b text-[11px]"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-elevated)',
        }}
      >
        <div className="flex items-center gap-2">
          <div
            className="flex items-center p-0.5 rounded border"
            style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
          >
            <button
              onClick={() => onSelectTarget('track')}
              disabled={!track}
              className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40"
              style={{
                backgroundColor: activeTarget === 'track' ? 'var(--bg-elevated)' : 'transparent',
                color: activeTarget === 'track' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {track ? track.name : 'Track'}
            </button>
            <button
              onClick={() => onSelectTarget('master')}
              className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer"
              style={{
                backgroundColor: activeTarget === 'master' ? 'var(--bg-elevated)' : 'transparent',
                color: activeTarget === 'master' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              Master Bus
            </button>
          </div>
          <span style={{ color: 'var(--text-muted)' }}>
            · Drag knobs vertically to adjust, double-click to reset
          </span>
        </div>

        {activeTarget === 'track' && track && (
          <button
            onClick={() => onUpdateTrackEffects(track.id, createDefaultEffects())}
            className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <RotateCcw size={11} />
            <span>Reset Chain</span>
          </button>
        )}
      </div>

      {/* Effect Modules Row */}
      <div className="flex-1 overflow-x-auto overflow-y-hidden p-3">
        {activeTarget === 'master' ? (
          <div className="flex items-stretch gap-3 h-full min-w-max">
            {/* Master EQ */}
            <div
              className="flex flex-col justify-between p-3 rounded-md border w-64"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: master.eq.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Master EQ
                </span>
                {renderToggle(
                  master.eq.enabled,
                  () => onUpdateMasterEffects({ eq: { ...master.eq, enabled: !master.eq.enabled } }),
                  'Master EQ'
                )}
              </div>
              <svg
                width={156}
                height={44}
                viewBox="0 0 156 44"
                className="w-full rounded border my-1"
                style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
              >
                <line x1={0} y1={22} x2={156} y2={22} stroke="var(--border-subtle)" strokeWidth={1} />
                <path
                  d={buildEqCurvePath(master.eq.low, master.eq.mid, master.eq.high)}
                  fill="none"
                  stroke={master.eq.enabled ? 'var(--accent)' : 'var(--text-muted)'}
                  strokeWidth={2}
                />
              </svg>
              <div className="flex items-center justify-around">
                <Knob
                  label="Low"
                  value={master.eq.low}
                  min={-12}
                  max={12}
                  step={0.5}
                  defaultValue={0}
                  bipolar
                  disabled={!master.eq.enabled}
                  formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(low) => onUpdateMasterEffects({ eq: { ...master.eq, low } })}
                />
                <Knob
                  label="Mid"
                  value={master.eq.mid}
                  min={-12}
                  max={12}
                  step={0.5}
                  defaultValue={0}
                  bipolar
                  disabled={!master.eq.enabled}
                  formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(mid) => onUpdateMasterEffects({ eq: { ...master.eq, mid } })}
                />
                <Knob
                  label="High"
                  value={master.eq.high}
                  min={-12}
                  max={12}
                  step={0.5}
                  defaultValue={0}
                  bipolar
                  disabled={!master.eq.enabled}
                  formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                  onChange={(high) => onUpdateMasterEffects({ eq: { ...master.eq, high } })}
                />
              </div>
            </div>

            {/* Master Glue Compressor / Limiter */}
            <div
              className="flex flex-col justify-between p-3 rounded-md border w-56"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: master.compressor.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Limiter / Glue
                </span>
                {renderToggle(
                  master.compressor.enabled,
                  () =>
                    onUpdateMasterEffects({
                      compressor: { ...master.compressor, enabled: !master.compressor.enabled },
                    }),
                  'Limiter'
                )}
              </div>
              <div className="flex items-center justify-around my-auto">
                <Knob
                  label="Thresh"
                  value={master.compressor.threshold}
                  min={-36}
                  max={0}
                  step={0.5}
                  defaultValue={-12}
                  disabled={!master.compressor.enabled}
                  formatValue={(v) => `${v.toFixed(1)}dB`}
                  onChange={(threshold) =>
                    onUpdateMasterEffects({ compressor: { ...master.compressor, threshold } })
                  }
                />
                <Knob
                  label="Ratio"
                  value={master.compressor.ratio}
                  min={1}
                  max={12}
                  step={0.5}
                  defaultValue={2.5}
                  disabled={!master.compressor.enabled}
                  formatValue={(v) => `${v.toFixed(1)}:1`}
                  onChange={(ratio) =>
                    onUpdateMasterEffects({ compressor: { ...master.compressor, ratio } })
                  }
                />
              </div>
            </div>

            {/* Master Room Glue Reverb */}
            <div
              className="flex flex-col justify-between p-3 rounded-md border w-52"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: master.reverb.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Bus Reverb
                </span>
                {renderToggle(
                  master.reverb.enabled,
                  () =>
                    onUpdateMasterEffects({
                      reverb: { ...master.reverb, enabled: !master.reverb.enabled },
                    }),
                  'Bus Reverb'
                )}
              </div>
              <div className="flex items-center justify-around my-auto">
                <Knob
                  label="Mix"
                  value={master.reverb.mix}
                  min={0}
                  max={0.6}
                  step={0.01}
                  defaultValue={0.08}
                  disabled={!master.reverb.enabled}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(mix) =>
                    onUpdateMasterEffects({ reverb: { ...master.reverb, mix } })
                  }
                />
              </div>
            </div>
          </div>
        ) : (
          fx &&
          track && (
            <div className="flex items-stretch gap-3 h-full min-w-max">
              {/* 1. 3-Band EQ */}
              <div
                className="flex flex-col justify-between p-3 rounded-md border w-64"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: fx.eq.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    3-Band EQ
                  </span>
                  {renderToggle(
                    fx.eq.enabled,
                    () =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        eq: { ...fx.eq, enabled: !fx.eq.enabled },
                      }),
                    'EQ'
                  )}
                </div>
                <svg
                  width={156}
                  height={40}
                  viewBox="0 0 156 44"
                  className="w-full rounded border my-1"
                  style={{ backgroundColor: 'var(--bg-sunken)', borderColor: 'var(--border-subtle)' }}
                >
                  <line x1={0} y1={22} x2={156} y2={22} stroke="var(--border-subtle)" strokeWidth={1} />
                  <path
                    d={buildEqCurvePath(fx.eq.low, fx.eq.mid, fx.eq.high)}
                    fill="none"
                    stroke={fx.eq.enabled ? track.color : 'var(--text-muted)'}
                    strokeWidth={2}
                  />
                </svg>
                <div className="flex items-center justify-around">
                  <Knob
                    label="Low"
                    value={fx.eq.low}
                    min={-12}
                    max={12}
                    step={0.5}
                    defaultValue={0}
                    bipolar
                    disabled={!fx.eq.enabled}
                    color={track.color}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                    onChange={(low) =>
                      onUpdateTrackEffects(track.id, { ...fx, eq: { ...fx.eq, low } })
                    }
                  />
                  <Knob
                    label="Mid"
                    value={fx.eq.mid}
                    min={-12}
                    max={12}
                    step={0.5}
                    defaultValue={0}
                    bipolar
                    disabled={!fx.eq.enabled}
                    color={track.color}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                    onChange={(mid) =>
                      onUpdateTrackEffects(track.id, { ...fx, eq: { ...fx.eq, mid } })
                    }
                  />
                  <Knob
                    label="High"
                    value={fx.eq.high}
                    min={-12}
                    max={12}
                    step={0.5}
                    defaultValue={0}
                    bipolar
                    disabled={!fx.eq.enabled}
                    color={track.color}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`}
                    onChange={(high) =>
                      onUpdateTrackEffects(track.id, { ...fx, eq: { ...fx.eq, high } })
                    }
                  />
                </div>
              </div>

              {/* 2. Drive / Saturation */}
              <div
                className="flex flex-col justify-between p-3 rounded-md border w-36"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: fx.drive.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Drive
                  </span>
                  {renderToggle(
                    fx.drive.enabled,
                    () =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        drive: { ...fx.drive, enabled: !fx.drive.enabled },
                      }),
                    'Drive'
                  )}
                </div>
                <div className="flex items-center justify-center my-auto">
                  <Knob
                    label="Warmth"
                    value={fx.drive.amount}
                    min={0}
                    max={1}
                    step={0.01}
                    defaultValue={0.2}
                    size={50}
                    disabled={!fx.drive.enabled}
                    color={track.color}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(amount) =>
                      onUpdateTrackEffects(track.id, { ...fx, drive: { ...fx.drive, amount } })
                    }
                  />
                </div>
              </div>

              {/* 3. Compressor */}
              <div
                className="flex flex-col justify-between p-3 rounded-md border w-56"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: fx.compressor.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Compressor
                  </span>
                  {renderToggle(
                    fx.compressor.enabled,
                    () =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        compressor: { ...fx.compressor, enabled: !fx.compressor.enabled },
                      }),
                    'Compressor'
                  )}
                </div>
                <div className="flex items-center justify-around my-auto">
                  <Knob
                    label="Thresh"
                    value={fx.compressor.threshold}
                    min={-48}
                    max={0}
                    step={0.5}
                    defaultValue={-18}
                    disabled={!fx.compressor.enabled}
                    color={track.color}
                    formatValue={(v) => `${v.toFixed(0)}dB`}
                    onChange={(threshold) =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        compressor: { ...fx.compressor, threshold },
                      })
                    }
                  />
                  <Knob
                    label="Ratio"
                    value={fx.compressor.ratio}
                    min={1}
                    max={12}
                    step={0.5}
                    defaultValue={3}
                    disabled={!fx.compressor.enabled}
                    color={track.color}
                    formatValue={(v) => `${v.toFixed(1)}:1`}
                    onChange={(ratio) =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        compressor: { ...fx.compressor, ratio },
                      })
                    }
                  />
                  <Knob
                    label="Gain"
                    value={fx.compressor.makeup}
                    min={0}
                    max={12}
                    step={0.5}
                    defaultValue={2}
                    disabled={!fx.compressor.enabled}
                    color={track.color}
                    formatValue={(v) => `+${v.toFixed(1)}dB`}
                    onChange={(makeup) =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        compressor: { ...fx.compressor, makeup },
                      })
                    }
                  />
                </div>
              </div>

              {/* 4. Delay */}
              <div
                className="flex flex-col justify-between p-3 rounded-md border w-56"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: fx.delay.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Echo Delay
                  </span>
                  {renderToggle(
                    fx.delay.enabled,
                    () =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        delay: { ...fx.delay, enabled: !fx.delay.enabled },
                      }),
                    'Delay'
                  )}
                </div>
                <div className="flex items-center justify-around my-auto">
                  <Knob
                    label="Time"
                    value={fx.delay.time}
                    min={0.05}
                    max={1.0}
                    step={0.01}
                    defaultValue={0.375}
                    disabled={!fx.delay.enabled}
                    color={track.color}
                    formatValue={(v) => `${Math.round(v * 1000)}ms`}
                    onChange={(time) =>
                      onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, time } })
                    }
                  />
                  <Knob
                    label="Feedbk"
                    value={fx.delay.feedback}
                    min={0}
                    max={0.82}
                    step={0.01}
                    defaultValue={0.32}
                    disabled={!fx.delay.enabled}
                    color={track.color}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(feedback) =>
                      onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, feedback } })
                    }
                  />
                  <Knob
                    label="Mix"
                    value={fx.delay.mix}
                    min={0}
                    max={0.9}
                    step={0.01}
                    defaultValue={0.2}
                    disabled={!fx.delay.enabled}
                    color={track.color}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(mix) =>
                      onUpdateTrackEffects(track.id, { ...fx, delay: { ...fx.delay, mix } })
                    }
                  />
                </div>
              </div>

              {/* 5. Reverb */}
              <div
                className="flex flex-col justify-between p-3 rounded-md border w-48"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: fx.reverb.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Room Reverb
                  </span>
                  {renderToggle(
                    fx.reverb.enabled,
                    () =>
                      onUpdateTrackEffects(track.id, {
                        ...fx,
                        reverb: { ...fx.reverb, enabled: !fx.reverb.enabled },
                      }),
                    'Reverb'
                  )}
                </div>
                <div className="flex items-center justify-around my-auto">
                  <Knob
                    label="Decay"
                    value={fx.reverb.decay}
                    min={0.5}
                    max={4.0}
                    step={0.1}
                    defaultValue={1.8}
                    disabled={!fx.reverb.enabled}
                    color={track.color}
                    formatValue={(v) => `${v.toFixed(1)}s`}
                    onChange={(decay) =>
                      onUpdateTrackEffects(track.id, { ...fx, reverb: { ...fx.reverb, decay } })
                    }
                  />
                  <Knob
                    label="Mix"
                    value={fx.reverb.mix}
                    min={0}
                    max={0.9}
                    step={0.01}
                    defaultValue={0.22}
                    disabled={!fx.reverb.enabled}
                    color={track.color}
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(mix) =>
                      onUpdateTrackEffects(track.id, { ...fx, reverb: { ...fx.reverb, mix } })
                    }
                  />
                </div>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
};
