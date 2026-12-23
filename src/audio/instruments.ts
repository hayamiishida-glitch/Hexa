import { InstrumentParams } from '../types/daw';
import { midiToFreq } from '../utils/music';

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = noiseCache.get(ctx);
  if (cached) return cached;
  const length = ctx.sampleRate * 1.2;
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseCache.set(ctx, buffer);
  return buffer;
}

export interface LiveVoice {
  stop: (releaseTime?: number) => void;
}

export interface MidiNoteExpressionModulation {
  pitchBendCurve?: Array<{ timeOffsetSec: number; cents: number }>;
  vibratoDepthCents?: number; // max +/- cents from CC1 modWheel
  filterCurve?: Array<{ timeOffsetSec: number; multiplier: number }>;
  expressionCurve?: Array<{ timeOffsetSec: number; gain: number }>;
  pan?: number; // -1..1
}

export function scheduleInstrumentNote(
  ctx: BaseAudioContext,
  destination: AudioNode,
  params: InstrumentParams,
  midiPitch: number,
  velocity: number,
  startTime: number,
  durationSec: number,
  modulation?: MidiNoteExpressionModulation
): void {
  if (params.kind === 'drum-kit') {
    scheduleDrumHit(ctx, destination, params, midiPitch, velocity, startTime);
    return;
  }

  const freq = midiToFreq(midiPitch);
  const vel = Math.max(0.05, Math.min(1, velocity));
  const env = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';

  const attack = Math.max(0.002, params.attack);
  const decay = Math.max(0.015, params.decay);
  const sustain = Math.max(0.001, Math.min(1, params.sustain));
  const release = Math.max(0.02, params.release);
  const noteEnd = startTime + Math.max(0.04, durationSec);

  const baseGain =
    params.kind === 'warm-pad'
      ? 0.22
      : params.kind === 'electric-piano'
      ? 0.34
      : params.kind === 'bass-synth'
      ? 0.42
      : 0.26;
  const peak = baseGain * vel;

  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(peak, startTime + attack);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * sustain), startTime + attack + decay);
  env.gain.setValueAtTime(Math.max(0.0005, peak * sustain), noteEnd);
  env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + release);

  filter.Q.setValueAtTime(Math.max(0.5, params.resonance), startTime);

  const oscList: OscillatorNode[] = [];
  const detuneOffsets = new Map<OscillatorNode, number>();

  if (params.kind === 'electric-piano') {
    const carrier = ctx.createOscillator();
    carrier.type = params.waveform === 'sine' ? 'sine' : params.waveform;
    carrier.frequency.setValueAtTime(freq, startTime);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(freq * 2.0, startTime);

    const modGain = ctx.createGain();
    const tineAmount = freq * (0.4 + params.tone * 2.2) * vel;
    modGain.gain.setValueAtTime(tineAmount, startTime);
    modGain.gain.exponentialRampToValueAtTime(Math.max(1, tineAmount * 0.08), startTime + 0.26);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(filter);

    // Subtle body harmonic
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(freq * 0.5, startTime);
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.14;
    body.connect(bodyGain);
    bodyGain.connect(filter);

    filter.frequency.setValueAtTime(params.cutoff, startTime);
    oscList.push(carrier, mod, body);
    detuneOffsets.set(carrier, 0);
    detuneOffsets.set(mod, 0);
    detuneOffsets.set(body, 0);
  } else if (params.kind === 'bass-synth') {
    const osc1 = ctx.createOscillator();
    osc1.type = params.waveform;
    osc1.frequency.setValueAtTime(freq, startTime);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 0.5, startTime);

    const subGain = ctx.createGain();
    subGain.gain.value = 0.3 + params.tone * 0.35;

    osc1.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);

    // Punchy filter envelope
    const envPeak = Math.min(10000, params.cutoff * (2.2 + vel));
    filter.frequency.setValueAtTime(envPeak, startTime);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(90, params.cutoff * 0.65),
      startTime + Math.max(0.08, decay * 0.85)
    );
    oscList.push(osc1, sub);
    detuneOffsets.set(osc1, 0);
    detuneOffsets.set(sub, 0);
  } else {
    // Poly Synth or Warm Pad: dual detuned oscillators
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = params.waveform;
    osc2.type = params.kind === 'warm-pad' ? 'triangle' : params.waveform;
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq, startTime);
    osc1.detune.setValueAtTime(-params.detune * 0.5, startTime);
    osc2.detune.setValueAtTime(params.detune * 0.5, startTime);
    detuneOffsets.set(osc1, -params.detune * 0.5);
    detuneOffsets.set(osc2, params.detune * 0.5);

    const oscMix = ctx.createGain();
    oscMix.gain.value = 0.62;
    osc1.connect(oscMix);
    osc2.connect(oscMix);
    oscMix.connect(filter);

    if (params.kind === 'warm-pad') {
      filter.frequency.setValueAtTime(Math.max(180, params.cutoff * 0.45), startTime);
      filter.frequency.linearRampToValueAtTime(
        Math.min(9500, params.cutoff * 1.15),
        startTime + attack * 1.2
      );
    } else {
      filter.frequency.setValueAtTime(Math.min(12000, params.cutoff * 1.45), startTime);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(160, params.cutoff),
        startTime + decay
      );
    }
    oscList.push(osc1, osc2);
  }

  // Apply MIDI Clip Automation curves when present
  const stopTime = noteEnd + release + 0.06;

  if (modulation?.pitchBendCurve && modulation.pitchBendCurve.length > 0) {
    const curve = modulation.pitchBendCurve;
    oscList.forEach((osc) => {
      const baseDetune = detuneOffsets.get(osc) ?? 0;
      osc.detune.setValueAtTime(baseDetune + curve[0].cents, startTime);
      for (let i = 1; i < curve.length; i++) {
        osc.detune.linearRampToValueAtTime(
          baseDetune + curve[i].cents,
          startTime + Math.max(0.001, curve[i].timeOffsetSec)
        );
      }
    });
  }

  if (modulation?.vibratoDepthCents && modulation.vibratoDepthCents > 2) {
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(5.6, startTime);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(modulation.vibratoDepthCents, startTime);
    lfo.connect(lfoGain);
    oscList.forEach((osc) => lfoGain.connect(osc.detune));
    lfo.start(startTime);
    lfo.stop(stopTime);
  }

  if (modulation?.filterCurve && modulation.filterCurve.length > 0) {
    const fc = modulation.filterCurve;
    const baseCut = Math.max(120, Math.min(12000, params.cutoff));
    filter.frequency.cancelScheduledValues(startTime);
    filter.frequency.setValueAtTime(
      Math.max(90, Math.min(18000, baseCut * fc[0].multiplier)),
      startTime
    );
    for (let i = 1; i < fc.length; i++) {
      filter.frequency.linearRampToValueAtTime(
        Math.max(90, Math.min(18000, baseCut * fc[i].multiplier)),
        startTime + Math.max(0.001, fc[i].timeOffsetSec)
      );
    }
  }

  let outputNode: AudioNode = env;
  if (modulation?.expressionCurve && modulation.expressionCurve.length > 0) {
    const exprGain = ctx.createGain();
    const ec = modulation.expressionCurve;
    exprGain.gain.setValueAtTime(Math.max(0.02, Math.min(1.25, ec[0].gain)), startTime);
    for (let i = 1; i < ec.length; i++) {
      exprGain.gain.linearRampToValueAtTime(
        Math.max(0.02, Math.min(1.25, ec[i].gain)),
        startTime + Math.max(0.001, ec[i].timeOffsetSec)
      );
    }
    env.connect(exprGain);
    outputNode = exprGain;
  }

  if (typeof modulation?.pan === 'number' && Math.abs(modulation.pan) > 0.02) {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, modulation.pan)), startTime);
    outputNode.connect(panner);
    outputNode = panner;
  }

  filter.connect(env);
  outputNode.connect(destination);

  oscList.forEach((osc) => {
    osc.start(startTime);
    osc.stop(stopTime);
  });
}

