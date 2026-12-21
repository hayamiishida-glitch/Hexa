import React, { useEffect, useRef, useState } from 'react';
import { audioEngine, LiveMeterFrame } from '../audio/engine';
import { MeterSource } from './LevelMeter';

interface MeterFaderProps {
  source: MeterSource;
  value: number; // linear gain 0..1.41
  max?: number; // linear max (default 1.4125 = +3 dB)
  defaultValue?: number; // linear reset value on double-click (default 1.0 = 0 dB)
  mode?: 'mono' | 'stereo';
  color?: string;
  muted?: boolean;
  disabled?: boolean;
  useAccentLow?: boolean;
  ariaLabel?: string;
  onChange: (value: number) => void;
  onClearMute?: () => void;
  /** Optional subtle label when disabled/off, e.g. 'OFF' */
  offLabel?: string;
}

const MIN_DB = -60;
const MAX_DB = 3;
const DB_RANGE = MAX_DB - MIN_DB;
const CURVE_EXP = 1.08;
const SCALE_TICKS = [0, -12, -24, -36, -48, -60];

function gainToDbNum(gain: number): number {
  if (gain <= 0.0008) return -Infinity;
  return 20 * Math.log10(gain);
}

function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_DB) return 0;
  return Math.pow(10, db / 20);
}

function dbToNorm(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_DB) return 0;
  if (db >= MAX_DB) return 1;
  return Math.pow((db - MIN_DB) / DB_RANGE, CURVE_EXP);
}

function normToDb(norm: number): number {
  const c = Math.max(0, Math.min(1, norm));
  if (c <= 0.001) return -Infinity;
  return MIN_DB + Math.pow(c, 1 / CURVE_EXP) * DB_RANGE;
}

function linearToNorm(linear: number): number {
  if (linear <= 0.0008) return 0;
  return dbToNorm(20 * Math.log10(linear));
}

function formatDbPill(gain: number, offLabel?: string): string {
  if (offLabel) return offLabel;
  if (gain <= 0.0008) return '-Inf';
  const db = gainToDbNum(gain);
  if (db <= -59.95) return '-Inf';
  if (Math.abs(db) < 0.05) return '0.0';
  if (db > 0) return `+${db.toFixed(1)}`;
  return db.toFixed(1);
}

interface MeterPalette {
  track: string;
  low: string;
  mid: string;
  high: string;
  accent: string;
  text: string;
  muted: string;
}

function readPalette(): MeterPalette {
  const s = getComputedStyle(document.documentElement);
  return {
    track: s.getPropertyValue('--meter-track').trim() || '#0a0c10',
    low: s.getPropertyValue('--meter-low').trim() || '#2ac48a',
    mid: s.getPropertyValue('--meter-mid').trim() || '#ebb142',
    high: s.getPropertyValue('--meter-high').trim() || '#ee535a',
    accent: s.getPropertyValue('--accent').trim() || '#32a8c2',
    text: s.getPropertyValue('--text-primary').trim() || '#f1f4f8',
    muted: s.getPropertyValue('--text-muted').trim() || '#626c7c',
  };
}

let cachedPalette: MeterPalette | null = null;
let observerStarted = false;
function getPalette(): MeterPalette {
  if (!cachedPalette) {
    cachedPalette = readPalette();
  }
  if (!observerStarted && typeof MutationObserver !== 'undefined') {
    observerStarted = true;
    const obs = new MutationObserver(() => {
      cachedPalette = readPalette();
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent', 'class'],
    });
  }
  return cachedPalette;
}

interface ChannelBallistics {
  peak: number;
  rms: number;
  hold: number;
  holdTimer: number;
  clip: boolean;
}

function createChannel(): ChannelBallistics {
  return { peak: 0, rms: 0, hold: 0, holdTimer: 0, clip: false };
}

function stepChannel(ch: ChannelBallistics, rawPeak: number, rawRms: number, dt: number): void {
  if (rawPeak >= ch.peak) {
    ch.peak = rawPeak;
  } else {
    ch.peak = Math.max(rawPeak, ch.peak * Math.exp(-dt * 9.5));
    if (ch.peak < 0.0008) ch.peak = 0;
  }

  if (rawRms >= ch.rms) {
    ch.rms += (rawRms - ch.rms) * (1 - Math.exp(-dt * 28));
  } else {
    ch.rms = Math.max(rawRms, ch.rms * Math.exp(-dt * 5.8));
    if (ch.rms < 0.0008) ch.rms = 0;
  }

  if (rawPeak >= ch.hold) {
    ch.hold = rawPeak;
    ch.holdTimer = 0.9;
  } else if (ch.holdTimer > 0) {
    ch.holdTimer -= dt;
  } else {
    ch.hold *= Math.exp(-dt * 3.4);
    if (ch.hold < 0.001) ch.hold = 0;
  }

  if (rawPeak >= 0.994) {
    ch.clip = true;
  }
}

