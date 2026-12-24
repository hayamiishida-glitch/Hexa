import { ExternalVstParam, Track, TrackExternalVstConfig } from '../types/daw';
import { beatsToSeconds } from '../utils/music';
import { evaluateMidiClipAutomation, MIDI_CLIP_AUTOMATION_META } from '../utils/theory';

const VST_WORKLET_PROCESSOR_NAME = 'hexa-vst-bridge-processor';
export const VST_BRIDGE_BLOCK_FRAMES = 256;
const BLOCK_FRAMES = VST_BRIDGE_BLOCK_FRAMES;

export interface VstBridgeProfile {
  blockSize: number;
  prefillFrames: number;
  maxQueueFrames: number;
  trimTargetFrames: number;
  maxQueuedBlocks: number;
}

export function computeVstBridgeProfile(bufferSize: number, safeMode: boolean): VstBridgeProfile {
  const raw = Math.max(64, Math.min(2048, Math.round(bufferSize || VST_BRIDGE_BLOCK_FRAMES)));
  if (safeMode) {
    const blockSize = Math.max(512, Math.min(1024, raw));
    return {
      blockSize,
      prefillFrames: Math.min(8192, blockSize * 3),
      maxQueueFrames: Math.min(24576, blockSize * 10),
      trimTargetFrames: Math.min(8192, blockSize * 4),
      maxQueuedBlocks: 8,
    };
  }
  // Safe Mode OFF: genuinely minimum latency (respects 128 samples, 1-block staging, no hidden extra guard).
  // The worklet still widens effectivePrefill automatically ONLY if a real underrun occurs.
  const blockSize = Math.max(128, Math.min(512, raw));
  return {
    blockSize,
    prefillFrames: blockSize,
    maxQueueFrames: Math.min(16384, blockSize * 6),
    trimTargetFrames: Math.min(4096, blockSize * 2),
    maxQueuedBlocks: 4,
  };
}

