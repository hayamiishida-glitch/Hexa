import React, { useRef, useState } from 'react';

interface FaderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  unityValue?: number;
  color?: string;
  muted?: boolean;
  ariaLabel?: string;
  title?: string;
  onChange: (value: number) => void;
}

export const Fader: React.FC<FaderProps> = ({
  value,
  min = 0,
  max = 1.25,
  step = 0.01,
  defaultValue = 1.0,
  unityValue = 1.0,
  color = 'var(--accent)',
  muted = false,
  ariaLabel = 'Volume fader',
  title = 'Drag to adjust · Shift+Drag for fine · Double-click to reset',
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ y: number; val: number } | null>(null);

  const clampAndStep = (v: number) => {
    const clamped = Math.max(min, Math.min(max, v));
    const rounded = Math.round(clamped / step) * step;
    return Number(rounded.toFixed(4));
  };

  const pct = Math.max(0, Math.min(1, (value - min) / (max - min))) * 100;
  const unityPct = Math.max(0, Math.min(1, (unityValue - min) / (max - min))) * 100;

  const valueFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return value;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return value;
    const norm = 1 - (clientY - rect.top) / rect.height;
    return clampAndStep(min + norm * (max - min));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const nextVal = e.shiftKey ? value : valueFromClientY(e.clientY);
    dragStartRef.current = { y: e.clientY, val: nextVal };
    if (!e.shiftKey) {
      onChange(nextVal);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !trackRef.current) return;
    e.stopPropagation();
    if (e.shiftKey && dragStartRef.current) {
      const rect = trackRef.current.getBoundingClientRect();
      const dy = dragStartRef.current.y - e.clientY;
      const fineDelta = (dy / Math.max(1, rect.height)) * (max - min) * 0.25;
      onChange(clampAndStep(dragStartRef.current.val + fineDelta));
    } else {
      const next = valueFromClientY(e.clientY);
      dragStartRef.current = { y: e.clientY, val: next };
      onChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.stopPropagation();
    setDragging(false);
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const delta = -Math.sign(e.deltaY) * (e.shiftKey ? step : step * 3);
    onChange(clampAndStep(value + delta));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const inc = e.shiftKey ? step : step * 3;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampAndStep(value + inc));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampAndStep(value - inc));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(max);
    } else if (e.key === '0' || e.key === 'Enter') {
      e.preventDefault();
      onChange(defaultValue);
    }
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Number(value.toFixed(2))}
      title={title}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onChange(defaultValue);
      }}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      className="group relative flex items-center justify-center w-7 h-full py-1.5 cursor-ns-resize select-none touch-none outline-none"
    >
      {/* Inner calibrated travel container */}
      <div ref={trackRef} className="relative w-full h-full flex items-center justify-center">
        {/* Calibrated subtle console ticks */}
        {[20, 40, 60, 100].map((tick) => (
          <span
            key={tick}
            className="absolute left-0.5 right-0.5 h-px pointer-events-none opacity-25"
            style={{
              bottom: `${tick}%`,
              backgroundColor: 'var(--text-muted)',
            }}
          />
        ))}

        {/* Prominent 0 dB unity detent line */}
        <div
          className="absolute left-0 right-0 flex items-center justify-between pointer-events-none"
          style={{ bottom: `${unityPct}%`, transform: 'translateY(50%)' }}
        >
          <span
            className="w-1.5 h-[1.5px] rounded-full opacity-75"
            style={{ backgroundColor: 'var(--text-secondary)' }}
          />
          <span
            className="w-1.5 h-[1.5px] rounded-full opacity-75"
            style={{ backgroundColor: 'var(--text-secondary)' }}
          />
        </div>

        {/* Recessed fader slot */}
        <div
          className="relative w-[4px] h-full rounded-full overflow-hidden border"
          style={{
            backgroundColor: 'var(--meter-track)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {/* Illuminated active volume fill */}
          <div
            className="absolute bottom-0 left-0 right-0 rounded-full transition-[height] duration-[30ms]"
            style={{
              height: `${pct}%`,
              backgroundColor: muted ? 'var(--text-muted)' : color,
              opacity: muted ? 0.35 : dragging ? 1 : 0.85,
            }}
          />
        </div>

        {/* Sleek hardware-inspired machined fader cap */}
        <div
          className="absolute left-1/2 flex items-center justify-center w-[22px] h-[11px] rounded-[3px] border pointer-events-none transition-transform duration-75"
          style={{
            bottom: `${pct}%`,
            transform: `translate(-50%, 50%) scale(${dragging ? 1.04 : 1})`,
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.16) 0%, rgba(255,255,255,0.03) 48%, rgba(0,0,0,0.22) 100%), var(--bg-elevated)',
            borderColor: dragging ? color : 'var(--border-strong)',
            boxShadow: dragging
              ? `0 0 0 1px ${color}, 0 2px 6px rgba(0,0,0,0.45)`
              : '0 1px 4px rgba(0,0,0,0.45)',
          }}
        >
          {/* Center indicator hairline */}
          <span
            className="w-[14px] h-[2px] rounded-full"
            style={{
              backgroundColor: muted ? 'var(--text-muted)' : color,
              opacity: dragging ? 1 : 0.9,
            }}
          />
        </div>
      </div>
    </div>
  );
};
