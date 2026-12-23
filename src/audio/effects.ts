import { EQEffect, MAX_EXTRA_EQ_BANDS, TrackEffects, TrackRouteSend } from '../types/daw';
import { createReverseDspNode, resolveReverseWindowMs, ReverseDspHandle } from './reverseProcessor';
import { createVstPluginInsertNode, VstPluginNodeHandle } from './vstPluginNode';

export function createExtraEqPool(ctx: BaseAudioContext): BiquadFilterNode[] {
  const pool: BiquadFilterNode[] = [];
  for (let i = 0; i < MAX_EXTRA_EQ_BANDS; i++) {
    const f = ctx.createBiquadFilter();
    f.type = 'peaking';
    f.frequency.value = 1000;
    f.Q.value = 1.2;
    f.gain.value = 0;
    pool.push(f);
  }
  return pool;
}

export function applyExtraEqPool(
  ctx: BaseAudioContext,
  pool: BiquadFilterNode[],
  eq: EQEffect,
  smooth = 0.025
): void {
  const t = ctx.currentTime;
  const extras = eq.extraBands ?? [];
  for (let i = 0; i < pool.length; i++) {
    const node = pool[i];
    const band = extras[i];
    if (eq.enabled && band && band.enabled) {
      const targetType = band.type;
      if (node.type !== targetType) node.type = targetType;
      node.frequency.setTargetAtTime(Math.max(25, Math.min(18000, band.freq)), t, smooth);
      node.Q.setTargetAtTime(Math.max(0.3, Math.min(10, band.q)), t, smooth);
      const usesGain = targetType === 'peaking' || targetType === 'lowshelf' || targetType === 'highshelf';
      node.gain.setTargetAtTime(usesGain ? Math.max(-12, Math.min(12, band.gain)) : 0, t, smooth);
    } else {
      if (node.type !== 'peaking') node.type = 'peaking';
      node.gain.setTargetAtTime(0, t, smooth);
    }
  }
}

const irCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export function createImpulseResponse(
  ctx: BaseAudioContext,
  duration = 1.8,
  decay = 2.6,
  options?: { size?: number; earlyLevel?: number; width?: number }
): AudioBuffer {
  const size = Math.max(0.2, Math.min(1.0, options?.size ?? 0.55));
  const earlyLevel = Math.max(0, Math.min(1.0, options?.earlyLevel ?? 0.45));
  const width = Math.max(0, Math.min(1.0, options?.width ?? 0.85));
  const key = `${duration.toFixed(1)}_${decay.toFixed(1)}_${size.toFixed(1)}_${earlyLevel.toFixed(1)}_${width.toFixed(1)}`;
  let map = irCache.get(ctx);
  if (!map) {
    map = new Map();
    irCache.set(ctx, map);
  }
  const existing = map.get(key);
  if (existing) return existing;

  const sampleRate = ctx.sampleRate;
  const effDur = Math.max(0.35, duration * (0.72 + size * 0.45));
  const length = Math.max(1024, Math.floor(sampleRate * effDur));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  // Build deterministic pseudo-random early reflection taps scaled by room size
  const tapCount = 6;
  const tapsL: { idx: number; gain: number }[] = [];
  const tapsR: { idx: number; gain: number }[] = [];
  for (let tIdx = 0; tIdx < tapCount; tIdx++) {
    const baseMs = (6 + tIdx * 11.5) * (0.45 + size * 0.95);
    const offsetRMs = baseMs + (tIdx % 2 === 0 ? 1 : -1) * (1.8 + width * 4.5);
    const gain = earlyLevel * (0.55 - tIdx * 0.065);
    tapsL.push({ idx: Math.min(length - 1, Math.floor((baseMs / 1000) * sampleRate)), gain });
    tapsR.push({ idx: Math.min(length - 1, Math.floor((Math.max(1, offsetRMs) / 1000) * sampleRate)), gain });
  }

  const rawL = new Float32Array(length);
  const rawR = new Float32Array(length);
  const smoothCoeff = 0.45 + (1 - size) * 0.22;

  let lastL = 0;
  let lastR = 0;
  for (let i = 0; i < length; i++) {
    const t = i / length;
    const env = Math.pow(1 - t, decay * (1.25 - size * 0.35));
    const wL = Math.random() * 2 - 1;
    const wR = Math.random() * 2 - 1;
    lastL = lastL * smoothCoeff + wL * (1 - smoothCoeff);
    lastR = lastR * smoothCoeff + wR * (1 - smoothCoeff);
    rawL[i] = lastL * env * 0.72;
    rawR[i] = lastR * env * 0.72;
  }

  for (const tap of tapsL) {
    rawL[tap.idx] += tap.gain;
    if (tap.idx + 1 < length) rawL[tap.idx + 1] += tap.gain * 0.4;
  }
  for (const tap of tapsR) {
    rawR[tap.idx] += tap.gain;
    if (tap.idx + 1 < length) rawR[tap.idx + 1] += tap.gain * 0.4;
  }

  const outL = buffer.getChannelData(0);
  const outR = buffer.getChannelData(1);
  const midMix = (1 - width) * 0.5;
  for (let i = 0; i < length; i++) {
    const mono = (rawL[i] + rawR[i]) * 0.5;
    outL[i] = rawL[i] * (1 - midMix) + mono * midMix;
    outR[i] = rawR[i] * (1 - midMix) + mono * midMix;
  }

  map.set(key, buffer);
  return buffer;
}