const VST_WORKLET_CODE = `
class HexaVstBridgeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.isInstrument = false;
    this.blockSize = ${BLOCK_FRAMES};
    this.inBufL = new Float32Array(this.blockSize);
    this.inBufR = new Float32Array(this.blockSize);
    this.inCount = 0;

    this.outCap = 32768;
    this.prefillFrames = ${BLOCK_FRAMES * 2};
    this.effectivePrefill = ${BLOCK_FRAMES * 2};
    this.maxQueueFrames = ${BLOCK_FRAMES * 8};
    this.trimTargetFrames = ${BLOCK_FRAMES * 3};
    this.outRingL = new Float32Array(this.outCap);
    this.outRingR = new Float32Array(this.outCap);
    this.outRead = 0;
    this.outWrite = 0;
    this.outAvail = 0;

    this.buffering = true;
    this.hasPlayed = false;
    this.faulted = false;
    this.underruns = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeInRemain = 0;
    this.fadeInTotal = 128;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'fault') {
        this.faulted = Boolean(msg.faulted);
        this.inCount = 0;
        this.outRead = 0;
        this.outWrite = 0;
        this.outAvail = 0;
        this.buffering = true;
        this.hasPlayed = false;
        this.lastL = 0;
        this.lastR = 0;
        this.fadeInRemain = 0;
        return;
      }
      if (msg.type === 'config') {
        const nextActive = Boolean(msg.active);
        const nextInstr = Boolean(msg.isInstrument);
        if (nextActive && !this.active) {
          this.inCount = 0;
          this.outRead = 0;
          this.outWrite = 0;
          this.outAvail = 0;
          this.buffering = true;
          this.hasPlayed = false;
          this.faulted = false;
          this.underruns = 0;
          this.effectivePrefill = this.prefillFrames;
          this.lastL = 0;
          this.lastR = 0;
          this.fadeInRemain = 0;
        } else if (!nextActive) {
          this.inCount = 0;
          this.outRead = 0;
          this.outWrite = 0;
          this.outAvail = 0;
          this.buffering = true;
          this.hasPlayed = false;
          this.faulted = false;
          this.underruns = 0;
          this.effectivePrefill = this.prefillFrames;
          this.lastL = 0;
          this.lastR = 0;
          this.fadeInRemain = 0;
        }
        this.active = nextActive;
        this.isInstrument = nextInstr;
        return;
      }
      if (msg.type === 'profile') {
        if (typeof msg.blockSize === 'number' && Number.isFinite(msg.blockSize)) {
          const nextBlock = Math.max(128, Math.min(2048, Math.round(msg.blockSize)));
          if (nextBlock !== this.blockSize) {
            this.blockSize = nextBlock;
            this.inBufL = new Float32Array(this.blockSize);
            this.inBufR = new Float32Array(this.blockSize);
            this.inCount = 0;
            this.outRead = 0;
            this.outWrite = 0;
            this.outAvail = 0;
            this.buffering = true;
            this.hasPlayed = false;
            this.underruns = 0;
          }
        }
        if (typeof msg.prefillFrames === 'number' && Number.isFinite(msg.prefillFrames)) {
          this.prefillFrames = Math.max(128, Math.min(this.outCap - 2048, Math.round(msg.prefillFrames)));
          this.effectivePrefill = this.prefillFrames;
          this.underruns = 0;
        }
        if (typeof msg.maxQueueFrames === 'number' && Number.isFinite(msg.maxQueueFrames)) {
          this.maxQueueFrames = Math.max(this.effectivePrefill + this.blockSize * 2, Math.min(this.outCap, Math.round(msg.maxQueueFrames)));
        }
        if (typeof msg.trimTargetFrames === 'number' && Number.isFinite(msg.trimTargetFrames)) {
          this.trimTargetFrames = Math.max(this.effectivePrefill, Math.min(this.maxQueueFrames - this.blockSize, Math.round(msg.trimTargetFrames)));
        }
        return;
      }
      if (msg.type === 'processed' && msg.left && msg.right) {
        const l = msg.left;
        const r = msg.right;
        const len = Math.min(l.length, r.length);
        const capTrigger = Math.max(this.maxQueueFrames, this.effectivePrefill + this.blockSize * 3);
        if (this.outAvail + len > capTrigger) {
          const target = Math.max(this.trimTargetFrames, this.effectivePrefill + this.blockSize);
          const drop = Math.max(0, (this.outAvail + len) - target);
          const actualDrop = Math.min(drop, this.outAvail);
          this.outRead = (this.outRead + actualDrop) % this.outCap;
          this.outAvail -= actualDrop;
          this.fadeInRemain = this.fadeInTotal;
        }
        for (let i = 0; i < len; i++) {
          const sl = l[i];
          const sr = r[i];
          this.outRingL[this.outWrite] = Number.isFinite(sl) ? Math.max(-4, Math.min(4, sl)) : 0;
          this.outRingR[this.outWrite] = Number.isFinite(sr) ? Math.max(-4, Math.min(4, sr)) : 0;
          this.outWrite = (this.outWrite + 1) % this.outCap;
        }
        this.outAvail += len;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const inL = input && input[0] ? input[0] : null;
    const inR = input && input[1] ? input[1] : inL;
    const frames = outL.length;

    if (!this.active || this.faulted) {
      if (this.isInstrument) {
        outL.fill(0);
        if (output[1]) outR.fill(0);
      } else {
        for (let i = 0; i < frames; i++) {
          outL[i] = inL ? inL[i] : 0;
          if (output[1]) outR[i] = inR ? inR[i] : 0;
        }
      }
      return true;
    }

    for (let i = 0; i < frames; i++) {
      this.inBufL[this.inCount] = inL ? inL[i] : 0;
      this.inBufR[this.inCount] = inR ? inR[i] : 0;
      this.inCount++;

      if (this.inCount >= this.blockSize) {
        const sendL = new Float32Array(this.inBufL);
        const sendR = new Float32Array(this.inBufR);
        this.port.postMessage(
          { type: 'block', left: sendL, right: sendR },
          [sendL.buffer, sendR.buffer]
        );
        this.inCount = 0;
      }

      if (this.buffering) {
        if (this.outAvail >= this.effectivePrefill) {
          this.buffering = false;
          this.hasPlayed = true;
          this.fadeInRemain = this.fadeInTotal;
        }
      }

      if (!this.buffering && this.outAvail > 0) {
        let sL = this.outRingL[this.outRead];
        let sR = this.outRingR[this.outRead];
        this.outRead = (this.outRead + 1) % this.outCap;
        this.outAvail--;

        if (this.fadeInRemain > 0) {
          const alpha = (this.fadeInTotal - this.fadeInRemain + 1) / this.fadeInTotal;
          sL = this.lastL + (sL - this.lastL) * alpha;
          sR = this.lastR + (sR - this.lastR) * alpha;
          this.fadeInRemain--;
        }

        this.lastL = sL;
        this.lastR = sR;
        outL[i] = sL;
        if (output[1]) outR[i] = sR;
      } else {
        if (!this.buffering) {
          this.buffering = true;
          // Auto-adapt cushion upward on real underrun so audio immediately locks in smooth
          if (this.hasPlayed) {
            this.underruns++;
            const maxAdapt = Math.min(this.outCap - this.blockSize * 2, this.blockSize * 5);
            if (this.effectivePrefill < maxAdapt) {
              this.effectivePrefill = Math.min(maxAdapt, this.effectivePrefill + this.blockSize);
              if (this.maxQueueFrames < this.effectivePrefill + this.blockSize * 3) {
                this.maxQueueFrames = Math.min(this.outCap, this.effectivePrefill + this.blockSize * 4);
              }
            }
            this.port.postMessage({
              type: 'stats',
              effectivePrefill: this.effectivePrefill,
              underruns: this.underruns,
            });
          }
        }
        // Smooth decay tail to prevent clicks/buzzes during brief recovery
        this.lastL *= 0.996;
        this.lastR *= 0.996;
        if (Math.abs(this.lastL) < 1e-6) this.lastL = 0;
        if (Math.abs(this.lastR) < 1e-6) this.lastR = 0;
        outL[i] = this.lastL;
        if (output[1]) outR[i] = this.lastR;
      }
    }

    return true;
  }
}

registerProcessor('${VST_WORKLET_PROCESSOR_NAME}', HexaVstBridgeProcessor);
`;

