import React, { useMemo, useRef, useState } from 'react';
import {
  Music,
  Drum,
  AudioWaveform,
  Plus,
  Sliders,
  ChevronDown,
  Search,
  Building2,
  Layers,
  Play,
  Square,
  FolderSearch,
  AlertTriangle,
  Upload,
  Trash2,
  Settings2,
  Package,
} from 'lucide-react';
import { EffectSlotId, HexaSampleItem, InstrumentKind, SampleCategory, TrackType } from '../types/daw';
import { INSTRUMENT_LABELS, INSTRUMENT_PRESETS } from '../data/presets';
import { FloatingScrollbar } from './FloatingScrollbar';

export type { EffectSlotId };
type SidebarGroupMode = 'type' | 'manufacturer';
type SidebarTopTab = 'plugins' | 'samples';

interface SidebarEntry {
  id: string;
  label: string;
  sublabel: string;
  vstType: 'Instruments' | 'FX' | 'PC Instruments' | 'PC FX';
  manufacturer: string;
  productLine: string;
  entryKind: 'instrument' | 'drum' | 'fx' | 'external';
  instrumentKind?: InstrumentKind;
  presetIndex?: number;
  fxId?: EffectSlotId;
  externalPlugin?: HexaExternalPlugin;
  isExternalInstrument?: boolean;
  color: string;
}

const GROUP_STORAGE_KEY = 'hexa_sidebar_group_v1';
const SIDEBAR_TAB_KEY = 'hexa_sidebar_tab_v1';

const FX_CATALOG: Array<{
  fxId: EffectSlotId;
  label: string;
  sublabel: string;
  manufacturer: string;
  productLine: string;
  color: string;
}> = [
  { fxId: 'eq', label: 'Parametric EQ', sublabel: 'Tonal Shaping', manufacturer: 'HEXA', productLine: 'Tone', color: '#32a8c2' },
  { fxId: 'drive', label: 'Warm Drive', sublabel: 'Warm Saturation', manufacturer: 'HEXA', productLine: 'Dynamics', color: '#e09f3e' },
  { fxId: 'compressor', label: 'Compressor', sublabel: 'Dynamics Control', manufacturer: 'HEXA', productLine: 'Dynamics', color: '#34b37e' },
  { fxId: 'delay', label: 'Echo Delay', sublabel: 'Time-Based FX', manufacturer: 'HEXA', productLine: 'Space', color: '#5b8af0' },
  { fxId: 'reverb', label: 'Room Reverb', sublabel: 'Algorithmic Space', manufacturer: 'HEXA', productLine: 'Space', color: '#8b7be8' },
  { fxId: 'reverse', label: 'Reverse FX', sublabel: 'Backward Grain & Swell', manufacturer: 'HEXA', productLine: 'Time', color: '#d475a2' },
];

function getInstrumentLine(kind: InstrumentKind): { manufacturer: string; productLine: string } {
  switch (kind) {
    case 'poly-synth':
    case 'warm-pad':
    case 'bass-synth':
      return { manufacturer: 'HEXA', productLine: 'Synths' };
    case 'electric-piano':
      return { manufacturer: 'HEXA', productLine: 'Keys' };
    case 'drum-kit':
      return { manufacturer: 'HEXA', productLine: 'Drums' };
  }
}

interface BrowserPanelProps {
  onAddTrackWithPreset: (type: TrackType, kind: InstrumentKind, presetIndex: number) => void;
  onApplyPresetToSelected: (kind: InstrumentKind, presetIndex: number) => void;
  onOpenEffect?: (fxId: EffectSlotId) => void;
  selectedTrackType: TrackType | null;
  externalPlugins?: HexaExternalPlugin[];
  onLoadExternalPlugin?: (plugin: HexaExternalPlugin) => void;
  onOpenPluginPrefs?: () => void;
  samples?: HexaSampleItem[];
  onImportSampleFiles?: (files: FileList | File[]) => void;
  onPickDesktopSamples?: () => void;
  onRelocateSample?: (sampleId: string) => void;
  onRemoveUserSample?: (sampleId: string) => void;
  onInsertSampleToTimeline?: (sample: HexaSampleItem) => void;
  onPreviewSample?: (sample: HexaSampleItem) => void;
  onOpenDrumPacks?: () => void;
  onNotify?: (msg: string) => void;
}

