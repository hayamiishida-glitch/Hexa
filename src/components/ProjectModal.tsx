import React, { useRef, useState } from 'react';
import { X, FilePlus2, PlayCircle, Save, FolderOpen, Loader2 } from 'lucide-react';
import { ProjectData } from '../types/daw';
import { exportDawProjectBlob, importDawProjectFile } from '../utils/dawproject';

interface ProjectModalProps {
  project: ProjectData;
  onSaveToLibrary?: () => Promise<void>;
  onNewBlank: () => void;
  onLoadStarter: () => void;
  onImportJson: (project: ProjectData) => void;
  onClose: () => void;
}

export const ProjectModal: React.FC<ProjectModalProps> = ({
  project,
  onSaveToLibrary,
  onNewBlank,
  onLoadStarter,
  onImportJson,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState<'save' | 'library' | 'load' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSaveDawProject = async () => {
    setBusy('save');
    setErrorMsg(null);
    try {
      const blob = await exportDawProjectBlob(project);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'hexa-project';
      a.href = url;
      a.download = `${safeName}.dawproject`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch {
      setErrorMsg('Could not package .dawproject archive. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const handleLoadFile = async (file: File) => {
    setBusy('load');
    setErrorMsg(null);
    try {
      const loaded = await importDawProjectFile(file);
      onImportJson(loaded);
      onClose();
    } catch {
      setErrorMsg('Could not open file. Choose a valid .dawproject or .json session.');
    } finally {
      setBusy(null);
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
            Project Session
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} />
          </button>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept=".dawproject,.json,application/zip,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleLoadFile(f);
            e.target.value = '';
          }}
        />

        <div className="p-4 space-y-2">
          <div className="text-[11px] pb-1" style={{ color: 'var(--text-muted)' }}>
            Saves as open standard <span className="font-mono">.dawproject</span> (XML + embedded audio, key markers, and automation). Also opens legacy <span className="font-mono">.json</span> files.
          </div>

          {errorMsg && (
            <div
              className="px-3 py-2 rounded border text-[11.5px]"
              style={{
                backgroundColor: 'rgba(239, 75, 83, 0.12)',
                borderColor: 'rgba(239, 75, 83, 0.45)',
                color: '#f28b90',
              }}
            >
              {errorMsg}
            </div>
          )}

          {onSaveToLibrary && (
            <button
              onClick={async () => {
                setBusy('library');
                setErrorMsg(null);
                try {
                  await onSaveToLibrary();
                  onClose();
                } catch {
                  setErrorMsg('Could not save project to Hexa Studio folder.');
                } finally {
                  setBusy(null);
                }
              }}
              disabled={busy !== null}
              className="flex items-center gap-2.5 w-full px-3 py-2.5 rounded-md border text-[13px] font-medium hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-60"
              style={{
                backgroundColor: 'var(--accent)',
                borderColor: 'var(--accent)',
                color: 'var(--accent-contrast)',
              }}
            >
              {busy === 'library' ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Save size={15} />
              )}
              <span>Save to Hexa Studio Folder</span>
            </button>
          )}

          <button
            onClick={handleSaveDawProject}
            disabled={busy !== null}
            className="flex items-center gap-2.5 w-full px-3 py-2.5 rounded-md border text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {busy === 'save' ? (
              <Loader2 size={15} className="animate-spin" style={{ color: 'var(--accent)' }} />
            ) : (
              <Save size={15} style={{ color: 'var(--accent)' }} />
            )}
            <span>Export Project (.dawproject)</span>
          </button>

          <button
            onClick={() => inputRef.current?.click()}
            disabled={busy !== null}
            className="flex items-center gap-2.5 w-full px-3 py-2.5 rounded-md border text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {busy === 'load' ? (
              <Loader2 size={15} className="animate-spin" style={{ color: 'var(--text-secondary)' }} />
            ) : (
              <FolderOpen size={15} style={{ color: 'var(--text-secondary)' }} />
            )}
            <span>Open Project (.dawproject / .json)</span>
          </button>

          <div className="my-2 border-t" style={{ borderColor: 'var(--border-subtle)' }} />

          <button
            onClick={() => {
              onNewBlank();
              onClose();
            }}
            className="flex items-center gap-2.5 w-full px-3 py-2.5 rounded-md border text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <FilePlus2 size={15} style={{ color: 'var(--text-secondary)' }} />
            <span>New Blank Project</span>
          </button>

          <button
            onClick={() => {
              onLoadStarter();
              onClose();
            }}
            className="flex items-center gap-2.5 w-full px-3 py-2.5 rounded-md border text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <PlayCircle size={15} style={{ color: 'var(--text-secondary)' }} />
            <span>Load Starter Demo</span>
          </button>
        </div>
      </div>
    </div>
  );
};
