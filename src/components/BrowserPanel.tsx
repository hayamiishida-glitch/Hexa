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
} from 'lucide-react';
import { EffectSlotId, InstrumentKind, TrackType } from '../types/daw';
import { INSTRUMENT_LABELS, INSTRUMENT_PRESETS } from '../data/presets';
import { FloatingScrollbar } from './FloatingScrollbar';

export type { EffectSlotId };
type SidebarGroupMode = 'type' | 'manufacturer';

interface SidebarEntry {
  id: string;
  label: string;
  sublabel: string;
  vstType: 'Instruments' | 'FX';
  manufacturer: string; // top-level maker folder (e.g. "HEXA", or future third-party VST makers)
  productLine: string; // nested category inside manufacturer (e.g. "Synths", "Dynamics")
  entryKind: 'instrument' | 'drum' | 'fx';
  instrumentKind?: InstrumentKind;
  presetIndex?: number;
  fxId?: EffectSlotId;
  color: string;
}

const GROUP_STORAGE_KEY = 'hexa_sidebar_group_v1';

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
}

export const BrowserPanel: React.FC<BrowserPanelProps> = ({
  onAddTrackWithPreset,
  onApplyPresetToSelected,
  onOpenEffect,
  selectedTrackType,
}) => {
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
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedMakers, setExpandedMakers] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement | null>(null);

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
    return entries;
  }, []);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.sublabel.toLowerCase().includes(q) ||
        item.manufacturer.toLowerCase().includes(q) ||
        item.productLine.toLowerCase().includes(q) ||
        item.vstType.toLowerCase().includes(q)
    );
  }, [catalog, query]);

  const groupedByType = useMemo(() => {
    const map = new Map<string, SidebarEntry[]>();
    for (const item of filteredCatalog) {
      const list = map.get(item.vstType) ?? [];
      list.push(item);
      map.set(item.vstType, list);
    }
    const order = ['Instruments', 'FX'];
    return [...map.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [filteredCatalog]);

  const groupedByMaker = useMemo(() => {
    const lineOrder = ['Synths', 'Keys', 'Drums', 'Tone', 'Dynamics', 'Space'];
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
        // Always pin built-in HEXA at the top, followed alphabetically by future installed makers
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

  const handleActivateEntry = (item: SidebarEntry) => {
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

  return (
    <aside
      className="w-56 shrink-0 border-r flex flex-col overflow-hidden select-none h-full"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-3 h-9 shrink-0 border-b text-[12px] font-semibold"
        style={{
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <span>Side bar</span>
      </div>

      {/* Group Mode Switch (VST Type vs Per-Manufacturer) & Search */}
      <div
        className="flex flex-col gap-2 p-2.5 shrink-0 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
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
            placeholder="Filter plugins…"
            className="w-full bg-transparent text-[11px] outline-none placeholder:text-[var(--text-muted)]"
            style={{ color: 'var(--text-primary)' }}
            aria-label="Filter Side bar"
          />
        </div>
      </div>

      {/* Scrollable Catalog */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={listRef}
          className="h-full overflow-y-auto scrollbar-hidden overscroll-contain p-2.5 space-y-3"
        >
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
                      {items.map((item) => (
                        <div
                          key={item.id}
                          draggable={item.entryKind === 'fx' && !!item.fxId}
                          onDragStart={(e) => {
                            if (item.entryKind !== 'fx' || !item.fxId) return;
                            e.dataTransfer.setData('application/x-hexa-fx', item.fxId);
                            e.dataTransfer.setData('text/plain', `hexa-fx:${item.fxId}`);
                            e.dataTransfer.effectAllowed = 'copy';
                          }}
                          className={`group flex items-center justify-between gap-1 px-1.5 py-1 rounded text-[11px] hover:bg-[var(--bg-hover)] transition-colors ${item.entryKind === 'fx' ? 'cursor-grab active:cursor-grabbing' : ''}`}
                        >
                          <button
                            onClick={() => handleActivateEntry(item)}
                            className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                            title={
                              item.entryKind === 'fx'
                                ? `Drag into Studio Dock or click to insert ${item.label}`
                                : selectedTrackType === (item.entryKind === 'drum' ? 'drum' : 'midi')
                                ? `Load ${item.label} on selected track`
                                : `Add ${item.label} track`
                            }
                          >
                            {item.entryKind === 'fx' ? (
                              <Sliders size={11} style={{ color: item.color }} className="shrink-0" />
                            ) : item.entryKind === 'drum' ? (
                              <Drum size={11} style={{ color: item.color }} className="shrink-0" />
                            ) : (
                              <Music size={11} style={{ color: item.color }} className="shrink-0" />
                            )}
                            <span className="flex flex-col min-w-0">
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
                                {item.manufacturer} · {item.productLine}
                              </span>
                            </span>
                          </button>
                          {item.entryKind !== 'fx' && item.instrumentKind && typeof item.presetIndex === 'number' && (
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
                      ))}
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
                  {/* Top-Level Manufacturer Folder (e.g. HEXA, plus future installed VST makers) */}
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

                  {/* Nested Product Lines & Plugins inside Manufacturer */}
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
                                {items.map((item) => (
                                  <div
                                    key={item.id}
                                    draggable={item.entryKind === 'fx' && !!item.fxId}
                                    onDragStart={(e) => {
                                      if (item.entryKind !== 'fx' || !item.fxId) return;
                                      e.dataTransfer.setData('application/x-hexa-fx', item.fxId);
                                      e.dataTransfer.setData('text/plain', `hexa-fx:${item.fxId}`);
                                      e.dataTransfer.effectAllowed = 'copy';
                                    }}
                                    className={`group flex items-center justify-between gap-1 px-1.5 py-1 rounded text-[11px] hover:bg-[var(--bg-hover)] transition-colors ${item.entryKind === 'fx' ? 'cursor-grab active:cursor-grabbing' : ''}`}
                                  >
                                    <button
                                      onClick={() => handleActivateEntry(item)}
                                      className="flex items-center gap-1.5 text-left min-w-0 flex-1 cursor-pointer"
                                      title={
                                        item.entryKind === 'fx'
                                          ? `Drag into Studio Dock or click to insert ${item.label}`
                                          : selectedTrackType === (item.entryKind === 'drum' ? 'drum' : 'midi')
                                          ? `Load ${item.label} on selected track`
                                          : `Add ${item.label} track`
                                      }
                                    >
                                      {item.entryKind === 'fx' ? (
                                        <Sliders size={11} style={{ color: item.color }} className="shrink-0" />
                                      ) : item.entryKind === 'drum' ? (
                                        <Drum size={11} style={{ color: item.color }} className="shrink-0" />
                                      ) : (
                                        <Music size={11} style={{ color: item.color }} className="shrink-0" />
                                      )}
                                      <span className="flex flex-col min-w-0">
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
                                    {item.entryKind !== 'fx' && item.instrumentKind && typeof item.presetIndex === 'number' && (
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
                                ))}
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

          {/* Recording helper */}
          <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => onAddTrackWithPreset('audio', 'poly-synth', 0)}
              className="flex items-center gap-2 w-full px-2 py-1.5 rounded text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <AudioWaveform size={12} style={{ color: '#e06a5a' }} />
              <span>New Audio Recording Track</span>
            </button>
          </div>
        </div>
        <FloatingScrollbar containerRef={listRef} topOffset={4} bottomOffset={4} rightOffset={2} />
      </div>
    </aside>
  );
};
