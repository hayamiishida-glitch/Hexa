import React, { useRef } from 'react';
import { clamp } from '../utils/music';

interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  size?: number;
  bipolar?: boolean;
  disabled?: boolean;
  color?: string;
  formatValue?: (val: number) => string;
  onChange: (val: number) => void;
}

export const Knob: React.FC<KnobProps> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  defaultValue,
  size = 42,
  bipolar = false,
  disabled = false,
  color,
  formatValue,
  onChange,
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);

  const normalized = clamp((value - min) / (max - min || 1), 0, 1);
  const startAngle = -135;
  const endAngle = 135;
  const angle = startAngle + normalized * (endAngle - startAngle);
  const centerAngle = bipolar ? 0 : startAngle;

  const r = size / 2 - 4;
  const cx = size / 2;
  const cy = size / 2;

  const polarToCartesian = (deg: number, radius = r) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  };

  const describeArc = (a1: number, a2: number) => {
    const start = Math.min(a1, a2);
    const end = Math.max(a1, a2);
    if (end - start < 0.5) return '';
    const p1 = polarToCartesian(start);
    const p2 = polarToCartesian(end);
    const largeArc = end - start > 180 ? 1 : 0;
    return `M ${p1.x} ${p1.y} A ${r} ${r} 0 ${largeArc} 1 ${p2.x} ${p2.y}`;
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: value };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || disabled) return;
    const dy = dragRef.current.startY - e.clientY;
    const sensitivity = e.shiftKey ? 450 : 150;
    const raw = dragRef.current.startVal + (dy / sensitivity) * (max - min);
    const stepped = Math.round(raw / step) * step;
    onChange(clamp(Number(stepped.toFixed(4)), min, max));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleDoubleClick = () => {
    if (disabled) return;
    if (typeof defaultValue === 'number') {
      onChange(defaultValue);
    }
  };

  const tip = polarToCartesian(angle, r - 4);
  const inner = polarToCartesian(angle, 4);
  const arcColor = disabled ? 'var(--border-strong)' : color || 'var(--accent)';

  return (
    <div
      className={`flex flex-col items-center gap-1 select-none ${disabled ? 'opacity-45' : ''}`}
      title={`${label}: ${formatValue ? formatValue(value) : value.toFixed(2)} (drag vertically, Shift for fine, double-click to reset)`}
    >
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(clamp(value + step * (e.shiftKey ? 1 : 5), min, max));
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(clamp(value - step * (e.shiftKey ? 1 : 5), min, max));
          }
        }}
        className={`relative rounded-full ${disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'}`}
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {/* Track arc */}
          <path
            d={describeArc(startAngle, endAngle)}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth={3}
            strokeLinecap="round"
          />
          {/* Value arc */}
          <path
            d={describeArc(centerAngle, angle)}
            fill="none"
            stroke={arcColor}
            strokeWidth={3}
            strokeLinecap="round"
          />
          {/* Dial body */}
          <circle
            cx={cx}
            cy={cy}
            r={r - 5}
            fill="var(--bg-sunken)"
            stroke="var(--border-subtle)"
            strokeWidth={1}
          />
          {/* Indicator line */}
          <line
            x1={inner.x}
            y1={inner.y}
            x2={tip.x}
            y2={tip.y}
            stroke={disabled ? 'var(--text-muted)' : 'var(--text-primary)'}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div className="flex flex-col items-center leading-tight">
        <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
          {label}
        </span>
        <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
          {formatValue ? formatValue(value) : value.toFixed(2)}
        </span>
      </div>
    </div>
  );
};
