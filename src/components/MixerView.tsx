import React, { useState } from 'react';
import { MasterEffects, ProjectData, SendBuses, Track, TrackRouteSend, TrackSends } from '../types/daw';
import { createDefaultSendBuses, createDefaultTrackSends } from '../data/presets';
import { getTrackPrimaryOutputTarget, wouldCreateRoutingCycle } from '../audio/engine';
import { Knob } from './Knob';
import { MeterFader } from './MeterFader';

interface MixerViewProps {
  project: ProjectData;
  selectedTrackId: string | null;
  trackLevels: Record<string, number>;
  trackLevelsStereo: Record<string, { l: number; r: number }>;
  sendReverbPeak: number;
  sendReverbPeakL: number;
  sendReverbPeakR: number;
  sendDelayPeak: number;
  masterPeakL: number;
  masterPeakR: number;
  masterMuted: boolean;
  onSelectTrack: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onUpdateSends: (patch: Partial<SendBuses>) => void;
  onUpdateMaster: (patch: Partial<MasterEffects>) => void;
  onToggleMasterMute: () => void;
  onOpenFx: (target: 'track' | 'master', trackId?: string) => void;
}

export const MixerView: React.FC<MixerViewProps> = ({
  project,
  selectedTrackId,
  trackLevels,
  trackLevelsStereo,
  sendReverbPeak,
  sendReverbPeakL,
  sendReverbPeakR,
  sendDelayPeak,
  masterPeakL,
  masterPeakR,
  masterMuted,
  onSelectTrack,
  onUpdateTrack,
  onUpdateSends,
  onUpdateMaster,
  onToggleMasterMute,
  onOpenFx,
}) => {
  const [expandedRouteTrackId, setExpandedRouteTrackId] = useState<string | null>(null);
  const defaultSends = createDefaultSendBuses();
  const sends: SendBuses = {
    reverb: project.sends?.reverb ?? defaultSends.reverb,
    delay: project.sends?.delay ?? defaultSends.delay,
  };

  const masterFxCount = [
    project.master.eq.enabled &&
      (project.master.eq.low !== 0 ||
        project.master.eq.mid !== 0 ||
        project.master.eq.high !== 0),
    project.master.compressor.enabled,
    project.master.reverb.enabled,
  ].filter(Boolean).length;

  const updateTrackSend = (
    track: Track,
    which: 'reverb' | 'delay',
    patch: Partial<{ enabled: boolean; amount: number }>
  ) => {
    const base: TrackSends = {
      reverb: track.sends?.reverb ?? createDefaultTrackSends().reverb,
      delay: track.sends?.delay ?? createDefaultTrackSends().delay,
    };
    onUpdateTrack(track.id, {
      sends: {
        ...base,
        [which]: {
          ...base[which],
          ...patch,
        },
      },
    });
  };

  const toggleTrackRouteSend = (track: Track, targetTrackId: string) => {
    const existing = track.trackSendRoutes || [];
    const idx = existing.findIndex((r) => r.targetTrackId === targetTrackId);
    let next: TrackRouteSend[];
    if (idx >= 0) {
      next = existing.map((r, i) => (i === idx ? { ...r, enabled: !r.enabled } : r));
    } else {
      next = [...existing, { targetTrackId, amount: 0.5, enabled: true }];
    }
    onUpdateTrack(track.id, { trackSendRoutes: next });
  };

  const setTrackRouteAmount = (track: Track, targetTrackId: string, amount: number) => {
    const existing = track.trackSendRoutes || [];
    const idx = existing.findIndex((r) => r.targetTrackId === targetTrackId);
    const next =
      idx >= 0
        ? existing.map((r, i) => (i === idx ? { ...r, amount, enabled: true } : r))
        : [...existing, { targetTrackId, amount, enabled: true }];
    onUpdateTrack(track.id, { trackSendRoutes: next });
  };

  return (
    <div className="flex h-full overflow-hidden select-none">
      {/* Scrollable Track Channel Strips */}
      <div className="flex-1 min-w-0 flex overflow-x-auto overflow-y-hidden p-2.5 gap-2">
        {project.tracks.length === 0 && (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-xs text-[var(--text-muted)] gap-2 select-none">
            <p className="font-medium text-[var(--text-secondary)]">No Track Strips</p>
            <p className="text-[11px] max-w-[200px]">Add audio or instrument tracks to mix your session.</p>
          </div>
        )}
        {project.tracks.map((track) => {
          const isSelected = track.id === selectedTrackId;
          const channelMode = track.channelMode ?? (track.type === 'audio' ? 'mono' : 'stereo');
          const isStereo = channelMode === 'stereo';
          const monoLevel = trackLevels[track.id] || 0;
          const stereoLevel = trackLevelsStereo[track.id] || { l: monoLevel, r: monoLevel };

          const trackSends: TrackSends = {
            reverb: track.sends?.reverb ?? createDefaultTrackSends().reverb,
            delay: track.sends?.delay ?? createDefaultTrackSends().delay,
          };

          const activeFxCount = [
            track.effects.eq.enabled &&
              (track.effects.eq.low !== 0 ||
                track.effects.eq.mid !== 0 ||
                track.effects.eq.high !== 0),
            track.effects.drive.enabled,
            track.effects.compressor.enabled,
            track.effects.delay.enabled,
            track.effects.reverb.enabled,
            track.effects.reverse?.enabled,
          ].filter(Boolean).length;

          const isGroup = track.type === 'group';
          const primaryOutput = getTrackPrimaryOutputTarget(track);
          const outputCandidates = project.tracks.filter(
            (cand) => cand.id !== track.id && !wouldCreateRoutingCycle(project.tracks, track.id, cand.id)
          );
          const targetTrack =
            primaryOutput !== 'master'
              ? project.tracks.find((tr) => tr.id === primaryOutput)
              : undefined;
          const activeRouteSends = (track.trackSendRoutes || []).filter((r) => r.enabled);
          const isRouteOpen = expandedRouteTrackId === track.id;

          return (
            <div
              key={track.id}
              onClick={() => onSelectTrack(track.id)}
              className="relative flex flex-col items-center justify-between w-[124px] shrink-0 rounded-md border overflow-hidden p-2 pt-2.5 cursor-pointer transition-colors"
              style={{
                backgroundColor: isGroup
                  ? `color-mix(in srgb, ${track.color} 10%, ${isSelected ? 'var(--bg-elevated)' : 'var(--bg-surface)'})`
                  : isSelected
                  ? 'var(--bg-elevated)'
                  : 'var(--bg-surface)',
                borderColor: isSelected
                  ? 'var(--border-strong)'
                  : targetTrack
                  ? `${targetTrack.color}66`
                  : 'var(--border-subtle)',
              }}
            >
              {/* Subtle top track-color hairline */}
              <div
                className="absolute top-0 left-0 right-0 transition-opacity"
                style={{
                  height: isGroup ? 3 : 2,
                  backgroundColor: track.color,
                  opacity: isSelected || isGroup ? 1 : 0.45,
                }}
              />

              {/* Header */}
              <div className="flex flex-col items-center gap-1 w-full">
                <div className="flex items-center gap-1 w-full justify-center">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: track.color }}
                  />
                  <span
                    className="text-[11px] font-medium truncate"
                    style={{ color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                  >
                    {track.name}
                  </span>
                  {isGroup && (
                    <span
                      className="text-[8px] font-mono font-bold px-1 rounded shrink-0"
                      style={{
                        backgroundColor: `${track.color}28`,
                        color: track.color,
                      }}
                    >
                      GRP
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 w-full">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenFx('track', track.id);
                    }}
                    className="flex-1 py-0.5 rounded-[3px] border text-[10px] font-medium tracking-wide hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: activeFxCount > 0 ? 'var(--accent)' : 'var(--text-muted)',
                      backgroundColor: 'var(--bg-sunken)',
                    }}
                  >
                    FX{activeFxCount > 0 ? `·${activeFxCount}` : ''}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTrack(track.id, {
                        channelMode: isStereo ? 'mono' : 'stereo',
                      });
                    }}
                    className="px-1.5 py-0.5 rounded-[3px] border font-mono text-[9px] font-semibold tracking-wider hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: isStereo ? 'var(--text-primary)' : 'var(--text-muted)',
                      backgroundColor: 'var(--bg-sunken)',
                    }}
                    title={`Meter mode: ${isStereo ? 'Stereo (L/R)' : 'Mono'} — click to toggle`}
                    aria-label={`Toggle ${track.name} meter mode`}
                  >
                    {isStereo ? 'ST' : 'MO'}
                  </button>
                </div>
                {!isGroup && (
                  <select
                    onClick={(e) => e.stopPropagation()}
                    value={track.inputBus || 'default'}
                    onChange={(e) => onUpdateTrack(track.id, { inputBus: e.target.value })}
                    className="w-full rounded-[3px] border px-1 py-0.5 font-mono text-[8.5px] outline-none cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-sunken)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                    title="Record Input Bus"
                    aria-label={`Input bus for ${track.name}`}
                  >
                    <option value="default" style={{ backgroundColor: 'var(--bg-surface)' }}>
                      In: {track.type === 'audio' ? 'Default Mic' : 'All MIDI'}
                    </option>
                    {track.type === 'audio' ? (
                      <>
                        <option value="in-1" style={{ backgroundColor: 'var(--bg-surface)' }}>In 1 (Mono)</option>
                        <option value="in-2" style={{ backgroundColor: 'var(--bg-surface)' }}>In 2 (Mono)</option>
                        <option value="in-1-2" style={{ backgroundColor: 'var(--bg-surface)' }}>In 1-2 (Stereo)</option>
                      </>
                    ) : (
                      <option value="midi-all" style={{ backgroundColor: 'var(--bg-surface)' }}>In: USB MIDI</option>
                    )}
                    {project.tracks
                      .filter((tr) => tr.id !== track.id)
                      .map((tr) => (
                        <option key={tr.id} value={`track:${tr.id}`} style={{ backgroundColor: 'var(--bg-surface)' }}>
                          Rec: {tr.name}
                        </option>
                      ))}
                  </select>
                )}

                <select
                  onClick={(e) => e.stopPropagation()}
                  value={primaryOutput}
                  onChange={(e) => {
                    const nextVal = e.target.value || 'master';
                    const destTrack = project.tracks.find((tr) => tr.id === nextVal);
                    onUpdateTrack(track.id, {
                      outputTarget: nextVal,
                      groupId: destTrack?.type === 'group' ? destTrack.id : null,
                    });
                  }}
                  className="w-full rounded-[3px] border px-1 py-0.5 font-mono text-[8.5px] outline-none cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-sunken)',
                    borderColor: targetTrack ? `${targetTrack.color}66` : 'var(--border-subtle)',
                    color: targetTrack ? targetTrack.color : 'var(--text-muted)',
                  }}
                  title="Output routing (Master, Group, or another Track)"
                  aria-label={`Output routing for ${track.name}`}
                >
                  <option value="master" style={{ backgroundColor: 'var(--bg-surface)' }}>Out: Master</option>
                  {outputCandidates.map((dest) => (
                    <option key={dest.id} value={dest.id} style={{ backgroundColor: 'var(--bg-surface)' }}>
                      → {dest.name}{dest.type === 'group' ? ' (Grp)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Pan Knob */}
              <div onClick={(e) => e.stopPropagation()} className="my-0.5">
                <Knob
                  label="Pan"
                  value={track.pan}
                  min={-1}
                  max={1}
                  step={0.02}
                  defaultValue={0}
                  size={25}
                  bipolar
                  color={track.color}
                  formatValue={(v) =>
                    Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`
                  }
                  onChange={(pan) => onUpdateTrack(track.id, { pan })}
                />
              </div>

              {/* Compact Send Toggles & Sliders (Reverb & Delay) */}
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex flex-col gap-1 w-full py-1 px-1.5 my-0.5 rounded-[4px] border"
                style={{
                  backgroundColor: 'var(--bg-sunken)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {/* Reverb Send */}
                <div className="flex items-center gap-1.5 w-full">
                  <button
                    onClick={() =>
                      updateTrackSend(track, 'reverb', { enabled: !trackSends.reverb.enabled })
                    }
                    className="w-4 h-4 shrink-0 rounded-[2px] font-mono text-[9px] font-bold flex items-center justify-center cursor-pointer transition-colors border"
                    style={{
                      backgroundColor: trackSends.reverb.enabled ? '#8b7be8' : 'transparent',
                      borderColor: trackSends.reverb.enabled ? '#8b7be8' : 'var(--border-strong)',
                      color: trackSends.reverb.enabled ? '#fff' : 'var(--text-muted)',
                    }}
                    title={`${track.name} Reverb send ${trackSends.reverb.enabled ? 'ON' : 'OFF'}`}
                    aria-label={`Toggle Reverb send for ${track.name}`}
                  >
                    R
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={trackSends.reverb.amount}
                    onChange={(e) =>
                      updateTrackSend(track, 'reverb', { amount: parseFloat(e.target.value) })
                    }
                    onDoubleClick={() => updateTrackSend(track, 'reverb', { amount: 0.35 })}
                    className="daw-slider flex-1 min-w-0"
                    style={{ opacity: trackSends.reverb.enabled ? 1 : 0.42 }}
                    aria-label={`${track.name} Reverb send amount`}
                    title={`Reverb send: ${Math.round(trackSends.reverb.amount * 100)}%`}
                  />
                </div>

                {/* Delay Send */}
                <div className="flex items-center gap-1.5 w-full">
                  <button
                    onClick={() =>
                      updateTrackSend(track, 'delay', { enabled: !trackSends.delay.enabled })
                    }
                    className="w-4 h-4 shrink-0 rounded-[2px] font-mono text-[9px] font-bold flex items-center justify-center cursor-pointer transition-colors border"
                    style={{
                      backgroundColor: trackSends.delay.enabled ? '#32a8c2' : 'transparent',
                      borderColor: trackSends.delay.enabled ? '#32a8c2' : 'var(--border-strong)',
                      color: trackSends.delay.enabled ? '#fff' : 'var(--text-muted)',
                    }}
                    title={`${track.name} Delay send ${trackSends.delay.enabled ? 'ON' : 'OFF'}`}
                    aria-label={`Toggle Delay send for ${track.name}`}
                  >
                    D
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={trackSends.delay.amount}
                    onChange={(e) =>
                      updateTrackSend(track, 'delay', { amount: parseFloat(e.target.value) })
                    }
                    onDoubleClick={() => updateTrackSend(track, 'delay', { amount: 0.25 })}
                    className="daw-slider flex-1 min-w-0"
                    style={{ opacity: trackSends.delay.enabled ? 1 : 0.42 }}
                    aria-label={`${track.name} Delay send amount`}
                    title={`Delay send: ${Math.round(trackSends.delay.amount * 100)}%`}
                  />
                </div>

                {/* Track-to-Track Send Routing Button + Drawer */}
                <button
                  onClick={() => setExpandedRouteTrackId(isRouteOpen ? null : track.id)}
                  className="w-full py-0.5 rounded-[2px] border font-mono text-[8.5px] tracking-wide cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
                  style={{
                    borderColor: activeRouteSends.length > 0 ? track.color : 'var(--border-subtle)',
                    color: activeRouteSends.length > 0 ? track.color : 'var(--text-muted)',
                    backgroundColor: isRouteOpen ? 'var(--bg-elevated)' : 'transparent',
                  }}
                  title="Send post-fader signal to other tracks"
                >
                  {activeRouteSends.length > 0 ? `To Tracks (${activeRouteSends.length})` : '+ Track Send'}
                </button>

                {isRouteOpen && (
                  <div
                    className="w-full max-h-20 overflow-y-auto space-y-1 pt-1 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {outputCandidates.length === 0 ? (
                      <div className="text-[8.5px] text-center" style={{ color: 'var(--text-muted)' }}>
                        No available targets
                      </div>
                    ) : (
                      outputCandidates.map((cand) => {
                        const route = (track.trackSendRoutes || []).find((r) => r.targetTrackId === cand.id);
                        const on = Boolean(route?.enabled);
                        const amt = route?.amount ?? 0.5;
                        return (
                          <div key={cand.id} className="flex items-center gap-1 text-[8.5px]">
                            <button
                              onClick={() => toggleTrackRouteSend(track, cand.id)}
                              className="px-1 rounded border shrink-0 max-w-[44px] truncate cursor-pointer"
                              style={{
                                backgroundColor: on ? cand.color : 'transparent',
                                borderColor: on ? cand.color : 'var(--border-subtle)',
                                color: on ? '#fff' : 'var(--text-muted)',
                              }}
                              title={`Send to ${cand.name}`}
                            >
                              {cand.name}
                            </button>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.02}
                              value={amt}
                              onChange={(e) => setTrackRouteAmount(track, cand.id, parseFloat(e.target.value))}
                              className="daw-slider flex-1 min-w-0"
                              style={{ opacity: on ? 1 : 0.35 }}
                            />
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Integrated Ableton-style Meter-Fader + Editable Bottom dB Pill */}
              <div className="flex flex-col items-center flex-1 min-h-[78px] w-full my-1">
                <MeterFader
                  source={{ kind: 'track', trackId: track.id, muted: track.muted }}
                  value={track.volume}
                  mode={isStereo ? 'stereo' : 'mono'}
                  color={track.color}
                  muted={track.muted}
                  ariaLabel={`${track.name} volume`}
                  onChange={(volume) => onUpdateTrack(track.id, { volume })}
                  onClearMute={() => onUpdateTrack(track.id, { muted: false })}
                />
              </div>

              {/* M/S buttons */}
              <div className="flex items-center gap-1 w-full">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateTrack(track.id, { muted: !track.muted });
                  }}
                  className="flex-1 py-0.5 rounded-[3px] text-[10px] font-bold border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: track.muted ? 'var(--mute-color)' : 'var(--bg-sunken)',
                    borderColor: track.muted ? 'var(--mute-color)' : 'var(--border-subtle)',
                    color: track.muted ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  M
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateTrack(track.id, { solo: !track.solo });
                  }}
                  className="flex-1 py-0.5 rounded-[3px] text-[10px] font-bold border cursor-pointer transition-colors"
                  style={{
                    backgroundColor: track.solo ? 'var(--solo-color)' : 'var(--bg-sunken)',
                    borderColor: track.solo ? 'var(--solo-color)' : 'var(--border-subtle)',
                    color: track.solo ? '#161412' : 'var(--text-secondary)',
                  }}
                >
                  S
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Separated FX Send Return Buses (Reverb Stereo & Delay Mono) */}
      <div
        className="shrink-0 flex gap-2 p-2.5 border-l"
        style={{
          backgroundColor: 'var(--bg-sunken)',
          borderColor: 'var(--border-strong)',
        }}
      >
        {/* Reverb Return Strip (Stereo IR) */}
        <div
          className="relative flex flex-col items-center justify-between w-[92px] h-full rounded-md border overflow-hidden p-2 pt-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            className="absolute top-0 left-0 right-0 h-[2px]"
            style={{ backgroundColor: '#8b7be8', opacity: sends.reverb.enabled ? 1 : 0.3 }}
          />
          <div className="flex flex-col items-center gap-1 w-full">
            <span
              className="text-[9px] font-semibold uppercase tracking-[0.12em]"
              style={{ color: 'var(--text-primary)' }}
            >
              Reverb
            </span>
            <button
              onClick={() =>
                onUpdateSends({ reverb: { ...sends.reverb, enabled: !sends.reverb.enabled } })
              }
              className="w-full py-0.5 rounded-[3px] border text-[9px] font-semibold tracking-wider cursor-pointer transition-colors"
              style={{
                backgroundColor: sends.reverb.enabled ? 'rgba(139,123,232,0.18)' : 'var(--bg-sunken)',
                borderColor: sends.reverb.enabled ? '#8b7be8' : 'var(--border-subtle)',
                color: sends.reverb.enabled ? '#a99bf5' : 'var(--text-muted)',
              }}
            >
              {sends.reverb.enabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="my-0.5">
            <Knob
              label="Decay"
              value={sends.reverb.decay}
              min={0.6}
              max={4.0}
              step={0.1}
              defaultValue={2.4}
              size={25}
              color="#8b7be8"
              formatValue={(v) => `${v.toFixed(1)}s`}
              onChange={(decay) => onUpdateSends({ reverb: { ...sends.reverb, decay } })}
            />
          </div>

          <div className="flex flex-col items-center flex-1 min-h-[78px] w-full my-1">
            <MeterFader
              source={{ kind: 'send-reverb', enabled: sends.reverb.enabled }}
              value={sends.reverb.level}
              defaultValue={0.72}
              mode="stereo"
              color="#8b7be8"
              disabled={!sends.reverb.enabled}
              offLabel={sends.reverb.enabled ? undefined : 'OFF'}
              ariaLabel="Reverb return volume"
              onChange={(level) => onUpdateSends({ reverb: { ...sends.reverb, level } })}
            />
          </div>
        </div>

        {/* Delay Return Strip (Mono Delay Line) */}
        <div
          className="relative flex flex-col items-center justify-between w-[96px] h-full rounded-md border overflow-hidden p-2 pt-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            className="absolute top-0 left-0 right-0 h-[2px]"
            style={{ backgroundColor: '#32a8c2', opacity: sends.delay.enabled ? 1 : 0.3 }}
          />
          <div className="flex flex-col items-center gap-1 w-full">
            <span
              className="text-[9px] font-semibold uppercase tracking-[0.12em]"
              style={{ color: 'var(--text-primary)' }}
            >
              Delay
            </span>
            <button
              onClick={() =>
                onUpdateSends({ delay: { ...sends.delay, enabled: !sends.delay.enabled } })
              }
              className="w-full py-0.5 rounded-[3px] border text-[9px] font-semibold tracking-wider cursor-pointer transition-colors"
              style={{
                backgroundColor: sends.delay.enabled ? 'rgba(50,168,194,0.18)' : 'var(--bg-sunken)',
                borderColor: sends.delay.enabled ? '#32a8c2' : 'var(--border-subtle)',
                color: sends.delay.enabled ? '#57c6df' : 'var(--text-muted)',
              }}
            >
              {sends.delay.enabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-center gap-1.5 my-0.5">
            <Knob
              label="Time"
              value={sends.delay.time}
              min={0.08}
              max={0.9}
              step={0.01}
              defaultValue={0.375}
              size={24}
              color="#32a8c2"
              formatValue={(v) => `${Math.round(v * 1000)}`}
              onChange={(time) => onUpdateSends({ delay: { ...sends.delay, time } })}
            />
            <Knob
              label="Fdbk"
              value={sends.delay.feedback}
              min={0}
              max={0.82}
              step={0.01}
              defaultValue={0.38}
              size={24}
              color="#32a8c2"
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={(feedback) => onUpdateSends({ delay: { ...sends.delay, feedback } })}
            />
          </div>

          <div className="flex flex-col items-center flex-1 min-h-[78px] w-full my-1">
            <MeterFader
              source={{ kind: 'send-delay', enabled: sends.delay.enabled }}
              value={sends.delay.level}
              defaultValue={0.65}
              mode="mono"
              color="#32a8c2"
              disabled={!sends.delay.enabled}
              offLabel={sends.delay.enabled ? undefined : 'OFF'}
              ariaLabel="Delay return volume"
              onChange={(level) => onUpdateSends({ delay: { ...sends.delay, level } })}
            />
          </div>
        </div>
      </div>

      {/* Dedicated Separate Master Out Control Section (Stereo) */}
      <div
        className="shrink-0 flex p-2.5 border-l"
        style={{
          backgroundColor: 'var(--bg-sunken)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div
          className="relative flex flex-col items-center justify-between w-[112px] h-full rounded-md border overflow-hidden p-2 pt-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          {/* Top accent bar distinguishing Master Bus */}
          <div
            className="absolute top-0 left-0 right-0 h-[2px]"
            style={{ backgroundColor: 'var(--accent)' }}
          />

          {/* Header */}
          <div className="flex flex-col items-center gap-1 w-full">
            <span
              className="text-[10px] font-semibold uppercase tracking-[0.14em]"
              style={{ color: 'var(--text-primary)' }}
            >
              Master
            </span>
            <button
              onClick={() => onOpenFx('master')}
              className="w-full py-0.5 rounded-[3px] border text-[10px] font-medium tracking-wide hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              style={{
                borderColor: masterFxCount > 0 ? 'var(--accent)' : 'var(--border-subtle)',
                color: masterFxCount > 0 ? 'var(--accent)' : 'var(--text-muted)',
                backgroundColor: 'var(--bg-sunken)',
              }}
            >
              FX{masterFxCount > 0 ? ` · ${masterFxCount}` : ''}
            </button>
          </div>

          {/* Integrated Ableton-style Master Stereo Meter-Fader + Editable Bottom dB Pill */}
          <div className="flex flex-col items-center flex-1 min-h-[86px] w-full my-1.5">
            <MeterFader
              source={{ kind: 'master', muted: masterMuted }}
              value={masterMuted ? 0 : project.master.volume}
              mode="stereo"
              color="var(--accent)"
              muted={masterMuted}
              useAccentLow
              ariaLabel="Master output volume"
              onChange={(volume) => {
                if (masterMuted && volume > 0) onToggleMasterMute();
                onUpdateMaster({ volume });
              }}
              onClearMute={() => {
                if (masterMuted) onToggleMasterMute();
              }}
            />
          </div>

          {/* Master Mute */}
          <button
            onClick={onToggleMasterMute}
            className="w-full py-0.5 rounded-[3px] text-[10px] font-bold tracking-wide border cursor-pointer transition-colors"
            style={{
              backgroundColor: masterMuted ? 'var(--mute-color)' : 'var(--bg-sunken)',
              borderColor: masterMuted ? 'var(--mute-color)' : 'var(--border-subtle)',
              color: masterMuted ? '#fff' : 'var(--text-secondary)',
            }}
          >
            {masterMuted ? 'MUTED' : 'MUTE'}
          </button>
        </div>
      </div>
    </div>
  );
};
