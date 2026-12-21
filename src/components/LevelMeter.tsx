import React, { useEffect, useRef } from 'react';
import { audioEngine, LiveMeterFrame } from '../audio/engine';

export type MeterSource =
  | { kind: 'master'; muted?: boolean }
  | { kind: 'send-reverb'; enabled?: boolean }
  | { kind: 'send-delay'; enabled?: boolean }
  | { kind: 'track'; trackId: string; muted?: boolean; includeInput?: boolean }
  | { kind: 'input' };

interface LevelMeterProps {
  source?: MeterSource;
  level?: number; // static fallback 0..1.4
  levelL?: number;
  levelR?: number;
  mode?: 'mono' | 'stereo';
  orientation?: 'vertical' | 'horizontal';
  thickness?: number; // per-bar width (vertical) or height (horizontal)
  length?: number | string;
  showLabels?: boolean; // tiny L/R or M caption under vertical meters
  showScaleTicks?: boolean; // subtle etched dB ticks between stereo bars
  useAccentLow?: boolean; // blend low range slightly toward theme accent
  onReset?: () => void;
}

const MIN_DB = -60;
const MAX_DB = 3;
const DB_RANGE = MAX_DB - MIN_DB;

function linearToNorm(linear: number): number {
  if (linear <= 0.0008) return 0;
  const db = 20 * Math.log10(linear);
  if (db <= MIN_DB) return 0;
  if (db >= MAX_DB) return 1;
  // Slightly expanded upper range for crisp visual resolution near -18..0 dB
  const linearNorm = (db - MIN_DB) / DB_RANGE;
  return Math.pow(linearNorm, 1.08);
}

function dbToNorm(db: number): number {
  if (db <= MIN_DB) return 0;
  if (db >= MAX_DB) return 1;
  return Math.pow((db - MIN_DB) / DB_RANGE, 1.08);
}

interface MeterPalette {
  track: string;
  low: string;
  mid: string;
  high: string;
  accent: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
}

function readThemePalette(): MeterPalette {
  const s = getComputedStyle(document.documentElement);
  return {
    track: s.getPropertyValue('--meter-track').trim() || '#0a0c10',
    low: s.getPropertyValue('--meter-low').trim() || '#2ac48a',
    mid: s.getPropertyValue('--meter-mid').trim() || '#ebb142',
    high: s.getPropertyValue('--meter-high').trim() || '#ee535a',
    accent: s.getPropertyValue('--accent').trim() || '#32a8c2',
    surface: s.getPropertyValue('--bg-surface').trim() || '#111419',
    text: s.getPropertyValue('--text-primary').trim() || '#f1f4f8',
    muted: s.getPropertyValue('--text-muted').trim() || '#626c7c',
    border: s.getPropertyValue('--border-subtle').trim() || '#1f242d',
  };
}