export function createDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 513;
  const ab = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(ab);
  const k = Math.max(0.01, amount) * 28;
  const mid = (samples - 1) / 2;
  for (let i = 0; i < samples; i++) {
    if (i === mid) {
      curve[i] = 0;
      continue;
    }
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export interface TrackChannelNodes {
  input: GainNode;
  vstInsert: VstPluginNodeHandle;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  eqExtras: BiquadFilterNode[];
  eqTrim: GainNode;
  driveShaper: WaveShaperNode;
  driveDry: GainNode;
  driveWet: GainNode;
  driveOut: GainNode;
  comp: DynamicsCompressorNode;
  compDry: GainNode;
  compWet: GainNode;
  compMakeup: GainNode;
  compOut: GainNode;
  delayNode: DelayNode;
  delayFeedback: GainNode;
  delayFilter: BiquadFilterNode;
  delayDry: GainNode;
  delayWet: GainNode;
  delayOut: GainNode;
  reverbPreDelay: DelayNode;
  reverbNode: ConvolverNode;
  reverbLowCut: BiquadFilterNode;
  reverbDamp: BiquadFilterNode;
  reverbDry: GainNode;
  reverbWet: GainNode;
  reverbOut: GainNode;
  reverseDsp: ReverseDspHandle;
  reverseTone: BiquadFilterNode;
  reverseDry: GainNode;
  reverseWet: GainNode;
  reverseOut: GainNode;
  autoFilter: BiquadFilterNode;
  panner: StereoPannerNode;
  fader: GainNode;
  destination: AudioNode;
  sendReverb: GainNode;
  sendDelay: GainNode;
  extraSendGains: Map<string, { gain: GainNode; targetInput: AudioNode }>;
  splitter: ChannelSplitterNode | null;
  analyserL: AnalyserNode | null;
  analyserR: AnalyserNode | null;
  spectrumAnalyser: AnalyserNode | null;
  reverbWetAnalyser: AnalyserNode | null;
  lastReverbDecay: number;
  lastReverbSig: string;
  meterBufferL: Float32Array<ArrayBuffer>;
  meterBufferR: Float32Array<ArrayBuffer>;
  reverbMeterBuf: Float32Array<ArrayBuffer>;
}

export function buildTrackChannel(
  ctx: BaseAudioContext,
  destination: AudioNode,
  effects: TrackEffects,
  withAnalyser = true,
  reverbSendDest?: AudioNode,
  delaySendDest?: AudioNode,
  bpm = 120
): TrackChannelNodes {
  const input = ctx.createGain();
  const vstInsert = createVstPluginInsertNode(ctx);

  // 3-band EQ
  const eqLow = ctx.createBiquadFilter();
  eqLow.type = 'lowshelf';
  eqLow.frequency.value = 120;

  const eqMid = ctx.createBiquadFilter();
  eqMid.type = 'peaking';
  eqMid.frequency.value = 1000;
  eqMid.Q.value = 0.9;

  const eqHigh = ctx.createBiquadFilter();
  eqHigh.type = 'highshelf';
  eqHigh.frequency.value = 6000;

  const eqExtras = createExtraEqPool(ctx);

  const eqTrim = ctx.createGain();
  eqTrim.gain.value = 1;

  input.connect(vstInsert.input);
  vstInsert.output.connect(eqLow);
  eqLow.connect(eqMid);
  eqMid.connect(eqHigh);
  let lastEqNode: AudioNode = eqHigh;
  for (const extra of eqExtras) {
    lastEqNode.connect(extra);
    lastEqNode = extra;
  }
  lastEqNode.connect(eqTrim);

  // Soft Drive / Saturation with parallel dry/wet bypass
  const driveShaper = ctx.createWaveShaper();
  driveShaper.oversample = '2x';
  const driveDry = ctx.createGain();
  const driveWet = ctx.createGain();
  const driveOut = ctx.createGain();

  eqTrim.connect(driveDry);
  eqTrim.connect(driveShaper);
  driveShaper.connect(driveWet);
  driveDry.connect(driveOut);
  driveWet.connect(driveOut);

  // Compressor with parallel bypass
  const comp = ctx.createDynamicsCompressor();
  comp.attack.value = 0.012;
  comp.release.value = 0.16;
  comp.knee.value = 6;
  const compDry = ctx.createGain();
  const compWet = ctx.createGain();
  const compMakeup = ctx.createGain();
  const compOut = ctx.createGain();

  driveOut.connect(compDry);
  driveOut.connect(comp);
  comp.connect(compMakeup);
  compMakeup.connect(compWet);
  compDry.connect(compOut);
  compWet.connect(compOut);

  // Delay with gentle high-cut feedback
  const delayNode = ctx.createDelay(1.5);
  const delayFeedback = ctx.createGain();
  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.value = 3800;
  const delayDry = ctx.createGain();
  const delayWet = ctx.createGain();
  const delayOut = ctx.createGain();

  compOut.connect(delayDry);
  compOut.connect(delayNode);
  delayNode.connect(delayFilter);
  delayFilter.connect(delayFeedback);
  delayFeedback.connect(delayNode);
  delayFilter.connect(delayWet);
  delayDry.connect(delayOut);
  delayWet.connect(delayOut);

  // Detailed Reverb with Pre-Delay, Stereo IR, Low-Cut, and High Damping
  const reverbPreDelay = ctx.createDelay(0.25);
  reverbPreDelay.delayTime.value = (effects.reverb.preDelay ?? 18) / 1000;
  const initSize = effects.reverb.size ?? 0.55;
  const initEarly = effects.reverb.earlyLevel ?? 0.45;
  const initWidth = effects.reverb.width ?? 0.85;
  const initDecay = effects.reverb.decay || 1.8;
  const reverbNode = ctx.createConvolver();
  reverbNode.buffer = createImpulseResponse(ctx, initDecay, 2.6, {
    size: initSize,
    earlyLevel: initEarly,
    width: initWidth,
  });
  const reverbLowCut = ctx.createBiquadFilter();
  reverbLowCut.type = 'highpass';
  reverbLowCut.frequency.value = Math.max(20, Math.min(600, effects.reverb.lowCut ?? 160));
  const reverbDamp = ctx.createBiquadFilter();
  reverbDamp.type = 'lowpass';
  reverbDamp.frequency.value = Math.max(1200, Math.min(18000, effects.reverb.damping ?? 6800));
  const reverbDry = ctx.createGain();
  const reverbWet = ctx.createGain();
  const reverbOut = ctx.createGain();

  delayOut.connect(reverbDry);
  delayOut.connect(reverbPreDelay);
  reverbPreDelay.connect(reverbNode);
  reverbNode.connect(reverbLowCut);
  reverbLowCut.connect(reverbDamp);
  reverbDamp.connect(reverbWet);
  reverbDry.connect(reverbOut);
  reverbWet.connect(reverbOut);

  // Reverse VST Stage (real-time / offline ring-buffer backward grain processor)
  const revCfg = effects.reverse ?? {
    enabled: false,
    mode: 'reverse' as const,
    windowMs: 500,
    syncDivision: '1/4' as const,
    crossfade: 0.18,
    feedback: 0.22,
    tone: 12000,
    mix: 0.48,
  };
  const reverseDsp = createReverseDspNode(ctx, {
    enabled: revCfg.enabled,
    mode: revCfg.mode,
    windowMs: resolveReverseWindowMs(revCfg, bpm),
    crossfade: revCfg.crossfade,
    feedback: revCfg.feedback,
  });
  const reverseTone = ctx.createBiquadFilter();
  reverseTone.type = 'lowpass';
  reverseTone.frequency.value = Math.max(600, Math.min(18000, revCfg.tone));
  const reverseDry = ctx.createGain();
  const reverseWet = ctx.createGain();
  const reverseOut = ctx.createGain();

  reverbOut.connect(reverseDry);
  reverbOut.connect(reverseDsp.input);
  reverseDsp.output.connect(reverseTone);
  reverseTone.connect(reverseWet);
  reverseDry.connect(reverseOut);
  reverseWet.connect(reverseOut);

  const autoFilter = ctx.createBiquadFilter();
  autoFilter.type = 'lowpass';
  autoFilter.frequency.value = 20000;
  autoFilter.Q.value = 0.7;

  const panner = ctx.createStereoPanner();
  const fader = ctx.createGain();
  const sendReverb = ctx.createGain();
  sendReverb.gain.value = 0;
  const sendDelay = ctx.createGain();
  sendDelay.gain.value = 0;
  const extraSendGains = new Map<string, { gain: GainNode; targetInput: AudioNode }>();

  const hasAnalyser = withAnalyser && 'createAnalyser' in ctx;
  const splitter = hasAnalyser ? (ctx as AudioContext).createChannelSplitter(2) : null;
  const analyserL = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  const analyserR = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  const spectrumAnalyser = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  const reverbWetAnalyser = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  if (analyserL && analyserR) {
    analyserL.fftSize = 1024;
    analyserL.smoothingTimeConstant = 0;
    analyserR.fftSize = 1024;
    analyserR.smoothingTimeConstant = 0;
  }
  if (spectrumAnalyser) {
    spectrumAnalyser.fftSize = 1024;
    spectrumAnalyser.smoothingTimeConstant = 0.78;
    spectrumAnalyser.minDecibels = -86;
    spectrumAnalyser.maxDecibels = -10;
    eqTrim.connect(spectrumAnalyser);
  }
  if (reverbWetAnalyser) {
    reverbWetAnalyser.fftSize = 512;
    reverbWetAnalyser.smoothingTimeConstant = 0.4;
    reverbWet.connect(reverbWetAnalyser);
  }

  reverseOut.connect(autoFilter);
  autoFilter.connect(panner);
  panner.connect(fader);

  // Post-fader sends tap the channel after fader/pan so mute & track volume govern sends naturally
  fader.connect(sendReverb);
  fader.connect(sendDelay);
  if (reverbSendDest) sendReverb.connect(reverbSendDest);
  if (delaySendDest) sendDelay.connect(delaySendDest);

  fader.connect(destination);
  if (splitter && analyserL && analyserR) {
    fader.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);
  }

  const nodes: TrackChannelNodes = {
    input,
    vstInsert,
    eqLow,
    eqMid,
    eqHigh,
    eqExtras,
    eqTrim,
    driveShaper,
    driveDry,
    driveWet,
    driveOut,
    comp,
    compDry,
    compWet,
    compMakeup,
    compOut,
    delayNode,
    delayFeedback,
    delayFilter,
    delayDry,
    delayWet,
    delayOut,
    reverbPreDelay,
    reverbNode,
    reverbLowCut,
    reverbDamp,
    reverbDry,
    reverbWet,
    reverbOut,
    reverseDsp,
    reverseTone,
    reverseDry,
    reverseWet,
    reverseOut,
    autoFilter,
    panner,
    fader,
    destination,
    sendReverb,
    sendDelay,
    extraSendGains,
    splitter,
    analyserL,
    analyserR,
    spectrumAnalyser,
    reverbWetAnalyser,
    lastReverbDecay: initDecay,
    lastReverbSig: `${initDecay.toFixed(1)}_${initSize.toFixed(1)}_${initEarly.toFixed(1)}_${initWidth.toFixed(1)}`,
    meterBufferL: new Float32Array(new ArrayBuffer(1024 * 4)),
    meterBufferR: new Float32Array(new ArrayBuffer(1024 * 4)),
    reverbMeterBuf: new Float32Array(new ArrayBuffer(512 * 4)),
  };

  applyTrackEffects(ctx, nodes, effects, bpm);
  return nodes;
}