export function startLiveInstrumentVoice(
  ctx: AudioContext,
  destination: AudioNode,
  params: InstrumentParams,
  midiPitch: number,
  velocity = 0.8
): LiveVoice {
  if (params.kind === 'drum-kit') {
    scheduleDrumHit(ctx, destination, params, midiPitch, velocity, ctx.currentTime);
    return { stop: () => {} };
  }

  const now = ctx.currentTime;
  const freq = midiToFreq(midiPitch);
  const vel = Math.max(0.05, Math.min(1, velocity));
  const env = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.setValueAtTime(Math.max(0.5, params.resonance), now);

  const attack = Math.max(0.002, params.attack);
  const decay = Math.max(0.015, params.decay);
  const sustain = Math.max(0.001, Math.min(1, params.sustain));
  const baseGain =
    params.kind === 'warm-pad'
      ? 0.24
      : params.kind === 'electric-piano'
      ? 0.36
      : params.kind === 'bass-synth'
      ? 0.44
      : 0.28;
  const peak = baseGain * vel;

  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(peak, now + attack);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * sustain), now + attack + decay);

  const oscList: OscillatorNode[] = [];
  if (params.kind === 'electric-piano') {
    const carrier = ctx.createOscillator();
    carrier.type = params.waveform === 'sine' ? 'sine' : params.waveform;
    carrier.frequency.setValueAtTime(freq, now);
    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(freq * 2, now);
    const modGain = ctx.createGain();
    const tineAmount = freq * (0.4 + params.tone * 2.2) * vel;
    modGain.gain.setValueAtTime(tineAmount, now);
    modGain.gain.exponentialRampToValueAtTime(Math.max(1, tineAmount * 0.08), now + 0.26);
    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(filter);
    filter.frequency.setValueAtTime(params.cutoff, now);
    oscList.push(carrier, mod);
  } else if (params.kind === 'bass-synth') {
    const osc1 = ctx.createOscillator();
    osc1.type = params.waveform;
    osc1.frequency.setValueAtTime(freq, now);
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 0.5, now);
    const subGain = ctx.createGain();
    subGain.gain.value = 0.3 + params.tone * 0.35;
    osc1.connect(filter);
    sub.connect(subGain);
    subGain.connect(filter);
    filter.frequency.setValueAtTime(Math.min(10000, params.cutoff * 2.5), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(90, params.cutoff * 0.7), now + decay);
    oscList.push(osc1, sub);
  } else {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = params.waveform;
    osc2.type = params.kind === 'warm-pad' ? 'triangle' : params.waveform;
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq, now);
    osc1.detune.setValueAtTime(-params.detune * 0.5, now);
    osc2.detune.setValueAtTime(params.detune * 0.5, now);
    const mix = ctx.createGain();
    mix.gain.value = 0.6;
    osc1.connect(mix);
    osc2.connect(mix);
    mix.connect(filter);
    filter.frequency.setValueAtTime(params.cutoff, now);
    oscList.push(osc1, osc2);
  }

  filter.connect(env);
  env.connect(destination);
  oscList.forEach((o) => o.start(now));

  let stopped = false;
  return {
    stop: (releaseOverride?: number) => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      const rel = Math.max(0.025, releaseOverride ?? params.release);
      env.gain.cancelScheduledValues(t);
      env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
      env.gain.exponentialRampToValueAtTime(0.0001, t + rel);
      oscList.forEach((o) => {
        try {
          o.stop(t + rel + 0.05);
        } catch {
          // ignore
        }
      });
    },
  };
}

