import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/engine';
import {
  ChannelBallistics,
  createMeterChannel,
  dbToMeterNorm,
  getMeterPalette,
  MeterSource,
  paintHorizontalHybridChannel,
  paintVerticalHybridChannel,
  readMeterSource,
  stepMeterChannel,
} from '../utils/meterBallistics';

export type { MeterSource } from '../utils/meterBallistics';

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
  const chLRef = useRef<ChannelBallistics>(createMeterChannel());
  const chRRef = useRef<ChannelBallistics>(createMeterChannel());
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
    const pal = getMeterPalette();
    ctx.clearRect(0, 0, w, h);

    const chL = chLRef.current;
    const chR = chRRef.current;
    const channels = isStereo ? [chL, chR] : [chL];

    if (isVertical) {
      const usableH = Math.max(8, h - clipZoneSize - 2);
      const barTop = clipZoneSize + 2;
      const barBottom = barTop + usableH;
      const barW = thickness;

      if (showScaleTicks && isStereo && usableH >= 68) {
        const ticks = [0, -6, -12, -24, -48];
        const midX = w * 0.5;
        ctx.fillStyle = pal.muted;
        ctx.globalAlpha = 0.42;
        for (const db of ticks) {
          const ty = barBottom - dbToMeterNorm(db) * usableH;
          ctx.fillRect(midX - 1.5, Math.round(ty) - 0.5, 3, 1);
        }
        ctx.globalAlpha = 1;
      }

      channels.forEach((ch, idx) => {
        const x = idx * (barW + gap);
        paintVerticalHybridChannel(
          ctx,
          ch,
          x,
          barW,
          clipZoneSize,
          barTop,
          usableH,
          pal,
          useAccentLow
        );
      });
    } else {
      const usableW = Math.max(12, w - clipZoneSize - 2);
      const barH = thickness;

      channels.forEach((ch, idx) => {
        const y = idx * (barH + gap);
        paintHorizontalHybridChannel(
          ctx,
          ch,
          y,
          barH,
          clipZoneSize,
          usableW,
          pal,
          useAccentLow
        );
      });
    }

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

    let lastStaticTime = performance.now();
    let staticRaf: number | null = null;

    if (sourceRef.current) {
      const unsub = audioEngine.subscribeMeters((frame, dt) => {
        const src = sourceRef.current;
        if (!src) return;
        const { pL, pR, rL, rR } = readMeterSource(frame, src);
        stepMeterChannel(chLRef.current, pL, rL, dt);
        stepMeterChannel(chRRef.current, pR, rR, dt);
        const { w, h } = sizeRef.current;
        paintCanvas(ctx, w, h);
      });
      return () => {
        unsub();
        ro.disconnect();
      };
    }

    const staticTick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastStaticTime) / 1000));
      lastStaticTime = now;
      const st = staticRef.current;
      const rawL = isStereo ? (st.levelL ?? st.level) : st.level;
      const rawR = isStereo ? (st.levelR ?? st.level) : st.level;
      stepMeterChannel(chLRef.current, rawL, rawL * 0.72, dt);
      stepMeterChannel(chRRef.current, rawR, rawR * 0.72, dt);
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
    chLRef.current = createMeterChannel();
    chRRef.current = createMeterChannel();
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