// Shared cached palette updated instantly on theme/accent changes
let cachedPalette: MeterPalette | null = null;
let paletteObserverStarted = false;
function getPalette(): MeterPalette {
  if (!cachedPalette) {
    cachedPalette = readThemePalette();
  }
  if (!paletteObserverStarted && typeof MutationObserver !== 'undefined') {
    paletteObserverStarted = true;
    const obs = new MutationObserver(() => {
      cachedPalette = readThemePalette();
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
  // Instant 0-frame attack; smooth dt-calibrated exponential decay
  if (rawPeak >= ch.peak) {
    ch.peak = rawPeak;
  } else {
    const decay = Math.exp(-dt * 9.5); // crisp transient falloff
    ch.peak = Math.max(rawPeak, ch.peak * decay);
    if (ch.peak < 0.0008) ch.peak = 0;
  }

  if (rawRms >= ch.rms) {
    const attack = 1 - Math.exp(-dt * 28);
    ch.rms += (rawRms - ch.rms) * attack;
  } else {
    const decay = Math.exp(-dt * 5.8);
    ch.rms = Math.max(rawRms, ch.rms * decay);
    if (ch.rms < 0.0008) ch.rms = 0;
  }

  if (rawPeak >= ch.hold) {
    ch.hold = rawPeak;
    ch.holdTimer = 0.9; // 900ms peak hold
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

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
  ctx.fill();
}

export const LevelMeter: React.FC<LevelMeterProps> = ({
  source,
  level = 0,
  levelL,
  levelR,
  mode = 'mono',
  orientation = 'vertical',
  thickness = 6,
  length = '100%',
  showLabels = false,
  showScaleTicks = false,
  useAccentLow = false,
  onReset,
}) => {
  const isStereo = mode === 'stereo';
  const isVertical = orientation === 'vertical';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelLRef = useRef<HTMLSpanElement | null>(null);
  const labelRRef = useRef<HTMLSpanElement | null>(null);
  const chLRef = useRef<ChannelBallistics>(createChannel());
  const chRRef = useRef<ChannelBallistics>(createChannel());
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const staticRef = useRef({ level, levelL, levelR });
  staticRef.current = { level, levelL, levelR };
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });

  const gap = isVertical ? (showScaleTicks && isStereo ? 5 : 3) : 2.5;
  const clipZoneSize = isVertical ? 3.5 : 3;
  const cssCrossSize = isStereo ? thickness * 2 + gap : thickness;

  const paintCanvas = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    if (w <= 0 || h <= 0) return;
    const pal = getPalette();
    ctx.clearRect(0, 0, w, h);

    const chL = chLRef.current;
    const chR = chRRef.current;
    const channels = isStereo ? [chL, chR] : [chL];

    const zeroStop = dbToNorm(0);
    const midStop = dbToNorm(-12);
    const warnStop = dbToNorm(-4);

    if (isVertical) {
      const usableH = Math.max(8, h - clipZoneSize - 2);
      const barTop = clipZoneSize + 2;
      const barBottom = barTop + usableH;
      const barW = thickness;
      const segStep = usableH >= 72 ? 3.5 : 3;
      const segH = segStep - 1.1;

      // Subtle gradient spanning the full bar height
      const grad = ctx.createLinearGradient(0, barBottom, 0, barTop);
      grad.addColorStop(0, useAccentLow ? pal.accent : pal.low);
      grad.addColorStop(0.28, pal.low);
      grad.addColorStop(Math.min(0.95, midStop), pal.low);
      grad.addColorStop(Math.min(0.97, warnStop), pal.mid);
      grad.addColorStop(Math.min(0.99, zeroStop), pal.high);
      grad.addColorStop(1, pal.high);

      // Subtle recessed unlit track + center ticks
      if (showScaleTicks && isStereo && usableH >= 68) {
        const ticks = [0, -6, -12, -24, -48];
        const midX = w * 0.5;
        ctx.fillStyle = pal.muted;
        ctx.globalAlpha = 0.42;
        for (const db of ticks) {
          const ty = barBottom - dbToNorm(db) * usableH;
          ctx.fillRect(midX - 1.5, Math.round(ty) - 0.5, 3, 1);
        }
        ctx.globalAlpha = 1;
      }

      channels.forEach((ch, idx) => {
        const x = idx * (barW + gap);

        // Clip cap LED at very top
        ctx.fillStyle = ch.clip ? pal.high : pal.track;
        if (ch.clip) {
          ctx.shadowColor = pal.high;
          ctx.shadowBlur = 5;
        }
        drawRoundedRect(ctx, x, 0, barW, clipZoneSize, 1.2);
        ctx.shadowBlur = 0;

        // Recessed channel background
        ctx.fillStyle = pal.track;
        drawRoundedRect(ctx, x, barTop, barW, usableH, 1.5);

        const peakNorm = linearToNorm(ch.peak);
        const rmsNorm = linearToNorm(ch.rms);
        const holdNorm = linearToNorm(ch.hold);

        // Draw crisp micro-LED cells bottom-to-top
        for (let y = barBottom - segH; y >= barTop - 0.2; y -= segStep) {
          const cellTop = Math.max(barTop, y);
          const cellH = Math.min(segH, barBottom - cellTop);
          if (cellH <= 0.5) continue;
          const cellNorm = (barBottom - (cellTop + cellH * 0.5)) / usableH;

          // Faint unlit micro-cell for modern console texture
          ctx.globalAlpha = 0.1;
          ctx.fillStyle = pal.muted;
          drawRoundedRect(ctx, x + 0.35, cellTop, barW - 0.7, cellH, 0.8);

          if (cellNorm <= peakNorm && peakNorm > 0.002) {
            // Dual-layer brightness: RMS body is full intensity, transient peak crest is vivid & crisp
            const isRms = cellNorm <= rmsNorm;
            const isCrest = peakNorm - cellNorm < segStep / usableH * 1.4;
            ctx.fillStyle = grad;
            ctx.globalAlpha = isCrest ? 1 : isRms ? 0.96 : 0.62;
            drawRoundedRect(ctx, x + 0.2, cellTop, barW - 0.4, cellH, 0.8);
          }
        }
        ctx.globalAlpha = 1;

        // Luminous top crest hairline for razor-sharp transient visibility
        if (peakNorm > 0.01) {
          const tipY = barBottom - peakNorm * usableH;
          ctx.fillStyle = peakNorm >= zeroStop ? pal.high : pal.text;
          ctx.globalAlpha = 0.48;
          ctx.fillRect(x, tipY - 0.5, barW, 1.2);
          ctx.globalAlpha = 1;
        }

        // Precision floating peak-hold needle
        if (holdNorm > 0.015) {
          const hy = barBottom - Math.min(1, holdNorm) * usableH;
          ctx.fillStyle = ch.clip || holdNorm >= zeroStop ? pal.high : pal.text;
          ctx.globalAlpha = 0.9;
          ctx.fillRect(x, Math.max(barTop, hy - 0.75), barW, 1.5);
          ctx.globalAlpha = 1;
        }
      });
    } else {
      const usableW = Math.max(12, w - clipZoneSize - 2);
      const barH = thickness;
      const segStep = 3.2;
      const segW = segStep - 1.0;

      const grad = ctx.createLinearGradient(0, 0, usableW, 0);
      grad.addColorStop(0, useAccentLow ? pal.accent : pal.low);
      grad.addColorStop(0.28, pal.low);
      grad.addColorStop(Math.min(0.95, midStop), pal.low);
      grad.addColorStop(Math.min(0.97, warnStop), pal.mid);
      grad.addColorStop(Math.min(0.99, zeroStop), pal.high);
      grad.addColorStop(1, pal.high);

      channels.forEach((ch, idx) => {
        const y = idx * (barH + gap);

        // Clip cap LED at far right
        const clipX = usableW + 2;
        ctx.fillStyle = ch.clip ? pal.high : pal.track;
        if (ch.clip) {
          ctx.shadowColor = pal.high;
          ctx.shadowBlur = 4;
        }
        drawRoundedRect(ctx, clipX, y, clipZoneSize, barH, 1);
        ctx.shadowBlur = 0;

        // Recessed channel background
        ctx.fillStyle = pal.track;
        drawRoundedRect(ctx, 0, y, usableW, barH, 1.2);

        const peakNorm = linearToNorm(ch.peak);
        const rmsNorm = linearToNorm(ch.rms);
        const holdNorm = linearToNorm(ch.hold);

        for (let x = 0; x <= usableW - 1; x += segStep) {
          const cw = Math.min(segW, usableW - x);
          if (cw <= 0.5) continue;
          const cellNorm = (x + cw * 0.5) / usableW;

          ctx.globalAlpha = 0.1;
          ctx.fillStyle = pal.muted;
          drawRoundedRect(ctx, x, y + 0.25, cw, barH - 0.5, 0.6);

          if (cellNorm <= peakNorm && peakNorm > 0.002) {
            const isRms = cellNorm <= rmsNorm;
            const isCrest = peakNorm - cellNorm < (segStep / usableW) * 1.6;
            ctx.fillStyle = grad;
            ctx.globalAlpha = isCrest ? 1 : isRms ? 0.96 : 0.62;
            drawRoundedRect(ctx, x, y + 0.15, cw, barH - 0.3, 0.6);
          }
        }
        ctx.globalAlpha = 1;

        // Floating peak-hold hairline
        if (holdNorm > 0.015) {
          const hx = Math.min(usableW - 1.5, holdNorm * usableW);
          ctx.fillStyle = ch.clip || holdNorm >= zeroStop ? pal.high : pal.text;
          ctx.globalAlpha = 0.9;
          ctx.fillRect(hx, y, 1.5, barH);
          ctx.globalAlpha = 1;
        }
      });
    }

    // Update L/R/M label clip tint directly in DOM (zero React re-renders!)
    if (showLabels) {
      if (labelLRef.current) {
        labelLRef.current.style.color = chL.clip ? pal.high : '';
      }
      if (labelRRef.current) {
        labelRRef.current.style.color = chR.clip ? pal.high : '';
      }
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      sizeRef.current = { w, h, dpr };
      const pxW = Math.round(w * dpr);
      const pxH = Math.round(h * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintCanvas(ctx, w, h);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    // Subscribe directly to the shared 60fps+ engine metering loop
    let lastStaticTime = performance.now();
    let staticRaf: number | null = null;

    if (sourceRef.current) {
      const unsub = audioEngine.subscribeMeters((frame, dt) => {
        const src = sourceRef.current;
        if (!src) return;
        const { pL, pR, rL, rR } = readSource(frame, src);
        stepChannel(chLRef.current, pL, rL, dt);
        stepChannel(chRRef.current, pR, rR, dt);
        const { w, h } = sizeRef.current;
        paintCanvas(ctx, w, h);
      });
      return () => {
        unsub();
        ro.disconnect();
      };
    }

    // Static fallback loop when no live engine source is provided
    const staticTick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastStaticTime) / 1000));
      lastStaticTime = now;
      const st = staticRef.current;
      const rawL = isStereo ? (st.levelL ?? st.level) : st.level;
      const rawR = isStereo ? (st.levelR ?? st.level) : st.level;
      stepChannel(chLRef.current, rawL, rawL * 0.72, dt);
      stepChannel(chRRef.current, rawR, rawR * 0.72, dt);
      const { w, h } = sizeRef.current;
      paintCanvas(ctx, w, h);
      staticRaf = requestAnimationFrame(staticTick);
    };
    staticRaf = requestAnimationFrame(staticTick);

    return () => {
      if (staticRaf !== null) cancelAnimationFrame(staticRaf);
      ro.disconnect();
    };
  }, [isStereo, isVertical, thickness, showLabels, showScaleTicks, useAccentLow]);

  const handleReset = (e: React.MouseEvent) => {
    e.stopPropagation();
    chLRef.current = createChannel();
    chRRef.current = createChannel();
    if (labelLRef.current) labelLRef.current.style.color = '';
    if (labelRRef.current) labelRRef.current.style.color = '';
    onReset?.();
  };

  if (!isVertical) {
    return (
      <div
        onClick={handleReset}
        className="flex items-center cursor-pointer shrink-0 select-none"
        style={{ width: length, height: cssCrossSize }}
        title={isStereo ? 'Stereo meter L/R · 60fps (click to reset peak)' : 'Mono meter · 60fps (click to reset peak)'}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
    );
  }

  return (
    <div
      onClick={handleReset}
      className="flex flex-col items-center gap-1 h-full cursor-pointer select-none shrink-0"
      title={isStereo ? 'Stereo meter L/R · 60fps (click to reset peak)' : 'Mono meter · 60fps (click to reset peak)'}
    >
      <div
        className="relative flex-1 min-h-0"
        style={{ width: cssCrossSize, height: length === '100%' ? '100%' : length }}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
      {showLabels && (
        <div
          className="flex items-center justify-center font-mono text-[8px] leading-none tracking-wider shrink-0"
          style={{
            width: cssCrossSize,
            gap: isStereo ? `${Math.max(2, gap)}px` : 0,
            color: 'var(--text-muted)',
          }}
        >
          {isStereo ? (
            <>
              <span ref={labelLRef}>L</span>
              <span ref={labelRRef}>R</span>
            </>
          ) : (
            <span ref={labelLRef}>M</span>
          )}
        </div>
      )}
    </div>
  );
};
