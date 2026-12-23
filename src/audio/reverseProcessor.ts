import { ReverseEffect, ReverseMode, ReverseSyncDivision } from '../types/daw';

export function resolveReverseWindowMs(reverse: ReverseEffect | undefined, bpm = 120): number {
  const cfg = reverse ?? {
    enabled: false,
    mode: 'reverse' as ReverseMode,
    windowMs: 500,
    syncDivision: '1/4' as ReverseSyncDivision,
    crossfade: 0.18,
    feedback: 0.22,
    tone: 12000,
    mix: 0.48,
  };
  const safeBpm = Math.max(40, Math.min(260, bpm || 120));
  const beatMs = (60 / safeBpm) * 1000;
  switch (cfg.syncDivision) {
    case '1/16':
      return Math.max(60, Math.min(2000, beatMs * 0.25));
    case '1/8':
      return Math.max(60, Math.min(2000, beatMs * 0.5));
    case '1/4':
      return Math.max(60, Math.min(2000, beatMs));
    case '1/2':
      return Math.max(60, Math.min(2000, beatMs * 2));
    case '1bar':
      return Math.max(60, Math.min(2000, beatMs * 4));
    case 'free':
    default:
      return Math.max(80, Math.min(2000, cfg.windowMs || 500));
  }
}

export interface ReverseDspParams {
  enabled: boolean;
  mode: ReverseMode;
  windowMs: number;
  crossfade: number;
  feedback: number;
}

const REVERSE_WORKLET_CODE = `
class HexaReverseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'mode', defaultValue: 0, minValue: 0, maxValue: 2 },
      { name: 'windowMs', defaultValue: 500, minValue: 60, maxValue: 2000 },
      { name: 'crossfade', defaultValue: 0.18, minValue: 0.02, maxValue: 0.5 },
      { name: 'feedback', defaultValue: 0.22, minValue: 0, maxValue: 0.85 },
    ];
  }
  constructor() {
    super();
    this.bufSize = Math.floor(sampleRate * 3.0);
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    this.phase = 0;
    this.anchorA = 0;
    this.anchorB = 0;
    this.prevOutL = 0;
    this.prevOutR = 0;
  }
  envWeight(p, fade, isSwell) {
    if (isSwell) {
      const fadeOut = p > 1 - Math.max(0.06, fade) ? (1 - p) / Math.max(0.06, fade) : 1;
      return Math.pow(p, 1.75) * Math.max(0, Math.min(1, fadeOut));
    }
    const f = Math.max(0.02, Math.min(0.48, fade));
    if (p < f) return 0.5 * (1 - Math.cos((Math.PI * p) / f));
    if (p > 1 - f) return 0.5 * (1 - Math.cos((Math.PI * (1 - p)) / f));
    return 1;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || output[0];
    const inL = input && input[0] ? input[0] : null;
    const inR = input && input[1] ? input[1] : inL;

    const enabled = (parameters.enabled[0] || 0) >= 0.5;
    const mode = Math.round(parameters.mode[0] || 0);
    const windowMs = Math.max(60, Math.min(2000, parameters.windowMs[0] || 500));
    const crossfade = Math.max(0.02, Math.min(0.5, parameters.crossfade[0] || 0.18));
    const feedback = Math.max(0, Math.min(0.84, parameters.feedback[0] || 0));
    const grainLen = Math.max(512, Math.min(this.bufSize - 64, Math.floor((windowMs / 1000) * sampleRate)));

    for (let i = 0; i < outL.length; i++) {
      const sL = inL ? inL[i] : 0;
      const sR = inR ? inR[i] : 0;

      const fbL = enabled ? Math.tanh(sL + this.prevOutL * feedback) : sL;
      const fbR = enabled ? Math.tanh(sR + this.prevOutR * feedback) : sR;
      this.bufL[this.writeIdx] = fbL;
      this.bufR[this.writeIdx] = fbR;

      if (!enabled) {
        outL[i] = 0;
        if (output[1]) outR[i] = 0;
        this.prevOutL = 0;
        this.prevOutR = 0;
      } else {
        const pA = this.phase / grainLen;
        if (this.phase === 0) {
          this.anchorA = this.writeIdx;
        }
        const half = Math.floor(grainLen / 2);
        const phaseB = (this.phase + half) % grainLen;
        if (phaseB === 0) {
          this.anchorB = this.writeIdx;
        }
        const pB = phaseB / grainLen;

        const readIdxA = (this.anchorA - this.phase + this.bufSize) % this.bufSize;
        const readIdxB = (this.anchorB - phaseB + this.bufSize) % this.bufSize;

        const wA = this.envWeight(pA, crossfade, mode === 2);
        const wB = this.envWeight(pB, crossfade, mode === 2);

        let revL = 0;
        let revR = 0;
        if (mode === 1) {
          // Ping-pong stereo bounce between reverse heads
          revL = this.bufL[readIdxA] * wA * 0.9 + this.bufR[readIdxB] * wB * 0.25;
          revR = this.bufR[readIdxB] * wB * 0.9 + this.bufL[readIdxA] * wA * 0.25;
        } else if (crossfade >= 0.22 || mode === 2) {
          // Dual staggered overlapping reverse heads for smooth swells & dense washes
          const norm = 0.72;
          revL = (this.bufL[readIdxA] * wA + this.bufL[readIdxB] * wB) * norm;
          revR = (this.bufR[readIdxA] * wA + this.bufR[readIdxB] * wB) * norm;
        } else {
          // Crisp single-grain rhythmic reverse slice
          revL = this.bufL[readIdxA] * wA;
          revR = this.bufR[readIdxA] * wA;
        }

        outL[i] = revL;
        if (output[1]) outR[i] = revR;
        this.prevOutL = revL;
        this.prevOutR = revR;

        this.phase = (this.phase + 1) % grainLen;
      }

      this.writeIdx = (this.writeIdx + 1) % this.bufSize;
    }
    return true;
  }
}
registerProcessor('hexa-reverse-processor', HexaReverseProcessor);
`;

