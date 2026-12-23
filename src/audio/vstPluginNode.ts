import { ExternalVstParam, Track, TrackExternalVstConfig } from '../types/daw';
import { beatsToSeconds } from '../utils/music';

const VST_WORKLET_PROCESSOR_NAME = 'hexa-vst-bridge-processor';
const BLOCK_FRAMES = 512;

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

    this.outCap = 8192;
    this.outRingL = new Float32Array(this.outCap);
    this.outRingR = new Float32Array(this.outCap);
    this.outRead = 0;
    this.outWrite = 0;
    this.outAvail = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'config') {
        this.active = Boolean(msg.active);
        this.isInstrument = Boolean(msg.isInstrument);
        if (!this.active) {
          this.inCount = 0;
          this.outRead = 0;
          this.outWrite = 0;
          this.outAvail = 0;
        }
        return;
      }
      if (msg.type === 'processed' && msg.left && msg.right) {
        const l = msg.left;
        const r = msg.right;
        const len = Math.min(l.length, r.length);
        // Prevent excess queue drift (> 6 blocks = ~64ms at 48k)
        while (this.outAvail + len > 3072 && this.outAvail > 0) {
          this.outRead = (this.outRead + 1) % this.outCap;
          this.outAvail--;
        }
        for (let i = 0; i < len; i++) {
          this.outRingL[this.outWrite] = l[i];
          this.outRingR[this.outWrite] = r[i];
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

    if (!this.active) {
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

      if (this.outAvail > 0) {
        outL[i] = this.outRingL[this.outRead];
        if (output[1]) outR[i] = this.outRingR[this.outRead];
        this.outRead = (this.outRead + 1) % this.outCap;
        this.outAvail--;
      } else if (this.isInstrument) {
        outL[i] = 0;
        if (output[1]) outR[i] = 0;
      } else {
        outL[i] = inL ? inL[i] : 0;
        if (output[1]) outR[i] = inR ? inR[i] : 0;
      }
    }

    return true;
  }
}

registerProcessor('${VST_WORKLET_PROCESSOR_NAME}', HexaVstBridgeProcessor);
`;

const readyContexts = new WeakSet<BaseAudioContext>();
const pendingContexts = new WeakMap<BaseAudioContext, Promise<boolean>>();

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
      reason: 'Native C++ VST2/VST3/AU bridging runs inside the Hexa desktop application.',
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
      reason: err instanceof Error ? err.message : 'Unable to reach C++ VST bridge',
    };
  }
}

export interface VstPluginNodeHandle {
  input: GainNode;
  output: GainNode;
  setActive: (active: boolean, isInstrument: boolean, instanceId: number | null) => void;
  setTransportContext: (samplePos: number, bpm: number, isPlaying: boolean) => void;
  disconnect: () => void;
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
  let currentInstanceId: number | null = null;
  let processingChain = Promise.resolve();
  let queuedCount = 0;
  let samplePos = 0;
  let bpm = 120;
  let isPlaying = false;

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
        if (!msg || msg.type !== 'block' || !active || !currentInstanceId || !window.hexaVst) {
          return;
        }
        const instId = currentInstanceId;
        const left: Float32Array = msg.left;
        const right: Float32Array = msg.right;

        // Avoid unbounded queue backlog if IPC falls behind under heavy load
        if (queuedCount >= 2) {
          return;
        }
        queuedCount++;
        const curSample = samplePos;
        samplePos += left.length;

        processingChain = processingChain
          .then(async () => {
            try {
              const res = await window.hexaVst!.processBlock({
                instanceId: instId,
                numFrames: left.length,
                samplePos: curSample,
                bpm,
                isPlaying,
                left,
                right,
              });
              if (res?.ok && res.left && res.right && workletNode && active && currentInstanceId === instId) {
                const outL = new Float32Array(res.left);
                const outR = new Float32Array(res.right);
                workletNode.port.postMessage(
                  { type: 'processed', left: outL, right: outR },
                  [outL.buffer, outR.buffer]
                );
              }
            } catch {
              // ignore transient IPC frame error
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
    setActive(nextActive, nextIsInstrument, instanceId) {
      active = Boolean(nextActive && instanceId && workletNode && window.hexaVst);
      currentInstanceId = instanceId;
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
    setTransportContext(nextSamplePos, nextBpm, nextPlaying) {
      samplePos = nextSamplePos;
      bpm = nextBpm;
      isPlaying = nextPlaying;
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