export function applyTrackEffects(
  ctx: BaseAudioContext,
  nodes: TrackChannelNodes,
  effects: TrackEffects,
  bpm = 120
): void {
  const t = ctx.currentTime;
  const smooth = 0.025;

  // Parametric EQ
  const lowFreq = Math.max(30, Math.min(450, effects.eq.lowFreq ?? 120));
  const midFreq = Math.max(180, Math.min(7500, effects.eq.midFreq ?? 1000));
  const midQ = Math.max(0.3, Math.min(8, effects.eq.midQ ?? 0.9));
  const highFreq = Math.max(1800, Math.min(16000, effects.eq.highFreq ?? 6000));
  const lowType = effects.eq.enabled ? (effects.eq.lowType ?? 'lowshelf') : 'lowshelf';
  const highType = effects.eq.enabled ? (effects.eq.highType ?? 'highshelf') : 'highshelf';
  const trimLinear = effects.eq.enabled ? Math.pow(10, (effects.eq.outputGain ?? 0) / 20) : 1;

  if (nodes.eqLow.type !== lowType) nodes.eqLow.type = lowType;
  if (nodes.eqHigh.type !== highType) nodes.eqHigh.type = highType;
  nodes.eqLow.frequency.setTargetAtTime(lowFreq, t, smooth);
  nodes.eqLow.Q.setTargetAtTime(lowType === 'highpass' ? 0.707 : 0.7, t, smooth);
  nodes.eqMid.frequency.setTargetAtTime(midFreq, t, smooth);
  nodes.eqMid.Q.setTargetAtTime(midQ, t, smooth);
  nodes.eqHigh.frequency.setTargetAtTime(highFreq, t, smooth);
  nodes.eqHigh.Q.setTargetAtTime(highType === 'lowpass' ? 0.707 : 0.7, t, smooth);
  nodes.eqTrim.gain.setTargetAtTime(trimLinear, t, smooth);

  if (effects.eq.enabled) {
    nodes.eqLow.gain.setTargetAtTime(lowType === 'lowshelf' ? effects.eq.low : 0, t, smooth);
    nodes.eqMid.gain.setTargetAtTime(effects.eq.mid, t, smooth);
    nodes.eqHigh.gain.setTargetAtTime(highType === 'highshelf' ? effects.eq.high : 0, t, smooth);
  } else {
    nodes.eqLow.gain.setTargetAtTime(0, t, smooth);
    nodes.eqMid.gain.setTargetAtTime(0, t, smooth);
    nodes.eqHigh.gain.setTargetAtTime(0, t, smooth);
  }
  applyExtraEqPool(ctx, nodes.eqExtras, effects.eq, smooth);

  // Drive
  if (effects.drive.enabled && effects.drive.amount > 0.01) {
    nodes.driveShaper.curve = createDriveCurve(effects.drive.amount);
    nodes.driveDry.gain.setTargetAtTime(0.35, t, smooth);
    nodes.driveWet.gain.setTargetAtTime(0.65, t, smooth);
  } else {
    nodes.driveDry.gain.setTargetAtTime(1, t, smooth);
    nodes.driveWet.gain.setTargetAtTime(0, t, smooth);
  }

  // Compressor
  if (effects.compressor.enabled) {
    nodes.comp.threshold.setTargetAtTime(effects.compressor.threshold, t, smooth);
    nodes.comp.ratio.setTargetAtTime(effects.compressor.ratio, t, smooth);
    const makeupLinear = Math.pow(10, effects.compressor.makeup / 20);
    nodes.compMakeup.gain.setTargetAtTime(makeupLinear, t, smooth);
    nodes.compDry.gain.setTargetAtTime(0, t, smooth);
    nodes.compWet.gain.setTargetAtTime(1, t, smooth);
  } else {
    nodes.compDry.gain.setTargetAtTime(1, t, smooth);
    nodes.compWet.gain.setTargetAtTime(0, t, smooth);
  }

  // Delay
  if (effects.delay.enabled) {
    nodes.delayNode.delayTime.setTargetAtTime(
      Math.max(0.03, Math.min(1.2, effects.delay.time)),
      t,
      0.04
    );
    nodes.delayFeedback.gain.setTargetAtTime(
      Math.max(0, Math.min(0.84, effects.delay.feedback)),
      t,
      smooth
    );
    nodes.delayDry.gain.setTargetAtTime(1, t, smooth);
    nodes.delayWet.gain.setTargetAtTime(Math.max(0, Math.min(1, effects.delay.mix)), t, smooth);
  } else {
    nodes.delayFeedback.gain.setTargetAtTime(0, t, smooth);
    nodes.delayDry.gain.setTargetAtTime(1, t, smooth);
    nodes.delayWet.gain.setTargetAtTime(0, t, smooth);
  }

  // Detailed Reverb
  const desiredDecay = Math.max(0.3, Math.min(6.0, effects.reverb.decay || 1.8));
  const desiredSize = Math.max(0.2, Math.min(1.0, effects.reverb.size ?? 0.55));
  const desiredEarly = Math.max(0, Math.min(1.0, effects.reverb.earlyLevel ?? 0.45));
  const desiredWidth = Math.max(0, Math.min(1.0, effects.reverb.width ?? 0.85));
  const revSig = `${desiredDecay.toFixed(1)}_${desiredSize.toFixed(1)}_${desiredEarly.toFixed(1)}_${desiredWidth.toFixed(1)}`;
  if (revSig !== nodes.lastReverbSig) {
    nodes.reverbNode.buffer = createImpulseResponse(ctx, desiredDecay, 2.6, {
      size: desiredSize,
      earlyLevel: desiredEarly,
      width: desiredWidth,
    });
    nodes.lastReverbDecay = desiredDecay;
    nodes.lastReverbSig = revSig;
  }
  nodes.reverbPreDelay.delayTime.setTargetAtTime(
    Math.max(0, Math.min(0.18, (effects.reverb.preDelay ?? 18) / 1000)),
    t,
    smooth
  );
  nodes.reverbLowCut.frequency.setTargetAtTime(
    Math.max(20, Math.min(600, effects.reverb.lowCut ?? 160)),
    t,
    smooth
  );
  nodes.reverbDamp.frequency.setTargetAtTime(
    Math.max(1200, Math.min(18000, effects.reverb.damping ?? 6800)),
    t,
    smooth
  );
  if (effects.reverb.enabled) {
    nodes.reverbDry.gain.setTargetAtTime(1 - effects.reverb.mix * 0.35, t, smooth);
    nodes.reverbWet.gain.setTargetAtTime(Math.max(0, Math.min(1, effects.reverb.mix)), t, smooth);
  } else {
    nodes.reverbDry.gain.setTargetAtTime(1, t, smooth);
    nodes.reverbWet.gain.setTargetAtTime(0, t, smooth);
  }

  // Reverse VST Effect
  const rev = effects.reverse;
  if (rev && rev.enabled) {
    const mix = Math.max(0, Math.min(1, rev.mix));
    nodes.reverseDsp.update({
      enabled: true,
      mode: rev.mode,
      windowMs: resolveReverseWindowMs(rev, bpm),
      crossfade: rev.crossfade,
      feedback: rev.feedback,
    });
    nodes.reverseTone.frequency.setTargetAtTime(Math.max(600, Math.min(18000, rev.tone)), t, smooth);
    nodes.reverseDry.gain.setTargetAtTime(Math.max(0, 1 - mix * 0.85), t, smooth);
    nodes.reverseWet.gain.setTargetAtTime(mix, t, smooth);
  } else {
    nodes.reverseDsp.update({
      enabled: false,
      mode: rev?.mode ?? 'reverse',
      windowMs: resolveReverseWindowMs(rev, bpm),
      crossfade: rev?.crossfade ?? 0.18,
      feedback: 0,
    });
    nodes.reverseDry.gain.setTargetAtTime(1, t, smooth);
    nodes.reverseWet.gain.setTargetAtTime(0, t, smooth);
  }
}