let workletBlobUrl: string | null = null;
const registeredContexts = new WeakSet<BaseAudioContext>();
const pendingContexts = new WeakMap<BaseAudioContext, Promise<boolean>>();

function getWorkletBlobUrl(): string {
  if (!workletBlobUrl) {
    const blob = new Blob([REVERSE_WORKLET_CODE], { type: 'application/javascript' });
    workletBlobUrl = URL.createObjectURL(blob);
  }
  return workletBlobUrl;
}

export function isReverseWorkletReady(ctx: BaseAudioContext): boolean {
  return registeredContexts.has(ctx);
}

export function ensureReverseWorklet(ctx: BaseAudioContext): Promise<boolean> {
  if (registeredContexts.has(ctx)) return Promise.resolve(true);
  const existing = pendingContexts.get(ctx);
  if (existing) return existing;
  if (!('audioWorklet' in ctx) || !ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
    return Promise.resolve(false);
  }
  const p = ctx.audioWorklet
    .addModule(getWorkletBlobUrl())
    .then(() => {
      registeredContexts.add(ctx);
      return true;
    })
    .catch(() => false);
  pendingContexts.set(ctx, p);
  return p;
}

export interface ReverseDspHandle {
  input: AudioNode;
  output: AudioNode;
  update: (params: ReverseDspParams, smoothTime?: number) => void;
  disconnect: () => void;
}

