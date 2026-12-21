import { TrackEffects } from '../types/daw';

const irCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export function createImpulseResponse(
  ctx: BaseAudioContext,
  duration = 1.8,
  decay = 2.6
): AudioBuffer {
  const key = `${duration.toFixed(1)}_${decay.toFixed(1)}`;
  let map = irCache.get(ctx);
  if (!map) {
    map = new Map();
    irCache.set(ctx, map);
  }
  const existing = map.get(key);
  if (existing) return existing;

  const sampleRate = ctx.sampleRate;
  const length = Math.max(1024, Math.floor(sampleRate * duration));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const channelData = buffer.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      // Slight low-pass smoothing for natural studio room reverb
      const white = Math.random() * 2 - 1;
      last = last * 0.58 + white * 0.42;
      // Subtle early reflection tap
      const early = i < sampleRate * 0.04 ? (1 - i / (sampleRate * 0.04)) * 0.25 : 0;
      channelData[i] = last * env * (0.7 + early);
    }
  }

  map.set(key, buffer);
  return buffer;
}

export function createDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 512;
  const ab = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(ab);
  const k = Math.max(0.01, amount) * 28;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export interface TrackChannelNodes {
  input: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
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
  reverbNode: ConvolverNode;
  reverbDry: GainNode;
  reverbWet: GainNode;
  reverbOut: GainNode;
  autoFilter: BiquadFilterNode;
  panner: StereoPannerNode;
  fader: GainNode;
  sendReverb: GainNode;
  sendDelay: GainNode;
  splitter: ChannelSplitterNode | null;
  analyserL: AnalyserNode | null;
  analyserR: AnalyserNode | null;
  lastReverbDecay: number;
  meterBufferL: Float32Array<ArrayBuffer>;
  meterBufferR: Float32Array<ArrayBuffer>;
}

export function buildTrackChannel(
  ctx: BaseAudioContext,
  destination: AudioNode,
  effects: TrackEffects,
  withAnalyser = true,
  reverbSendDest?: AudioNode,
  delaySendDest?: AudioNode
): TrackChannelNodes {
  const input = ctx.createGain();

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

  input.connect(eqLow);
  eqLow.connect(eqMid);
  eqMid.connect(eqHigh);

  // Soft Drive / Saturation with parallel dry/wet bypass
  const driveShaper = ctx.createWaveShaper();
  driveShaper.oversample = '2x';
  const driveDry = ctx.createGain();
  const driveWet = ctx.createGain();
  const driveOut = ctx.createGain();

  eqHigh.connect(driveDry);
  eqHigh.connect(driveShaper);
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

  // Reverb with impulse response
  const reverbNode = ctx.createConvolver();
  reverbNode.buffer = createImpulseResponse(ctx, effects.reverb.decay || 1.8);
  const reverbDry = ctx.createGain();
  const reverbWet = ctx.createGain();
  const reverbOut = ctx.createGain();

  delayOut.connect(reverbDry);
  delayOut.connect(reverbNode);
  reverbNode.connect(reverbWet);
  reverbDry.connect(reverbOut);
  reverbWet.connect(reverbOut);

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

  const hasAnalyser = withAnalyser && 'createAnalyser' in ctx;
  const splitter = hasAnalyser ? (ctx as AudioContext).createChannelSplitter(2) : null;
  const analyserL = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  const analyserR = hasAnalyser ? (ctx as AudioContext).createAnalyser() : null;
  if (analyserL && analyserR) {
    analyserL.fftSize = 1024;
    analyserL.smoothingTimeConstant = 0;
    analyserR.fftSize = 1024;
    analyserR.smoothingTimeConstant = 0;
  }

  reverbOut.connect(autoFilter);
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
    eqLow,
    eqMid,
    eqHigh,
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
    reverbNode,
    reverbDry,
    reverbWet,
    reverbOut,
    autoFilter,
    panner,
    fader,
    sendReverb,
    sendDelay,
    splitter,
    analyserL,
    analyserR,
    lastReverbDecay: effects.reverb.decay || 1.8,
    meterBufferL: new Float32Array(new ArrayBuffer(1024 * 4)),
    meterBufferR: new Float32Array(new ArrayBuffer(1024 * 4)),
  };

  applyTrackEffects(ctx, nodes, effects);
  return nodes;
}

export function applyTrackEffects(
  ctx: BaseAudioContext,
  nodes: TrackChannelNodes,
  effects: TrackEffects
): void {
  const t = ctx.currentTime;
  const smooth = 0.025;

  // EQ
  if (effects.eq.enabled) {
    nodes.eqLow.gain.setTargetAtTime(effects.eq.low, t, smooth);
    nodes.eqMid.gain.setTargetAtTime(effects.eq.mid, t, smooth);
    nodes.eqHigh.gain.setTargetAtTime(effects.eq.high, t, smooth);
  } else {
    nodes.eqLow.gain.setTargetAtTime(0, t, smooth);
    nodes.eqMid.gain.setTargetAtTime(0, t, smooth);
    nodes.eqHigh.gain.setTargetAtTime(0, t, smooth);
  }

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

  // Reverb
  const desiredDecay = Math.max(0.4, Math.min(4.0, effects.reverb.decay || 1.8));
  if (Math.abs(desiredDecay - nodes.lastReverbDecay) > 0.2) {
    nodes.reverbNode.buffer = createImpulseResponse(ctx, desiredDecay);
    nodes.lastReverbDecay = desiredDecay;
  }
  if (effects.reverb.enabled) {
    nodes.reverbDry.gain.setTargetAtTime(1 - effects.reverb.mix * 0.35, t, smooth);
    nodes.reverbWet.gain.setTargetAtTime(Math.max(0, Math.min(1, effects.reverb.mix)), t, smooth);
  } else {
    nodes.reverbDry.gain.setTargetAtTime(1, t, smooth);
    nodes.reverbWet.gain.setTargetAtTime(0, t, smooth);
  }
}

export function disconnectTrackChannel(nodes: TrackChannelNodes): void {
  try {
    nodes.input.disconnect();
    nodes.autoFilter.disconnect();
    nodes.fader.disconnect();
    nodes.sendReverb.disconnect();
    nodes.sendDelay.disconnect();
    nodes.splitter?.disconnect();
    nodes.analyserL?.disconnect();
    nodes.analyserR?.disconnect();
    nodes.delayNode.disconnect();
    nodes.delayFeedback.disconnect();
    nodes.reverbNode.disconnect();
  } catch {
    // ignore already disconnected nodes
  }
}