export function scheduleDrumHit(
  ctx: BaseAudioContext,
  destination: AudioNode,
  params: InstrumentParams,
  midiPitch: number,
  velocity: number,
  time: number
): void {
  const vel = Math.max(0.05, Math.min(1, velocity));
  const toneShift = 0.8 + params.tone * 0.45; // brightness factor
  const decayScale = 0.55 + params.decay * 1.4;
  const noiseBuf = getNoiseBuffer(ctx);

  const out = ctx.createGain();
  out.gain.value = vel;
  out.connect(destination);

  if (midiPitch === 36) {
    // Kick
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145 * toneShift, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);
    gain.gain.setValueAtTime(0.95, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32 * decayScale);
    osc.connect(gain);
    gain.connect(out);
    osc.start(time);
    osc.stop(time + 0.36 * decayScale);

    // Subtle click transient
    const click = ctx.createBufferSource();
    click.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 1800;
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0.18, time);
    cGain.gain.exponentialRampToValueAtTime(0.001, time + 0.018);
    click.connect(hp);
    hp.connect(cGain);
    cGain.connect(out);
    click.start(time);
    click.stop(time + 0.025);
  } else if (midiPitch === 38) {
    // Snare
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1100 * toneShift;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.62, time);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.18 * decayScale);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(out);
    noise.start(time);
    noise.stop(time + 0.22 * decayScale);

    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210 * toneShift, time);
    body.frequency.exponentialRampToValueAtTime(115, time + 0.09);
    const bGain = ctx.createGain();
    bGain.gain.setValueAtTime(0.5, time);
    bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
    body.connect(bGain);
    bGain.connect(out);
    body.start(time);
    body.stop(time + 0.15);
  } else if (midiPitch === 39) {
    // Clap (triple micro-burst)
    [0, 0.011, 0.022].forEach((offset, idx) => {
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1350 * toneShift;
      bp.Q.value = 1.4;
      const g = ctx.createGain();
      const tail = idx === 2 ? 0.18 * decayScale : 0.03;
      g.gain.setValueAtTime(idx === 2 ? 0.58 : 0.36, time + offset);
      g.gain.exponentialRampToValueAtTime(0.001, time + offset + tail);
      noise.connect(bp);
      bp.connect(g);
      g.connect(out);
      noise.start(time + offset);
      noise.stop(time + offset + tail + 0.02);
    });
  } else if (midiPitch === 42) {
    // Closed Hat
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6800 * toneShift;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.055 * decayScale);
    noise.connect(hp);
    hp.connect(g);
    g.connect(out);
    noise.start(time);
    noise.stop(time + 0.08 * decayScale);
  } else if (midiPitch === 46) {
    // Open Hat
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6200 * toneShift;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.32 * decayScale);
    noise.connect(hp);
    hp.connect(g);
    g.connect(out);
    noise.start(time);
    noise.stop(time + 0.36 * decayScale);
  } else if (midiPitch === 45 || midiPitch === 48) {
    // Toms
    const baseFreq = midiPitch === 45 ? 115 : 165;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 1.45 * toneShift, time);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.72, time + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.68, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.26 * decayScale);
    osc.connect(g);
    g.connect(out);
    osc.start(time);
    osc.stop(time + 0.3 * decayScale);
  } else {
    // Ride / Shaker / Fallback percussion
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 8200 * toneShift;
    bp.Q.value = 2.0;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.24, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.42 * decayScale);
    noise.connect(bp);
    bp.connect(g);
    g.connect(out);
    noise.start(time);
    noise.stop(time + 0.45 * decayScale);
  }
}

export function scheduleMetronomeClick(
  ctx: AudioContext,
  destination: AudioNode,
  time: number,
  isDownbeat: boolean
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(isDownbeat ? 1180 : 840, time);
  gain.gain.setValueAtTime(isDownbeat ? 0.22 : 0.12, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(time);
  osc.stop(time + 0.05);
}