export function syncTrackExtraSends(
  ctx: BaseAudioContext,
  sourceNodes: TrackChannelNodes,
  routes: TrackRouteSend[] | undefined,
  getTargetChannel: (targetTrackId: string) => TrackChannelNodes | undefined,
  canRouteTo: (targetTrackId: string) => boolean
): void {
  const desired = new Map<string, { amount: number; targetInput: AudioNode }>();
  if (Array.isArray(routes)) {
    for (const r of routes) {
      if (!r || !r.enabled || !r.targetTrackId || !canRouteTo(r.targetTrackId)) continue;
      const targetCh = getTargetChannel(r.targetTrackId);
      if (!targetCh) continue;
      desired.set(r.targetTrackId, {
        amount: Math.max(0, Math.min(1.25, r.amount)),
        targetInput: targetCh.input,
      });
    }
  }

  // Disconnect stale sends
  sourceNodes.extraSendGains.forEach((entry, targetId) => {
    const next = desired.get(targetId);
    if (!next || next.targetInput !== entry.targetInput) {
      try {
        sourceNodes.fader.disconnect(entry.gain);
        entry.gain.disconnect();
      } catch {
        // ignore
      }
      sourceNodes.extraSendGains.delete(targetId);
    }
  });

  // Connect or update active sends
  const t = ctx.currentTime;
  desired.forEach((cfg, targetId) => {
    let entry = sourceNodes.extraSendGains.get(targetId);
    if (!entry) {
      const gain = ctx.createGain();
      gain.gain.value = cfg.amount;
      sourceNodes.fader.connect(gain);
      gain.connect(cfg.targetInput);
      entry = { gain, targetInput: cfg.targetInput };
      sourceNodes.extraSendGains.set(targetId, entry);
    } else {
      entry.gain.gain.setTargetAtTime(cfg.amount, t, 0.025);
    }
  });
}

