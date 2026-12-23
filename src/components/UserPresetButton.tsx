import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Plus, Trash2, Check } from 'lucide-react';
import { deleteCustomPreset, listCustomPresets, saveCustomPreset } from '../utils/storage';
import { uid } from '../utils/music';

interface UserPresetButtonProps<T> {
  scope: 'instrument' | 'effect';
  category: string;
  label?: string;
  accent?: string;
  compact?: boolean;
  getCurrentData: () => T;
  onLoadData: (data: T, name: string) => void;
  onNotify?: (msg: string) => void;
}

export function UserPresetButton<T>({
  scope,
  category,
  label = 'Presets',
  accent = 'var(--accent)',
  compact = false,
  getCurrentData,
  onLoadData,
  onNotify,
}: UserPresetButtonProps<T>) {
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<HexaCustomPresetEntry[]>([]);
  const [nameDraft, setNameDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement | null>(null);

  const refresh = useCallback(async () => {
    const items = await listCustomPresets(scope, category);
    setPresets(items);
  }, [scope, category]);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const updatePos = () => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const panelW = 248;
      const left = Math.max(8, Math.min(window.innerWidth - panelW - 8, rect.right - panelW));
      const estH = 260;
      const top =
        rect.top > estH + 16 ? Math.max(8, rect.top - estH - 6) : Math.min(window.innerHeight - estH - 8, rect.bottom + 6);
      setPos({ top, left });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [open, refresh]);

  const handleSave = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const entry: HexaCustomPresetEntry = {
        id: uid('preset'),
        name: trimmed,
        scope,
        category,
        data: getCurrentData(),
        createdAt: Date.now(),
      };
      const res = await saveCustomPreset(entry);
      if (res.ok) {
        setNameDraft('');
        setSavedFlash(true);
        setTimeout(() => setSavedFlash(false), 1200);
        await refresh();
        onNotify?.(`Saved preset "${trimmed}"`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (entry: HexaCustomPresetEntry) => {
    await deleteCustomPreset(entry.id, entry.scope);
    await refresh();
    onNotify?.(`Deleted preset "${entry.name}"`);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={`Save or load custom ${category} presets`}
        className={`flex items-center gap-1 rounded border cursor-pointer transition-colors hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0 ${
          compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-1 text-[10.5px]'
        } font-medium`}
        style={{
          backgroundColor: open ? `color-mix(in srgb, ${accent} 18%, var(--bg-sunken))` : 'var(--bg-sunken)',
          borderColor: open ? accent : 'var(--border-subtle)',
          color: open ? 'var(--text-primary)' : 'var(--text-secondary)',
        }}
      >
        <Bookmark size={compact ? 10 : 11} style={{ color: open || savedFlash ? accent : undefined }} />
        <span>{savedFlash ? 'Saved' : label}</span>
      </button>

      {open &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[160]"
              onClick={() => setOpen(false)}
              onContextMenu={(e) => {
                e.preventDefault();
                setOpen(false);
              }}
            />
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed z-[170] w-[248px] rounded-lg border p-2.5 shadow-2xl select-none space-y-2.5"
              style={{
                top: pos.top,
                left: pos.left,
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                boxShadow: '0 18px 44px rgba(0, 0, 0, 0.55)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Custom Presets
                </span>
                <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  {presets.length} saved
                </span>
              </div>

              {/* Save new preset */}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSave();
                    if (e.key === 'Escape') setOpen(false);
                  }}
                  placeholder="Preset name…"
                  className="flex-1 min-w-0 rounded border px-2 py-1 text-[11.5px] outline-none"
                  style={{
                    backgroundColor: 'var(--bg-sunken)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={!nameDraft.trim() || saving}
                  onClick={() => void handleSave()}
                  className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold cursor-pointer disabled:opacity-45 shrink-0"
                  style={{
                    backgroundColor: accent,
                    color: '#0c1116',
                  }}
                >
                  {savedFlash ? <Check size={11} /> : <Plus size={11} />}
                  <span>Save</span>
                </button>
              </div>

              {/* Preset list */}
              <div
                className="max-h-40 overflow-y-auto rounded border divide-y"
                style={{
                  backgroundColor: 'var(--bg-sunken)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {presets.length === 0 ? (
                  <div className="px-2.5 py-4 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    No saved presets yet. Save your current settings to reuse them in any project.
                  </div>
                ) : (
                  presets.map((entry) => (
                    <div
                      key={entry.id}
                      className="group flex items-center justify-between gap-1.5 px-2 py-1.5 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onLoadData(entry.data as T, entry.name);
                          onNotify?.(`Loaded preset "${entry.name}"`);
                          setOpen(false);
                        }}
                        className="flex-1 min-w-0 text-left text-[11.5px] font-medium truncate cursor-pointer"
                        style={{ color: 'var(--text-primary)' }}
                        title={`Load "${entry.name}"`}
                      >
                        {entry.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(entry)}
                        className="p-0.5 rounded opacity-40 group-hover:opacity-100 hover:bg-[rgba(239,75,83,0.16)] cursor-pointer shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                        title={`Delete "${entry.name}"`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>,
          document.body
        )}
    </>
  );
}