function readSource(
  frame: LiveMeterFrame,
  source: MeterSource
): { pL: number; pR: number; rL: number; rR: number } {
  switch (source.kind) {
    case 'master':
      if (source.muted) return { pL: 0, pR: 0, rL: 0, rR: 0 };
      return {
        pL: frame.master.peakL,
        pR: frame.master.peakR,
        rL: frame.master.rmsL,
        rR: frame.master.rmsR,
      };
    case 'send-reverb':
      if (source.enabled === false) return { pL: 0, pR: 0, rL: 0, rR: 0 };
      return {
        pL: frame.sendReverb.peakL,
        pR: frame.sendReverb.peakR,
        rL: frame.sendReverb.rmsL,
        rR: frame.sendReverb.rmsR,
      };
    case 'send-delay':
      if (source.enabled === false) return { pL: 0, pR: 0, rL: 0, rR: 0 };
      return {
        pL: frame.sendDelay.peak,
        pR: frame.sendDelay.peak,
        rL: frame.sendDelay.rms,
        rR: frame.sendDelay.rms,
      };
    case 'input':
      return {
        pL: frame.input.peak,
        pR: frame.input.peak,
        rL: frame.input.rms,
        rR: frame.input.rms,
      };
    case 'track': {
      if (source.muted) return { pL: 0, pR: 0, rL: 0, rR: 0 };
      const t = frame.tracks.get(source.trackId);
      let pL = t?.peakL ?? 0;
      let pR = t?.peakR ?? 0;
      let rL = t?.rmsL ?? 0;
      let rR = t?.rmsR ?? 0;
      if (source.includeInput) {
        if (frame.input.peak > pL) pL = frame.input.peak;
        if (frame.input.peak > pR) pR = frame.input.peak;
        if (frame.input.rms > rL) rL = frame.input.rms;
        if (frame.input.rms > rR) rR = frame.input.rms;
      }
      return { pL, pR, rL, rR };
    }
  }
}

