import React, { useState } from 'react';
import { X, Download, Loader2 } from 'lucide-react';
import { ProjectData } from '../types/daw';
import { beatsToSeconds, formatTimeMMSS } from '../utils/music';
import { audioEngine } from '../audio/engine';

interface ExportModalProps {
  project: ProjectData;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ project, onClose }) => {
  const [scope, setScope] = useState<'loop' | 'song'>(project.loopEnabled ? 'loop' : 'song');
  const [exporting, setExporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const beatsPerBar = project.timeSignature[0];
  const lastClipEnd = project.tracks.reduce((max, t) => {
    const end = t.clips.reduce((cm, c) => Math.max(cm, c.startBeat + c.durationBeats), 0);
    return Math.max(max, end);
  }, beatsPerBar * 4);

  const rangeStart = scope === 'loop' ? project.loopStartBeat : 0;
  const rangeEnd = scope === 'loop' ? project.loopEndBeat : Math.max(beatsPerBar * 4, lastClipEnd);
  const durationSec = beatsToSeconds(Math.max(1, rangeEnd - rangeStart), project.bpm);

  const handleExport = async () => {
    setExporting(true);
    setStatusMsg('Rendering stereo WAV mixdown...');
    try {
      const wavBlob = await audioEngine.exportProjectToWav(project, rangeStart, rangeEnd);
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'hexa-mix';
      a.href = url;
      a.download = `${safeName}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatusMsg(`Exported ${(wavBlob.size / (1024 * 1024)).toFixed(2)} MB WAV file.`);
    } catch {
      setStatusMsg('Export failed. Check audio clips and try again.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-lg border shadow-xl overflow-hidden"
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
            Export Mixdown (WAV)
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="space-y-2">
            <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              Export Range
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setScope('loop')}
                className="p-2.5 rounded-md border text-left cursor-pointer"
                style={{
                  backgroundColor: scope === 'loop' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  borderColor: scope === 'loop' ? 'var(--accent)' : 'var(--border-subtle)',
                }}
              >
                <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Loop Region
                </div>
                <div className="font-mono text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Beats {project.loopStartBeat + 1}–{project.loopEndBeat}
                </div>
              </button>
              <button
                onClick={() => setScope('song')}
                className="p-2.5 rounded-md border text-left cursor-pointer"
                style={{
                  backgroundColor: scope === 'song' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  borderColor: scope === 'song' ? 'var(--accent)' : 'var(--border-subtle)',
                }}
              >
                <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Full Song
                </div>
                <div className="font-mono text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {Math.ceil(lastClipEnd / beatsPerBar)} bars
                </div>
              </button>
            </div>
          </div>

          <div
            className="flex items-center justify-between text-[12px] px-3 py-2 rounded-md border font-mono"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <span>Stereo · 44.1 kHz · 16-bit PCM</span>
            <span>{formatTimeMMSS(durationSec)}</span>
          </div>

          {statusMsg && (
            <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {statusMsg}
            </div>
          )}
        </div>

        <div
          className="flex items-center justify-end gap-2 px-4 py-3 border-t"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-[12px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            Close
          </button>
          <button
            onClick={handleExport}
            disabled={exporting}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            <span>{exporting ? 'Rendering...' : 'Download WAV'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