const readyContexts = new WeakSet<BaseAudioContext>();
const pendingContexts = new WeakMap<BaseAudioContext, Promise<boolean>>();

export function isVstBridgeWorkletReady(ctx: BaseAudioContext | null | undefined): boolean {
  return Boolean(ctx && readyContexts.has(ctx));
}

export async function ensureVstBridgeWorklet(ctx: BaseAudioContext): Promise<boolean> {
  if (readyContexts.has(ctx)) return true;
  const inflight = pendingContexts.get(ctx);
  if (inflight) return inflight;

  if (!('audioWorklet' in ctx) || !ctx.audioWorklet) {
    return false;
  }

  const promise = (async () => {
    try {
      const blob = new Blob([VST_WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      readyContexts.add(ctx);
      return true;
    } catch {
      return false;
    } finally {
      pendingContexts.delete(ctx);
    }
  })();

  pendingContexts.set(ctx, promise);
  return promise;
}

export interface VstBridgeStatusSnapshot {
  available: boolean;
  running: boolean;
  platform: string;
  arch: string;
  capabilities: string[];
  reason: string | null;
}

export async function queryVstBridgeStatus(): Promise<VstBridgeStatusSnapshot> {
  if (!window.hexaVst) {
    return {
      available: false,
      running: false,
      platform: 'web',
      arch: 'wasm',
      capabilities: [],
      reason: 'External VST2/VST3/AU plugins run inside the Hexa desktop app.',
    };
  }
  try {
    const res = await window.hexaVst.getStatus();
    return {
      available: Boolean(res?.available),
      running: Boolean(res?.running),
      platform: res?.platform || 'desktop',
      arch: res?.arch || 'x64',
      capabilities: Array.isArray(res?.capabilities) ? res.capabilities : ['vst2', 'vst3'],
      reason: res?.reason || null,
    };
  } catch (err) {
    return {
      available: false,
      running: false,
      platform: 'desktop',
      arch: 'x64',
      capabilities: [],
      reason: err instanceof Error ? err.message : 'Unable to reach plugin host.',
    };
  }
}

export interface VstPluginNodeHandle {
  input: GainNode;
  output: GainNode;
  hasWorklet: () => boolean;
  isActive: () => boolean;
  enqueueMidi: (events: HexaVstMidiEvent[]) => void;
  getMeasuredLatencyMs: () => number;
  getEffectivePrefillFrames: () => number;
  setActive: (active: boolean, isInstrument: boolean, instanceId: number | null) => void;
  setFaultHandler: (cb: ((errMsg: string) => void) | null) => void;
  setTransportContext: (samplePos: number, bpm: number, isPlaying: boolean) => void;
  setStreamingProfile: (bufferSize: number, safeMode: boolean) => void;
  disconnect: () => void;
}

function toTransferableFloat32(arr: Float32Array | number[]): Float32Array {
  if (arr instanceof Float32Array) {
    if (arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength) {
      return arr;
    }
    return arr.slice();
  }
  return Float32Array.from(arr);
}

export function createVstPluginInsertNode(ctx: BaseAudioContext): VstPluginNodeHandle {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dryGain = ctx.createGain();
  const wetGain = ctx.createGain();

  dryGain.gain.value = 1;
  wetGain.gain.value = 0;

  let workletNode: AudioWorkletNode | null = null;
  let active = false;
  let isInstrumentState = false;
  let currentInstanceId: number | null = null;
  let processingChain = Promise.resolve();
  let queuedCount = 0;
  let maxQueuedBlocks = 6;
  let samplePos = 0;
  let bpm = 120;
  let isPlaying = false;
  let pendingMidi: HexaVstMidiEvent[] = [];
  let measuredRoundTripMs = 0;
  let effectivePrefillFrames = BLOCK_FRAMES * 2;
  let configuredPrefillFrames = BLOCK_FRAMES * 2;
  let consecutiveErrors = 0;
  let faulted = false;
  let onFault: ((errMsg: string) => void) | null = null;

  const tripFault = (reason: string) => {
    consecutiveErrors++;
    if (consecutiveErrors >= 3 && !faulted) {
      faulted = true;
      active = false;
      const t = ctx.currentTime;
      dryGain.gain.setTargetAtTime(isInstrumentState ? 0 : 1, t, 0.01);
      wetGain.gain.setTargetAtTime(0, t, 0.01);
      if (workletNode) {
        workletNode.port.postMessage({ type: 'fault', faulted: true });
      }
      if (onFault) {
        try {
          onFault(reason);
        } catch {
          // ignore
        }
      }
    }
  };

  input.connect(dryGain);
  dryGain.connect(output);

  if (readyContexts.has(ctx) && typeof AudioWorkletNode !== 'undefined') {
    try {
      workletNode = new AudioWorkletNode(ctx, VST_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      input.connect(workletNode);
      workletNode.connect(wetGain);
      wetGain.connect(output);

      workletNode.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'stats') {
          if (typeof msg.effectivePrefill === 'number' && Number.isFinite(msg.effectivePrefill)) {
            effectivePrefillFrames = msg.effectivePrefill;
          }
          return;
        }
        if (msg.type !== 'block' || !active || faulted || !currentInstanceId || !window.hexaVst) {
          return;
        }
        const instId = currentInstanceId;
        const left: Float32Array = msg.left;
        const right: Float32Array = msg.right;

        // If the native bridge is severely saturated, skip this audio frame to prevent spiraling
        // latency — while preserving any pending MIDI events so zero notes are dropped.
        if (queuedCount >= maxQueuedBlocks) {
          return;
        }
        queuedCount++;
        const curSample = samplePos;
        samplePos += left.length;
        const midiBatch = pendingMidi.length > 0 ? pendingMidi : undefined;
        if (midiBatch) pendingMidi = [];

        processingChain = processingChain
          .then(async () => {
            const t0 = performance.now();
            try {
              const res = await window.hexaVst!.processBlock({
                instanceId: instId,
                numFrames: left.length,
                midi: midiBatch,
                samplePos: curSample,
                bpm,
                isPlaying,
                left,
                right,
              });
              const elapsed = performance.now() - t0;
              if (Number.isFinite(elapsed) && elapsed >= 0) {
                measuredRoundTripMs =
                  measuredRoundTripMs <= 0
                    ? elapsed
                    : measuredRoundTripMs * 0.85 + elapsed * 0.15;
              }
              if (res?.ok && res.left && res.right && workletNode && active && !faulted && currentInstanceId === instId) {
                consecutiveErrors = 0;
                const outL = toTransferableFloat32(res.left);
                const outR = toTransferableFloat32(res.right);
                workletNode.port.postMessage(
                  { type: 'processed', left: outL, right: outR },
                  [outL.buffer, outR.buffer]
                );
              } else if (!res?.ok && active && currentInstanceId === instId) {
                tripFault(res?.error || 'VST bridge returned an error');
              }
            } catch (err) {
              if (active && currentInstanceId === instId) {
                tripFault(err instanceof Error ? err.message : 'VST bridge timeout/fault');
              }
            } finally {
              queuedCount = Math.max(0, queuedCount - 1);
            }
          })
          .catch(() => {
            queuedCount = Math.max(0, queuedCount - 1);
          });
      };
    } catch {
      workletNode = null;
    }
  }

  return {
    input,
    output,
    hasWorklet() {
      return workletNode !== null;
    },
    isActive() {
      return active;
    },
    enqueueMidi(events) {
      if (!events || events.length === 0) return;
      for (const ev of events) {
        pendingMidi.push(ev);
      }
      if (pendingMidi.length > 512) {
        pendingMidi.splice(0, pendingMidi.length - 512);
      }
    },
    getMeasuredLatencyMs() {
      return measuredRoundTripMs;
    },
    getEffectivePrefillFrames() {
      return effectivePrefillFrames;
    },
    setActive(nextActive, nextIsInstrument, instanceId) {
      const resolvedActive = Boolean(nextActive && instanceId && workletNode && window.hexaVst);
      if (
        resolvedActive === active &&
        nextIsInstrument === isInstrumentState &&
        instanceId === currentInstanceId &&
        !faulted
      ) {
        return;
      }
      consecutiveErrors = 0;
      faulted = false;
      active = resolvedActive;
      isInstrumentState = nextIsInstrument;
      currentInstanceId = instanceId;
      effectivePrefillFrames = configuredPrefillFrames;
      if (!active) {
        pendingMidi = [];
        measuredRoundTripMs = 0;
      }
      const t = ctx.currentTime;
      if (active) {
        dryGain.gain.setTargetAtTime(0, t, 0.01);
        wetGain.gain.setTargetAtTime(1, t, 0.01);
      } else {
        dryGain.gain.setTargetAtTime(nextIsInstrument ? 0 : 1, t, 0.01);
        wetGain.gain.setTargetAtTime(0, t, 0.01);
      }
      if (workletNode) {
        workletNode.port.postMessage({
          type: 'config',
          active,
          isInstrument: nextIsInstrument,
        });
      }
    },
    setFaultHandler(cb) {
      onFault = cb;
    },
    setTransportContext(nextSamplePos, nextBpm, nextPlaying) {
      if (nextSamplePos > 0 || !nextPlaying) {
        samplePos = nextSamplePos;
      }
      bpm = nextBpm;
      isPlaying = nextPlaying;
    },
    setStreamingProfile(bufferSize, safeMode) {
      const profile = computeVstBridgeProfile(bufferSize, safeMode);
      maxQueuedBlocks = profile.maxQueuedBlocks;
      configuredPrefillFrames = profile.prefillFrames;
      effectivePrefillFrames = profile.prefillFrames;
      if (!workletNode) return;
      workletNode.port.postMessage({
        type: 'profile',
        blockSize: profile.blockSize,
        prefillFrames: profile.prefillFrames,
        maxQueueFrames: profile.maxQueueFrames,
        trimTargetFrames: profile.trimTargetFrames,
      });
    },
    disconnect() {
      active = false;
      currentInstanceId = null;
      try {
        input.disconnect();
        dryGain.disconnect();
        wetGain.disconnect();
        if (workletNode) {
          workletNode.port.onmessage = null;
          workletNode.disconnect();
        }
        output.disconnect();
      } catch {
        // ignore
      }
    },
  };
}

export interface LoadedNativeVstSession {
  trackId: string;
  configKey: string;
  instanceId: number;
  isInstrument: boolean;
  hasEditor: boolean;
  params: ExternalVstParam[];
}

export function buildVstConfigKey(cfg: TrackExternalVstConfig): string {
  return `${cfg.filePath}::${cfg.format}`;
}

export async function renderExternalVstOfflineBuffer(opts: {
  track: Track;
  instanceId: number;
  bpm: number;
  sampleRate: number;
  rangeStartBeat: number;
  rangeEndBeat: number;
  totalSamples: number;
  sourceAudio?: AudioBuffer | null;
}): Promise<AudioBuffer | null> {
  if (!window.hexaVst || !opts.instanceId) return null;
  const { track, instanceId, bpm, sampleRate, rangeStartBeat, rangeEndBeat, totalSamples, sourceAudio } = opts;

  // Build absolute-sample MIDI events across rangeStartBeat..rangeEndBeat
  const midiQueue: Array<{ sampleIndex: number; status: number; data1: number; data2: number }> = [];
  for (const clip of track.clips) {
    if (!clip.notes || clip.notes.length === 0) continue;
    const clipEnd = clip.startBeat + clip.durationBeats;
    if (clipEnd <= rangeStartBeat || clip.startBeat >= rangeEndBeat) continue;

    for (const note of clip.notes) {
      const absStart = clip.startBeat + note.startBeat;
      if (absStart < rangeStartBeat || absStart >= Math.min(clipEnd, rangeEndBeat)) continue;
      const startSec = beatsToSeconds(absStart - rangeStartBeat, bpm);
      const maxDurBeats = Math.max(0.05, Math.min(note.durationBeats, clipEnd - absStart, rangeEndBeat - absStart));
      const endSec = startSec + beatsToSeconds(maxDurBeats, bpm);
      const startSample = Math.max(0, Math.min(totalSamples - 1, Math.floor(startSec * sampleRate)));
      const endSample = Math.max(startSample + 1, Math.min(totalSamples - 1, Math.floor(endSec * sampleRate)));
      const vel = Math.max(1, Math.min(127, Math.round(note.velocity * 127)));
      const pitch = Math.max(0, Math.min(127, Math.round(note.pitch)));
      midiQueue.push({ sampleIndex: startSample, status: 0x90, data1: pitch, data2: vel });
      midiQueue.push({ sampleIndex: endSample, status: 0x80, data1: pitch, data2: 0 });
    }

    // In-clip MIDI CC & Pitch Bend automation lanes
    if (clip.automationLanes && clip.automationLanes.length > 0) {
      const overlapStart = Math.max(clip.startBeat, rangeStartBeat);
      const overlapEnd = Math.min(clipEnd, rangeEndBeat);
      const stepBeat = 0.0625; // 1/64 beat resolution for smooth curves
      for (const lane of clip.automationLanes) {
        if (!lane.enabled || !lane.points || lane.points.length === 0) continue;
        const meta = MIDI_CLIP_AUTOMATION_META[lane.target];
        let lastValInt = -1;
        for (let b = overlapStart; b <= overlapEnd + 0.0001; b += stepBeat) {
          const clampedBeat = Math.min(overlapEnd, b);
          const relBeat = clampedBeat - clip.startBeat;
          const norm = evaluateMidiClipAutomation(lane, relBeat);
          if (norm === null) continue;
          const sec = beatsToSeconds(clampedBeat - rangeStartBeat, bpm);
          const sampleIndex = Math.max(0, Math.min(totalSamples - 1, Math.floor(sec * sampleRate)));
          if (lane.target === 'pitchBend') {
            const val14 = Math.max(0, Math.min(16383, Math.round(norm * 16383)));
            if (Math.abs(val14 - lastValInt) >= 24 || lastValInt < 0) {
              lastValInt = val14;
              midiQueue.push({
                sampleIndex,
                status: 0xe0,
                data1: val14 & 0x7f,
                data2: (val14 >> 7) & 0x7f,
              });
            }
          } else if (meta.ccNumber !== null) {
            const ccVal = Math.max(0, Math.min(127, Math.round(norm * 127)));
            if (ccVal !== lastValInt) {
              lastValInt = ccVal;
              midiQueue.push({
                sampleIndex,
                status: 0xb0,
                data1: meta.ccNumber,
                data2: ccVal,
              });
            }
          }
        }
      }
    }
  }
  midiQueue.sort((a, b) => a.sampleIndex - b.sampleIndex);

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const srcL = sourceAudio ? sourceAudio.getChannelData(0) : null;
  const srcR = sourceAudio ? (sourceAudio.numberOfChannels > 1 ? sourceAudio.getChannelData(1) : srcL) : null;

  const chunkFrames = BLOCK_FRAMES;
  let midiCursor = 0;

  for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
    const frames = Math.min(chunkFrames, totalSamples - offset);
    const inL = new Float32Array(frames);
    const inR = new Float32Array(frames);
    if (srcL) {
      inL.set(srcL.subarray(offset, Math.min(srcL.length, offset + frames)));
    }
    if (srcR) {
      inR.set(srcR.subarray(offset, Math.min(srcR.length, offset + frames)));
    }

    const blockMidi: HexaVstMidiEvent[] = [];
    while (midiCursor < midiQueue.length && midiQueue[midiCursor].sampleIndex < offset + frames) {
      const ev = midiQueue[midiCursor++];
      blockMidi.push({
        deltaFrames: Math.max(0, Math.min(frames - 1, ev.sampleIndex - offset)),
        status: ev.status,
        data1: ev.data1,
        data2: ev.data2,
      });
    }

    const res = await window.hexaVst.processBlock({
      instanceId,
      numFrames: frames,
      midi: blockMidi,
      samplePos: offset,
      bpm,
      isPlaying: true,
      left: inL,
      right: inR,
    });

    if (res?.ok && res.left && res.right) {
      outL.set(res.left.subarray(0, frames), offset);
      outR.set(res.right.subarray(0, frames), offset);
    } else {
      outL.set(inL, offset);
      outR.set(inR, offset);
    }
  }

  const audioCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
  const rendered = audioCtx.createBuffer(2, totalSamples, sampleRate);
  rendered.copyToChannel(outL, 0);
  rendered.copyToChannel(outR, 1);
  return rendered;
}
