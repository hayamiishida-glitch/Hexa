import { LiveMeterFrame } from '../audio/engine';

export type MeterSource =
  | { kind: 'master'; muted?: boolean }
  | { kind: 'send-reverb'; enabled?: boolean }
  | { kind: 'send-delay'; enabled?: boolean }
  | { kind: 'track'; trackId: string; muted?: boolean; includeInput?: boolean }
  | { kind: 'input' };

export const METER_MIN_DB = -60;
export const METER_MAX_DB = 3;
export const METER_DB_RANGE = METER_MAX_DB - METER_MIN_DB;
const CURVE_EXP = 1.08;

export function linearToMeterNorm(linear: number): number {
  if (linear <= 0.0015) return 0;
  const db = 20 * Math.log10(linear);
  if (db <= METER_MIN_DB) return 0;
  if (db >= METER_MAX_DB) return 1;
  return Math.pow((db - METER_MIN_DB) / METER_DB_RANGE, CURVE_EXP);
}

export function dbToMeterNorm(db: number): number {
  if (!Number.isFinite(db) || db <= METER_MIN_DB) return 0;
  if (db >= METER_MAX_DB) return 1;
  return Math.pow((db - METER_MIN_DB) / METER_DB_RANGE, CURVE_EXP);
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface MeterPalette {
  track: string;
  low: string;
  mid: string;
  high: string;
  accent: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  lowRgb: RgbColor;
  midRgb: RgbColor;
  highRgb: RgbColor;
  accentRgb: RgbColor;
  textRgb: RgbColor;
}

function parseColorToRgb(colorStr: string, fallback: RgbColor): RgbColor {
  const s = colorStr.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
    };
  }
  return fallback;
}

