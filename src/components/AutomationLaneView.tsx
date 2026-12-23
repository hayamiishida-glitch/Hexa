import React, { useRef, useState } from 'react';
import { AutomationLane, AutomationParamId } from '../types/daw';
import { snapValue, uid } from '../utils/music';
import {
  evaluateAutomationLane,
  formatAutoValue,
  getAutomationParamMeta,
} from '../utils/theory';

interface AutomationLaneViewProps {
  lane: AutomationLane;
  param: AutomationParamId;
  defaultNorm: number;
  height: number;
  timelineWidth: number;
  pxPerBeat: number;
  snapBeats: number;
  beatsPerBar: number;
  playheadBeat: number;
  onChangePoints: (nextPoints: AutomationLane['points']) => void;
}

export const AutomationLaneView: React.FC<AutomationLaneViewProps> = ({
  lane,
  param,
  defaultNorm,
  height,
  timelineWidth,
  pxPerBeat,
  snapBeats,
  beatsPerBar,
  playheadBeat,
  onChangePoints,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointId: string; moved: boolean } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    label: string;
  } | null>(null);
  const [activePointId, setActivePointId] = useState<string | null>(null);

  const meta = getAutomationParamMeta(param);
  const padY = 6;
  const usableH = Math.max(8, height - padY * 2);

  const yFromNorm = (n: number) => padY + (1 - Math.max(0, Math.min(1, n))) * usableH;
  const normFromClientY = (clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return defaultNorm;
    const relY = clientY - rect.top - padY;
    return Math.max(0, Math.min(1, 1 - relY / usableH));
  };
  const beatFromClientX = (clientX: number, ignoreSnap = false) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const raw = (clientX - rect.left) / Math.max(1, pxPerBeat);
    return Math.max(0, ignoreSnap ? raw : snapValue(raw, snapBeats));
  };

  const sorted = [...lane.points].sort((a, b) => a.beat - b.beat);
  const lineColor = lane.enabled ? meta.color : 'var(--text-muted)';

  // Build SVG polyline & translucent fill area across the full lane width
  let linePath = '';
  let fillPath = '';
  if (sorted.length > 0) {
    const firstX = sorted[0].beat * pxPerBeat;
    const firstY = yFromNorm(sorted[0].value);
    const lastX = sorted[sorted.length - 1].beat * pxPerBeat;
    const lastY = yFromNorm(sorted[sorted.length - 1].value);
    const coords = [
      `M 0 ${firstY.toFixed(1)}`,
      `L ${firstX.toFixed(1)} ${firstY.toFixed(1)}`,
      ...sorted.slice(1).map((pt) => `L ${(pt.beat * pxPerBeat).toFixed(1)} ${yFromNorm(pt.value).toFixed(1)}`),
      `L ${timelineWidth.toFixed(1)} ${lastY.toFixed(1)}`,
    ];
    linePath = coords.join(' ');
    fillPath = `${linePath} L ${timelineWidth.toFixed(1)} ${height} L 0 ${height} Z`;
  }

  const baseY = yFromNorm(defaultNorm);
  const playheadNorm = evaluateAutomationLane(lane, playheadBeat);

  const handleBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const beat = beatFromClientX(e.clientX, e.altKey);
    const value = normFromClientY(e.clientY);
    const existing = sorted.find((p) => Math.abs(p.beat - beat) < 0.08);
    if (existing) {
      dragRef.current = { pointId: existing.id, moved: false };
      setActivePointId(existing.id);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const newPt = { id: uid('ap'), beat, value };
    const next = [...lane.points, newPt].sort((a, b) => a.beat - b.beat);
    onChangePoints(next);
    dragRef.current = { pointId: newPt.id, moved: true };
    setActivePointId(newPt.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setHoverInfo({
      x: beat * pxPerBeat,
      y: yFromNorm(value),
      label: formatAutoValue(param, value),
    });
  };

  const handlePointPointerDown = (e: React.PointerEvent, pointId: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dragRef.current = { pointId, moved: false };
    setActivePointId(pointId);
    containerRef.current?.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const relX = Math.max(0, e.clientX - rect.left);

    if (dragRef.current) {
      e.stopPropagation();
      const beat = beatFromClientX(e.clientX, e.altKey);
      const value = normFromClientY(e.clientY);
      const pid = dragRef.current.pointId;
      dragRef.current.moved = true;
      const next = lane.points
        .map((pt) => (pt.id === pid ? { ...pt, beat, value } : pt))
        .sort((a, b) => a.beat - b.beat);
      onChangePoints(next);
      setHoverInfo({
        x: beat * pxPerBeat,
        y: yFromNorm(value),
        label: `B${Math.floor(beat / beatsPerBar) + 1}.${Math.floor(beat % beatsPerBar) + 1} · ${formatAutoValue(param, value)}`,
      });
      return;
    }

    const hoverVal = normFromClientY(e.clientY);
    setHoverInfo({
      x: relX,
      y: yFromNorm(hoverVal),
      label: formatAutoValue(param, hoverVal),
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    setActivePointId(null);
  };

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={handleBackgroundPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => {
        if (!dragRef.current) setHoverInfo(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="relative w-full border-b cursor-crosshair select-none overflow-hidden"
      style={{
        height,
        backgroundColor: 'color-mix(in srgb, var(--bg-sunken) 88%, var(--bg-canvas))',
        borderColor: 'var(--border-strong)',
      }}
      title="Click to add automation point · Drag to adjust · Double-click point to remove"
    >
      {/* Subtle 50% / center guide for bipolar Pan */}
      {param === 'pan' && (
        <div
          className="absolute left-0 right-0 h-px pointer-events-none"
          style={{ top: yFromNorm(0.5), backgroundColor: 'var(--border-strong)', opacity: 0.45 }}
        />
      )}

      {/* SVG Curve & Filled Envelope */}
      <svg
        width={timelineWidth}
        height={height}
        className="absolute inset-0 pointer-events-none"
      >
        {sorted.length === 0 ? (
          <line
            x1={0}
            y1={baseY}
            x2={timelineWidth}
            y2={baseY}
            stroke={lineColor}
            strokeWidth={1.25}
            strokeDasharray="4 4"
            strokeOpacity={0.55}
          />
        ) : (
          <>
            <path d={fillPath} fill={lineColor} fillOpacity={lane.enabled ? 0.14 : 0.06} />
            <path
              d={linePath}
              fill="none"
              stroke={lineColor}
              strokeWidth={lane.enabled ? 2 : 1.2}
              strokeLinejoin="round"
              strokeOpacity={lane.enabled ? 0.95 : 0.45}
            />
          </>
        )}

        {/* Playhead tracking dot on curve */}
        {playheadNorm !== null && lane.enabled && (
          <circle
            cx={playheadBeat * pxPerBeat}
            cy={yFromNorm(playheadNorm)}
            r={3.5}
            fill={lineColor}
            stroke="var(--bg-canvas)"
            strokeWidth={1.2}
          />
        )}
      </svg>

      {/* Interactive Breakpoint Nodes */}
      {sorted.map((pt) => {
        const isActive = activePointId === pt.id;
        return (
          <div
            key={pt.id}
            onPointerDown={(e) => handlePointPointerDown(e, pt.id)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onChangePoints(lane.points.filter((p) => p.id !== pt.id));
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onChangePoints(lane.points.filter((p) => p.id !== pt.id));
            }}
            className="absolute rounded-full border cursor-ns-resize transition-transform hover:scale-125"
            style={{
              left: pt.beat * pxPerBeat - 5,
              top: yFromNorm(pt.value) - 5,
              width: 10,
              height: 10,
              backgroundColor: isActive ? '#ffffff' : lineColor,
              borderColor: 'rgba(12, 14, 18, 0.85)',
              boxShadow: isActive ? `0 0 8px ${lineColor}` : '0 1px 3px rgba(0,0,0,0.45)',
              zIndex: isActive ? 15 : 10,
            }}
            title={`${formatAutoValue(param, pt.value)} · Drag to edit · Double-click/Right-click to delete`}
          />
        );
      })}

      {/* Floating readout pill */}
      {hoverInfo && (
        <div
          className="absolute pointer-events-none px-1.5 py-0.5 rounded font-mono text-[9.5px] tabular-nums whitespace-nowrap border shadow-md z-20"
          style={{
            left: Math.min(timelineWidth - 110, hoverInfo.x + 10),
            top: Math.max(2, Math.min(height - 20, hoverInfo.y - 10)),
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          }}
        >
          {hoverInfo.label}
        </div>
      )}

      {sorted.length === 0 && (
        <div
          className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] pointer-events-none"
          style={{ color: 'var(--text-muted)' }}
        >
          Click to draw {meta.label.toLowerCase()} automation points
        </div>
      )}
    </div>
  );
};