export function rerouteTrackChannel(nodes: TrackChannelNodes, nextDestination: AudioNode): void {
  if (nodes.destination === nextDestination) return;
  try {
    nodes.fader.disconnect(nodes.destination);
  } catch {
    // ignore if already disconnected
  }
  nodes.fader.connect(nextDestination);
  nodes.destination = nextDestination;
}

export function disconnectTrackChannel(nodes: TrackChannelNodes): void {
  try {
    nodes.input.disconnect();
    nodes.vstInsert.disconnect();
    nodes.reverseDsp.disconnect();
    nodes.reverseDry.disconnect();
    nodes.reverseWet.disconnect();
    nodes.reverseTone.disconnect();
    nodes.reverseOut.disconnect();
    nodes.autoFilter.disconnect();
    nodes.fader.disconnect();
    nodes.sendReverb.disconnect();
    nodes.sendDelay.disconnect();
    nodes.extraSendGains.forEach((entry) => {
      try {
        entry.gain.disconnect();
      } catch {
        // ignore
      }
    });
    nodes.extraSendGains.clear();
    nodes.splitter?.disconnect();
    nodes.analyserL?.disconnect();
    nodes.analyserR?.disconnect();
    nodes.delayNode.disconnect();
    nodes.delayFeedback.disconnect();
    nodes.reverbPreDelay.disconnect();
    nodes.reverbNode.disconnect();
    nodes.spectrumAnalyser?.disconnect();
    nodes.reverbWetAnalyser?.disconnect();
  } catch {
    // ignore already disconnected nodes
  }
}