export function mixRgb(a: RgbColor, b: RgbColor, t: number, alpha = 1): string {
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  if (alpha >= 0.999) return `rgb(${r}, ${g}, ${bl})`;
  return `rgba(${r}, ${g}, ${bl}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function readThemePalette(): MeterPalette {
  const s = getComputedStyle(document.documentElement);
  const low = s.getPropertyValue('--meter-low').trim() || '#2ac48a';
  const mid = s.getPropertyValue('--meter-mid').trim() || '#ebb142';
  const high = s.getPropertyValue('--meter-high').trim() || '#ee535a';
  const accent = s.getPropertyValue('--accent').trim() || '#32a8c2';
  const text = s.getPropertyValue('--text-primary').trim() || '#f1f4f8';

  return {
    track: s.getPropertyValue('--meter-track').trim() || '#0a0c10',
    low,
    mid,
    high,
    accent,
    surface: s.getPropertyValue('--bg-surface').trim() || '#111419',
    text,
    muted: s.getPropertyValue('--text-muted').trim() || '#626c7c',
    border: s.getPropertyValue('--border-subtle').trim() || '#1f242d',
    lowRgb: parseColorToRgb(low, { r: 42, g: 196, b: 138 }),
    midRgb: parseColorToRgb(mid, { r: 235, g: 177, b: 66 }),
    highRgb: parseColorToRgb(high, { r: 238, g: 83, b: 90 }),
    accentRgb: parseColorToRgb(accent, { r: 50, g: 168, b: 194 }),
    textRgb: parseColorToRgb(text, { r: 241, g: 244, b: 248 }),
  };
}

let cachedPalette: MeterPalette | null = null;
let paletteObserverStarted = false;
export function getMeterPalette(): MeterPalette {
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

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface ChannelBallistics {
  peak: number;
  rms: number;
  heat: number; // smoothed color warmth envelope
  hold: number;
  holdTimer: number;
  holdAlpha: number;
  clip: boolean;
  clipFlash: number;
}

export function createMeterChannel(): ChannelBallistics {
  return {
    peak: 0,
    rms: 0,
    heat: 0,
    hold: 0,
    holdTimer: 0,
    holdAlpha: 0,
    clip: false,
    clipFlash: 0,
  };
}

/**
 * Classic Studio PPM Ballistics:
 * - Instantaneous 0-frame transient attack
 * - Smooth calibrated exponential peak release (~20 dB/s)
 * - Damped RMS body envelope
 * - 1.2s floating peak-hold shelf with smooth glide & fade
 * - Smoothed color heat envelope for perceptual emerald -> amber -> coral-red transitions
 */
export function stepMeterChannel(
  ch: ChannelBallistics,
  rawPeak: number,
  rawRms: number,
  dt: number
): void {
  const reduced = prefersReducedMotion();

  if (rawPeak >= ch.peak) {
    ch.peak = rawPeak;
  } else {
    const rate = reduced ? 16 : 7.8;
    ch.peak = Math.max(rawPeak, ch.peak * Math.exp(-dt * rate));
    if (ch.peak < 0.0015) ch.peak = 0;
  }

  if (rawRms >= ch.rms) {
    const attack = reduced ? 1 : 1 - Math.exp(-dt * 24);
    ch.rms += (rawRms - ch.rms) * attack;
  } else {
    const decay = Math.exp(-dt * (reduced ? 14 : 5.2));
    ch.rms = Math.max(rawRms, ch.rms * decay);
    if (ch.rms < 0.0015) ch.rms = 0;
  }

  // Color warmth envelope follows peak rapidly upward and cools smoothly downward
  const heatTarget = Math.max(rawPeak, ch.peak);
  if (heatTarget >= ch.heat) {
    ch.heat += (heatTarget - ch.heat) * (reduced ? 1 : 1 - Math.exp(-dt * 20));
  } else {
    ch.heat = Math.max(heatTarget, ch.heat * Math.exp(-dt * 4.5));
    if (ch.heat < 0.0015 && ch.peak === 0) ch.heat = 0;
  }

  // 1.2s Classic Studio PPM Floating Peak Hold
  if (rawPeak >= ch.hold) {
    ch.hold = rawPeak;
    ch.holdTimer = 1.2;
    ch.holdAlpha = 1;
  } else if (ch.holdTimer > 0) {
    ch.holdTimer = Math.max(0, ch.holdTimer - dt);
    ch.holdAlpha = 0.96;
  } else {
    ch.hold *= Math.exp(-dt * (reduced ? 10 : 2.5));
    ch.holdAlpha = Math.max(0, ch.holdAlpha * Math.exp(-dt * 1.45));
    if (ch.hold < 0.0012 || ch.holdAlpha < 0.04) {
      ch.hold = 0;
      ch.holdAlpha = 0;
    }
  }

  if (rawPeak >= 0.994) {
    if (!ch.clip) ch.clipFlash = 1;
    ch.clip = true;
  }
  if (ch.clipFlash > 0) {
    ch.clipFlash = Math.max(0, ch.clipFlash - dt * 2.8);
  }
}

export function readMeterSource(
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

export function getDynamicLoudnessRgb(
  norm: number,
  pal: MeterPalette,
  useAccentLow: boolean
): RgbColor {
  const midStop = dbToMeterNorm(-14); // ~0.73
  const warnStop = dbToMeterNorm(-4); // ~0.89
  const zeroStop = dbToMeterNorm(0);  // ~0.95

  const baseLow = useAccentLow ? pal.accentRgb : pal.lowRgb;
  if (norm <= 0.25) {
    return baseLow;
  }
  if (norm <= midStop) {
    const t = (norm - 0.25) / Math.max(0.01, midStop - 0.25);
    return {
      r: Math.round(baseLow.r + (pal.lowRgb.r - baseLow.r) * t),
      g: Math.round(baseLow.g + (pal.lowRgb.g - baseLow.g) * t),
      b: Math.round(baseLow.b + (pal.lowRgb.b - baseLow.b) * t),
    };
  }
  if (norm <= warnStop) {
    const t = (norm - midStop) / Math.max(0.01, warnStop - midStop);
    return {
      r: Math.round(pal.lowRgb.r + (pal.midRgb.r - pal.lowRgb.r) * t),
      g: Math.round(pal.lowRgb.g + (pal.midRgb.g - pal.lowRgb.g) * t),
      b: Math.round(pal.lowRgb.b + (pal.midRgb.b - pal.lowRgb.b) * t),
    };
  }
  if (norm <= zeroStop) {
    const t = (norm - warnStop) / Math.max(0.01, zeroStop - warnStop);
    return {
      r: Math.round(pal.midRgb.r + (pal.highRgb.r - pal.midRgb.r) * t),
      g: Math.round(pal.midRgb.g + (pal.highRgb.g - pal.midRgb.g) * t),
      b: Math.round(pal.midRgb.b + (pal.highRgb.b - pal.midRgb.b) * t),
    };
  }
  return pal.highRgb;
}

function buildDynamicVerticalGradient(
  ctx: CanvasRenderingContext2D,
  barBottom: number,
  barTop: number,
  heatNorm: number,
  pal: MeterPalette,
  useAccentLow: boolean,
  alphaScale: number
): CanvasGradient {
  const grad = ctx.createLinearGradient(0, barBottom, 0, barTop);
  const lowMidStop = dbToMeterNorm(-14);
  const warnStop = dbToMeterNorm(-4);
  const zeroStop = dbToMeterNorm(0);

  // Subtle bottom warmth shifts brighter as signal gets hotter
  const warmth = Math.max(0, Math.min(1, (heatNorm - 0.55) / 0.45));
  const bottomRgb = useAccentLow ? pal.accentRgb : pal.lowRgb;
  const bottomShifted = mixRgb(bottomRgb, pal.midRgb, warmth * 0.16, alphaScale);
  const lowZoneColor = mixRgb(pal.lowRgb, pal.midRgb, warmth * 0.25, alphaScale);
  const midZoneColor = mixRgb(pal.midRgb, pal.highRgb, warmth * 0.22, alphaScale);
  const highZoneColor = mixRgb(pal.highRgb, pal.highRgb, 0, alphaScale);

  grad.addColorStop(0, bottomShifted);
  grad.addColorStop(0.28, mixRgb(pal.lowRgb, pal.lowRgb, 0, alphaScale));
  grad.addColorStop(Math.min(0.92, lowMidStop), lowZoneColor);
  grad.addColorStop(Math.min(0.96, warnStop), midZoneColor);
  grad.addColorStop(Math.min(0.99, zeroStop), highZoneColor);
  grad.addColorStop(1, highZoneColor);
  return grad;
}

function buildDynamicHorizontalGradient(
  ctx: CanvasRenderingContext2D,
  usableW: number,
  heatNorm: number,
  pal: MeterPalette,
  useAccentLow: boolean,
  alphaScale: number
): CanvasGradient {
  const grad = ctx.createLinearGradient(0, 0, usableW, 0);
  const lowMidStop = dbToMeterNorm(-14);
  const warnStop = dbToMeterNorm(-4);
  const zeroStop = dbToMeterNorm(0);

  const warmth = Math.max(0, Math.min(1, (heatNorm - 0.55) / 0.45));
  const bottomRgb = useAccentLow ? pal.accentRgb : pal.lowRgb;

  grad.addColorStop(0, mixRgb(bottomRgb, pal.midRgb, warmth * 0.15, alphaScale));
  grad.addColorStop(0.28, mixRgb(pal.lowRgb, pal.lowRgb, 0, alphaScale));
  grad.addColorStop(Math.min(0.92, lowMidStop), mixRgb(pal.lowRgb, pal.midRgb, warmth * 0.24, alphaScale));
  grad.addColorStop(Math.min(0.96, warnStop), mixRgb(pal.midRgb, pal.highRgb, warmth * 0.2, alphaScale));
  grad.addColorStop(Math.min(0.99, zeroStop), mixRgb(pal.highRgb, pal.highRgb, 0, alphaScale));
  grad.addColorStop(1, mixRgb(pal.highRgb, pal.highRgb, 0, alphaScale));
  return grad;
}

export function paintVerticalHybridChannel(
  ctx: CanvasRenderingContext2D,
  ch: ChannelBallistics,
  x: number,
  barW: number,
  clipZoneH: number,
  barTop: number,
  usableH: number,
  pal: MeterPalette,
  useAccentLow: boolean
): void {
  const barBottom = barTop + usableH;
  const reduced = prefersReducedMotion();
  const peakNorm = linearToMeterNorm(ch.peak);
  const rmsNorm = linearToMeterNorm(ch.rms);
  const holdNorm = linearToMeterNorm(ch.hold);
  const heatNorm = linearToMeterNorm(ch.heat);
  const zeroStop = dbToMeterNorm(0);

  // 1. Clip cap LED at top
  ctx.fillStyle = ch.clip ? pal.high : pal.track;
  if (ch.clip && !reduced) {
    ctx.shadowColor = pal.high;
    ctx.shadowBlur = 4 + ch.clipFlash * 4;
  }
  ctx.beginPath();
  ctx.roundRect(x, 0, barW, clipZoneH, 1.1);
  ctx.fill();
  ctx.shadowBlur = 0;

  // 2. Recessed trough backdrop
  ctx.fillStyle = pal.track;
  ctx.beginPath();
  ctx.roundRect(x, barTop, barW, usableH, 1.4);
  ctx.fill();

  // Clip all inner meter layers cleanly inside rounded trough
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, barTop, barW, usableH, 1.4);
  ctx.clip();

  // Faint console calibration background micro-ticks
  const tickStep = usableH >= 72 ? 4 : 3.5;
  ctx.fillStyle = pal.muted;
  ctx.globalAlpha = 0.08;
  for (let ty = barBottom - tickStep; ty > barTop + 1; ty -= tickStep) {
    ctx.fillRect(x, ty, barW, 0.75);
  }
  ctx.globalAlpha = 1;

  // 3. Hybrid continuous peak-decay envelope + dense RMS core
  if (peakNorm > 0.006) {
    const peakH = Math.max(1, peakNorm * usableH);
    const peakY = barBottom - peakH;
    const peakAlpha = 0.44 + Math.min(0.2, heatNorm * 0.2);

    ctx.fillStyle = buildDynamicVerticalGradient(
      ctx,
      barBottom,
      barTop,
      heatNorm,
      pal,
      useAccentLow,
      peakAlpha
    );
    ctx.fillRect(x, peakY, barW, peakH);

    // Dense inner RMS core
    if (rmsNorm > 0.006) {
      const rmsH = Math.max(1, rmsNorm * usableH);
      const rmsY = barBottom - rmsH;
      ctx.fillStyle = buildDynamicVerticalGradient(
        ctx,
        barBottom,
        barTop,
        heatNorm,
        pal,
        useAccentLow,
        0.96
      );
      ctx.fillRect(x, rmsY, barW, rmsH);
    }

    // Subtle console micro-graduation hairlines overlaid on active signal for hybrid precision
    ctx.fillStyle = pal.track;
    ctx.globalAlpha = 0.22;
    for (let ty = barBottom - tickStep; ty > peakY + 1; ty -= tickStep) {
      ctx.fillRect(x, ty, barW, 0.8);
    }
    ctx.globalAlpha = 1;

    // Luminous top crest hairline colored dynamically by signal loudness
    const crestRgb = getDynamicLoudnessRgb(peakNorm, pal, useAccentLow);
    const crestColor = mixRgb(crestRgb, pal.textRgb, peakNorm >= zeroStop ? 0.15 : 0.35, 0.96);
    if (!reduced && peakNorm > 0.4) {
      ctx.shadowColor = mixRgb(crestRgb, crestRgb, 0, 0.7);
      ctx.shadowBlur = 4;
    }
    ctx.fillStyle = crestColor;
    ctx.fillRect(x, Math.max(barTop, peakY - 0.5), barW, 1.4);
    ctx.shadowBlur = 0;
  }

  ctx.restore();

  // 4. Precision 1.2s floating peak-hold needle with smooth fadeout
  if (holdNorm > 0.015 && ch.holdAlpha > 0.03) {
    const hy = Math.max(barTop, barBottom - Math.min(1, holdNorm) * usableH - 0.75);
    const holdRgb = getDynamicLoudnessRgb(holdNorm, pal, useAccentLow);
    const needleRgb = ch.clip || holdNorm >= zeroStop ? pal.highRgb : holdRgb;
    const needleColor = mixRgb(
      needleRgb,
      pal.textRgb,
      ch.clip || holdNorm >= zeroStop ? 0.08 : 0.45,
      ch.holdAlpha
    );
    if (!reduced && ch.holdAlpha > 0.45) {
      ctx.shadowColor = mixRgb(needleRgb, needleRgb, 0, ch.holdAlpha * 0.65);
      ctx.shadowBlur = 4;
    }
    ctx.fillStyle = needleColor;
    ctx.fillRect(x, hy, barW, 1.6);
    ctx.shadowBlur = 0;
  }
}

export function paintHorizontalHybridChannel(
  ctx: CanvasRenderingContext2D,
  ch: ChannelBallistics,
  y: number,
  barH: number,
  clipZoneSize: number,
  usableW: number,
  pal: MeterPalette,
  useAccentLow: boolean
): void {
  const reduced = prefersReducedMotion();
  const peakNorm = linearToMeterNorm(ch.peak);
  const rmsNorm = linearToMeterNorm(ch.rms);
  const holdNorm = linearToMeterNorm(ch.hold);
  const heatNorm = linearToMeterNorm(ch.heat);
  const zeroStop = dbToMeterNorm(0);

  // Clip cap at far right
  const clipX = usableW + 2;
  ctx.fillStyle = ch.clip ? pal.high : pal.track;
  if (ch.clip && !reduced) {
    ctx.shadowColor = pal.high;
    ctx.shadowBlur = 4 + ch.clipFlash * 4;
  }
  ctx.beginPath();
  ctx.roundRect(clipX, y, clipZoneSize, barH, 1);
  ctx.fill();
  ctx.shadowBlur = 0;

  // Recessed trough
  ctx.fillStyle = pal.track;
  ctx.beginPath();
  ctx.roundRect(0, y, usableW, barH, 1.2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(0, y, usableW, barH, 1.2);
  ctx.clip();

  const tickStep = 4;
  ctx.fillStyle = pal.muted;
  ctx.globalAlpha = 0.08;
  for (let tx = tickStep; tx < usableW - 1; tx += tickStep) {
    ctx.fillRect(tx, y, 0.75, barH);
  }
  ctx.globalAlpha = 1;

  if (peakNorm > 0.006) {
    const peakW = Math.max(1, peakNorm * usableW);
    const peakAlpha = 0.44 + Math.min(0.2, heatNorm * 0.2);

    ctx.fillStyle = buildDynamicHorizontalGradient(
      ctx,
      usableW,
      heatNorm,
      pal,
      useAccentLow,
      peakAlpha
    );
    ctx.fillRect(0, y, peakW, barH);

    if (rmsNorm > 0.006) {
      const rmsW = Math.max(1, rmsNorm * usableW);
      ctx.fillStyle = buildDynamicHorizontalGradient(
        ctx,
        usableW,
        heatNorm,
        pal,
        useAccentLow,
        0.96
      );
      ctx.fillRect(0, y, rmsW, barH);
    }

    ctx.fillStyle = pal.track;
    ctx.globalAlpha = 0.22;
    for (let tx = tickStep; tx < peakW - 1; tx += tickStep) {
      ctx.fillRect(tx, y, 0.8, barH);
    }
    ctx.globalAlpha = 1;

    const crestRgb = getDynamicLoudnessRgb(peakNorm, pal, useAccentLow);
    ctx.fillStyle = mixRgb(crestRgb, pal.textRgb, peakNorm >= zeroStop ? 0.15 : 0.35, 0.96);
    ctx.fillRect(Math.max(0, peakW - 1.2), y, 1.4, barH);
  }

  ctx.restore();

  if (holdNorm > 0.015 && ch.holdAlpha > 0.03) {
    const hx = Math.min(usableW - 1.6, holdNorm * usableW);
    const holdRgb = getDynamicLoudnessRgb(holdNorm, pal, useAccentLow);
    const needleRgb = ch.clip || holdNorm >= zeroStop ? pal.highRgb : holdRgb;
    ctx.fillStyle = mixRgb(
      needleRgb,
      pal.textRgb,
      ch.clip || holdNorm >= zeroStop ? 0.08 : 0.45,
      ch.holdAlpha
    );
    ctx.fillRect(hx, y, 1.6, barH);
  }
}
