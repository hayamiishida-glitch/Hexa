import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  X,
  Download,
  FolderOpen,
  Package,
  Upload,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { HexaSampleItem } from '../types/daw';
import { uid } from '../utils/music';
import { audioEngine } from '../audio/engine';

interface DrumPackModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSamplesAdded: (items: HexaSampleItem[]) => void;
  onNotify?: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

const AUDIO_EXT_RE = /\.(wav|mp3|ogg|flac|aac|m4a|aiff|aif|webm|opus)$/i;

export const DrumPackModal: React.FC<DrumPackModalProps> = ({
  isOpen,
  onClose,
  onSamplesAdded,
  onNotify,
}) => {
  const [packUrl, setPackUrl] = useState('');
  const [packName, setPackName] = useState('');
  const [packsDir, setPacksDir] = useState<string>('');
  const [installedPacks, setInstalledPacks] = useState<HexaInstalledPack[]>([]);
  const [progress, setProgress] = useState<HexaPackProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  const isDesktop = Boolean(window.hexaPacks);

  const refreshPacks = async () => {
    if (!window.hexaPacks) return;
    try {
      const [dir, list] = await Promise.all([
        window.hexaPacks.getPacksDir(),
        window.hexaPacks.listInstalledPacks(),
      ]);
      setPacksDir(dir || '');
      setInstalledPacks(Array.isArray(list) ? list : []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    void refreshPacks();
  }, [isOpen]);

  useEffect(() => {
    if (!window.hexaPacks?.onProgress) return;
    const unsub = window.hexaPacks.onProgress((p) => {
      setProgress(p);
      if (p.stage === 'error') {
        setErrorMsg(p.message);
        setBusy(false);
      } else if (p.stage === 'canceled') {
        setBusy(false);
      }
    });
    return () => unsub();
  }, []);

  if (!isOpen) return null;

  const registerInstalledSamples = (
    files: Array<{ filePath: string; name: string }>,
    label: string
  ) => {
    const normalized: HexaSampleItem[] = files.map((f) => {
      const id = uid('smp');
      return {
        id,
        name: f.name,
        category: 'Drums',
        source: 'user',
        audioId: id,
        filePath: f.filePath,
        durationSec: 0,
        missing: false,
        addedAt: Date.now(),
      };
    });
    onSamplesAdded(normalized);
    setSuccessMsg(`Installed "${label}" with ${normalized.length} drum samples.`);
    onNotify?.(`Added ${normalized.length} samples from "${label}"`);
  };

  const handleDownloadFromUrl = async () => {
    const url = packUrl.trim();
    if (!url) {
      setErrorMsg('Enter an HTTPS link to a .zip drum pack.');
      return;
    }
    if (!window.hexaPacks) {
      setErrorMsg('Direct large pack streaming requires the Hexa desktop app. Use "Import Local Pack (.zip)" below in browser mode.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setProgress({
      stage: 'downloading',
      packName: packName.trim() || 'Drum Pack',
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 0,
      message: 'Connecting…',
    });

    try {
      const res = await window.hexaPacks.downloadFromUrl(url, packName.trim() || undefined);
      if (res.ok && res.samples) {
        registerInstalledSamples(res.samples, res.packName || packName.trim() || 'Drum Pack');
        setPackUrl('');
        setPackName('');
        await refreshPacks();
      } else if (!res.canceled) {
        setErrorMsg(res.error || 'Could not download drum pack.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportLocalZipDesktop = async () => {
    if (!window.hexaPacks) {
      zipInputRef.current?.click();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await window.hexaPacks.importLocalZip();
      if (res.ok && res.samples) {
        registerInstalledSamples(res.samples, res.packName || 'Imported Pack');
        await refreshPacks();
      } else if (!res.canceled) {
        setErrorMsg(res.error || 'Could not import pack archive.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportLocalZipWeb = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setProgress({
      stage: 'extracting',
      packName: file.name.replace(/\.zip$/i, ''),
      bytesDownloaded: 0,
      totalBytes: file.size,
      percent: 50,
      message: `Unpacking "${file.name}"…`,
    });
    try {
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter(
        (entry) =>
          !entry.dir &&
          !entry.name.startsWith('__MACOSX/') &&
          !entry.name.split('/').some((seg) => seg.startsWith('.') || seg === '..') &&
          AUDIO_EXT_RE.test(entry.name)
      );
      if (entries.length === 0) {
        setErrorMsg('No supported audio files were found in that .zip archive.');
        return;
      }
      const added: HexaSampleItem[] = [];
      for (let i = 0; i < Math.min(entries.length, 250); i++) {
        const entry = entries[i];
        const bytes = await entry.async('uint8array');
        const id = uid('smp');
        const loaded = await audioEngine.loadAudioBytes(bytes, { audioId: id });
        const baseName =
          entry.name
            .split('/')
            .pop()
            ?.replace(/\.[^.]+$/, '')
            .replace(/[_-]+/g, ' ')
            .trim() || `Sample ${i + 1}`;
        added.push({
          id,
          name: baseName,
          category: 'Drums',
          source: 'user',
          audioId: id,
          durationSec: loaded.durationSec,
          missing: false,
          addedAt: Date.now(),
        });
      }
      onSamplesAdded(added);
      setSuccessMsg(`Imported ${added.length} drum samples from "${file.name}".`);
      onNotify?.(`Imported ${added.length} samples`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to unpack .zip file.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[140] flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.62)' }}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3.5 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5">
            <Package size={17} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="text-[14px] font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
                Drum Packs & Expansion Library
              </h2>
              <p className="text-[11px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Download large expansion packs (1 GB+) or import local .zip kits
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close Drum Packs"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Built-in note */}
          <div
            className="rounded-lg border px-3.5 py-2.5 text-[11.5px] leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            Hexa includes <strong style={{ color: 'var(--text-primary)' }}>60+ built-in studio drum samples</strong> across
            Trap 808, Boom Bap, Acoustic, Analog 909, Lo-Fi Vinyl, House/EDM, and Percussion kits right out of the box.
            Use the downloader below to stream full external <span className="font-mono">.zip</span> sample packs directly to disk.
          </div>

          {/* Download by URL */}
          <div className="space-y-2.5">
            <label className="block text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
              Download Pack from HTTPS URL
            </label>
            <input
              type="url"
              placeholder="https://github.com/org/repo/releases/download/.../drum-pack.zip"
              value={packUrl}
              disabled={busy}
              onChange={(e) => setPackUrl(e.target.value)}
              className="w-full h-9 px-3 rounded-md border text-[12px] outline-none font-mono"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Optional pack name (e.g. Hexa 1GB Drums)"
                value={packName}
                disabled={busy}
                onChange={(e) => setPackName(e.target.value)}
                className="flex-1 h-9 px-3 rounded-md border text-[12px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-sunken)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              {busy && isDesktop && progress?.stage === 'downloading' ? (
                <button
                  type="button"
                  onClick={() => {
                    void window.hexaPacks?.cancelDownload();
                  }}
                  className="h-9 px-4 rounded-md border text-[12px] font-medium cursor-pointer"
                  style={{
                    borderColor: 'rgba(224, 106, 90, 0.5)',
                    color: '#e06a5a',
                    backgroundColor: 'transparent',
                  }}
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void handleDownloadFromUrl();
                  }}
                  className="h-9 px-4 rounded-md text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                  }}
                >
                  <Download size={13} />
                  <span>Download</span>
                </button>
              )}
            </div>
          </div>

          {/* Live progress */}
          {busy && progress && (
            <div
              className="rounded-lg border p-3 space-y-1.5"
              style={{
                backgroundColor: 'var(--bg-sunken)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                  <RefreshCw size={12} className="animate-spin" style={{ color: 'var(--accent)' }} />
                  {progress.message}
                </span>
                {progress.totalBytes > 0 && (
                  <span className="font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    {progress.percent}% · {formatBytes(progress.bytesDownloaded)} / {formatBytes(progress.totalBytes)}
                  </span>
                )}
              </div>
              <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                <div
                  className="h-full transition-all duration-150"
                  style={{
                    width: `${progress.stage === 'downloading' ? Math.max(3, progress.percent) : 100}%`,
                    backgroundColor: 'var(--accent)',
                  }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
              style={{
                borderColor: 'rgba(224, 106, 90, 0.45)',
                backgroundColor: 'rgba(224, 106, 90, 0.08)',
                color: '#e06a5a',
              }}
            >
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
              style={{
                borderColor: 'rgba(52, 179, 126, 0.45)',
                backgroundColor: 'rgba(52, 179, 126, 0.08)',
                color: '#34b37e',
              }}
            >
              <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Local zip import + open folder */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void handleImportLocalZipDesktop();
              }}
              className="flex-1 h-9 px-3 rounded-md border text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <Upload size={13} />
              <span>Import Local Pack (.zip)</span>
            </button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportLocalZipWeb(file);
                e.target.value = '';
              }}
            />
            {isDesktop && (
              <button
                type="button"
                onClick={() => {
                  void window.hexaPacks?.openPacksFolder();
                }}
                className="h-9 px-3 rounded-md border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
                title={packsDir || 'Open Samples/Packs folder'}
              >
                <FolderOpen size={13} />
                <span>Open Folder</span>
              </button>
            )}
          </div>

          {/* Installed Packs List (Desktop) */}
          {isDesktop && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Installed Packs ({installedPacks.length})
                </span>
                {packsDir && (
                  <span className="text-[10px] font-mono truncate max-w-[260px]" style={{ color: 'var(--text-muted)' }}>
                    {packsDir}
                  </span>
                )}
              </div>
              {installedPacks.length === 0 ? (
                <div
                  className="rounded-lg border border-dashed py-4 text-center text-[11px]"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  No external packs installed yet
                </div>
              ) : (
                <div className="space-y-1.5">
                  {installedPacks.map((pack) => (
                    <div
                      key={pack.id}
                      className="flex items-center justify-between px-3 py-2 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <span className="text-[12px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {pack.name}
                      </span>
                      <span className="text-[10.5px] font-mono shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {pack.audioCount} files · {formatBytes(pack.totalBytes)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
