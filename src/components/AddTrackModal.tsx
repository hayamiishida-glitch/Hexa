import React, { useEffect } from 'react';
import { AudioWaveform, Drum, Layers, Music, X } from 'lucide-react';
import { InstrumentKind, TrackType } from '../types/daw';

interface AddTrackModalProps {
  open: boolean;
  onClose: () => void;
  onCreateTrack: (type: TrackType, instrument?: InstrumentKind) => void;
  onCreateGroupTrack?: () => void;
}

export const AddTrackModal: React.FC<AddTrackModalProps> = ({
  open,
  onClose,
  onCreateTrack,
  onCreateGroupTrack,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(5, 8, 12, 0.72)' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-track-title"
    >
      <div
        className="w-full max-w-md rounded-xl border p-4 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: '0 22px 48px rgba(0, 0, 0, 0.55)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3.5">
          <div>
            <h2
              id="add-track-title"
              className="text-[14px] font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              Create New Track
            </h2>
            <p className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Choose whether you want an Audio track or a MIDI instrument track.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              onCreateTrack('audio');
              onClose();
            }}
            className="flex flex-col items-start gap-2 p-3.5 rounded-lg border text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'rgba(224, 106, 90, 0.42)',
            }}
          >
            <div
              className="w-8 h-8 rounded-md flex items-center justify-center"
              style={{ backgroundColor: 'rgba(224, 106, 90, 0.16)', color: '#e06a5a' }}
            >
              <AudioWaveform size={17} />
            </div>
            <div>
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                Audio Track
              </div>
              <div className="text-[10.5px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Record microphones, import WAV/MP3 clips, and insert FX plugins.
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCreateTrack('midi', 'poly-synth');
              onClose();
            }}
            className="flex flex-col items-start gap-2 p-3.5 rounded-lg border text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'color-mix(in srgb, var(--accent) 48%, transparent)',
            }}
          >
            <div
              className="w-8 h-8 rounded-md flex items-center justify-center"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Music size={17} />
            </div>
            <div>
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                MIDI Track
              </div>
              <div className="text-[10.5px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Host instrument VSTs, play built-in synths, and sequence MIDI notes.
              </div>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-2 mt-2.5 pt-2.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            onClick={() => {
              onCreateTrack('drum', 'drum-kit');
              onClose();
            }}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Drum size={13} style={{ color: '#e09f3e' }} />
            <span>Drum Kit</span>
          </button>
          {onCreateGroupTrack && (
            <button
              type="button"
              onClick={() => {
                onCreateGroupTrack();
                onClose();
              }}
              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <Layers size={13} style={{ color: '#8b7be8' }} />
              <span>Group Bus</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