export const BrowserPanel: React.FC<BrowserPanelProps> = ({
  onAddTrackWithPreset,
  onApplyPresetToSelected,
  onOpenEffect,
  selectedTrackType,
  externalPlugins = [],
  onLoadExternalPlugin,
  onOpenPluginPrefs,
  samples = [],
  onImportSampleFiles,
  onPickDesktopSamples,
  onRelocateSample,
  onRemoveUserSample,
  onInsertSampleToTimeline,
  onPreviewSample,
  onOpenDrumPacks,
  onNotify,
}) => {
  const [topTab, setTopTab] = useState<SidebarTopTab>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_TAB_KEY);
      if (saved === 'plugins' || saved === 'samples') return saved;
    } catch {
      // ignore
    }
    return 'plugins';
  });
  const [groupMode, setGroupMode] = useState<SidebarGroupMode>(() => {
    try {
      const saved = localStorage.getItem(GROUP_STORAGE_KEY);
      if (saved === 'type' || saved === 'manufacturer') return saved;
    } catch {
      // ignore storage errors
    }
    return 'type';
  });
  const [query, setQuery] = useState('');
  const [sampleCatFilter, setSampleCatFilter] = useState<'All' | SampleCategory>('All');
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [isSampleDropActive, setIsSampleDropActive] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedMakers, setExpandedMakers] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const changeTopTab = (next: SidebarTopTab) => {
    setTopTab(next);
    try {
      localStorage.setItem(SIDEBAR_TAB_KEY, next);
    } catch {
      // ignore
    }
  };

  const changeGroupMode = (mode: SidebarGroupMode) => {
    setGroupMode(mode);
    setCollapsedGroups({});
    try {
      localStorage.setItem(GROUP_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  };

  const toggleGroup = (name: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const toggleMaker = (maker: string) => {
    setExpandedMakers((prev) => ({ ...prev, [maker]: !prev[maker] }));
  };

  const catalog = useMemo<SidebarEntry[]>(() => {
    const entries: SidebarEntry[] = [];
    const synthKinds: InstrumentKind[] = ['poly-synth', 'electric-piano', 'bass-synth', 'warm-pad'];
    for (const kind of synthKinds) {
      const info = getInstrumentLine(kind);
      INSTRUMENT_PRESETS[kind].forEach((preset, idx) => {
        entries.push({
          id: `${kind}_${idx}`,
          label: preset.presetName,
          sublabel: INSTRUMENT_LABELS[kind],
          vstType: 'Instruments',
          manufacturer: info.manufacturer,
          productLine: info.productLine,
          entryKind: 'instrument',
          instrumentKind: kind,
          presetIndex: idx,
          color: 'var(--accent)',
        });
      });
    }
    const drumInfo = getInstrumentLine('drum-kit');
    INSTRUMENT_PRESETS['drum-kit'].forEach((preset, idx) => {
      entries.push({
        id: `drum_${idx}`,
        label: preset.presetName,
        sublabel: 'Drum Kit',
        vstType: 'Instruments',
        manufacturer: drumInfo.manufacturer,
        productLine: drumInfo.productLine,
        entryKind: 'drum',
        instrumentKind: 'drum-kit',
        presetIndex: idx,
        color: '#e09f3e',
      });
    });
    for (const fx of FX_CATALOG) {
      entries.push({
        id: `fx_${fx.fxId}`,
        label: fx.label,
        sublabel: fx.sublabel,
        vstType: 'FX',
        manufacturer: fx.manufacturer,
        productLine: fx.productLine,
        entryKind: 'fx',
        fxId: fx.fxId,
        color: fx.color,
      });
    }
    for (const ext of externalPlugins) {
      if (!ext.enabled) continue;
      const isInst = Boolean(ext.isInstrument);
      entries.push({
        id: ext.id,
        label: ext.name,
        sublabel: `${isInst ? 'Instrument' : 'FX'} · ${ext.format}`,
        vstType: isInst ? 'PC Instruments' : 'PC FX',
        manufacturer: ext.vendor || 'External VST',
        productLine: isInst ? 'Instruments' : 'FX',
        entryKind: 'external',
        externalPlugin: ext,
        isExternalInstrument: isInst,
        color: isInst ? 'var(--accent)' : '#32a8c2',
      });
    }
    return entries;
  }, [externalPlugins]);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.sublabel.toLowerCase().includes(q) ||
        item.manufacturer.toLowerCase().includes(q) ||
        item.productLine.toLowerCase().includes(q) ||
        item.vstType.toLowerCase().includes(q) ||
        (item.entryKind === 'external' &&
          ((item.isExternalInstrument ? 'vsti instrument' : 'vst fx effect').includes(q)))
    );
  }, [catalog, query]);

  const groupedByType = useMemo(() => {
    const map = new Map<string, SidebarEntry[]>();
    for (const item of filteredCatalog) {
      const list = map.get(item.vstType) ?? [];
      list.push(item);
      map.set(item.vstType, list);
    }
    const order = ['Instruments', 'FX', 'PC Instruments', 'PC FX'];
    return [...map.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [filteredCatalog]);

  const groupedByMaker = useMemo(() => {
    const lineOrder = ['Synths', 'Keys', 'Drums', 'Instruments', 'Tone', 'Dynamics', 'Space', 'Time', 'FX', 'VST3', 'VST2', 'AU', 'AAX'];
    const makerMap = new Map<string, Map<string, SidebarEntry[]>>();
    for (const item of filteredCatalog) {
      let lineMap = makerMap.get(item.manufacturer);
      if (!lineMap) {
        lineMap = new Map<string, SidebarEntry[]>();
        makerMap.set(item.manufacturer, lineMap);
      }
      const list = lineMap.get(item.productLine) ?? [];
      list.push(item);
      lineMap.set(item.productLine, list);
    }

    return [...makerMap.entries()]
      .sort((a, b) => {
        if (a[0] === 'HEXA' && b[0] !== 'HEXA') return -1;
        if (b[0] === 'HEXA' && a[0] !== 'HEXA') return 1;
        return a[0].localeCompare(b[0]);
      })
      .map(([maker, lineMap]) => {
        const lines = [...lineMap.entries()].sort((a, b) => {
          const ia = lineOrder.indexOf(a[0]);
          const ib = lineOrder.indexOf(b[0]);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a[0].localeCompare(b[0]);
        });
        const total = lines.reduce((sum, [, items]) => sum + items.length, 0);
        return { maker, lines, total };
      });
  }, [filteredCatalog]);

  const filteredSamples = useMemo(() => {
    const q = query.trim().toLowerCase();
    return samples.filter((s) => {
      if (sampleCatFilter !== 'All' && s.category !== sampleCatFilter) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q);
    });
  }, [samples, sampleCatFilter, query]);

  const handleActivateEntry = (item: SidebarEntry) => {
    if (item.entryKind === 'external' && item.externalPlugin) {
      if (onLoadExternalPlugin) {
        onLoadExternalPlugin(item.externalPlugin);
      } else {
        onNotify?.(`Loading ${item.externalPlugin.name} (${item.externalPlugin.format}) requires an active track.`);
      }
      return;
    }
    if (item.entryKind === 'fx' && item.fxId) {
      onOpenEffect?.(item.fxId);
      return;
    }
    if (!item.instrumentKind || typeof item.presetIndex !== 'number') return;
    if (item.entryKind === 'drum') {
      if (selectedTrackType === 'drum') {
        onApplyPresetToSelected(item.instrumentKind, item.presetIndex);
      } else {
        onAddTrackWithPreset('drum', item.instrumentKind, item.presetIndex);
      }
      return;
    }
    if (selectedTrackType === 'midi') {
      onApplyPresetToSelected(item.instrumentKind, item.presetIndex);
    } else {
      onAddTrackWithPreset('midi', item.instrumentKind, item.presetIndex);
    }
  };

  const handleCatalogDragStart = (e: React.DragEvent, item: SidebarEntry) => {
    if (item.entryKind === 'fx' && item.fxId) {
      e.dataTransfer.setData('application/x-hexa-fx', item.fxId);
      e.dataTransfer.setData('text/plain', `hexa-fx:${item.fxId}`);
      e.dataTransfer.effectAllowed = 'copy';
      return;
    }
    if (item.entryKind === 'external' && item.externalPlugin) {
      const ext = item.externalPlugin;
      const isInst = Boolean(ext.isInstrument);
      e.dataTransfer.setData('application/x-hexa-vst', JSON.stringify(ext));
      e.dataTransfer.setData(isInst ? 'application/x-hexa-vst-inst' : 'application/x-hexa-vst-fx', ext.id);
      e.dataTransfer.setData('text/plain', `hexa-vst:${ext.id}`);
      e.dataTransfer.effectAllowed = 'copy';
    }
  };

  return (
    <aside
      className="w-full border-r flex flex-col overflow-hidden select-none h-full"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Header + Plugins / Samples Switcher */}
      <div
        className="flex items-center justify-between px-2.5 h-9 shrink-0 border-b gap-1.5"
        style={{
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-center p-0.5 rounded-md border text-[11px] font-medium flex-1"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            onClick={() => changeTopTab('plugins')}
            className="flex-1 py-0.5 rounded text-center cursor-pointer transition-colors"
            style={{
              backgroundColor: topTab === 'plugins' ? 'var(--bg-elevated)' : 'transparent',
              color: topTab === 'plugins' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Plugins
          </button>
          <button
            onClick={() => changeTopTab('samples')}
            className="flex-1 py-0.5 rounded text-center cursor-pointer transition-colors"
            style={{
              backgroundColor: topTab === 'samples' ? 'var(--bg-elevated)' : 'transparent',
              color: topTab === 'samples' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Samples
          </button>
        </div>
        {onOpenPluginPrefs && (
          <button
            onClick={onOpenPluginPrefs}
            className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="VST Scanner & Plugin Settings"
            aria-label="Open VST Plugin Scanner Settings"
          >
            <Settings2 size={13} />
          </button>
        )}
      </div>

      {/* Mode Switch & Search */}
      <div
        className="flex flex-col gap-2 p-2.5 shrink-0 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {topTab === 'plugins' ? (
          <div
            className="grid grid-cols-2 p-0.5 rounded-md border text-[10.5px] font-medium"
            style={{
              backgroundColor: 'var(--bg-sunken)',
              borderColor: 'var(--border-subtle)',
            }}
            role="group"
            aria-label="Group Side bar plugins"
          >
            <button
              onClick={() => changeGroupMode('type')}
              className="flex items-center justify-center gap-1 py-1 rounded transition-colors cursor-pointer"
              style={{
                backgroundColor: groupMode === 'type' ? 'var(--bg-elevated)' : 'transparent',
                color: groupMode === 'type' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              title="Group by VST Type (Instruments, FX)"
            >
              <Layers size={10.5} style={{ color: groupMode === 'type' ? 'var(--accent)' : undefined }} />
              <span>VST Type</span>
            </button>
            <button
              onClick={() => changeGroupMode('manufacturer')}
              className="flex items-center justify-center gap-1 py-1 rounded transition-colors cursor-pointer"
              style={{
                backgroundColor: groupMode === 'manufacturer' ? 'var(--bg-elevated)' : 'transparent',
                color: groupMode === 'manufacturer' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              title="Group by Manufacturer"
            >
              <Building2
                size={10.5}
                style={{ color: groupMode === 'manufacturer' ? 'var(--accent)' : undefined }}
              />
              <span>Maker</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1 overflow-x-auto scrollbar-hidden text-[10px] font-medium">
            {(['All', 'Drums', 'SFX', 'Guitar', 'Beats', 'User'] as const).map((cat) => (
              <button
                key={cat}
                onClick={() => setSampleCatFilter(cat)}
                className="px-2 py-0.5 rounded border shrink-0 cursor-pointer transition-colors"
                style={{
                  backgroundColor: sampleCatFilter === cat ? 'var(--bg-elevated)' : 'transparent',
                  borderColor: sampleCatFilter === cat ? 'var(--accent)' : 'var(--border-subtle)',
                  color: sampleCatFilter === cat ? 'var(--accent)' : 'var(--text-muted)',
                }}
              >
                {cat === 'User' ? 'Saved' : cat}
              </button>
            ))}
          </div>
        )}

        <div
          className="flex items-center gap-1.5 px-2 h-7 rounded-md border"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Search size={11} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={topTab === 'plugins' ? 'Filter plugins…' : 'Search samples…'}
            className="w-full bg-transparent text-[11px] outline-none placeholder:text-[var(--text-muted)]"
            style={{ color: 'var(--text-primary)' }}
            aria-label="Filter Side bar"
          />
        </div>
      </div>

      {/* Scrollable Catalog */}
      <div
        className="relative flex-1 min-h-0"
        onDragOver={(e) => {
          if (topTab === 'samples' && e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setIsSampleDropActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsSampleDropActive(false);
          }
        }}
        onDrop={(e) => {
          if (topTab !== 'samples') return;
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            e.preventDefault();
            setIsSampleDropActive(false);
            onImportSampleFiles?.(e.dataTransfer.files);
          }
        }}
      >
        <div
          ref={listRef}
          className="h-full overflow-y-auto scrollbar-hidden overscroll-contain p-2.5 space-y-3"
        >
          {topTab === 'samples' ? (
            <>
              {/* Dropzone & Add Audio */}
              <div
                className="rounded-md border border-dashed p-2 text-center space-y-1.5 transition-colors"
                style={{
                  borderColor: isSampleDropActive ? 'var(--accent)' : 'var(--border-strong)',
                  backgroundColor: isSampleDropActive
                    ? 'color-mix(in srgb, var(--accent) 10%, transparent)'
                    : 'var(--bg-sunken)',
                }}
              >
                <div className="text-[10.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {isSampleDropActive ? 'Drop audio files to save' : 'Drop WAV / MP3 / OGG here'}
                </div>
                <div className="flex items-center justify-center gap-1.5">
                  <button
                    onClick={() => {
                      if (window.hexaStorage?.pickAudioFiles && onPickDesktopSamples) {
                        onPickDesktopSamples();
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                    className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--accent)',
                    }}
                  >
                    <Upload size={11} />
                    <span>Add Audio</span>
                  </button>
                  {onOpenDrumPacks && (
                    <button
                      type="button"
                      onClick={onOpenDrumPacks}
                      className="flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                      title="Download or import drum sample packs (.zip)"
                    >
                      <Package size={11} style={{ color: 'var(--accent)' }} />
                      <span>Drum Packs</span>
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aiff"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        onImportSampleFiles?.(e.target.files);
                      }
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              {filteredSamples.length === 0 ? (
                <div className="py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No matching samples
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredSamples.map((s) => {
                    const isPlaying = previewingId === s.id;
                    const isMissing = Boolean(s.missing);
                    return (
                      <div
                        key={s.id}
                        draggable={!isMissing}
                        onDragStart={(e) => {
                          if (isMissing) return;
                          e.dataTransfer.setData('application/x-hexa-sample', JSON.stringify({ id: s.id }));
                          e.dataTransfer.setData('text/plain', `hexa-sample:${s.id}`);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        className={`group flex items-center justify-between gap-1.5 px-1.5 py-1.5 rounded border transition-colors ${
                          isMissing ? 'opacity-90' : 'hover:bg-[var(--bg-hover)] cursor-grab active:cursor-grabbing'
                        }`}
                        style={{
                          backgroundColor: isMissing ? 'rgba(224, 106, 90, 0.08)' : 'transparent',
                          borderColor: isMissing ? 'rgba(224, 106, 90, 0.4)' : 'var(--border-subtle)',
                        }}
                      >
                        <button
                          onClick={() => {
                            if (isMissing) {
                              onRelocateSample?.(s.id);
                              return;
                            }
                            setPreviewingId(isPlaying ? null : s.id);
                            onPreviewSample?.(s);
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-sunken)] cursor-pointer shrink-0"
                          style={{ color: isMissing ? '#e06a5a' : isPlaying ? 'var(--accent)' : 'var(--text-secondary)' }}
                          title={isMissing ? 'File missing — click to relocate' : 'Preview sample'}
                        >
                          {isMissing ? (
                            <AlertTriangle size={12} />
                          ) : isPlaying ? (
                            <Square size={11} />
                          ) : (
                            <Play size={11} />
                          )}
                        </button>

                        <div
                          onDoubleClick={() => {
                            if (!isMissing) onInsertSampleToTimeline?.(s);
                          }}
                          className="flex-1 min-w-0 cursor-pointer"
                          title={
                            isMissing
                              ? `Missing file: ${s.filePath || s.name}`
                              : `Drag onto timeline or click + to insert (${s.durationSec.toFixed(1)}s)`
                          }
                        >
                          <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            {s.name}
                          </div>
                          <div className="flex items-center gap-1.5 text-[9.5px] font-mono" style={{ color: isMissing ? '#e06a5a' : 'var(--text-muted)' }}>
                            <span>{s.category}</span>
                            <span>·</span>
                            <span>{isMissing ? 'Missing' : `${s.durationSec.toFixed(1)}s`}</span>
                            {s.bpm && !isMissing && <span>· {s.bpm}bpm</span>}
                          </div>
                        </div>

                        {isMissing ? (
                          <button
                            onClick={() => onRelocateSample?.(s.id)}
                            className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-medium cursor-pointer hover:bg-[var(--bg-elevated)] shrink-0"
                            style={{ borderColor: '#e06a5a', color: '#e06a5a' }}
                            title="Locate moved audio file"
                          >
                            <FolderSearch size={10} />
                            <span>Relocate</span>
                          </button>
                        ) : (
                          <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              onClick={() => onInsertSampleToTimeline?.(s)}
                              className="p-0.5 rounded hover:bg-[var(--bg-sunken)] cursor-pointer"
                              title="Insert at playhead on selected/new audio track"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              <Plus size={12} />
                            </button>
                            {s.source === 'user' && onRemoveUserSample && (
                              <button
                                onClick={() => onRemoveUserSample(s.id)}
                                className="p-0.5 rounded hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                                title="Remove from Samples library"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <Trash2 size={11} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Grouped VST Entries */}
              {filteredCatalog.length === 0 ? (
                <div className="py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No matching plugins
                </div>
              ) : groupMode === 'type' ? (
                groupedByType.map(([groupName, items]) => {
                  const isCollapsed = !query.trim() && !!collapsedGroups[groupName];
                  return (
                    <div key={groupName} className="space-y-1">
                      <button
                        onClick={() => toggleGroup(groupName)}
                        className="flex items-center justify-between w-full px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        aria-expanded={!isCollapsed}
                      >
                        <span
                          className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <ChevronDown
                            size={11}
                            style={{
                              transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                              transition: 'transform 140ms ease',
                            }}
                          />
                          <span>{groupName}</span>
                        </span>
                        <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          {items.length}
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="space-y-0.5 pl-1">
                          {items.map((item) => {
                            const isDraggable =
                              (item.entryKind === 'fx' && !!item.fxId) ||
                              (item.entryKind === 'external' && !!item.externalPlugin);
                            const isExtInst = item.entryKind === 'external' && item.isExternalInstrument;
                            return (
                              <div
                                key={item.id}
                                draggable={isDraggable}
                                onDragStart={(e) => handleCatalogDragStart(e, item)}
                                className={`group flex items-center justify-between gap-1 px-1.5 py-1 rounded text-[11px] hover:bg-[var(--bg-hover)] transition-colors ${isDraggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
                              >
                                <button
                                  onClick={() => handleActivateEntry(item)}
                                  className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                                  title={
                                    item.entryKind === 'external'
                                      ? isExtInst
                                        ? `Instrument VST (${item.externalPlugin?.format}) — drag onto a MIDI track or Studio Dock`
                                        : `FX VST (${item.externalPlugin?.format}) — drag onto any track or Studio Dock`
                                      : item.entryKind === 'fx'
                                      ? `Drag into Studio Dock or click to insert ${item.label}`
                                      : selectedTrackType === (item.entryKind === 'drum' ? 'drum' : 'midi')
                                      ? `Load ${item.label} on selected track`
                                      : `Add ${item.label} track`
                                  }
                                >
                                  {item.entryKind === 'fx' || (item.entryKind === 'external' && !isExtInst) ? (
                                    <Sliders size={11} style={{ color: item.color }} className="shrink-0" />
                                  ) : item.entryKind === 'drum' ? (
                                    <Drum size={11} style={{ color: item.color }} className="shrink-0" />
                                  ) : (
                                    <Music size={11} style={{ color: item.color }} className="shrink-0" />
                                  )}
                                  <span className="flex flex-col min-w-0 flex-1">
                                    <span
                                      className="truncate leading-tight"
                                      style={{ color: 'var(--text-primary)' }}
                                    >
                                      {item.label}
                                    </span>
                                    <span
                                      className="text-[9.5px] truncate leading-tight"
                                      style={{ color: 'var(--text-muted)' }}
                                    >
                                      {item.entryKind === 'external'
                                        ? `${item.manufacturer} · ${item.externalPlugin?.format}`
                                        : `${item.manufacturer} · ${item.productLine}`}
                                    </span>
                                  </span>
                                </button>
                                {item.entryKind === 'external' && (
                                  <span
                                    className="px-1 py-0.5 rounded-[3px] font-mono text-[8.5px] font-bold uppercase tracking-wider shrink-0 border"
                                    style={{
                                      backgroundColor: isExtInst
                                        ? 'var(--accent-soft)'
                                        : 'rgba(50,168,194,0.14)',
                                      borderColor: isExtInst
                                        ? 'color-mix(in srgb, var(--accent) 45%, transparent)'
                                        : 'rgba(50,168,194,0.38)',
                                      color: isExtInst ? 'var(--accent)' : '#32a8c2',
                                    }}
                                  >
                                    {isExtInst ? 'INST' : 'FX'}
                                  </span>
                                )}
                                {item.entryKind !== 'fx' && item.entryKind !== 'external' && item.instrumentKind && typeof item.presetIndex === 'number' && (
                                  <button
                                    onClick={() =>
                                      onAddTrackWithPreset(
                                        item.entryKind === 'drum' ? 'drum' : 'midi',
                                        item.instrumentKind!,
                                        item.presetIndex!
                                      )
                                    }
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-sunken)] cursor-pointer shrink-0"
                                    title="Add as new track"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    <Plus size={11} />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                groupedByMaker.map(({ maker, lines, total }) => {
                  const isExpanded = !!query.trim() || !!expandedMakers[maker];
                  return (
                    <div
                      key={maker}
                      className="rounded-md border overflow-hidden"
                      style={{
                        borderColor: isExpanded ? 'var(--border-strong)' : 'var(--border-subtle)',
                        backgroundColor: isExpanded
                          ? 'color-mix(in srgb, var(--bg-elevated) 55%, transparent)'
                          : 'transparent',
                      }}
                    >
                      <button
                        onClick={() => toggleMaker(maker)}
                        className="flex items-center justify-between w-full px-2 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                        aria-expanded={isExpanded}
                      >
                        <span
                          className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <ChevronDown
                            size={12}
                            style={{
                              color: isExpanded ? 'var(--accent)' : 'var(--text-muted)',
                              transform: isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                              transition: 'transform 150ms ease',
                            }}
                          />
                          <span>{maker}</span>
                        </span>
                        <span
                          className="font-mono text-[9.5px] px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor: 'var(--bg-sunken)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {total}
                        </span>
                      </button>

                      {isExpanded && (
                        <div
                          className="px-1.5 pb-1.5 pt-1 space-y-1.5 border-t"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {lines.map(([lineName, items]) => {
                            const lineKey = `${maker}::${lineName}`;
                            const lineCollapsed = !query.trim() && !!collapsedGroups[lineKey];
                            return (
                              <div key={lineKey} className="space-y-0.5">
                                <button
                                  onClick={() => toggleGroup(lineKey)}
                                  className="flex items-center justify-between w-full px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                                  aria-expanded={!lineCollapsed}
                                >
                                  <span
                                    className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.06em]"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    <ChevronDown
                                      size={10}
                                      style={{
                                        color: 'var(--text-muted)',
                                        transform: lineCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                                        transition: 'transform 140ms ease',
                                      }}
                                    />
                                    <span>{lineName}</span>
                                  </span>
                                  <span className="font-mono text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                    {items.length}
                                  </span>
                                </button>

                                {!lineCollapsed && (
                                  <div className="space-y-0.5 pl-2.5 border-l ml-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                                    {items.map((item) => {
                                      const isDraggable =
                                        (item.entryKind === 'fx' && !!item.fxId) ||
                                        (item.entryKind === 'external' && !!item.externalPlugin);
                                      const isExtInst = item.entryKind === 'external' && item.isExternalInstrument;
                                      return (
                                        <div
                                          key={item.id}
                                          draggable={isDraggable}
                                          onDragStart={(e) => handleCatalogDragStart(e, item)}
                                          className={`group flex items-center justify-between gap-1 px-1.5 py-1 rounded text-[11px] hover:bg-[var(--bg-hover)] transition-colors ${isDraggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
                                        >
                                          <button
                                            onClick={() => handleActivateEntry(item)}
                                            className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                                            title={
                                              item.entryKind === 'external'
                                                ? isExtInst
                                                  ? `Instrument VST (${item.externalPlugin?.format}) — drag onto a MIDI track or Studio Dock`
                                                  : `FX VST (${item.externalPlugin?.format}) — drag onto any track or Studio Dock`
                                                : item.entryKind === 'fx'
                                                ? `Drag into Studio Dock or click to insert ${item.label}`
                                                : selectedTrackType === (item.entryKind === 'drum' ? 'drum' : 'midi')
                                                ? `Load ${item.label} on selected track`
                                                : `Add ${item.label} track`
                                            }
                                          >
                                            {item.entryKind === 'fx' || (item.entryKind === 'external' && !isExtInst) ? (
                                              <Sliders size={11} style={{ color: item.color }} className="shrink-0" />
                                            ) : item.entryKind === 'drum' ? (
                                              <Drum size={11} style={{ color: item.color }} className="shrink-0" />
                                            ) : (
                                              <Music size={11} style={{ color: item.color }} className="shrink-0" />
                                            )}
                                            <span className="flex flex-col min-w-0 flex-1">
                                              <span
                                                className="truncate leading-tight"
                                                style={{ color: 'var(--text-primary)' }}
                                              >
                                                {item.label}
                                              </span>
                                              <span
                                                className="text-[9.5px] truncate leading-tight"
                                                style={{ color: 'var(--text-muted)' }}
                                              >
                                                {item.sublabel}
                                              </span>
                                            </span>
                                          </button>
                                          {item.entryKind === 'external' && (
                                            <span
                                              className="px-1 py-0.5 rounded-[3px] font-mono text-[8.5px] font-bold uppercase tracking-wider shrink-0 border"
                                              style={{
                                                backgroundColor: isExtInst
                                                  ? 'var(--accent-soft)'
                                                  : 'rgba(50,168,194,0.14)',
                                                borderColor: isExtInst
                                                  ? 'color-mix(in srgb, var(--accent) 45%, transparent)'
                                                  : 'rgba(50,168,194,0.38)',
                                                color: isExtInst ? 'var(--accent)' : '#32a8c2',
                                              }}
                                            >
                                              {isExtInst ? 'INST' : 'FX'}
                                            </span>
                                          )}
                                          {item.entryKind !== 'fx' && item.entryKind !== 'external' && item.instrumentKind && typeof item.presetIndex === 'number' && (
                                            <button
                                              onClick={() =>
                                                onAddTrackWithPreset(
                                                  item.entryKind === 'drum' ? 'drum' : 'midi',
                                                  item.instrumentKind!,
                                                  item.presetIndex!
                                                )
                                              }
                                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-sunken)] cursor-pointer shrink-0"
                                              title="Add as new track"
                                              style={{ color: 'var(--text-muted)' }}
                                            >
                                              <Plus size={11} />
                                            </button>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* PC VST Scanner Quick Link & Recording Helper */}
              <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
                {onOpenPluginPrefs && (
                  <button
                    onClick={onOpenPluginPrefs}
                    className="flex items-center justify-between gap-2 w-full px-2 py-1.5 rounded text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <FolderSearch size={12} style={{ color: 'var(--accent)' }} />
                      <span>Scan PC VST2 / VST3…</span>
                    </span>
                    <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                      {externalPlugins.filter((p) => p.enabled).length}
                    </span>
                  </button>
                )}
                <button
                  onClick={() => onAddTrackWithPreset('audio', 'poly-synth', 0)}
                  className="flex items-center gap-2 w-full px-2 py-1.5 rounded text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <AudioWaveform size={12} style={{ color: '#e06a5a' }} />
                  <span>New Audio Recording Track</span>
                </button>
              </div>
            </>
          )}
        </div>
        <FloatingScrollbar containerRef={listRef} topOffset={4} bottomOffset={4} rightOffset={2} />
      </div>
    </aside>
  );
};