export const MeterFader: React.FC<MeterFaderProps> = ({
  source,
  value,
  max = 1.4125,
  defaultValue = 1.0,
  mode = 'stereo',
  color = 'var(--accent)',
  muted = false,
  disabled = false,
  useAccentLow = false,
  ariaLabel = 'Volume meter fader',
  onChange,
  onClearMute,
  offLabel,
}) => {
  const isStereo = mode === 'stereo';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackAreaRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const chLRef = useRef<ChannelBallistics>(createChannel());
  const chRRef = useRef<ChannelBallistics>(createChannel());
  const sizeRef = useRef({ w: 0, h: 0 });
  const dragRef = useRef<{ startY: number; startNorm: number; moved: boolean } | null>(null);

  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const barW = isStereo ? 6 : 11;
  const barGap = 2;
  const meterW = isStereo ? barW * 2 + barGap : barW;
  const clipZoneH = 4;

  const gainNorm = linearToNorm(muted ? 0 : value);

  const clampGain = (g: number) => Math.max(0, Math.min(max, Number(g.toFixed(4))));

  const gainFromNorm = (norm: number) => {
    const db = normToDb(norm);
    return clampGain(dbToGain(db));
  };

  const normFromClientY = (clientY: number) => {
    const el = trackAreaRef.current;
    if (!el) return gainNorm;
    const rect = el.getBoundingClientRect();
    const usableH = Math.max(8, rect.height - clipZoneH - 2);
    const barTop = rect.top + clipZoneH + 2;
    return Math.max(0, Math.min(1, 1 - (clientY - barTop) / usableH));
  };

  // Paint 60fps Canvas2D meter directly (zero React re-renders per frame)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const paint = () => {
      const { w, h } = sizeRef.current;
      if (w <= 0 || h <= 0) return;
      const pal = getPalette();
      ctx.clearRect(0, 0, w, h);

      const usableH = Math.max(8, h - clipZoneH - 2);
      const barTop = clipZoneH + 2;
      const barBottom = barTop + usableH;
      const segStep = usableH >= 72 ? 3.5 : 3;
      const segH = segStep - 1.05;

      const zeroStop = dbToNorm(0);
      const midStop = dbToNorm(-12);
      const warnStop = dbToNorm(-4);

      const grad = ctx.createLinearGradient(0, barBottom, 0, barTop);
      grad.addColorStop(0, useAccentLow ? pal.accent : pal.low);
      grad.addColorStop(0.28, pal.low);
      grad.addColorStop(Math.min(0.95, midStop), pal.low);
      grad.addColorStop(Math.min(0.97, warnStop), pal.mid);
      grad.addColorStop(Math.min(0.99, zeroStop), pal.high);
      grad.addColorStop(1, pal.high);

      const channels = isStereo ? [chLRef.current, chRRef.current] : [chLRef.current];

      channels.forEach((ch, idx) => {
        const x = idx * (barW + barGap);

        // Clip cap LED at very top
        ctx.fillStyle = ch.clip ? pal.high : pal.track;
        if (ch.clip) {
          ctx.shadowColor = pal.high;
          ctx.shadowBlur = 4;
        }
        ctx.beginPath();
        ctx.roundRect(x, 0, barW, clipZoneH, 1);
        ctx.fill();
        ctx.shadowBlur = 0;

        // Recessed channel trough
        ctx.fillStyle = pal.track;
        ctx.beginPath();
        ctx.roundRect(x, barTop, barW, usableH, 1.2);
        ctx.fill();

        const peakNorm = linearToNorm(ch.peak);
        const rmsNorm = linearToNorm(ch.rms);
        const holdNorm = linearToNorm(ch.hold);

        for (let y = barBottom - segH; y >= barTop - 0.2; y -= segStep) {
          const cellTop = Math.max(barTop, y);
          const cellH = Math.min(segH, barBottom - cellTop);
          if (cellH <= 0.5) continue;
          const cellNorm = (barBottom - (cellTop + cellH * 0.5)) / usableH;

          ctx.globalAlpha = 0.09;
          ctx.fillStyle = pal.muted;
          ctx.fillRect(x + 0.35, cellTop, barW - 0.7, cellH);

          if (cellNorm <= peakNorm && peakNorm > 0.002) {
            const isRms = cellNorm <= rmsNorm;
            const isCrest = peakNorm - cellNorm < (segStep / usableH) * 1.4;
            ctx.fillStyle = grad;
            ctx.globalAlpha = isCrest ? 1 : isRms ? 0.96 : 0.62;
            ctx.fillRect(x + 0.2, cellTop, barW - 0.4, cellH);
          }
        }
        ctx.globalAlpha = 1;

        if (peakNorm > 0.01) {
          const tipY = barBottom - peakNorm * usableH;
          ctx.fillStyle = peakNorm >= zeroStop ? pal.high : pal.text;
          ctx.globalAlpha = 0.5;
          ctx.fillRect(x, tipY - 0.5, barW, 1.1);
          ctx.globalAlpha = 1;
        }

        if (holdNorm > 0.015) {
          const hy = barBottom - Math.min(1, holdNorm) * usableH;
          ctx.fillStyle = ch.clip || holdNorm >= zeroStop ? pal.high : pal.text;
          ctx.globalAlpha = 0.9;
          ctx.fillRect(x, Math.max(barTop, hy - 0.75), barW, 1.5);
          ctx.globalAlpha = 1;
        }
      });
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      sizeRef.current = { w, h };
      const pxW = Math.round(w * dpr);
      const pxH = Math.round(h * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const unsub = audioEngine.subscribeMeters((frame, dt) => {
      const src = sourceRef.current;
      const { pL, pR, rL, rR } = readSource(frame, src);
      stepChannel(chLRef.current, pL, rL, dt);
      stepChannel(chRRef.current, pR, rR, dt);
      paint();
    });

    return () => {
      unsub();
      ro.disconnect();
    };
  }, [isStereo, barW, useAccentLow]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const rect = trackAreaRef.current?.getBoundingClientRect();
    // Clicking the clip cap at the very top clears clip hold instead of slamming volume up
    if (rect && e.clientY - rect.top <= clipZoneH + 1) {
      chLRef.current = createChannel();
      chRRef.current = createChannel();
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const nextNorm = e.shiftKey ? gainNorm : normFromClientY(e.clientY);
    dragRef.current = { startY: e.clientY, startNorm: nextNorm, moved: false };
    if (!e.shiftKey) {
      if (muted) onClearMute?.();
      onChange(gainFromNorm(nextNorm));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragRef.current || !trackAreaRef.current) return;
    e.stopPropagation();
    const rect = trackAreaRef.current.getBoundingClientRect();
    const usableH = Math.max(8, rect.height - clipZoneH - 2);
    if (Math.abs(e.clientY - dragRef.current.startY) > 1) {
      dragRef.current.moved = true;
    }
    if (e.shiftKey) {
      const dy = dragRef.current.startY - e.clientY;
      const fineNorm = Math.max(0, Math.min(1, dragRef.current.startNorm + (dy / usableH) * 0.25));
      if (muted && fineNorm > 0) onClearMute?.();
      onChange(gainFromNorm(fineNorm));
    } else {
      const nextNorm = normFromClientY(e.clientY);
      dragRef.current.startY = e.clientY;
      dragRef.current.startNorm = nextNorm;
      if (muted && nextNorm > 0) onClearMute?.();
      onChange(gainFromNorm(nextNorm));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.stopPropagation();
    setDragging(false);
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const db = value <= 0.0008 ? MIN_DB : gainToDbNum(value);
    const step = e.shiftKey ? 0.5 : 1.5;
    const nextDb = db - Math.sign(e.deltaY) * step;
    if (nextDb <= MIN_DB) {
      onChange(0);
    } else {
      if (muted) onClearMute?.();
      onChange(clampGain(dbToGain(Math.min(MAX_DB, nextDb))));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const db = value <= 0.0008 ? MIN_DB : gainToDbNum(value);
    const step = e.shiftKey ? 0.5 : 1.5;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (muted) onClearMute?.();
      onChange(clampGain(dbToGain(Math.min(MAX_DB, db + step))));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const nextDb = db - step;
      onChange(nextDb <= MIN_DB ? 0 : clampGain(dbToGain(nextDb)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (muted) onClearMute?.();
      onChange(max);
    } else if (e.key === '0') {
      e.preventDefault();
      if (muted) onClearMute?.();
      onChange(defaultValue);
    }
  };

  // Inline editable dB pill at bottom
  const beginEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    const initial = value <= 0.0008 ? '-inf' : gainToDbNum(value).toFixed(1);
    setDraft(initial);
    setEditing(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  };

  const commitEdit = () => {
    setEditing(false);
    const raw = draft.trim().toLowerCase().replace(/db$/i, '').trim();
    if (!raw) return;
    if (raw === '-inf' || raw === 'inf' || raw === '-∞' || raw === '-') {
      onChange(0);
      return;
    }
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    if (parsed <= MIN_DB) {
      onChange(0);
      return;
    }
    const clampedDb = Math.min(MAX_DB, Math.max(MIN_DB, parsed));
    if (muted) onClearMute?.();
    onChange(clampGain(dbToGain(clampedDb)));
  };

  const pointerActive = dragging || hovered;
  const thumbColor = muted || disabled ? 'var(--text-muted)' : dragging ? color : 'var(--text-primary)';

  const glowColor = muted || disabled ? 'var(--text-muted)' : color;

  return (
    <div
      className="flex flex-col items-center gap-1.5 w-full flex-1 min-h-0 select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Integrated Ableton-style Meter + Tick Scale + Triangular Slider */}
      <div
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={Number(max.toFixed(2))}
        aria-valuenow={Number(value.toFixed(2))}
        aria-valuetext={`${formatDbPill(value)} dB`}
        title="Drag meter to adjust volume · Shift+Drag for fine · Double-click to reset to 0 dB"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (muted) onClearMute?.();
          onChange(defaultValue);
        }}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className="relative flex items-stretch justify-center flex-1 min-h-[48px] w-full cursor-ns-resize touch-none outline-none px-0.5"
      >
        <div
          ref={trackAreaRef}
          className="relative flex items-stretch h-full"
          style={{ width: meterW + 30 }}
        >
          {/* 60fps Stereo/Mono Meter Canvas (recessed housing with soft hover glow) */}
          <div
            className="relative h-full rounded-[2.5px] p-[1px] shrink-0 transition-shadow duration-150 ease-out"
            style={{
              width: meterW + 2,
              backgroundColor: 'var(--meter-track)',
              boxShadow: dragging
                ? `inset 0 0 0 1px color-mix(in srgb, ${glowColor} 72%, transparent), 0 0 12px -1px color-mix(in srgb, ${glowColor} 38%, transparent)`
                : pointerActive
                ? `inset 0 0 0 1px color-mix(in srgb, ${glowColor} 45%, transparent), 0 0 9px -2px color-mix(in srgb, ${glowColor} 26%, transparent)`
                : 'inset 0 0 0 1px rgba(255,255,255,0.06)',
            }}
          >
            <canvas ref={canvasRef} className="w-full h-full block" />
          </div>

          {/* Right-side Ableton dB tick rail + labels */}
          <div className="relative flex-1 min-w-[26px] ml-[2px] h-full pointer-events-none">
            {SCALE_TICKS.map((db) => {
              const n = dbToNorm(db);
              const pct = n * 100;
              return (
                <div
                  key={db}
                  className="absolute left-0 right-0 flex items-center"
                  style={{
                    top: `calc(${clipZoneH + 2}px + (100% - ${clipZoneH + 2}px) * ${1 - n})`,
                    transform: 'translateY(-50%)',
                    opacity: pct < 4 ? 0.55 : db === 0 ? 0.95 : 0.65,
                  }}
                >
                  <span
                    className="w-[4px] h-px shrink-0"
                    style={{
                      backgroundColor: db === 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  />
                  <span
                    className="font-mono text-[8.5px] leading-none tabular-nums ml-[4px]"
                    style={{
                      color: db === 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: db === 0 ? 600 : 400,
                    }}
                  >
                    {Math.abs(db)}
                  </span>
                </div>
              );
            })}

            {/* Iconic Ableton Left-Pointing Triangular Fader Pointer */}
            <div
              className="absolute left-[-3px] pointer-events-none transition-[transform,filter] duration-150 ease-out"
              style={{
                top: `calc(${clipZoneH + 2}px + (100% - ${clipZoneH + 2}px) * ${1 - gainNorm})`,
                transform: `translateY(-50%) scale(${dragging ? 1.14 : hovered ? 1.07 : 1})`,
                filter: dragging
                  ? `drop-shadow(0 0 5px color-mix(in srgb, ${glowColor} 65%, transparent)) drop-shadow(0 1px 1.5px rgba(0,0,0,0.6))`
                  : hovered
                  ? `drop-shadow(0 0 4px color-mix(in srgb, ${glowColor} 45%, transparent)) drop-shadow(0 1px 1.5px rgba(0,0,0,0.55))`
                  : 'drop-shadow(0 1px 1.5px rgba(0,0,0,0.65))',
              }}
            >
              <svg width="11" height="12" viewBox="0 0 11 12" fill="none">
                <path
                  d="M1 6L9.5 1.2V10.8L1 6Z"
                  fill={thumbColor}
                  stroke="#0b0d11"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>

          {/* Subtle horizontal hairline across the meter at exact gain level */}
          <div
            className="absolute pointer-events-none transition-[opacity,box-shadow,background-color] duration-150 ease-out"
            style={{
              left: 1,
              width: meterW,
              top: `calc(${clipZoneH + 2}px + (100% - ${clipZoneH + 2}px) * ${1 - gainNorm})`,
              height: 1,
              transform: 'translateY(-50%)',
              backgroundColor: pointerActive ? glowColor : 'rgba(255,255,255,0.55)',
              opacity: dragging ? 0.95 : hovered ? 0.72 : 0.22,
              boxShadow: pointerActive
                ? `0 0 4px color-mix(in srgb, ${glowColor} 55%, transparent)`
                : 'none',
            }}
          />
        </div>
      </div>

      {/* Bottom Editable dB Readout Pill (click to type exact dB) */}
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              commitEdit();
            } else if (e.key === 'Escape') {
              setEditing(false);
            }
          }}
          aria-label={`${ariaLabel} dB input`}
          className="w-[56px] h-[18px] px-1.5 rounded-full border text-center font-mono text-[10px] leading-none tabular-nums outline-none"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: color,
            color: 'var(--text-primary)',
          }}
        />
      ) : (
        <button
          type="button"
          onClick={beginEdit}
          title="Click to type volume in dB (e.g. -6, 0, +2, -inf)"
          aria-label={`Edit ${ariaLabel} (${formatDbPill(value, offLabel)} dB)`}
          className="w-[56px] h-[18px] px-1.5 rounded-full border font-mono text-[10px] leading-none tabular-nums cursor-text transition-colors hover:border-[var(--border-strong)]"
          style={{
            backgroundColor: 'var(--bg-sunken)',
            borderColor: dragging ? color : 'var(--border-subtle)',
            color: disabled || muted ? 'var(--text-muted)' : value > 1.005 ? 'var(--meter-high)' : 'var(--text-primary)',
          }}
        >
          {formatDbPill(value, offLabel)}
        </button>
      )}
    </div>
  );
};