export function createReverseDspNode(
  ctx: BaseAudioContext,
  initial: ReverseDspParams
): ReverseDspHandle {
  const modeToNum = (mode: ReverseMode): number =>
    mode === 'pingpong' ? 1 : mode === 'swell' ? 2 : 0;

  // Prefer modern AudioWorkletNode whenever module is registered (also works in OfflineAudioContext!)
  if (registeredContexts.has(ctx) && typeof AudioWorkletNode !== 'undefined') {
    try {
      const worklet = new AudioWorkletNode(ctx, 'hexa-reverse-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      const apply = (params: ReverseDspParams, audioTime = ctx.currentTime) => {
        const pMap = worklet.parameters as unknown as Map<string, AudioParam>;
        pMap.get('enabled')?.setValueAtTime(params.enabled ? 1 : 0, audioTime);
        pMap.get('mode')?.setValueAtTime(modeToNum(params.mode), audioTime);
        pMap.get('windowMs')?.setValueAtTime(Math.max(60, Math.min(2000, params.windowMs)), audioTime);
        pMap.get('crossfade')?.setValueAtTime(Math.max(0.02, Math.min(0.5, params.crossfade)), audioTime);
        pMap.get('feedback')?.setValueAtTime(Math.max(0, Math.min(0.84, params.feedback)), audioTime);
      };
      apply(initial);
      return {
        input: worklet,
        output: worklet,
        update: (params) => apply(params, ctx.currentTime),
        disconnect: () => {
          try {
            worklet.disconnect();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // fall through to ScriptProcessor fallback
    }
  }

  // Fallback for synchronous live AudioContext creation before worklet finishes or restricted environments
  if (typeof (ctx as AudioContext).createScriptProcessor === 'function') {
    const proc = (ctx as AudioContext).createScriptProcessor(1024, 2, 2);
    const sr = ctx.sampleRate || 44100;
    const bufSize = Math.floor(sr * 3.0);
    const bufL = new Float32Array(bufSize);
    const bufR = new Float32Array(bufSize);
    let writeIdx = 0;
    let phase = 0;
    let anchorA = 0;
    let anchorB = 0;
    let prevOutL = 0;
    let prevOutR = 0;
    let cur = { ...initial };

    const envWeight = (p: number, fade: number, isSwell: boolean) => {
      if (isSwell) {
        const fadeOut = p > 1 - Math.max(0.06, fade) ? (1 - p) / Math.max(0.06, fade) : 1;
        return Math.pow(p, 1.75) * Math.max(0, Math.min(1, fadeOut));
      }
      const f = Math.max(0.02, Math.min(0.48, fade));
      if (p < f) return 0.5 * (1 - Math.cos((Math.PI * p) / f));
      if (p > 1 - f) return 0.5 * (1 - Math.cos((Math.PI * (1 - p)) / f));
      return 1;
    };

    proc.onaudioprocess = (e) => {
      const inL = e.inputBuffer.getChannelData(0);
      const inR = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : inL;
      const outL = e.outputBuffer.getChannelData(0);
      const outR = e.outputBuffer.numberOfChannels > 1 ? e.outputBuffer.getChannelData(1) : outL;

      const enabled = cur.enabled;
      const modeNum = modeToNum(cur.mode);
      const grainLen = Math.max(
        512,
        Math.min(bufSize - 64, Math.floor((Math.max(60, Math.min(2000, cur.windowMs)) / 1000) * sr))
      );
      const fade = Math.max(0.02, Math.min(0.5, cur.crossfade));
      const fb = Math.max(0, Math.min(0.84, cur.feedback));

      for (let i = 0; i < outL.length; i++) {
        const sL = inL[i] || 0;
        const sR = inR[i] || 0;
        bufL[writeIdx] = enabled ? Math.tanh(sL + prevOutL * fb) : sL;
        bufR[writeIdx] = enabled ? Math.tanh(sR + prevOutR * fb) : sR;

        if (!enabled) {
          outL[i] = 0;
          if (outR !== outL) outR[i] = 0;
          prevOutL = 0;
          prevOutR = 0;
        } else {
          const pA = phase / grainLen;
          if (phase === 0) anchorA = writeIdx;
          const half = Math.floor(grainLen / 2);
          const phaseB = (phase + half) % grainLen;
          if (phaseB === 0) anchorB = writeIdx;
          const pB = phaseB / grainLen;

          const idxA = (anchorA - phase + bufSize) % bufSize;
          const idxB = (anchorB - phaseB + bufSize) % bufSize;
          const wA = envWeight(pA, fade, modeNum === 2);
          const wB = envWeight(pB, fade, modeNum === 2);

          let revL = 0;
          let revR = 0;
          if (modeNum === 1) {
            revL = bufL[idxA] * wA * 0.9 + bufR[idxB] * wB * 0.25;
            revR = bufR[idxB] * wB * 0.9 + bufL[idxA] * wA * 0.25;
          } else if (fade >= 0.22 || modeNum === 2) {
            revL = (bufL[idxA] * wA + bufL[idxB] * wB) * 0.72;
            revR = (bufR[idxA] * wA + bufR[idxB] * wB) * 0.72;
          } else {
            revL = bufL[idxA] * wA;
            revR = bufR[idxA] * wA;
          }

          outL[i] = revL;
          if (outR !== outL) outR[i] = revR;
          prevOutL = revL;
          prevOutR = revR;
          phase = (phase + 1) % grainLen;
        }
        writeIdx = (writeIdx + 1) % bufSize;
      }
    };

    return {
      input: proc,
      output: proc,
      update: (params) => {
        cur = { ...params };
      },
      disconnect: () => {
        try {
          proc.onaudioprocess = null;
          proc.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  // Last-resort silent pass-through
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;
  return {
    input: silentGain,
    output: silentGain,
    update: () => {},
    disconnect: () => {
      try {
        silentGain.disconnect();
      } catch {
        // ignore
      }
    },
  };
}
