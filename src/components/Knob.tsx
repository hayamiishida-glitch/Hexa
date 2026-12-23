import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, RotateCcw } from 'lucide-react';
import { AutomationParamId } from '../types/daw';
import { clamp } from '../utils/music';
import { autoValueToNorm, getAutomationParamMeta } from '../utils/theory';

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
  automationParam?: AutomationParamId;
  hasAutomation?: boolean;
  onAddAutomation?: (param: AutomationParamId, currentNorm: number) => void;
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
  automationParam,
  hasAutomation = false,
  onAddAutomation,
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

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
    if (disabled || e.button !== 0) return;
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

  const canContext = Boolean((automationParam && onAddAutomation) || typeof defaultValue === 'number');
  const handleContextMenu = (e: React.MouseEvent) => {
    if (!canContext) return;
    e.preventDefault();
    e.stopPropagation();
    const menuW = 228;
    const menuH = 92;
    const x = Math.min(window.innerWidth - menuW - 8, Math.max(8, e.clientX));
    const y = Math.min(window.innerHeight - menuH - 8, Math.max(8, e.clientY));
    setCtxMenu({ x, y });
  };

  const autoMeta = automationParam ? getAutomationParamMeta(automationParam) : null;
  const tip = polarToCartesian(angle, r - 4);
  const inner = polarToCartesian(angle, 4);
  const arcColor = disabled ? 'var(--border-strong)' : color || 'var(--accent)';

  return (
    <>
      <div
        onContextMenu={handleContextMenu}
        className={`relative flex flex-col items-center gap-1 select-none ${disabled ? 'opacity-45' : ''}`}
        title={`${label}: ${formatValue ? formatValue(value) : value.toFixed(2)} (drag vertically, Shift for fine, double-click to reset${automationParam && onAddAutomation ? ', right-click to automate' : ''})`}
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
          {hasAutomation && (
            <span
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full border pointer-events-none z-10"
              style={{
                backgroundColor: autoMeta?.color || '#e09f3e',
                borderColor: 'var(--bg-surface)',
                boxShadow: `0 0 6px ${autoMeta?.color || '#e09f3e'}`,
              }}
              title="Automated on track"
            />
          )}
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

      {ctxMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed z-50 min-w-[220px] p-1 rounded-lg border shadow-2xl backdrop-blur-md"
            style={{
              left: ctxMenu.x,
              top: ctxMenu.y,
              backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 95%, transparent)',
              borderColor: 'var(--border-strong)',
            }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div
              className="px-2 py-1 text-[9.5px] font-semibold uppercase tracking-[0.06em]"
              style={{ color: 'var(--text-muted)' }}
            >
              {autoMeta?.label || label}
            </div>
            {automationParam && onAddAutomation && (
              <button
                onClick={() => {
                  onAddAutomation(automationParam, autoValueToNorm(automationParam, value));
                  setCtxMenu(null);
                }}
                className="flex items-center gap-2 w-full px-2 py-1.5 rounded text-[11.5px] text-left hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                style={{ color: 'var(--text-primary)' }}
              >
                <Activity size={12.5} style={{ color: autoMeta?.color || 'var(--accent)' }} />
                <span>
                  {hasAutomation ? 'Show Automation Lane' : 'Add to Track Automation'}
                </span>
              </button>
            )}
            {typeof defaultValue === 'number' && !disabled && (
              <button
                onClick={() => {
                  onChange(defaultValue);
                  setCtxMenu(null);
                }}
                className="flex items-center gap-2 w-full px-2 py-1.5 rounded text-[11.5px] text-left hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                style={{ color: 'var(--text-secondary)' }}
              >
                <RotateCcw size={12} />
                <span>Reset to Default</span>
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
