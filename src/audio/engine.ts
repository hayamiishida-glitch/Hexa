import { AutomationParamId, InstrumentParams, ProjectData, TimelineClip, Track, TrackExternalVstConfig } from '../types/daw';
import {
  applyExtraEqPool,
  applyTrackEffects,
  buildTrackChannel,
  createDriveCurve,
  createExtraEqPool,
  createImpulseResponse,
  disconnectTrackChannel,
  rerouteTrackChannel,
  syncTrackExtraSends,
  TrackChannelNodes,
} from './effects';
import {
  LiveVoice,
  MidiNoteExpressionModulation,
  scheduleInstrumentNote,
  scheduleMetronomeClick,
  startLiveInstrumentVoice,
} from './instruments';
import { ensureReverseWorklet, resolveReverseWindowMs } from './reverseProcessor';
import {
  buildVstConfigKey,
  computeVstBridgeProfile,
  ensureVstBridgeWorklet,
  isVstBridgeWorkletReady,
  LoadedNativeVstSession,
  queryVstBridgeStatus,
  renderExternalVstOfflineBuffer,
  VstBridgeStatusSnapshot,
} from './vstPluginNode';
import { BUILTIN_SAMPLE_SPECS } from '../utils/builtinSamples';
import { beatsToSeconds, computeWaveformPeaks, encodeWavFromAudioBuffer } from '../utils/music';
import {
  evaluateAutomationLane,
  evaluateMidiClipAutomation,
  MIDI_CLIP_AUTOMATION_META,
  normToAutoValue,
} from '../utils/theory';
import { loadAudioBlob, saveAudioBlob } from '../utils/storage';

export function getTrackPrimaryOutputTarget(track: Track): string {
  if (track.outputTarget && track.outputTarget !== 'master') return track.outputTarget;
  if (track.groupId) return track.groupId;
  return 'master';
}

export function wouldCreateRoutingCycle(tracks: Track[], sourceTrackId: string, candidateTargetId: string): boolean {
  if (!candidateTargetId || candidateTargetId === 'master') return false;
  if (candidateTargetId === sourceTrackId) return true;
  const map = new Map<string, Track>();
  tracks.forEach((t) => map.set(t.id, t));
  const visited = new Set<string>();
  const stack = [candidateTargetId];
  while (stack.length > 0) {
    const curId = stack.pop()!;
    if (curId === sourceTrackId) return true;
    if (visited.has(curId)) continue;
    visited.add(curId);
    const cur = map.get(curId);
    if (!cur) continue;
    const primary = getTrackPrimaryOutputTarget(cur);
    if (primary && primary !== 'master') stack.push(primary);
    if (Array.isArray(cur.trackSendRoutes)) {
      for (const s of cur.trackSendRoutes) {
        if (s.enabled && s.targetTrackId) stack.push(s.targetTrackId);
      }
    }
  }
  return false;
}

export interface MeterSnapshot {
  masterPeak: number;
  masterPeakL: number;
  masterPeakR: number;
  peakHoldL: number;
  peakHoldR: number;
  sendReverbPeak: number;
  sendReverbPeakL: number;
  sendReverbPeakR: number;
  sendDelayPeak: number;
  masterWaveform: number[];
  tracks: Record<string, number>;
  trackLevelsStereo: Record<string, { l: number; r: number }>;
  inputLevel: number;
}

export interface LiveChannelMetric {
  peakL: number;
  peakR: number;
  rmsL: number;
  rmsR: number;
}

export interface AudioDeviceInfo {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
  channels: number;
}

export interface AudioHardwareInfo {
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
  maxInputChannels: number;
  maxOutputChannels: number;
  supportsSinkId: boolean;
  hasLabels: boolean;
  activeInputDeviceId: string;
  activeOutputDeviceId: string;
  activeInputBus: string;
  activeOutputBus: string;
  sampleRate: number;
  bufferSize: number;
  safeMode: boolean;
  clockSource: string;
  synced: boolean;
  roundTripLatencyMs: number;
  roundTripLatencySamples: number;
  baseLatencyMs?: number;
  outputLatencyMs?: number;
  hardwareLatencyMs?: number;
  vstBufferLatencyMs?: number;
  driverName?: string;
  driverType?: string;
  driverTypes?: Array<{ type: string; inputs: string[]; outputs: string[] }>;
  asioCompiled?: boolean;
  installedAsioDrivers?: string[];
  hasControlPanel?: boolean;
  supportedSampleRates?: number[];
  supportedBufferSizes?: number[];
  actualSampleRate?: number;
  actualBufferSize?: number;
  requestedSampleRate?: number;
  requestedBufferSize?: number;
  actualInputChannels?: number;
  actualOutputChannels?: number;
  deviceOpen?: boolean;
  nativeInputDevice?: string;
  nativeOutputDevice?: string;
  boundOutputLabel?: string;
  isExclusive?: boolean;
  isSharedMode?: boolean;
  sampleRateMismatch?: boolean;
  bufferSizeMismatch?: boolean;
  outputQueueWarning?: string;
  recordCompMs?: number;
  recordCompSamples?: number;
  pluginPdcSamples?: number;
  pluginPdcMs?: number;
  callbackAttached?: boolean;
}

export interface LiveMeterFrame {
  master: LiveChannelMetric;
  sendReverb: LiveChannelMetric;
  sendDelay: { peak: number; rms: number };
  input: { peak: number; rms: number };
  tracks: Map<string, LiveChannelMetric>;
}

class DawAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterEqLow: BiquadFilterNode | null = null;
  private masterEqMid: BiquadFilterNode | null = null;
  private masterEqHigh: BiquadFilterNode | null = null;
  private masterEqExtras: BiquadFilterNode[] = [];
  private masterEqAnalyser: AnalyserNode | null = null;
  private masterReverbPreDelay: DelayNode | null = null;
  private masterReverb: ConvolverNode | null = null;
  private masterReverbLowCut: BiquadFilterNode | null = null;
  private masterReverbDamp: BiquadFilterNode | null = null;
  private masterReverbWet: GainNode | null = null;
  private masterReverbWetAnalyser: AnalyserNode | null = null;
  private lastMasterReverbSig = '';
  private masterReverbMeterBuf = new Float32Array(new ArrayBuffer(512 * 4));
  private masterAnalyser: AnalyserNode | null = null;
  private masterSplitter: ChannelSplitterNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterMeterBufL = new Float32Array(new ArrayBuffer(1024 * 4));
  private masterMeterBufR = new Float32Array(new ArrayBuffer(1024 * 4));
  private masterWaveBuf = new Float32Array(new ArrayBuffer(256 * 4));
  private sendRevBufL = new Float32Array(new ArrayBuffer(1024 * 4));
  private sendRevBufR = new Float32Array(new ArrayBuffer(1024 * 4));
  private sendDlyBuf = new Float32Array(new ArrayBuffer(1024 * 4));
  private peakHoldL = 0;
  private peakHoldR = 0;

  // Shared 60fps direct-to-canvas metering loop (zero React re-renders per frame)
  private meterSubscribers = new Set<(frame: LiveMeterFrame, dt: number) => void>();
  private meterRafId: number | null = null;
  private lastMeterTime = 0;
  private liveFrame: LiveMeterFrame = {
    master: { peakL: 0, peakR: 0, rmsL: 0, rmsR: 0 },
    sendReverb: { peakL: 0, peakR: 0, rmsL: 0, rmsR: 0 },
    sendDelay: { peak: 0, rms: 0 },
    input: { peak: 0, rms: 0 },
    tracks: new Map(),
  };

  // Shared Reverb & Delay Send / Return Buses (summed into Master Bus)
  private sendReverbInput: GainNode | null = null;
  private sendReverbConvolver: ConvolverNode | null = null;
  private sendReverbReturn: GainNode | null = null;
  private sendReverbSplitter: ChannelSplitterNode | null = null;
  private sendReverbAnalyserL: AnalyserNode | null = null;
  private sendReverbAnalyserR: AnalyserNode | null = null;
  private lastSendReverbDecay = 2.4;

  private sendDelayInput: GainNode | null = null;
  private sendDelayNode: DelayNode | null = null;
  private sendDelayFilter: BiquadFilterNode | null = null;
  private sendDelayFeedback: GainNode | null = null;
  private sendDelayReturn: GainNode | null = null;
  private sendDelayAnalyser: AnalyserNode | null = null;

  private channels = new Map<string, TrackChannelNodes>();
  private audioBuffers = new Map<string, AudioBuffer>();
  private liveVoices = new Map<string, LiveVoice>();
  private sustainPedalActive = false;
  private sustainedKeys = new Set<string>();
  private activeAudioSources: AudioBufferSourceNode[] = [];
  private vstSessions = new Map<string, LoadedNativeVstSession>();
  private vstLoadingPromises = new Map<string, Promise<unknown>>();
  private vstOpVersions = new Map<string, number>();
  private scheduledVstMidiTimers: number[] = [];
  private onVstSessionUpdated: ((trackId: string, patch: Partial<TrackExternalVstConfig>) => void) | null = null;

  // Transport scheduler state
  private project: ProjectData | null = null;
  private isPlaying = false;
  private isRecording = false;
  private playheadBeat = 0;
  private lastTickTime = 0;
  private lastScheduledBeat = -1;
  private lastMetronomeBeat = -1;
  private schedulerTimer: number | null = null;
  private metronomeEnabled = false;
  private onBeatUpdate: ((beat: number) => void) | null = null;

  // Live Microphone recording & audio hardware state
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private selectedInputDeviceId = 'default';
  private selectedOutputDeviceId = 'default';
  private selectedInputBus = 'in-1';
  private selectedOutputBus = 'out-1-2';
  private detectedInputChannels = 2;
  private preferredSampleRate = 48000;
  private preferredBufferSize = 256;
  private safeMode = false;
  private preferredDriverType = 'auto';
  private lastAppliedBufferSize = 256;
  private lastAppliedSafeMode = false;
  private lastAppliedDriverType = 'auto';
  private clockSource = 'usb-internal';
  private preferredInputChannels = 2;
  private preferredOutputChannels = 2;
  private audioClockSynced = true;
  private nativeDriverTypes: Array<{ type: string; inputs: string[]; outputs: string[] }> = [];
  private nativeAsioCompiled = false;
  private nativeInstalledAsioDrivers: string[] = [];
  private nativeHasControlPanel = false;
  private nativeSupportedSampleRates: number[] = [];
  private nativeSupportedBufferSizes: number[] = [];
  private nativeInputLatencySamples = 0;
  private nativeOutputLatencySamples = 0;
  private nativePluginPdcSamples = 0;
  private nativeRoundTripLatencyMs = 0;
  private nativeActualSampleRate = 0;
  private nativeActualBufferSize = 0;
  private nativeActualInputChannels = 0;
  private nativeActualOutputChannels = 0;
  private nativeDeviceOpen = true;
  private nativeInputDeviceName = '';
  private nativeOutputDeviceName = '';
  private nativeIsExclusive = false;
  private nativeIsSharedMode = false;
  private nativeCallbackAttached = false;
  private liveNativeVstIds = new Set<number>();
  private hardwareSubscribers = new Set<(info: AudioHardwareInfo) => void>();
  private diagnosticLog: Array<{ timestamp: number; time: string; category: string; message: string }> = [];
  private nativeEventsSubscribed = false;
  private activeDriverName: string | undefined;
  private selectedNativeDevice = 'auto';
  private lastBoundOutputLabel = '';
  private listDevicesInFlight: Promise<AudioHardwareInfo> | null = null;
  private listDevicesInFlightWithPerm = false;
  private micMonitorGain: GainNode | null = null;
  private micMonitorConnected = false;
  private micMonitorEnabled = false;
  private micMonitorDisconnectTimer: number | null = null;
  private micBuf = new Float32Array(new ArrayBuffer(1024 * 4));
  private mediaRecorder: MediaRecorder | null = null;
  private recordSessionId = 0;
  private recordStartBeat = 0;
  private recordTrackId: string | null = null;
  private recordStartPerf = 0;
  private liveRecordPeaks: number[] = [];
  private lastPeakBucket = -1;
  private readonly recordPeakStepBeats = 0.125;
  private previewSource: AudioBufferSourceNode | null = null;
  private previewGain: GainNode | null = null;
  private builtinSamplesRegistered = false;

  private pushDiagnostic(category: string, message: string): void {
    const text = String(message || '').trim();
    if (!text) return;
    this.diagnosticLog.push({
      timestamp: Date.now(),
      time: new Date().toLocaleTimeString([], { hour12: false }),
      category,
      message: text,
    });
    if (this.diagnosticLog.length > 250) {
      this.diagnosticLog.splice(0, this.diagnosticLog.length - 250);
    }
  }

  private setupNativeEventListeners(): void {
    if (this.nativeEventsSubscribed || !window.hexaVst) return;
    this.nativeEventsSubscribed = true;

    window.hexaVst.onDeviceReset?.((rawPayload) => {
      if (!rawPayload) return;
      const wrapped = rawPayload as HexaAudioDeviceState & { device?: HexaAudioDeviceState };
      const payload = wrapped.device && typeof wrapped.device === 'object' ? wrapped.device : wrapped;
      if (!payload) return;
      if (payload.currentType) this.activeDriverName = payload.currentType;
      if (typeof payload.currentInput === 'string') this.nativeInputDeviceName = payload.currentInput;
      if (typeof payload.currentOutput === 'string') this.nativeOutputDeviceName = payload.currentOutput;
      if (Array.isArray(payload.sampleRates)) this.nativeSupportedSampleRates = payload.sampleRates;
      if (Array.isArray(payload.bufferSizes)) this.nativeSupportedBufferSizes = payload.bufferSizes;
      if (typeof payload.hasControlPanel === 'boolean') this.nativeHasControlPanel = payload.hasControlPanel;
      if (Number.isFinite(payload.inputLatencySamples)) this.nativeInputLatencySamples = Number(payload.inputLatencySamples);
      if (Number.isFinite(payload.outputLatencySamples)) this.nativeOutputLatencySamples = Number(payload.outputLatencySamples);
      if (Number.isFinite(payload.pluginPdcSamples)) this.nativePluginPdcSamples = Number(payload.pluginPdcSamples);
      if (Number.isFinite(payload.roundTripLatencyMs)) this.nativeRoundTripLatencyMs = Number(payload.roundTripLatencyMs);
      if (Number.isFinite(payload.actualSampleRate)) this.nativeActualSampleRate = Number(payload.actualSampleRate);
      else if (Number.isFinite(payload.sampleRate)) this.nativeActualSampleRate = Number(payload.sampleRate);
      if (Number.isFinite(payload.actualBufferSize)) this.nativeActualBufferSize = Number(payload.actualBufferSize);
      else if (Number.isFinite(payload.bufferSize)) this.nativeActualBufferSize = Number(payload.bufferSize);
      if (Number.isFinite(payload.actualInputChannels)) this.nativeActualInputChannels = Number(payload.actualInputChannels);
      if (Number.isFinite(payload.actualOutputChannels)) this.nativeActualOutputChannels = Number(payload.actualOutputChannels);
      if (typeof payload.deviceOpen === 'boolean') this.nativeDeviceOpen = payload.deviceOpen;
      this.nativeIsExclusive = Boolean(payload.isExclusive);
      this.nativeIsSharedMode = Boolean(payload.isSharedMode);
      this.nativeCallbackAttached = Boolean(payload.callbackAttached);

      const srMismatch = Boolean(
        this.nativeActualSampleRate > 0 &&
          Math.round(this.nativeActualSampleRate) !== Math.round(this.preferredSampleRate)
      );
      const bsMismatch = Boolean(
        this.nativeActualBufferSize > 0 &&
          Math.round(this.nativeActualBufferSize) !== Math.round(this.preferredBufferSize)
      );
      this.audioClockSynced = !srMismatch && !bsMismatch && this.nativeDeviceOpen;

      const activeBs = this.nativeActualBufferSize > 0 ? this.nativeActualBufferSize : this.preferredBufferSize;
      this.channels.forEach((ch) => {
        ch.vstInsert.setStreamingProfile(activeBs, this.safeMode);
      });

      this.pushDiagnostic(
        'audio',
        `ASIO/Hardware reset: ${this.activeDriverName || 'Audio'} | actual=${this.nativeActualSampleRate || 0}Hz / ${this.nativeActualBufferSize || 0} smp | open=${this.nativeDeviceOpen}`
      );
      void this.notifyHardwareSubscribers();
    });

    window.hexaVst.onDiagnostic?.((entry) => {
      if (entry && entry.message) {
        this.diagnosticLog.push({
          timestamp: Number(entry.timestamp) || Date.now(),
          time: entry.time || new Date().toLocaleTimeString([], { hour12: false }),
          category: entry.category || 'native',
          message: entry.message,
        });
        if (this.diagnosticLog.length > 250) {
          this.diagnosticLog.splice(0, this.diagnosticLog.length - 250);
        }
      }
    });
  }

  public subscribeHardwareState(cb: (info: AudioHardwareInfo) => void): () => void {
    this.hardwareSubscribers.add(cb);
    return () => {
      this.hardwareSubscribers.delete(cb);
    };
  }

  private async notifyHardwareSubscribers(): Promise<void> {
    if (this.hardwareSubscribers.size === 0) return;
    try {
      const info = await this.listAudioDevices(false);
      this.hardwareSubscribers.forEach((fn) => {
        try {
          fn(info);
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
  }

  public async getDiagnostics(): Promise<Array<{ timestamp: number; time: string; category: string; message: string }>> {
    this.setupNativeEventListeners();
    const combined = [...this.diagnosticLog];
    if (window.hexaVst?.getDiagnostics) {
      try {
        const res = await window.hexaVst.getDiagnostics();
        if (res?.ok && Array.isArray(res.entries)) {
          for (const e of res.entries) {
            if (!combined.some((x) => x.timestamp === e.timestamp && x.message === e.message)) {
              combined.push(e);
            }
          }
        }
        if (res?.ok && Array.isArray(res.nativeEntries)) {
          for (const line of res.nativeEntries) {
            if (line && !combined.some((x) => x.message === line)) {
              combined.push({
                timestamp: Date.now(),
                time: new Date().toLocaleTimeString([], { hour12: false }),
                category: 'native',
                message: line,
              });
            }
          }
        }
      } catch {
        // ignore
      }
    }
    combined.sort((a, b) => a.timestamp - b.timestamp);
    return combined.slice(-200);
  }

  public ensureContext(): AudioContext {
    this.setupNativeEventListeners();
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const targetRate =
        this.nativeCallbackAttached && this.nativeActualSampleRate > 0
          ? this.nativeActualSampleRate
          : this.preferredSampleRate;
      const targetBuffer =
        this.nativeCallbackAttached && this.nativeActualBufferSize > 0
          ? this.nativeActualBufferSize
          : this.preferredBufferSize;
      const targetLatencySec = Math.max(
        0.002,
        Math.min(0.15, (targetBuffer * (this.safeMode ? 2 : 1)) / Math.max(8000, targetRate))
      );
      const preferredLatencyHint: AudioContextLatencyCategory | number =
        !this.safeMode && targetBuffer <= 256 ? 'interactive' : targetLatencySec;
      try {
        this.ctx = new AudioCtx({
          sampleRate: targetRate,
          latencyHint: preferredLatencyHint,
        });
      } catch {
        try {
          this.ctx = new AudioCtx({ latencyHint: preferredLatencyHint });
        } catch {
          try {
            this.ctx = new AudioCtx({ latencyHint: this.safeMode ? 'balanced' : 'interactive' });
          } catch {
            this.ctx = new AudioCtx();
          }
        }
      }
      this.lastAppliedBufferSize = targetBuffer;
      this.lastAppliedSafeMode = this.safeMode;
      this.lastAppliedDriverType = this.preferredDriverType;
      const srMismatch =
        this.nativeActualSampleRate > 0 &&
        Math.round(this.nativeActualSampleRate) !== Math.round(this.preferredSampleRate);
      const bsMismatch =
        this.nativeActualBufferSize > 0 &&
        Math.round(this.nativeActualBufferSize) !== Math.round(this.preferredBufferSize);
      this.audioClockSynced = !srMismatch && !bsMismatch && this.nativeDeviceOpen;
      if (this.selectedOutputDeviceId && this.selectedOutputDeviceId !== 'default') {
        void this.applyOutputDevice(this.selectedOutputDeviceId);
      }
      Promise.all([ensureReverseWorklet(this.ctx), ensureVstBridgeWorklet(this.ctx)]).then(
        ([revOk, vstOk]) => {
          if ((revOk || vstOk) && this.project) {
            this.rebuildAllTrackChannels();
          }
        }
      );

      this.masterEqLow = this.ctx.createBiquadFilter();
      this.masterEqLow.type = 'lowshelf';
      this.masterEqLow.frequency.value = 110;

      this.masterEqMid = this.ctx.createBiquadFilter();
      this.masterEqMid.type = 'peaking';
      this.masterEqMid.frequency.value = 1000;
      this.masterEqMid.Q.value = 0.85;

      this.masterEqHigh = this.ctx.createBiquadFilter();
      this.masterEqHigh.type = 'highshelf';
      this.masterEqHigh.frequency.value = 6500;

      this.masterEqExtras = createExtraEqPool(this.ctx);

      this.masterEqAnalyser = this.ctx.createAnalyser();
      this.masterEqAnalyser.fftSize = 1024;
      this.masterEqAnalyser.smoothingTimeConstant = 0.78;
      this.masterEqAnalyser.minDecibels = -86;
      this.masterEqAnalyser.maxDecibels = -10;

      this.masterReverbPreDelay = this.ctx.createDelay(0.25);
      this.masterReverbPreDelay.delayTime.value = 0.014;
      this.masterReverb = this.ctx.createConvolver();
      this.masterReverb.buffer = createImpulseResponse(this.ctx, 1.6, 2.6, {
        size: 0.5,
        earlyLevel: 0.35,
        width: 0.9,
      });
      this.lastMasterReverbSig = '1.6_0.5_0.4_0.9';
      this.masterReverbLowCut = this.ctx.createBiquadFilter();
      this.masterReverbLowCut.type = 'highpass';
      this.masterReverbLowCut.frequency.value = 200;
      this.masterReverbDamp = this.ctx.createBiquadFilter();
      this.masterReverbDamp.type = 'lowpass';
      this.masterReverbDamp.frequency.value = 7200;
      this.masterReverbWet = this.ctx.createGain();
      this.masterReverbWet.gain.value = 0;
      this.masterReverbWetAnalyser = this.ctx.createAnalyser();
      this.masterReverbWetAnalyser.fftSize = 512;
      this.masterReverbWetAnalyser.smoothingTimeConstant = 0.4;

      this.masterLimiter = this.ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = -6;
      this.masterLimiter.ratio.value = 4;
      this.masterLimiter.attack.value = 0.004;
      this.masterLimiter.release.value = 0.14;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.88;

      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.masterAnalyser.smoothingTimeConstant = 0.7;

      this.masterSplitter = this.ctx.createChannelSplitter(2);
      this.masterAnalyserL = this.ctx.createAnalyser();
      this.masterAnalyserL.fftSize = 1024;
      this.masterAnalyserL.smoothingTimeConstant = 0;
      this.masterAnalyserR = this.ctx.createAnalyser();
      this.masterAnalyserR.fftSize = 1024;
      this.masterAnalyserR.smoothingTimeConstant = 0;

      this.masterEqLow.connect(this.masterEqMid);
      this.masterEqMid.connect(this.masterEqHigh);
      let lastMasterEq: AudioNode = this.masterEqHigh;
      for (const extra of this.masterEqExtras) {
        lastMasterEq.connect(extra);
        lastMasterEq = extra;
      }
      lastMasterEq.connect(this.masterEqAnalyser);
      lastMasterEq.connect(this.masterLimiter);
      lastMasterEq.connect(this.masterReverbPreDelay);
      this.masterReverbPreDelay.connect(this.masterReverb);
      this.masterReverb.connect(this.masterReverbLowCut);
      this.masterReverbLowCut.connect(this.masterReverbDamp);
      this.masterReverbDamp.connect(this.masterReverbWet);
      this.masterReverbWet.connect(this.masterReverbWetAnalyser);
      this.masterReverbWet.connect(this.masterLimiter);
      this.masterLimiter.connect(this.masterGain);
      this.masterGain.connect(this.masterAnalyser);
      this.masterGain.connect(this.masterSplitter);
      this.masterSplitter.connect(this.masterAnalyserL, 0);
      this.masterSplitter.connect(this.masterAnalyserR, 1);
      this.masterAnalyser.connect(this.ctx.destination);

      // Shared Reverb Send / Return Bus -> feeds straight into Master Bus (true stereo IR)
      this.sendReverbInput = this.ctx.createGain();
      this.sendReverbConvolver = this.ctx.createConvolver();
      this.sendReverbConvolver.buffer = createImpulseResponse(this.ctx, this.lastSendReverbDecay);
      this.sendReverbReturn = this.ctx.createGain();
      this.sendReverbReturn.gain.value = 0.72;
      this.sendReverbSplitter = this.ctx.createChannelSplitter(2);
      this.sendReverbAnalyserL = this.ctx.createAnalyser();
      this.sendReverbAnalyserL.fftSize = 1024;
      this.sendReverbAnalyserL.smoothingTimeConstant = 0;
      this.sendReverbAnalyserR = this.ctx.createAnalyser();
      this.sendReverbAnalyserR.fftSize = 1024;
      this.sendReverbAnalyserR.smoothingTimeConstant = 0;

      this.sendReverbInput.connect(this.sendReverbConvolver);
      this.sendReverbConvolver.connect(this.sendReverbReturn);
      this.sendReverbReturn.connect(this.masterEqLow);
      this.sendReverbReturn.connect(this.sendReverbSplitter);
      this.sendReverbSplitter.connect(this.sendReverbAnalyserL, 0);
      this.sendReverbSplitter.connect(this.sendReverbAnalyserR, 1);

      // Shared Delay Send / Return Bus -> feeds straight into Master Bus
      this.sendDelayInput = this.ctx.createGain();
      this.sendDelayNode = this.ctx.createDelay(1.5);
      this.sendDelayNode.delayTime.value = 0.375;
      this.sendDelayFilter = this.ctx.createBiquadFilter();
      this.sendDelayFilter.type = 'lowpass';
      this.sendDelayFilter.frequency.value = 3400;
      this.sendDelayFeedback = this.ctx.createGain();
      this.sendDelayFeedback.gain.value = 0.38;
      this.sendDelayReturn = this.ctx.createGain();
      this.sendDelayReturn.gain.value = 0.65;
      this.sendDelayAnalyser = this.ctx.createAnalyser();
      this.sendDelayAnalyser.fftSize = 1024;
      this.sendDelayAnalyser.smoothingTimeConstant = 0;

      this.sendDelayInput.connect(this.sendDelayNode);
      this.sendDelayNode.connect(this.sendDelayFilter);
      this.sendDelayFilter.connect(this.sendDelayFeedback);
      this.sendDelayFeedback.connect(this.sendDelayNode);
      this.sendDelayFilter.connect(this.sendDelayReturn);
      this.sendDelayReturn.connect(this.sendDelayAnalyser);
      this.sendDelayAnalyser.connect(this.masterEqLow);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public setBeatCallback(cb: (beat: number) => void): void {
    this.onBeatUpdate = cb;
  }

  public setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
  }

  public syncProject(project: ProjectData): void {
    this.project = project;
    if (!this.ctx || !this.masterEqLow) return;

    const t = this.ctx.currentTime;
    // Update Master Bus Parametric EQ
    if (this.masterEqLow && this.masterEqMid && this.masterEqHigh) {
      const mEq = project.master.eq;
      const lowType = mEq.enabled ? (mEq.lowType ?? 'lowshelf') : 'lowshelf';
      const highType = mEq.enabled ? (mEq.highType ?? 'highshelf') : 'highshelf';
      if (this.masterEqLow.type !== lowType) this.masterEqLow.type = lowType;
      if (this.masterEqHigh.type !== highType) this.masterEqHigh.type = highType;
      this.masterEqLow.frequency.setTargetAtTime(Math.max(30, Math.min(450, mEq.lowFreq ?? 110)), t, 0.03);
      this.masterEqLow.Q.setTargetAtTime(lowType === 'highpass' ? 0.707 : 0.7, t, 0.03);
      this.masterEqLow.gain.setTargetAtTime(mEq.enabled && lowType === 'lowshelf' ? mEq.low : 0, t, 0.03);
      this.masterEqMid.frequency.setTargetAtTime(Math.max(180, Math.min(7500, mEq.midFreq ?? 1000)), t, 0.03);
      this.masterEqMid.Q.setTargetAtTime(Math.max(0.3, Math.min(8, mEq.midQ ?? 0.85)), t, 0.03);
      this.masterEqMid.gain.setTargetAtTime(mEq.enabled ? mEq.mid : 0, t, 0.03);
      this.masterEqHigh.frequency.setTargetAtTime(Math.max(1800, Math.min(16000, mEq.highFreq ?? 6500)), t, 0.03);
      this.masterEqHigh.Q.setTargetAtTime(highType === 'lowpass' ? 0.707 : 0.7, t, 0.03);
      this.masterEqHigh.gain.setTargetAtTime(mEq.enabled && highType === 'highshelf' ? mEq.high : 0, t, 0.03);
      applyExtraEqPool(this.ctx, this.masterEqExtras, mEq, 0.03);
    }
    if (this.masterLimiter) {
      this.masterLimiter.threshold.setTargetAtTime(
        project.master.compressor.enabled ? project.master.compressor.threshold : 0,
        t,
        0.03
      );
      this.masterLimiter.ratio.setTargetAtTime(
        project.master.compressor.enabled ? project.master.compressor.ratio : 1,
        t,
        0.03
      );
    }
    if (this.masterReverb && this.masterReverbPreDelay && this.masterReverbLowCut && this.masterReverbDamp && this.masterReverbWet) {
      const mRev = project.master.reverb;
      const desiredDecay = Math.max(0.3, Math.min(6.0, mRev.decay || 1.6));
      const desiredSize = Math.max(0.2, Math.min(1.0, mRev.size ?? 0.5));
      const desiredEarly = Math.max(0, Math.min(1.0, mRev.earlyLevel ?? 0.35));
      const desiredWidth = Math.max(0, Math.min(1.0, mRev.width ?? 0.9));
      const sig = `${desiredDecay.toFixed(1)}_${desiredSize.toFixed(1)}_${desiredEarly.toFixed(1)}_${desiredWidth.toFixed(1)}`;
      if (sig !== this.lastMasterReverbSig) {
        this.masterReverb.buffer = createImpulseResponse(this.ctx, desiredDecay, 2.6, {
          size: desiredSize,
          earlyLevel: desiredEarly,
          width: desiredWidth,
        });
        this.lastMasterReverbSig = sig;
      }
      this.masterReverbPreDelay.delayTime.setTargetAtTime(
        Math.max(0, Math.min(0.18, (mRev.preDelay ?? 14) / 1000)),
        t,
        0.03
      );
      this.masterReverbLowCut.frequency.setTargetAtTime(
        Math.max(20, Math.min(600, mRev.lowCut ?? 200)),
        t,
        0.03
      );
      this.masterReverbDamp.frequency.setTargetAtTime(
        Math.max(1200, Math.min(18000, mRev.damping ?? 7200)),
        t,
        0.03
      );
      this.masterReverbWet.gain.setTargetAtTime(
        mRev.enabled ? mRev.mix : 0,
        t,
        0.03
      );
    }
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(project.master.volume, t, 0.025);
    }

    // Update Shared Send / Return Buses
    const sendRev = project.sends?.reverb ?? { enabled: true, decay: 2.4, level: 0.72 };
    const sendDly = project.sends?.delay ?? { enabled: true, time: 0.375, feedback: 0.38, level: 0.65 };
    if (this.sendReverbConvolver) {
      const targetDecay = Math.max(0.6, Math.min(4.0, sendRev.decay));
      if (Math.abs(targetDecay - this.lastSendReverbDecay) > 0.2) {
        this.sendReverbConvolver.buffer = createImpulseResponse(this.ctx, targetDecay);
        this.lastSendReverbDecay = targetDecay;
      }
    }
    if (this.sendReverbReturn) {
      this.sendReverbReturn.gain.setTargetAtTime(sendRev.enabled ? sendRev.level : 0, t, 0.025);
    }
    if (this.sendDelayNode) {
      this.sendDelayNode.delayTime.setTargetAtTime(Math.max(0.05, Math.min(1.0, sendDly.time)), t, 0.04);
    }
    if (this.sendDelayFeedback) {
      this.sendDelayFeedback.gain.setTargetAtTime(
        sendDly.enabled ? Math.max(0, Math.min(0.84, sendDly.feedback)) : 0,
        t,
        0.025
      );
    }
    if (this.sendDelayReturn) {
      this.sendDelayReturn.gain.setTargetAtTime(sendDly.enabled ? sendDly.level : 0, t, 0.025);
    }

    const anySolo = project.tracks.some((tr) => tr.solo);
    const activeIds = new Set<string>();
    const trackMap = new Map<string, Track>();
    project.tracks.forEach((tr) => {
      trackMap.set(tr.id, tr);
    });

    // Pass 1: Ensure every track channel exists (so target inputs exist before routing)
    project.tracks.forEach((track) => {
      activeIds.add(track.id);
      let ch = this.channels.get(track.id);
      if (!ch) {
        ch = buildTrackChannel(
          this.ctx!,
          this.masterEqLow!,
          track.effects,
          true,
          this.sendReverbInput ?? undefined,
          this.sendDelayInput ?? undefined,
          project.bpm
        );
        this.channels.set(track.id, ch);
      } else {
        applyTrackEffects(this.ctx!, ch, track.effects, project.bpm);
      }
    });

    // Pass 2: Route each track output target (Master, Group, or another Track) + Track-to-Track Sends
    project.tracks.forEach((track) => {
      const ch = this.channels.get(track.id);
      if (!ch) return;
      const targetId = getTrackPrimaryOutputTarget(track);
      const validTarget =
        targetId !== 'master' &&
        trackMap.has(targetId) &&
        !wouldCreateRoutingCycle(project.tracks, track.id, targetId)
          ? targetId
          : 'master';
      const targetTrack = validTarget !== 'master' ? trackMap.get(validTarget) : undefined;
      const targetCh = validTarget !== 'master' ? this.channels.get(validTarget) : undefined;
      rerouteTrackChannel(ch, targetCh ? targetCh.input : this.masterEqLow!);

      syncTrackExtraSends(
        this.ctx!,
        ch,
        track.trackSendRoutes,
        (id) => this.channels.get(id),
        (id) => id !== track.id && trackMap.has(id) && !wouldCreateRoutingCycle(project.tracks, track.id, id)
      );

      this.applyTrackAutomationAtBeat(track, ch, anySolo, this.playheadBeat, t, 0.02, targetTrack);

      this.syncTrackVstChannel(track, ch, project.bpm);
    });

    // Clean up deleted tracks & stale VST instances
    this.channels.forEach((ch, id) => {
      if (!activeIds.has(id)) {
        disconnectTrackChannel(ch);
        this.channels.delete(id);
      }
    });
    this.vstSessions.forEach((session, id) => {
      if (!activeIds.has(id)) {
        if (window.hexaVst && session.instanceId) {
          window.hexaVst.unloadPlugin(session.instanceId).catch(() => {});
        }
        this.vstSessions.delete(id);
      }
    });
  }

  public setVstSessionListener(cb: ((trackId: string, patch: Partial<TrackExternalVstConfig>) => void) | null): void {
    this.onVstSessionUpdated = cb;
  }

  public async getVstBridgeStatus(): Promise<VstBridgeStatusSnapshot> {
    return queryVstBridgeStatus();
  }

  private syncTrackVstChannel(track: Track, ch: TrackChannelNodes, bpm: number): void {
    const vst = track.vstPlugin;
    const existing = this.vstSessions.get(track.id);

    if (!vst) {
      if (existing) {
        if (window.hexaVst && existing.instanceId) {
          window.hexaVst.unloadPlugin(existing.instanceId).catch(() => {});
        }
        this.vstSessions.delete(track.id);
      }
      ch.vstInsert.setActive(false, false, null);
      return;
    }

    // If a manual load/unload is currently in-flight for this track, let that task finish cleanly
    if (this.vstLoadingPromises.has(track.id)) {
      return;
    }

    const desiredKey = buildVstConfigKey(vst);
    if (existing && existing.configKey !== desiredKey) {
      if (window.hexaVst && existing.instanceId) {
        window.hexaVst.unloadPlugin(existing.instanceId).catch(() => {});
      }
      this.vstSessions.delete(track.id);
    }

    const activeSession = this.vstSessions.get(track.id);
    if (activeSession) {
      // Ensure channel actually has its AudioWorkletNode attached; if channel was created before addModule resolved, rebuild cleanly
      if (!ch.vstInsert.hasWorklet() && this.ctx && isVstBridgeWorkletReady(this.ctx)) {
        queueMicrotask(() => this.rebuildAllTrackChannels());
        return;
      }
      if (vst.enabled && activeSession.instanceId && this.ctx?.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      const sr = this.ctx?.sampleRate ?? 48000;
      const playSample = this.isPlaying
        ? Math.floor(Math.max(0, this.playheadBeat) * (60 / Math.max(20, bpm)) * sr)
        : 0;
      ch.vstInsert.setTransportContext(playSample, bpm, this.isPlaying);
      const wantsLiveTracking = Boolean(track.armed || track.monitor);
      const canRunNativeRt = Boolean(
        this.nativeIsExclusive &&
          this.nativeCallbackAttached &&
          activeSession.instanceId &&
          window.hexaVst?.setLiveTrack
      );
      if (wantsLiveTracking && vst.enabled && canRunNativeRt) {
        // Route record-armed / live-monitored VST directly into the JUCE real-time audio callback
        // (zero IPC hop, zero bridge staging buffer) and keep the IPC insert bypassed.
        if (!this.liveNativeVstIds.has(activeSession.instanceId)) {
          this.liveNativeVstIds.add(activeSession.instanceId);
          window.hexaVst
            ?.setLiveTrack?.(activeSession.instanceId, true, Boolean(track.monitor))
            .then((res) => {
              if (res?.ok && Number.isFinite(res.pluginPdcSamples)) {
                this.nativePluginPdcSamples = Number(res.pluginPdcSamples);
              }
            })
            .catch(() => {});
        }
        ch.vstInsert.setActive(false, activeSession.isInstrument, activeSession.instanceId);
        return;
      }

      if (activeSession.instanceId && this.liveNativeVstIds.has(activeSession.instanceId)) {
        this.liveNativeVstIds.delete(activeSession.instanceId);
        window.hexaVst
          ?.setLiveTrack?.(activeSession.instanceId, false, false)
          .then((res) => {
            if (res?.ok && Number.isFinite(res.pluginPdcSamples)) {
              this.nativePluginPdcSamples = Number(res.pluginPdcSamples);
            }
          })
          .catch(() => {});
      }

      // When not in native exclusive mode, still bypass bridged VST FX inserts on armed/monitored
      // audio tracks so live monitoring never pays the IPC bridge round-trip delay.
      const bypassForLiveTracking = Boolean(
        !activeSession.isInstrument && wantsLiveTracking
      );
      ch.vstInsert.setActive(
        Boolean(vst.enabled && activeSession.instanceId && !bypassForLiveTracking),
        activeSession.isInstrument,
        activeSession.instanceId
      );
      return;
    }

    ch.vstInsert.setActive(false, vst.isInstrument, null);

    if (!window.hexaVst) {
      if (vst.bridgeStatus !== 'unavailable') {
        this.onVstSessionUpdated?.(track.id, {
          bridgeStatus: 'unavailable',
          bridgeError: 'External plugin hosting requires the Hexa desktop app.',
          instanceId: null,
        });
      }
      return;
    }

    if (vst.bridgeStatus === 'error') {
      return;
    }

    const loader = this.loadNativeVstForTrack(track.id, vst).finally(() => {
      if (this.vstLoadingPromises.get(track.id) === loader) {
        this.vstLoadingPromises.delete(track.id);
      }
    });
    this.vstLoadingPromises.set(track.id, loader);
  }

  private async ensureVstAudioPipelineReady(trackId: string): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    const workletOk = await ensureVstBridgeWorklet(ctx);
    const ch = this.channels.get(trackId);
    if (workletOk && ch && !ch.vstInsert.hasWorklet()) {
      this.rebuildAllTrackChannels();
    }
    return ctx;
  }

  private async warmupVstInstance(instanceId: number, bpm = 120): Promise<void> {
    if (!window.hexaVst || !instanceId) return;
    const blockSize = computeVstBridgeProfile(this.preferredBufferSize, this.safeMode).blockSize;
    const silent = new Float32Array(blockSize);
    await window.hexaVst
      .processBlock({
        instanceId,
        numFrames: blockSize,
        midi: [],
        samplePos: 0,
        bpm,
        isPlaying: false,
        left: silent,
        right: silent,
      })
      .catch(() => {});
  }

  private async loadNativeVstForTrack(trackId: string, vst: TrackExternalVstConfig): Promise<void> {
    if (!window.hexaVst) return;
    const opVer = (this.vstOpVersions.get(trackId) ?? 0) + 1;
    this.vstOpVersions.set(trackId, opVer);
    const ctx = await this.ensureVstAudioPipelineReady(trackId);
    if (this.vstOpVersions.get(trackId) !== opVer) return;

    const hardwareSr =
      this.nativeCallbackAttached && this.nativeActualSampleRate > 0
        ? this.nativeActualSampleRate
        : ctx.sampleRate || 48000;
    const hardwareBs =
      this.nativeCallbackAttached && this.nativeActualBufferSize > 0
        ? this.nativeActualBufferSize
        : computeVstBridgeProfile(this.preferredBufferSize, this.safeMode).blockSize;
    const key = buildVstConfigKey(vst);

    try {
      const res = await window.hexaVst.loadPlugin({
        path: vst.filePath,
        format: vst.format,
        sampleRate: hardwareSr,
        blockSize: hardwareBs,
        initialStateBase64: vst.stateBase64 || '',
      });

      if (this.vstOpVersions.get(trackId) !== opVer) {
        if (res?.ok && res.instanceId) {
          await window.hexaVst.unloadPlugin(res.instanceId).catch(() => {});
        }
        return;
      }

      if (!res?.ok || !res.instanceId) {
        this.pushDiagnostic('fault', `VST load failed (${vst.name}): ${res?.error || 'unknown error'}`);
        this.onVstSessionUpdated?.(trackId, {
          bridgeStatus: 'error',
          bridgeError: res?.error || 'Failed to load plugin.',
          instanceId: null,
        });
        return;
      }

      if (vst.stateBase64 && !res.stateRestored) {
        const restoreRes = await window.hexaVst.setState(res.instanceId, vst.stateBase64).catch(() => null);
        this.pushDiagnostic(
          'state',
          `Fallback VST state restore (${vst.name}) bytes=${vst.stateBase64.length} ok=${Boolean(restoreRes?.ok)}`
        );
      } else if (!vst.stateBase64 && Array.isArray(vst.params) && vst.params.length > 0) {
        for (const p of vst.params) {
          await window.hexaVst.setParam(res.instanceId, p.id, p.value).catch(() => {});
        }
      }

      const freshParams = await window.hexaVst.getParams(res.instanceId).catch(() => null);
      if (this.vstOpVersions.get(trackId) !== opVer) {
        await window.hexaVst.unloadPlugin(res.instanceId).catch(() => {});
        return;
      }
      const params = Array.isArray(freshParams?.params) && freshParams.params.length > 0
        ? freshParams.params
        : res.params || [];

      const session: LoadedNativeVstSession = {
        trackId,
        configKey: key,
        instanceId: res.instanceId,
        isInstrument: Boolean(res.isInstrument ?? vst.isInstrument),
        hasEditor: Boolean(res.hasEditor),
        params,
      };
      this.vstSessions.set(trackId, session);

      await this.warmupVstInstance(session.instanceId, this.project?.bpm || 120);
      if (this.vstOpVersions.get(trackId) !== opVer) return;

      const ch = this.channels.get(trackId);
      if (ch) {
        ch.vstInsert.setFaultHandler((errMsg) => {
          this.pushDiagnostic('fault', `Bypassed VST "${vst.name}" after bridge fault: ${errMsg}`);
          this.onVstSessionUpdated?.(trackId, {
            bridgeStatus: 'error',
            bridgeError: `Auto-bypassed after bridge timeout/fault (${errMsg})`,
          });
        });
        ch.vstInsert.setStreamingProfile(hardwareBs, this.safeMode);
        ch.vstInsert.setActive(Boolean(vst.enabled), session.isInstrument, session.instanceId);
      }

      this.pushDiagnostic(
        'vst',
        `Loaded "${res.name || vst.name}" (${res.format || vst.format}) sr=${hardwareSr}Hz bs=${hardwareBs} in=${res.numInputs ?? 2} out=${res.numOutputs ?? 2} pdc=${res.latencySamples ?? 0} stateRestored=${Boolean(res.stateRestored)}`
      );

      this.onVstSessionUpdated?.(trackId, {
        instanceId: session.instanceId,
        isInstrument: session.isInstrument,
        hasEditor: session.hasEditor,
        vendor: res.vendor || vst.vendor,
        name: res.name || vst.name,
        params,
        bridgeStatus: 'active',
        bridgeError: undefined,
      });
    } catch (err) {
      if (this.vstOpVersions.get(trackId) !== opVer) return;
      const errMsg = err instanceof Error ? err.message : 'Unable to initialize plugin.';
      this.pushDiagnostic('fault', `VST init exception (${vst.name}): ${errMsg}`);
      this.onVstSessionUpdated?.(trackId, {
        bridgeStatus: 'error',
        bridgeError: errMsg,
        instanceId: null,
      });
    }
  }

  public async loadTrackExternalPlugin(
    trackId: string,
    config: TrackExternalVstConfig
  ): Promise<TrackExternalVstConfig> {
    const opVer = (this.vstOpVersions.get(trackId) ?? 0) + 1;
    this.vstOpVersions.set(trackId, opVer);
    const prior = this.vstLoadingPromises.get(trackId);

    const task = (async (): Promise<TrackExternalVstConfig> => {
      if (prior) {
        await prior.catch(() => {});
      }
      if (this.vstOpVersions.get(trackId) !== opVer) {
        return {
          ...config,
          enabled: false,
          instanceId: null,
          bridgeStatus: 'error',
          bridgeError: 'Plugin load was cancelled by a newer change.',
        };
      }

      const ctx = await this.ensureVstAudioPipelineReady(trackId);
      const existing = this.vstSessions.get(trackId);
      if (existing && window.hexaVst && existing.instanceId) {
        await window.hexaVst.unloadPlugin(existing.instanceId).catch(() => {});
        this.vstSessions.delete(trackId);
      }

      if (!window.hexaVst) {
        return {
          ...config,
          enabled: true,
          instanceId: null,
          bridgeStatus: 'unavailable',
          bridgeError: 'External plugins run inside the Hexa desktop app.',
        };
      }

      const hardwareSr =
        this.nativeCallbackAttached && this.nativeActualSampleRate > 0
          ? this.nativeActualSampleRate
          : ctx.sampleRate || 48000;
      const hardwareBs =
        this.nativeCallbackAttached && this.nativeActualBufferSize > 0
          ? this.nativeActualBufferSize
          : computeVstBridgeProfile(this.preferredBufferSize, this.safeMode).blockSize;
      const res = await window.hexaVst.loadPlugin({
        path: config.filePath,
        format: config.format,
        sampleRate: hardwareSr,
        blockSize: hardwareBs,
        initialStateBase64: config.stateBase64 || '',
      });

      if (this.vstOpVersions.get(trackId) !== opVer) {
        if (res?.ok && res.instanceId) {
          await window.hexaVst.unloadPlugin(res.instanceId).catch(() => {});
        }
        return {
          ...config,
          enabled: false,
          instanceId: null,
          bridgeStatus: 'error',
          bridgeError: 'Plugin load was cancelled by a newer change.',
        };
      }

      if (!res?.ok || !res.instanceId) {
        this.pushDiagnostic('fault', `VST load failed (${config.name}): ${res?.error || 'unknown error'}`);
        return {
          ...config,
          enabled: false,
          instanceId: null,
          bridgeStatus: 'error',
          bridgeError: res?.error || 'Could not load plugin.',
        };
      }

      if (config.stateBase64 && !res.stateRestored) {
        await window.hexaVst.setState(res.instanceId, config.stateBase64).catch(() => {});
      }

      const freshParams = await window.hexaVst.getParams(res.instanceId).catch(() => null);
      const params = Array.isArray(freshParams?.params) && freshParams.params.length > 0
        ? freshParams.params
        : Array.isArray(res.params)
          ? res.params
          : [];
      const session: LoadedNativeVstSession = {
        trackId,
        configKey: buildVstConfigKey(config),
        instanceId: res.instanceId,
        isInstrument: Boolean(res.isInstrument ?? config.isInstrument),
        hasEditor: Boolean(res.hasEditor),
        params,
      };
      this.vstSessions.set(trackId, session);

      await this.warmupVstInstance(session.instanceId, this.project?.bpm || 120);

      const ch = this.channels.get(trackId);
      if (ch) {
        ch.vstInsert.setFaultHandler((errMsg) => {
          this.pushDiagnostic('fault', `Bypassed VST "${config.name}" after bridge fault: ${errMsg}`);
          this.onVstSessionUpdated?.(trackId, {
            bridgeStatus: 'error',
            bridgeError: `Auto-bypassed after bridge timeout/fault (${errMsg})`,
          });
        });
        ch.vstInsert.setStreamingProfile(hardwareBs, this.safeMode);
        ch.vstInsert.setActive(true, session.isInstrument, session.instanceId);
      }

      this.pushDiagnostic(
        'vst',
        `Loaded "${res.name || config.name}" (${res.format || config.format}) sr=${hardwareSr}Hz bs=${hardwareBs} in=${res.numInputs ?? 2} out=${res.numOutputs ?? 2} pdc=${res.latencySamples ?? 0}`
      );

      return {
        ...config,
        name: res.name || config.name,
        vendor: res.vendor || config.vendor,
        enabled: true,
        isInstrument: session.isInstrument,
        hasEditor: session.hasEditor,
        params,
        instanceId: session.instanceId,
        bridgeStatus: 'active',
        bridgeError: undefined,
      };
    })().finally(() => {
      if (this.vstLoadingPromises.get(trackId) === task) {
        this.vstLoadingPromises.delete(trackId);
      }
    });

    this.vstLoadingPromises.set(trackId, task);
    return task;
  }

  public async unloadTrackExternalPlugin(trackId: string): Promise<void> {
    this.vstOpVersions.set(trackId, (this.vstOpVersions.get(trackId) ?? 0) + 1);
    const pending = this.vstLoadingPromises.get(trackId);
    if (pending) {
      await pending.catch(() => {});
    }
    const ch = this.channels.get(trackId);
    if (ch) {
      ch.vstInsert.setActive(false, false, null);
    }
    const existing = this.vstSessions.get(trackId);
    if (existing) {
      this.vstSessions.delete(trackId);
      if (window.hexaVst && existing.instanceId) {
        await window.hexaVst.unloadPlugin(existing.instanceId).catch(() => {});
      }
    }
  }

  public async setTrackVstParam(trackId: string, paramId: number, value: number): Promise<boolean> {
    const session = this.vstSessions.get(trackId);
    if (!session || !window.hexaVst || !session.instanceId) return false;
    const norm = Math.max(0, Math.min(1, value));
    const res = await window.hexaVst.setParam(session.instanceId, paramId, norm);
    return Boolean(res?.ok);
  }

  public async openTrackVstEditor(trackId: string): Promise<{ ok: boolean; error?: string }> {
    const pending = this.vstLoadingPromises.get(trackId);
    if (pending) {
      await pending.catch(() => {});
    }
    const session = this.vstSessions.get(trackId);
    if (!session || !window.hexaVst || !session.instanceId) {
      return { ok: false, error: 'Plugin instance is not active on this track.' };
    }
    await this.ensureVstAudioPipelineReady(trackId);
    const ch = this.channels.get(trackId);
    const track = this.project?.tracks.find((t) => t.id === trackId);
    if (ch && (!track?.vstPlugin || track.vstPlugin.enabled)) {
      ch.vstInsert.setStreamingProfile(this.preferredBufferSize, this.safeMode);
      ch.vstInsert.setActive(true, session.isInstrument, session.instanceId);
    }
    await this.warmupVstInstance(session.instanceId, this.project?.bpm || 120);
    return window.hexaVst.openEditor(session.instanceId);
  }

  public async closeTrackVstEditor(trackId: string): Promise<{ ok: boolean; error?: string }> {
    const session = this.vstSessions.get(trackId);
    if (!session || !window.hexaVst || !session.instanceId) {
      return { ok: true };
    }
    await this.snapshotTrackVstState(trackId).catch(() => null);
    return window.hexaVst.closeEditor(session.instanceId);
  }

  public async getTrackVstState(trackId: string): Promise<string> {
    const session = this.vstSessions.get(trackId);
    if (!session || !window.hexaVst || !session.instanceId) return '';
    const res = await window.hexaVst.getState(session.instanceId).catch(() => null);
    return res?.stateBase64 || '';
  }

  public async snapshotTrackVstState(
    trackId: string
  ): Promise<{ stateBase64: string; params?: TrackExternalVstConfig['params'] } | null> {
    const session = this.vstSessions.get(trackId);
    if (!session || !window.hexaVst || !session.instanceId) return null;
    try {
      const [stateRes, paramRes] = await Promise.all([
        window.hexaVst.getState(session.instanceId).catch(() => null),
        window.hexaVst.getParams(session.instanceId).catch(() => null),
      ]);
      const stateBase64 = stateRes?.stateBase64 || '';
      const params =
        Array.isArray(paramRes?.params) && paramRes.params.length > 0
          ? paramRes.params
          : session.params;
      if (stateBase64) {
        this.pushDiagnostic(
          'state',
          `Captured VST state track=${trackId} chars=${stateBase64.length} params=${params.length}`
        );
      }
      if (this.project) {
        const tr = this.project.tracks.find((t) => t.id === trackId);
        if (tr?.vstPlugin) {
          tr.vstPlugin = {
            ...tr.vstPlugin,
            stateBase64: stateBase64 || tr.vstPlugin.stateBase64,
            params,
          };
        }
      }
      this.onVstSessionUpdated?.(trackId, {
        ...(stateBase64 ? { stateBase64 } : {}),
        params,
      });
      return { stateBase64, params };
    } catch {
      return null;
    }
  }

  public async snapshotAllVstStates(targetProject?: ProjectData | null): Promise<number> {
    const trackIds = Array.from(this.vstSessions.keys());
    if (trackIds.length === 0) return 0;
    let captured = 0;
    const proj = targetProject ?? this.project;
    await Promise.all(
      trackIds.map(async (tid) => {
        const snap = await this.snapshotTrackVstState(tid);
        if (!snap) return;
        if (snap.stateBase64) captured++;
        if (proj) {
          const tr = proj.tracks.find((t) => t.id === tid);
          if (tr?.vstPlugin) {
            tr.vstPlugin = {
              ...tr.vstPlugin,
              stateBase64: snap.stateBase64 || tr.vstPlugin.stateBase64,
              params: snap.params ?? tr.vstPlugin.params,
            };
          }
        }
      })
    );
    return captured;
  }

  private rebuildAllTrackChannels(): void {
    if (!this.ctx || !this.project) return;
    this.channels.forEach((ch) => disconnectTrackChannel(ch));
    this.channels.clear();
    this.syncProject(this.project);
  }

  private applyTrackAutomationAtBeat(
    track: Track,
    ch: TrackChannelNodes,
    anySolo: boolean,
    beat: number,
    audioTime: number,
    smooth = 0.018,
    parentTarget?: Track
  ): void {
    const hasSoloedChild =
      Boolean(
        this.project?.tracks.some(
          (tr) => getTrackPrimaryOutputTarget(tr) === track.id && tr.solo
        )
      );
    const childAudibleBySolo = !anySolo || track.solo || Boolean(parentTarget?.solo) || hasSoloedChild;
    const audible = !track.muted && childAudibleBySolo;
    const lanes = track.automation || [];
    const evalParam = (p: AutomationParamId): number | null =>
      evaluateAutomationLane(lanes.find((l) => l.param === p), beat);

    const volNorm = evalParam('volume');
    const targetVol = volNorm !== null ? normToAutoValue('volume', volNorm) : track.volume;
    ch.fader.gain.setTargetAtTime(audible ? targetVol : 0, audioTime, smooth);

    const panNorm = evalParam('pan');
    const targetPan = panNorm !== null ? normToAutoValue('pan', panNorm) : track.pan;
    ch.panner.pan.setTargetAtTime(targetPan, audioTime, smooth);

    const cutNorm = evalParam('cutoff');
    const targetCut = cutNorm !== null ? normToAutoValue('cutoff', cutNorm) : 20000;
    ch.autoFilter.frequency.setTargetAtTime(Math.max(80, Math.min(20000, targetCut)), audioTime, smooth);

    const revNorm = evalParam('reverbSend');
    const targetRev =
      revNorm !== null
        ? normToAutoValue('reverbSend', revNorm)
        : track.sends?.reverb?.enabled
        ? Math.max(0, Math.min(1, track.sends.reverb.amount))
        : 0;
    ch.sendReverb.gain.setTargetAtTime(targetRev, audioTime, smooth);

    const dlyNorm = evalParam('delaySend');
    const targetDly =
      dlyNorm !== null
        ? normToAutoValue('delaySend', dlyNorm)
        : track.sends?.delay?.enabled
        ? Math.max(0, Math.min(1, track.sends.delay.amount))
        : 0;
    ch.sendDelay.gain.setTargetAtTime(targetDly, audioTime, smooth);

    // Parametric EQ automation
    if (track.effects.eq.enabled) {
      const lowType = track.effects.eq.lowType ?? 'lowshelf';
      const highType = track.effects.eq.highType ?? 'highshelf';
      const eqLow = evalParam('fx.eq.low');
      if (eqLow !== null && lowType === 'lowshelf') {
        ch.eqLow.gain.setTargetAtTime(normToAutoValue('fx.eq.low', eqLow), audioTime, smooth);
      }
      const eqMid = evalParam('fx.eq.mid');
      if (eqMid !== null) {
        ch.eqMid.gain.setTargetAtTime(normToAutoValue('fx.eq.mid', eqMid), audioTime, smooth);
      }
      const eqHigh = evalParam('fx.eq.high');
      if (eqHigh !== null && highType === 'highshelf') {
        ch.eqHigh.gain.setTargetAtTime(normToAutoValue('fx.eq.high', eqHigh), audioTime, smooth);
      }
      const eqLowF = evalParam('fx.eq.lowFreq');
      if (eqLowF !== null) {
        ch.eqLow.frequency.setTargetAtTime(normToAutoValue('fx.eq.lowFreq', eqLowF), audioTime, smooth);
      }
      const eqMidF = evalParam('fx.eq.midFreq');
      if (eqMidF !== null) {
        ch.eqMid.frequency.setTargetAtTime(normToAutoValue('fx.eq.midFreq', eqMidF), audioTime, smooth);
      }
      const eqMidQ = evalParam('fx.eq.midQ');
      if (eqMidQ !== null) {
        ch.eqMid.Q.setTargetAtTime(normToAutoValue('fx.eq.midQ', eqMidQ), audioTime, smooth);
      }
      const eqHighF = evalParam('fx.eq.highFreq');
      if (eqHighF !== null) {
        ch.eqHigh.frequency.setTargetAtTime(normToAutoValue('fx.eq.highFreq', eqHighF), audioTime, smooth);
      }
      const eqTrim = evalParam('fx.eq.outputGain');
      if (eqTrim !== null) {
        ch.eqTrim.gain.setTargetAtTime(Math.pow(10, normToAutoValue('fx.eq.outputGain', eqTrim) / 20), audioTime, smooth);
      }
    }

    // Drive automation
    if (track.effects.drive.enabled) {
      const drvAmt = evalParam('fx.drive.amount');
      if (drvAmt !== null) {
        const amt = normToAutoValue('fx.drive.amount', drvAmt);
        ch.driveShaper.curve = createDriveCurve(amt);
        ch.driveDry.gain.setTargetAtTime(amt > 0.01 ? 0.35 : 1, audioTime, smooth);
        ch.driveWet.gain.setTargetAtTime(amt > 0.01 ? 0.65 : 0, audioTime, smooth);
      }
    }

    // Compressor automation
    if (track.effects.compressor.enabled) {
      const thr = evalParam('fx.comp.threshold');
      if (thr !== null) {
        ch.comp.threshold.setTargetAtTime(normToAutoValue('fx.comp.threshold', thr), audioTime, smooth);
      }
      const rat = evalParam('fx.comp.ratio');
      if (rat !== null) {
        ch.comp.ratio.setTargetAtTime(normToAutoValue('fx.comp.ratio', rat), audioTime, smooth);
      }
      const mk = evalParam('fx.comp.makeup');
      if (mk !== null) {
        ch.compMakeup.gain.setTargetAtTime(Math.pow(10, normToAutoValue('fx.comp.makeup', mk) / 20), audioTime, smooth);
      }
    }

    // Delay automation
    if (track.effects.delay.enabled) {
      const dTime = evalParam('fx.delay.time');
      if (dTime !== null) {
        ch.delayNode.delayTime.setTargetAtTime(
          Math.max(0.03, Math.min(1.2, normToAutoValue('fx.delay.time', dTime))),
          audioTime,
          0.04
        );
      }
      const dFb = evalParam('fx.delay.feedback');
      if (dFb !== null) {
        ch.delayFeedback.gain.setTargetAtTime(
          Math.max(0, Math.min(0.84, normToAutoValue('fx.delay.feedback', dFb))),
          audioTime,
          smooth
        );
      }
      const dMix = evalParam('fx.delay.mix');
      if (dMix !== null) {
        ch.delayWet.gain.setTargetAtTime(
          Math.max(0, Math.min(1, normToAutoValue('fx.delay.mix', dMix))),
          audioTime,
          smooth
        );
      }
    }

    // Reverb automation
    if (track.effects.reverb.enabled) {
      const rMix = evalParam('fx.reverb.mix');
      if (rMix !== null) {
        const mixVal = Math.max(0, Math.min(1, normToAutoValue('fx.reverb.mix', rMix)));
        ch.reverbDry.gain.setTargetAtTime(1 - mixVal * 0.35, audioTime, smooth);
        ch.reverbWet.gain.setTargetAtTime(mixVal, audioTime, smooth);
      }
      const rPre = evalParam('fx.reverb.preDelay');
      if (rPre !== null) {
        ch.reverbPreDelay.delayTime.setTargetAtTime(
          Math.max(0, Math.min(0.18, normToAutoValue('fx.reverb.preDelay', rPre) / 1000)),
          audioTime,
          smooth
        );
      }
      const rDamp = evalParam('fx.reverb.damping');
      if (rDamp !== null) {
        ch.reverbDamp.frequency.setTargetAtTime(
          Math.max(1200, Math.min(18000, normToAutoValue('fx.reverb.damping', rDamp))),
          audioTime,
          smooth
        );
      }
      const rLoCut = evalParam('fx.reverb.lowCut');
      if (rLoCut !== null) {
        ch.reverbLowCut.frequency.setTargetAtTime(
          Math.max(20, Math.min(600, normToAutoValue('fx.reverb.lowCut', rLoCut))),
          audioTime,
          smooth
        );
      }
    }

    // Reverse VST automation
    if (track.effects.reverse?.enabled) {
      const rev = track.effects.reverse;
      const rMix = evalParam('fx.reverse.mix');
      const rWin = evalParam('fx.reverse.windowMs');
      const rFb = evalParam('fx.reverse.feedback');
      const rTone = evalParam('fx.reverse.tone');
      const rFade = evalParam('fx.reverse.crossfade');

      if (rMix !== null) {
        const mixVal = Math.max(0, Math.min(1, normToAutoValue('fx.reverse.mix', rMix)));
        ch.reverseDry.gain.setTargetAtTime(Math.max(0, 1 - mixVal * 0.85), audioTime, smooth);
        ch.reverseWet.gain.setTargetAtTime(mixVal, audioTime, smooth);
      }
      if (rTone !== null) {
        ch.reverseTone.frequency.setTargetAtTime(
          Math.max(600, Math.min(18000, normToAutoValue('fx.reverse.tone', rTone))),
          audioTime,
          smooth
        );
      }
      if (rWin !== null || rFb !== null || rFade !== null) {
        ch.reverseDsp.update({
          enabled: true,
          mode: rev.mode,
          windowMs:
            rWin !== null
              ? Math.max(60, Math.min(2000, normToAutoValue('fx.reverse.windowMs', rWin)))
              : resolveReverseWindowMs(rev, this.project?.bpm ?? 120),
          crossfade:
            rFade !== null
              ? Math.max(0.02, Math.min(0.5, normToAutoValue('fx.reverse.crossfade', rFade)))
              : rev.crossfade,
          feedback:
            rFb !== null
              ? Math.max(0, Math.min(0.84, normToAutoValue('fx.reverse.feedback', rFb)))
              : rev.feedback,
        });
      }
    }
  }

  private getEffectiveInstrumentAtBeat(track: Track, beat: number): InstrumentParams {
    const lanes = track.automation;
    if (!lanes || lanes.length === 0) return track.instrument;
    let next: InstrumentParams | null = null;
    const ensure = () => {
      if (!next) next = { ...track.instrument };
      return next;
    };
    const apply = (param: AutomationParamId, key: keyof InstrumentParams) => {
      const n = evaluateAutomationLane(lanes.find((l) => l.param === param), beat);
      if (n !== null) {
        (ensure() as unknown as Record<string, number>)[key] = normToAutoValue(param, n);
      }
    };
    apply('inst.cutoff', 'cutoff');
    apply('inst.resonance', 'resonance');
    apply('inst.drive', 'drive');
    apply('inst.attack', 'attack');
    apply('inst.decay', 'decay');
    apply('inst.sustain', 'sustain');
    apply('inst.release', 'release');
    apply('inst.tone', 'tone');
    return next ?? track.instrument;
  }

  private getOrCreateChannel(track: Track): TrackChannelNodes {
    const ctx = this.ensureContext();
    let ch = this.channels.get(track.id);
    if (!ch) {
      ch = buildTrackChannel(
        ctx,
        this.masterEqLow!,
        track.effects,
        true,
        this.sendReverbInput ?? undefined,
        this.sendDelayInput ?? undefined
      );
      this.channels.set(track.id, ch);
      ch.vstInsert.setStreamingProfile(this.preferredBufferSize, this.safeMode);
      ch.fader.gain.value = track.muted ? 0 : track.volume;
      ch.panner.pan.value = track.pan;
      ch.sendReverb.gain.value = track.sends?.reverb?.enabled ? track.sends.reverb.amount : 0;
      ch.sendDelay.gain.value = track.sends?.delay?.enabled ? track.sends.delay.amount : 0;
    }
    return ch;
  }

  public getPlayheadBeat(): number {
    return this.playheadBeat;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getSmoothPlayheadBeat(): number {
    if (!this.isPlaying || !this.project) {
      return this.playheadBeat;
    }
    const elapsedSec = Math.max(0, Math.min(0.08, (performance.now() - this.lastTickTime) / 1000));
    let smoothBeat = this.playheadBeat + (elapsedSec * this.project.bpm) / 60;
    const loopActive =
      !this.isRecording &&
      this.project.loopEnabled &&
      this.project.loopEndBeat > this.project.loopStartBeat + 0.25;
    if (loopActive && smoothBeat >= this.project.loopEndBeat) {
      smoothBeat =
        this.project.loopStartBeat +
        ((smoothBeat - this.project.loopStartBeat) %
          Math.max(0.25, this.project.loopEndBeat - this.project.loopStartBeat));
    }
    return Math.max(0, smoothBeat);
  }

  public setPlayheadBeat(beat: number): void {
    this.playheadBeat = Math.max(0, beat);
    this.lastScheduledBeat = this.playheadBeat - 0.0001;
    this.lastMetronomeBeat = Math.floor(this.playheadBeat) - 1;
    if (this.isPlaying) {
      this.stopScheduledAudioClips();
      this.lastTickTime = performance.now();
      this.triggerAudioClipsAt(this.playheadBeat);
    }
    if (this.project && this.ctx) {
      const anySolo = this.project.tracks.some((tr) => tr.solo);
      const t = this.ctx.currentTime;
      this.project.tracks.forEach((tr) => {
        const ch = this.channels.get(tr.id);
        const parentGroup = tr.groupId
          ? this.project!.tracks.find((g) => g.type === 'group' && g.id === tr.groupId)
          : undefined;
        if (ch) this.applyTrackAutomationAtBeat(tr, ch, anySolo, this.playheadBeat, t, 0.015, parentGroup);
      });
    }
    this.onBeatUpdate?.(this.playheadBeat);
  }

  public play(startBeat?: number): void {
    const ctx = this.ensureContext();
    if (!this.project) return;
    this.syncProject(this.project);

    if (typeof startBeat === 'number') {
      this.playheadBeat = Math.max(0, startBeat);
    }
    if (this.isPlaying) return;

    this.isPlaying = true;
    this.lastTickTime = performance.now();
    this.lastScheduledBeat = this.playheadBeat - 0.0001;
    this.lastMetronomeBeat = Math.floor(this.playheadBeat) - 1;

    this.triggerAudioClipsAt(this.playheadBeat);
    // Immediate tick so beat 0 triggers cleanly
    this.schedulerTick(ctx);

    this.schedulerTimer = window.setInterval(() => {
      if (this.ctx && this.isPlaying) {
        this.schedulerTick(this.ctx);
      }
    }, 22);
  }

  public releaseAllLiveVoices(): void {
    this.sustainPedalActive = false;
    this.sustainedKeys.clear();
    this.liveVoices.forEach((voice) => {
      try {
        voice.stop(0.02);
      } catch {
        // ignore
      }
    });
    this.liveVoices.clear();
    for (const timer of this.scheduledVstMidiTimers) {
      clearTimeout(timer);
    }
    this.scheduledVstMidiTimers = [];
    if (window.hexaVst) {
      this.vstSessions.forEach((session) => {
        if (session.instanceId) {
          // Reset pitch bend center + MIDI CC 123 (All Notes Off)
          window.hexaVst!.sendMidi(session.instanceId, [
            { deltaFrames: 0, status: 0xe0, data1: 0x00, data2: 0x40 },
            { deltaFrames: 0, status: 0xb0, data1: 123, data2: 0 },
          ]).catch(() => {});
        }
      });
    }
  }

  public pause(): void {
    this.isPlaying = false;
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.stopScheduledAudioClips();
    this.releaseAllLiveVoices();
  }

  public stop(): void {
    this.pause();
    this.playheadBeat = 0;
    this.lastScheduledBeat = -1;
    this.lastMetronomeBeat = -1;
    this.onBeatUpdate?.(0);
  }

  private stopScheduledAudioClips(): void {
    this.activeAudioSources.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    });
    this.activeAudioSources = [];
  }

  private triggerAudioClipsAt(beatPos: number): void {
    if (!this.project || !this.ctx) return;
    const ctx = this.ctx;
    const bpm = this.project.bpm;
    const anySolo = this.project.tracks.some((tr) => tr.solo);

    this.project.tracks.forEach((track) => {
      if (track.type !== 'audio') return;
      if (track.muted || (anySolo && !track.solo)) return;
      const ch = this.getOrCreateChannel(track);

      track.clips.forEach((clip) => {
        if (!clip.audioId) return;
        const buf = this.audioBuffers.get(clip.audioId);
        if (!buf) return;
        const clipEnd = clip.startBeat + clip.durationBeats;
        if (beatPos >= clip.startBeat && beatPos < clipEnd) {
          const offsetBeats = beatPos - clip.startBeat;
          const offsetSec = (clip.audioOffsetSec || 0) + beatsToSeconds(offsetBeats, bpm);
          const remainingSec = Math.min(
            buf.duration - offsetSec,
            beatsToSeconds(clipEnd - beatPos, bpm)
          );
          if (remainingSec <= 0.01) return;

          const src = ctx.createBufferSource();
          src.buffer = buf;
          const g = ctx.createGain();
          g.gain.value = clip.gain ?? 1;
          src.connect(g);
          g.connect(ch.input);
          src.start(ctx.currentTime + 0.005, offsetSec, remainingSec);
          this.activeAudioSources.push(src);
        }
      });
    });
  }

  private schedulerTick(ctx: AudioContext): void {
    if (!this.project || !this.isPlaying) return;
    const nowPerf = performance.now();
    const dtSec = Math.min(0.12, (nowPerf - this.lastTickTime) / 1000);
    this.lastTickTime = nowPerf;

    const bpm = this.project.bpm;
    const beatsPerBar = this.project.timeSignature[0];
    let furthestClipEnd = 0;
    for (const tr of this.project.tracks) {
      for (const c of tr.clips) {
        const end = c.startBeat + c.durationBeats;
        if (end > furthestClipEnd) furthestClipEnd = end;
      }
    }
    const adaptiveEndBeat = Math.max(
      this.project.totalBars * beatsPerBar,
      Math.ceil(furthestClipEnd / beatsPerBar) * beatsPerBar
    );
    const deltaBeats = (dtSec * bpm) / 60;
    const prevBeat = this.playheadBeat;
    let nextBeat = prevBeat + deltaBeats;

    const loopActive =
      !this.isRecording &&
      this.project.loopEnabled &&
      this.project.loopEndBeat > this.project.loopStartBeat + 0.25;

    if (loopActive && nextBeat >= this.project.loopEndBeat) {
      // Schedule remaining slice before wrap
      this.scheduleWindow(ctx, this.lastScheduledBeat, this.project.loopEndBeat);
      this.stopScheduledAudioClips();
      nextBeat =
        this.project.loopStartBeat + (nextBeat - this.project.loopEndBeat);
      this.lastScheduledBeat = this.project.loopStartBeat - 0.0001;
      this.lastMetronomeBeat = Math.floor(nextBeat) - 1;
      this.playheadBeat = nextBeat;
      this.triggerAudioClipsAt(nextBeat);
      this.scheduleWindow(ctx, this.lastScheduledBeat, nextBeat + 0.14);
      this.lastScheduledBeat = nextBeat + 0.14;
      this.onBeatUpdate?.(this.playheadBeat);
      return;
    }

    if (!loopActive && nextBeat >= adaptiveEndBeat && !this.isRecording) {
      this.stop();
      return;
    }

    this.playheadBeat = nextBeat;

    // Sample live mic input peaks into rolling waveform buckets while recording
    if (this.isRecording && this.recordTrackId && this.micAnalyser) {
      const elapsedBeats = Math.max(0, nextBeat - this.recordStartBeat);
      const bucket = Math.floor(elapsedBeats / this.recordPeakStepBeats);
      const livePeak = this.measurePeakRms(this.micAnalyser, this.micBuf, 1.5).peak;
      if (bucket > this.lastPeakBucket) {
        while (this.liveRecordPeaks.length < bucket) {
          this.liveRecordPeaks.push(livePeak * 0.5);
        }
        this.liveRecordPeaks.push(livePeak);
        this.lastPeakBucket = bucket;
      } else if (bucket === this.lastPeakBucket && this.liveRecordPeaks.length > 0) {
        const idx = this.liveRecordPeaks.length - 1;
        if (livePeak > this.liveRecordPeaks[idx]) {
          this.liveRecordPeaks[idx] = livePeak;
        }
      }
    }

    const lookaheadBeats = (0.095 * bpm) / 60;
    const windowStart = Math.max(this.lastScheduledBeat, prevBeat - 0.01);
    const windowEnd = nextBeat + lookaheadBeats;

    if (windowEnd > windowStart) {
      this.scheduleWindow(ctx, windowStart, windowEnd);
      this.lastScheduledBeat = windowEnd;
    }

    // Evaluate live track automation curves smoothly during playback
    const nowTime = ctx.currentTime;
    const anySoloLive = this.project.tracks.some((tr) => tr.solo);
    this.project.tracks.forEach((track) => {
      if (!track.automation || track.automation.length === 0) return;
      const ch = this.channels.get(track.id);
      const parentGroup = track.groupId
        ? this.project!.tracks.find((g) => g.type === 'group' && g.id === track.groupId)
        : undefined;
      if (ch) this.applyTrackAutomationAtBeat(track, ch, anySoloLive, this.playheadBeat, nowTime, 0.02, parentGroup);
    });

    this.onBeatUpdate?.(this.playheadBeat);
  }

  private getActiveVstCompensationSec(): number {
    if (!this.project || this.channels.size === 0) return 0;
    const anySolo = this.project.tracks.some((tr) => tr.solo);
    const sr = Math.max(8000, this.ctx?.sampleRate || this.preferredSampleRate);
    const vstProfile = computeVstBridgeProfile(this.preferredBufferSize, this.safeMode);
    let maxDelaySec = 0;
    for (const track of this.project.tracks) {
      if (track.muted || (anySolo && !track.solo)) continue;
      const ch = this.channels.get(track.id);
      if (!ch || !ch.vstInsert.isActive()) continue;
      const effPrefill = Math.max(vstProfile.prefillFrames, ch.vstInsert.getEffectivePrefillFrames());
      const prefillSec = effPrefill / sr;
      const measuredSec = Math.max(0, ch.vstInsert.getMeasuredLatencyMs() / 1000);
      // Round-trip IPC inside the prefill buffer is already absorbed — don't double-count it.
      const trackLatencySec = Math.max(prefillSec, measuredSec);
      if (trackLatencySec > maxDelaySec) {
        maxDelaySec = trackLatencySec;
      }
    }
    return Math.max(0, Math.min(0.15, maxDelaySec));
  }

  private scheduleWindow(ctx: AudioContext, startBeat: number, endBeat: number): void {
    if (!this.project) return;
    const bpm = this.project.bpm;
    const beatsPerBar = this.project.timeSignature[0];
    const anySolo = this.project.tracks.some((tr) => tr.solo);
    const baseAudioTime = ctx.currentTime;
    const pdcSec = this.getActiveVstCompensationSec();

    // Metronome click (delayed by active 3rd-party VST bridge latency so it stays locked in time)
    if (this.metronomeEnabled && this.masterGain) {
      const firstBeatInt = Math.ceil(startBeat);
      const lastBeatInt = Math.floor(endBeat);
      for (let b = firstBeatInt; b <= lastBeatInt; b++) {
        if (b >= 0 && b > this.lastMetronomeBeat) {
          this.lastMetronomeBeat = b;
          const delaySec = Math.max(0, beatsToSeconds(b - this.playheadBeat, bpm));
          scheduleMetronomeClick(
            ctx,
            this.masterGain,
            baseAudioTime + delaySec + pdcSec,
            b % beatsPerBar === 0
          );
        }
      }
    }

    this.project.tracks.forEach((track) => {
      if (track.muted || (anySolo && !track.solo)) return;
      const ch = this.getOrCreateChannel(track);
      const trackPdcSec = ch.vstInsert.isActive() ? 0 : pdcSec;

      track.clips.forEach((clip) => {
        if (clip.type === 'audio' && clip.audioId) {
          // Trigger audio clip if its start falls inside this lookahead window
          if (clip.startBeat > startBeat && clip.startBeat <= endBeat) {
            const buf = this.audioBuffers.get(clip.audioId);
            if (!buf) return;
            const delaySec = Math.max(0, beatsToSeconds(clip.startBeat - this.playheadBeat, bpm));
            const offsetSec = clip.audioOffsetSec || 0;
            const durSec = Math.min(buf.duration - offsetSec, beatsToSeconds(clip.durationBeats, bpm));
            if (durSec <= 0.01) return;
            const src = ctx.createBufferSource();
            src.buffer = buf;
            const g = ctx.createGain();
            g.gain.value = clip.gain ?? 1;
            src.connect(g);
            g.connect(ch.input);
            src.start(baseAudioTime + delaySec + trackPdcSec, offsetSec, durSec);
            this.activeAudioSources.push(src);
          }
          return;
        }

        if (!clip.notes || clip.notes.length === 0) return;
        const clipEnd = clip.startBeat + clip.durationBeats;
        const vstSession = this.vstSessions.get(track.id);
        const useExternalVst = Boolean(
          track.vstPlugin?.enabled &&
            track.vstPlugin.isInstrument &&
            vstSession?.instanceId &&
            window.hexaVst
        );

        // Schedule in-clip MIDI Pitch Bend & CC automation for active VST instruments
        if (
          useExternalVst &&
          vstSession &&
          window.hexaVst &&
          clip.automationLanes &&
          clip.automationLanes.length > 0 &&
          clipEnd > startBeat &&
          clip.startBeat <= endBeat
        ) {
          const overlapStart = Math.max(clip.startBeat, startBeat);
          const overlapEnd = Math.min(clipEnd, endBeat);
          const stepBeats = 0.08;
          for (const lane of clip.automationLanes) {
            if (!lane.enabled || !lane.points || lane.points.length === 0) continue;
            const meta = MIDI_CLIP_AUTOMATION_META[lane.target];
            for (let b = overlapStart; b <= overlapEnd; b += stepBeats) {
              if (b <= startBeat) continue;
              const norm = evaluateMidiClipAutomation(lane, b - clip.startBeat);
              if (norm === null) continue;
              const delayMs = Math.max(0, Math.round(beatsToSeconds(b - this.playheadBeat, bpm) * 1000));
              const instId = vstSession.instanceId;
              const msg =
                lane.target === 'pitchBend'
                  ? (() => {
                      const val14 = Math.max(0, Math.min(16383, Math.round(norm * 16383)));
                      return { deltaFrames: 0, status: 0xe0, data1: val14 & 0x7f, data2: (val14 >> 7) & 0x7f };
                    })()
                  : {
                      deltaFrames: 0,
                      status: 0xb0,
                      data1: meta.ccNumber ?? 1,
                      data2: Math.max(0, Math.min(127, Math.round(norm * 127))),
                    };
              const ccTimer = window.setTimeout(() => {
                if (!this.isPlaying) return;
                if (ch.vstInsert.isActive()) {
                  ch.vstInsert.enqueueMidi([msg]);
                } else {
                  window.hexaVst?.sendMidi(instId, [msg]).catch(() => {});
                }
              }, delayMs);
              this.scheduledVstMidiTimers.push(ccTimer);
            }
          }
        }

        clip.notes.forEach((note) => {
          const absStart = clip.startBeat + note.startBeat;
          if (absStart >= clipEnd) return;
          if (absStart > startBeat && absStart <= endBeat) {
            const delaySec = Math.max(0, beatsToSeconds(absStart - this.playheadBeat, bpm));
            const maxDurBeats = Math.max(0.05, Math.min(note.durationBeats, clipEnd - absStart));
            const durSec = beatsToSeconds(maxDurBeats, bpm);

            if (useExternalVst && vstSession && window.hexaVst) {
              const instId = vstSession.instanceId;
              const pitch = Math.max(0, Math.min(127, Math.round(note.pitch)));
              const vel = Math.max(1, Math.min(127, Math.round(note.velocity * 127)));
              const delayMs = Math.max(0, Math.round(delaySec * 1000));
              const durMs = Math.max(25, Math.round(durSec * 1000));

              const onTimer = window.setTimeout(() => {
                if (!this.isPlaying) return;
                const ev = { deltaFrames: 0, status: 0x90, data1: pitch, data2: vel };
                if (ch.vstInsert.isActive()) {
                  ch.vstInsert.enqueueMidi([ev]);
                } else {
                  window.hexaVst?.sendMidi(instId, [ev]).catch(() => {});
                }
              }, delayMs);
              const offTimer = window.setTimeout(() => {
                const ev = { deltaFrames: 0, status: 0x80, data1: pitch, data2: 0 };
                if (ch.vstInsert.isActive()) {
                  ch.vstInsert.enqueueMidi([ev]);
                } else {
                  window.hexaVst?.sendMidi(instId, [ev]).catch(() => {});
                }
              }, delayMs + durMs);
              this.scheduledVstMidiTimers.push(onTimer, offTimer);
            } else {
              scheduleInstrumentNote(
                ctx,
                ch.input,
                this.getEffectiveInstrumentAtBeat(track, absStart),
                note.pitch,
                note.velocity,
                baseAudioTime + delaySec + trackPdcSec,
                durSec,
                this.buildNoteExpressionModulation(clip, note.startBeat, maxDurBeats, bpm)
              );
            }
          }
        });
      });
    });
  }

  private buildNoteExpressionModulation(
    clip: TimelineClip,
    noteRelStartBeat: number,
    durBeats: number,
    bpm: number
  ): MidiNoteExpressionModulation | undefined {
    const lanes = clip.automationLanes;
    if (!lanes || lanes.length === 0) return undefined;

    const pbLane = lanes.find((l) => l.target === 'pitchBend' && l.enabled && l.points.length > 0);
    const modLane = lanes.find((l) => l.target === 'modWheel' && l.enabled && l.points.length > 0);
    const cutLane = lanes.find((l) => l.target === 'filterCutoff' && l.enabled && l.points.length > 0);
    const exprLane = lanes.find((l) => l.target === 'expression' && l.enabled && l.points.length > 0);
    const panLane = lanes.find((l) => l.target === 'pan' && l.enabled && l.points.length > 0);

    if (!pbLane && !modLane && !cutLane && !exprLane && !panLane) return undefined;

    const mod: MidiNoteExpressionModulation = {};
    const sampleSteps = Math.max(4, Math.min(24, Math.ceil(durBeats * 8)));

    if (pbLane) {
      const rangeSt = pbLane.rangeSemitones ?? 2;
      const curve: Array<{ timeOffsetSec: number; cents: number }> = [];
      for (let i = 0; i <= sampleSteps; i++) {
        const frac = i / sampleSteps;
        const relBeat = noteRelStartBeat + durBeats * frac;
        const norm = evaluateMidiClipAutomation(pbLane, relBeat) ?? 0.5;
        const cents = (norm - 0.5) * 2 * rangeSt * 100;
        curve.push({ timeOffsetSec: beatsToSeconds(durBeats * frac, bpm), cents });
      }
      mod.pitchBendCurve = curve;
    }

    if (modLane) {
      const centerNorm = evaluateMidiClipAutomation(modLane, noteRelStartBeat + durBeats * 0.5) ?? 0;
      mod.vibratoDepthCents = centerNorm * 42;
    }

    if (cutLane) {
      const curve: Array<{ timeOffsetSec: number; multiplier: number }> = [];
      for (let i = 0; i <= sampleSteps; i++) {
        const frac = i / sampleSteps;
        const relBeat = noteRelStartBeat + durBeats * frac;
        const norm = evaluateMidiClipAutomation(cutLane, relBeat) ?? 0.5;
        // 0..1 maps to 0.2x..3.2x cutoff frequency smoothly (0.5 -> ~1.0x)
        const mult = 0.2 * Math.pow(16, norm);
        curve.push({ timeOffsetSec: beatsToSeconds(durBeats * frac, bpm), multiplier: mult });
      }
      mod.filterCurve = curve;
    }

    if (exprLane) {
      const curve: Array<{ timeOffsetSec: number; gain: number }> = [];
      for (let i = 0; i <= sampleSteps; i++) {
        const frac = i / sampleSteps;
        const relBeat = noteRelStartBeat + durBeats * frac;
        const norm = evaluateMidiClipAutomation(exprLane, relBeat) ?? 1;
        curve.push({
          timeOffsetSec: beatsToSeconds(durBeats * frac, bpm),
          gain: Math.max(0.05, norm * 1.15),
        });
      }
      mod.expressionCurve = curve;
    }

    if (panLane) {
      const norm = evaluateMidiClipAutomation(panLane, noteRelStartBeat) ?? 0.5;
      mod.pan = (norm - 0.5) * 2;
    }

    return mod;
  }

  // Real-time note audition / keyboard play
  public noteOn(track: Track, pitch: number, velocity = 0.82): void {
    const ctx = this.ensureContext();
    const ch = this.getOrCreateChannel(track);
    const vstSession = this.vstSessions.get(track.id);
    if (track.vstPlugin?.enabled && track.vstPlugin.isInstrument && vstSession?.instanceId && window.hexaVst) {
      const vel = Math.max(1, Math.min(127, Math.round(velocity * 127)));
      const ev = { deltaFrames: 0, status: 0x90, data1: Math.max(0, Math.min(127, Math.round(pitch))), data2: vel };
      if (ch.vstInsert.isActive()) {
        ch.vstInsert.enqueueMidi([ev]);
      } else {
        window.hexaVst.sendMidi(vstSession.instanceId, [ev]).catch(() => {});
      }
      return;
    }

    const key = `${track.id}_${pitch}`;
    if (this.liveVoices.has(key)) {
      this.liveVoices.get(key)?.stop(0.02);
      this.liveVoices.delete(key);
    }
    this.sustainedKeys.delete(key);
    const voice = startLiveInstrumentVoice(ctx, ch.input, track.instrument, pitch, velocity);
    this.liveVoices.set(key, voice);
  }

  public noteOff(trackId: string, pitch: number): void {
    const vstSession = this.vstSessions.get(trackId);
    const track = this.project?.tracks.find((t) => t.id === trackId);
    if (track?.vstPlugin?.enabled && track.vstPlugin.isInstrument && vstSession?.instanceId && window.hexaVst) {
      const ev = { deltaFrames: 0, status: 0x80, data1: Math.max(0, Math.min(127, Math.round(pitch))), data2: 0 };
      const ch = this.channels.get(trackId);
      if (ch?.vstInsert.isActive()) {
        ch.vstInsert.enqueueMidi([ev]);
      } else {
        window.hexaVst.sendMidi(vstSession.instanceId, [ev]).catch(() => {});
      }
      return;
    }

    const key = `${trackId}_${pitch}`;
    if (this.sustainPedalActive) {
      this.sustainedKeys.add(key);
      return;
    }

    const voice = this.liveVoices.get(key);
    if (voice) {
      voice.stop();
      this.liveVoices.delete(key);
    }
  }

  public handleCc(trackId: string, ccNumber: number, value: number): void {
    const track = this.project?.tracks.find((t) => t.id === trackId);
    const vstSession = this.vstSessions.get(trackId);
    if (track?.vstPlugin?.enabled && track.vstPlugin.isInstrument && vstSession?.instanceId && window.hexaVst) {
      const ev = {
        deltaFrames: 0,
        status: 0xb0,
        data1: Math.max(0, Math.min(127, Math.round(ccNumber))),
        data2: Math.max(0, Math.min(127, Math.round(value * 127))),
      };
      const ch = this.channels.get(trackId);
      if (ch?.vstInsert.isActive()) {
        ch.vstInsert.enqueueMidi([ev]);
      } else {
        window.hexaVst.sendMidi(vstSession.instanceId, [ev]).catch(() => {});
      }
    }

    if (ccNumber === 64) {
      const active = value >= 0.5;
      if (this.sustainPedalActive && !active) {
        this.sustainedKeys.forEach((key) => {
          const [tId] = key.split('_');
          if (!trackId || tId === trackId) {
            const voice = this.liveVoices.get(key);
            if (voice) {
              voice.stop();
              this.liveVoices.delete(key);
            }
          }
        });
        this.sustainedKeys.clear();
      }
      this.sustainPedalActive = active;
    }
  }

  public previewNote(track: Track, pitch: number, velocity = 0.78, durationSec = 0.3): void {
    const ctx = this.ensureContext();
    const ch = this.getOrCreateChannel(track);
    const vstSession = this.vstSessions.get(track.id);
    if (track.vstPlugin?.enabled && track.vstPlugin.isInstrument && vstSession?.instanceId && window.hexaVst) {
      const p = Math.max(0, Math.min(127, Math.round(pitch)));
      const vel = Math.max(1, Math.min(127, Math.round(velocity * 127)));
      const onEv = { deltaFrames: 0, status: 0x90, data1: p, data2: vel };
      if (ch.vstInsert.isActive()) {
        ch.vstInsert.enqueueMidi([onEv]);
      } else {
        window.hexaVst.sendMidi(vstSession.instanceId, [onEv]).catch(() => {});
      }
      window.setTimeout(() => {
        const offEv = { deltaFrames: 0, status: 0x80, data1: p, data2: 0 };
        if (ch.vstInsert.isActive()) {
          ch.vstInsert.enqueueMidi([offEv]);
        } else {
          window.hexaVst?.sendMidi(vstSession.instanceId, [offEv]).catch(() => {});
        }
      }, Math.max(50, Math.round(durationSec * 1000)));
      return;
    }
    scheduleInstrumentNote(ctx, ch.input, track.instrument, pitch, velocity, ctx.currentTime, durationSec);
  }

  public previewChord(pitches: number[], track?: Track | null, durationSec = 1.15): void {
    const ctx = this.ensureContext();
    const targetTrack =
      (track && track.type === 'midi' ? track : null) ||
      this.project?.tracks.find((t) => t.type === 'midi' && t.instrument.kind === 'electric-piano') ||
      this.project?.tracks.find((t) => t.type === 'midi') ||
      null;
    const ch = targetTrack ? this.getOrCreateChannel(targetTrack) : null;
    const dest = ch ? ch.input : (this.masterEqLow || this.masterGain || ctx.destination);
    const instrument = targetTrack?.instrument ?? {
      kind: 'electric-piano' as const,
      presetName: 'Chord Preview',
      waveform: 'triangle' as const,
      attack: 0.015,
      decay: 0.35,
      sustain: 0.55,
      release: 0.65,
      cutoff: 4200,
      resonance: 0.9,
      detune: 4,
      drive: 0.05,
      tone: 0.4,
    };
    const now = ctx.currentTime;
    pitches.forEach((pitch, idx) => {
      scheduleInstrumentNote(ctx, dest, instrument, pitch, idx === 0 ? 0.62 : 0.48, now + idx * 0.018, durationSec);
    });
  }

  // Audio file import / buffer cache
  public async loadAudioFile(file: File): Promise<{
    audioId: string;
    durationSec: number;
    peaks: number[];
  }> {
    const ctx = this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const audioId = `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.audioBuffers.set(audioId, decoded);
    const blob = new Blob([arrayBuffer], { type: file.type || 'audio/wav' });
    await saveAudioBlob(audioId, blob);
    return {
      audioId,
      durationSec: decoded.duration,
      peaks: computeWaveformPeaks(decoded, 420),
    };
  }

  public async loadAudioBytes(
    bytes: Uint8Array,
    options?: { audioId?: string; mimeType?: string }
  ): Promise<{
    audioId: string;
    durationSec: number;
    peaks: number[];
  }> {
    const ctx = this.ensureContext();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const decoded = await ctx.decodeAudioData(copy.buffer.slice(0));
    const audioId =
      options?.audioId || `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.audioBuffers.set(audioId, decoded);
    const blob = new Blob([copy.buffer], { type: options?.mimeType || 'audio/wav' });
    await saveAudioBlob(audioId, blob);
    return {
      audioId,
      durationSec: decoded.duration,
      peaks: computeWaveformPeaks(decoded, 420),
    };
  }

  public ensureBuiltinSamplesLoaded(): Record<string, { durationSec: number; peaks: number[] }> {
    const ctx = this.ensureContext();
    const meta: Record<string, { durationSec: number; peaks: number[] }> = {};
    const sr = ctx.sampleRate || 44100;
    for (const spec of BUILTIN_SAMPLE_SPECS) {
      let buf = this.audioBuffers.get(spec.id);
      if (!buf) {
        const mono = spec.render(sr);
        buf = ctx.createBuffer(1, mono.length, sr);
        buf.copyToChannel(mono as Float32Array<ArrayBuffer>, 0);
        this.audioBuffers.set(spec.id, buf);
      }
      meta[spec.id] = {
        durationSec: buf.duration,
        peaks: computeWaveformPeaks(buf, 180),
      };
    }
    this.builtinSamplesRegistered = true;
    return meta;
  }

  public isBuiltinSamplesReady(): boolean {
    return this.builtinSamplesRegistered;
  }

  public previewSampleBuffer(audioId: string): boolean {
    this.stopPreviewSample();
    const buf = this.audioBuffers.get(audioId);
    if (!buf) return false;
    const ctx = this.ensureContext();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = 0.85;
    src.connect(g);
    g.connect(this.masterEqLow || ctx.destination);
    src.onended = () => {
      if (this.previewSource === src) {
        this.previewSource = null;
        this.previewGain = null;
      }
    };
    src.start();
    this.previewSource = src;
    this.previewGain = g;
    return true;
  }

  public stopPreviewSample(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
        this.previewSource.disconnect();
      } catch {
        // ignore
      }
      this.previewSource = null;
    }
    if (this.previewGain) {
      try {
        this.previewGain.disconnect();
      } catch {
        // ignore
      }
      this.previewGain = null;
    }
  }

  public async restoreAudioBuffer(audioId: string): Promise<boolean> {
    if (this.audioBuffers.has(audioId)) return true;
    const builtinSpec = BUILTIN_SAMPLE_SPECS.find((s) => s.id === audioId);
    if (builtinSpec) {
      this.ensureBuiltinSamplesLoaded();
      return this.audioBuffers.has(audioId);
    }
    const blob = await loadAudioBlob(audioId);
    if (!blob) return false;
    try {
      const ctx = this.ensureContext();
      const arr = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      this.audioBuffers.set(audioId, decoded);
      return true;
    } catch {
      return false;
    }
  }

  public hasAudioBuffer(audioId: string): boolean {
    return this.audioBuffers.has(audioId);
  }

  public getAudioBuffer(audioId: string): AudioBuffer | undefined {
    return this.audioBuffers.get(audioId);
  }

  public getDspLoadEstimate(): number {
    if (!this.ctx) return 0;
    const voiceLoad = Math.min(40, this.liveVoices.size * 2.5);
    const trackLoad = Math.min(35, this.channels.size * 1.4 + (this.isPlaying ? 4 : 0));
    return Math.max(1, Math.min(98, Math.round(voiceLoad + trackLoad)));
  }

  public getAudioBlobForExport(audioId: string): Blob | null {
    const buf = this.audioBuffers.get(audioId);
    if (!buf) return null;
    try {
      return encodeWavFromAudioBuffer(buf);
    } catch {
      return null;
    }
  }

  // Audio hardware device enumeration & routing
  public supportsOutputSelection(): boolean {
    const ctx = this.ctx;
    if (ctx && typeof (ctx as AudioContext & { setSinkId?: unknown }).setSinkId === 'function') {
      return true;
    }
    return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
  }

  public async listAudioDevices(requestPermission = false): Promise<AudioHardwareInfo> {
    if (this.listDevicesInFlight && (!requestPermission || this.listDevicesInFlightWithPerm)) {
      return this.listDevicesInFlight;
    }
    const run = this.performListAudioDevices(requestPermission).finally(() => {
      if (this.listDevicesInFlight === run) {
        this.listDevicesInFlight = null;
        this.listDevicesInFlightWithPerm = false;
      }
    });
    this.listDevicesInFlight = run;
    this.listDevicesInFlightWithPerm = requestPermission;
    return run;
  }

  private async performListAudioDevices(requestPermission = false): Promise<AudioHardwareInfo> {
    this.setupNativeEventListeners();
    if (requestPermission && typeof navigator.mediaDevices?.getUserMedia === 'function') {
      await this.ensureMicAccess();
    }
    let inputs: AudioDeviceInfo[] = [];
    let outputs: AudioDeviceInfo[] = [];
    let hasLabels = false;
    let maxInputChannels = this.detectedInputChannels || 2;
    let maxOutputChannels = 2;

    if (this.ctx?.destination) {
      maxOutputChannels = Math.max(2, this.ctx.destination.maxChannelCount || 2);
    }

    if (this.micStream) {
      const track = this.micStream.getAudioTracks()[0];
      const settings = track?.getSettings?.();
      const caps = (track as MediaStreamTrack & { getCapabilities?: () => { channelCount?: { max?: number } } })?.getCapabilities?.();
      if (caps?.channelCount?.max && caps.channelCount.max > 0) {
        maxInputChannels = caps.channelCount.max;
      } else if (settings?.channelCount && settings.channelCount > 0) {
        maxInputChannels = Math.max(maxInputChannels, settings.channelCount);
      }
      this.detectedInputChannels = maxInputChannels;
    }

    if (navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const rawInputs = devices.filter((d) => d.kind === 'audioinput');
        const rawOutputs = devices.filter((d) => d.kind === 'audiooutput');
        hasLabels = devices.some((d) => d.label && d.label.trim().length > 0);

        inputs = rawInputs.map((d, i) => ({
          deviceId: d.deviceId || `input-${i}`,
          label: d.label || (i === 0 ? 'System Default Input' : `Audio Input ${i + 1}`),
          kind: 'audioinput',
          channels: d.deviceId === this.selectedInputDeviceId ? maxInputChannels : 2,
        }));
        outputs = rawOutputs.map((d, i) => ({
          deviceId: d.deviceId || `output-${i}`,
          label: d.label || (i === 0 ? 'System Default Output' : `Audio Output ${i + 1}`),
          kind: 'audiooutput',
          channels: d.deviceId === this.selectedOutputDeviceId ? maxOutputChannels : 2,
        }));
      } catch {
        // Ignore enumerateDevices permission errors
      }
    }

    if (window.hexaVst?.listAudioDevices) {
      try {
        const nativeDevs = await window.hexaVst.listAudioDevices();
        if (nativeDevs?.ok) {
          this.activeDriverName = nativeDevs.currentType || this.activeDriverName;
          this.nativeDriverTypes = Array.isArray(nativeDevs.deviceTypes) ? nativeDevs.deviceTypes : [];
          this.nativeAsioCompiled = Boolean(nativeDevs.asioCompiled);
          this.nativeInstalledAsioDrivers = Array.isArray(nativeDevs.installedAsioDrivers)
            ? nativeDevs.installedAsioDrivers
            : [];
          this.nativeHasControlPanel = Boolean(nativeDevs.hasControlPanel);
          this.nativeSupportedSampleRates = Array.isArray(nativeDevs.sampleRates)
            ? nativeDevs.sampleRates.filter((r) => Number.isFinite(r) && r >= 8000)
            : [];
          this.nativeSupportedBufferSizes = Array.isArray(nativeDevs.bufferSizes)
            ? nativeDevs.bufferSizes.filter((b) => Number.isFinite(b) && b >= 16)
            : [];
          this.nativeInputLatencySamples = Number.isFinite(nativeDevs.inputLatencySamples)
            ? Number(nativeDevs.inputLatencySamples)
            : 0;
          this.nativeOutputLatencySamples = Number.isFinite(nativeDevs.outputLatencySamples)
            ? Number(nativeDevs.outputLatencySamples)
            : 0;
          this.nativePluginPdcSamples = Number.isFinite(nativeDevs.pluginPdcSamples)
            ? Number(nativeDevs.pluginPdcSamples)
            : 0;
          this.nativeRoundTripLatencyMs = Number.isFinite(nativeDevs.roundTripLatencyMs)
            ? Number(nativeDevs.roundTripLatencyMs)
            : 0;
          this.nativeActualSampleRate = Number.isFinite(nativeDevs.actualSampleRate)
            ? Number(nativeDevs.actualSampleRate)
            : Number.isFinite(nativeDevs.sampleRate)
              ? Number(nativeDevs.sampleRate)
              : 0;
          this.nativeActualBufferSize = Number.isFinite(nativeDevs.actualBufferSize)
            ? Number(nativeDevs.actualBufferSize)
            : Number.isFinite(nativeDevs.bufferSize)
              ? Number(nativeDevs.bufferSize)
              : 0;
          this.nativeActualInputChannels = Number.isFinite(nativeDevs.actualInputChannels)
            ? Number(nativeDevs.actualInputChannels)
            : 0;
          this.nativeActualOutputChannels = Number.isFinite(nativeDevs.actualOutputChannels)
            ? Number(nativeDevs.actualOutputChannels)
            : 0;
          this.nativeDeviceOpen = nativeDevs.deviceOpen ?? true;
          this.nativeInputDeviceName = typeof nativeDevs.currentInput === 'string' ? nativeDevs.currentInput : '';
          this.nativeOutputDeviceName = typeof nativeDevs.currentOutput === 'string' ? nativeDevs.currentOutput : '';
          this.nativeIsExclusive = Boolean(nativeDevs.isExclusive);
          this.nativeIsSharedMode = Boolean(nativeDevs.isSharedMode);
          this.nativeCallbackAttached = Boolean(nativeDevs.callbackAttached);
        }
      } catch {
        // ignore native device query errors
      }
    }

    const hardwareActive = Boolean(this.nativeCallbackAttached && this.nativeActualSampleRate > 0);
    const activeRate = hardwareActive
      ? this.nativeActualSampleRate
      : this.ctx?.sampleRate || this.preferredSampleRate || 48000;
    const activeBufferSize =
      hardwareActive && this.nativeActualBufferSize > 0
        ? this.nativeActualBufferSize
        : this.preferredBufferSize;
    const latency = this.computeRoundTripLatency(activeRate, activeBufferSize, this.safeMode);
    const boundOutObj =
      outputs.find((d) => d.deviceId === this.selectedOutputDeviceId) ||
      outputs.find((d) => d.deviceId === 'default') ||
      outputs[0];
    if (boundOutObj?.label) {
      this.lastBoundOutputLabel = boundOutObj.label;
    }
    const boundOutputLabel = this.nativeOutputDeviceName || boundOutObj?.label || 'System Default Output';

    const ctxRateMismatch = Boolean(
      this.ctx && Math.round(this.ctx.sampleRate) !== Math.round(this.preferredSampleRate)
    );
    const nativeRateMismatch = Boolean(
      this.nativeActualSampleRate > 0 &&
        Math.round(this.nativeActualSampleRate) !== Math.round(this.preferredSampleRate)
    );
    const sampleRateMismatch = ctxRateMismatch || nativeRateMismatch;
    const bufferSizeMismatch = Boolean(
      this.nativeActualBufferSize > 0 &&
        Math.round(this.nativeActualBufferSize) !== Math.round(this.preferredBufferSize)
    );
    if (sampleRateMismatch || bufferSizeMismatch || !this.nativeDeviceOpen) {
      this.audioClockSynced = false;
    } else {
      this.audioClockSynced = true;
    }

    const suspiciousEndpoint = /bluetooth|hands-free|a2dp|headset|hdmi|virtual|vb-cable|voicemeeter|cable input/i.test(
      boundOutputLabel
    );
    let outputQueueWarning: string | undefined;
    if (suspiciousEndpoint && latency.outputMs > 25) {
      outputQueueWarning = `Output "${boundOutputLabel}" looks like a Bluetooth, HDMI, or virtual endpoint (${latency.outputMs.toFixed(0)} ms output queue). Switch to a wired interface / ASIO / Exclusive mode for low latency.`;
    } else if (latency.outputMs > 30) {
      outputQueueWarning = this.nativeIsSharedMode || !this.nativeIsExclusive
        ? `High output queue (${latency.outputMs.toFixed(0)} ms) — likely Windows shared-mode mixer buffering. Switch Driver Protocol to ASIO or Windows Audio (Exclusive Mode) and match the device sample rate.`
        : `High output queue (${latency.outputMs.toFixed(0)} ms) reported by "${boundOutputLabel}". Lower the buffer size in the driver control panel.`;
    }

    return {
      inputs,
      outputs,
      maxInputChannels: this.nativeActualInputChannels > 0 ? this.nativeActualInputChannels : maxInputChannels,
      maxOutputChannels: this.nativeActualOutputChannels > 0 ? this.nativeActualOutputChannels : maxOutputChannels,
      supportsSinkId: this.supportsOutputSelection(),
      hasLabels,
      activeInputDeviceId: this.selectedInputDeviceId,
      activeOutputDeviceId: this.selectedOutputDeviceId,
      activeInputBus: this.selectedInputBus,
      activeOutputBus: this.selectedOutputBus,
      sampleRate: activeRate,
      bufferSize: activeBufferSize,
      safeMode: this.safeMode,
      clockSource: this.clockSource,
      synced: this.audioClockSynced,
      roundTripLatencyMs: latency.ms,
      roundTripLatencySamples: latency.samples,
      baseLatencyMs: latency.baseMs,
      outputLatencyMs: latency.outputMs,
      hardwareLatencyMs: latency.hardwareMs,
      vstBufferLatencyMs: latency.vstMs,
      recordCompMs: latency.recordCompMs,
      recordCompSamples: latency.recordCompSamples,
      driverName: this.activeDriverName,
      driverType: this.preferredDriverType,
      driverTypes: this.nativeDriverTypes,
      asioCompiled: this.nativeAsioCompiled,
      installedAsioDrivers: this.nativeInstalledAsioDrivers,
      hasControlPanel: this.nativeHasControlPanel,
      supportedSampleRates: this.nativeSupportedSampleRates,
      supportedBufferSizes: this.nativeSupportedBufferSizes,
      actualSampleRate: this.nativeActualSampleRate || activeRate,
      actualBufferSize: this.nativeActualBufferSize || activeBufferSize,
      requestedSampleRate: this.preferredSampleRate,
      requestedBufferSize: this.preferredBufferSize,
      actualInputChannels: this.nativeActualInputChannels,
      actualOutputChannels: this.nativeActualOutputChannels,
      deviceOpen: this.nativeDeviceOpen,
      nativeInputDevice: this.nativeInputDeviceName || undefined,
      nativeOutputDevice: this.nativeOutputDeviceName || undefined,
      boundOutputLabel,
      isExclusive: this.nativeIsExclusive,
      isSharedMode: this.nativeIsSharedMode,
      callbackAttached: this.nativeCallbackAttached,
      pluginPdcSamples: latency.pluginPdcSamples,
      pluginPdcMs: latency.pluginPdcMs,
      sampleRateMismatch,
      bufferSizeMismatch,
      outputQueueWarning,
    };
  }

  public async openAudioControlPanel(): Promise<{ ok: boolean; error?: string }> {
    if (!window.hexaVst?.openAudioControlPanel) {
      return { ok: false, error: 'Driver control panels require the Hexa desktop app.' };
    }
    try {
      const res = await window.hexaVst.openAudioControlPanel();
      if (res?.ok) {
        await this.listAudioDevices().catch(() => {});
      }
      return res;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not open control panel.' };
    }
  }

  public computeRoundTripLatency(
    sampleRate = this.ctx?.sampleRate || this.preferredSampleRate,
    bufferSize = this.preferredBufferSize,
    safeMode = this.safeMode
  ): {
    ms: number;
    samples: number;
    baseMs: number;
    outputMs: number;
    hardwareMs: number;
    vstMs: number;
    pluginPdcSamples: number;
    pluginPdcMs: number;
    recordCompMs: number;
    recordCompSamples: number;
  } {
    const sr = Math.max(8000, sampleRate || 48000);
    const bs = Math.max(32, Math.min(4096, bufferSize || 256));
    const vstProfile = computeVstBridgeProfile(bs, safeMode);
    let maxVstFrames = vstProfile.prefillFrames;
    let maxMeasuredVstMs = 0;
    this.channels.forEach((ch) => {
      if (ch.vstInsert.isActive()) {
        const eff = ch.vstInsert.getEffectivePrefillFrames();
        if (eff > maxVstFrames) maxVstFrames = eff;
        const measured = ch.vstInsert.getMeasuredLatencyMs();
        if (measured > maxMeasuredVstMs) maxMeasuredVstMs = measured;
      }
    });
    const prefillMs = (maxVstFrames / sr) * 1000;
    const vstMs = Math.round(Math.max(prefillMs, maxMeasuredVstMs) * 10) / 10;

    let baseMs = 0;
    let outputMs = 0;
    if (this.ctx) {
      const rawBase = (this.ctx as AudioContext & { baseLatency?: number }).baseLatency;
      const rawOut = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency;
      if (typeof rawBase === 'number' && Number.isFinite(rawBase) && rawBase > 0) {
        baseMs = Math.round(rawBase * 1000 * 10) / 10;
      }
      if (typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut > 0) {
        outputMs = Math.round(rawOut * 1000 * 10) / 10;
      }
    }

    const driverIoSamples = this.nativeInputLatencySamples + this.nativeOutputLatencySamples;
    const pluginPdcSamples = Math.max(0, this.nativePluginPdcSamples);
    const pluginPdcMs = Math.round(((pluginPdcSamples / sr) * 1000) * 10) / 10;
    const hardwareMs =
      driverIoSamples > 0
        ? Math.round(((driverIoSamples / sr) * 1000) * 10) / 10
        : this.nativeRoundTripLatencyMs > 0
          ? Math.round(this.nativeRoundTripLatencyMs * 10) / 10
          : 0;

    const usesNativeExclusive =
      this.nativeIsExclusive && (driverIoSamples > 0 || hardwareMs > 0);
    const usesAsio =
      this.preferredDriverType.toLowerCase() === 'asio' ||
      (this.activeDriverName?.toLowerCase() === 'asio' && hardwareMs > 0);

    let totalMs: number;
    let samples: number;
    if ((usesAsio || usesNativeExclusive) && (driverIoSamples > 0 || hardwareMs > 0)) {
      totalMs = Math.round((hardwareMs + pluginPdcMs) * 10) / 10;
      samples = Math.max(
        32,
        driverIoSamples > 0
          ? driverIoSamples + pluginPdcSamples
          : Math.round((totalMs / 1000) * sr)
      );
    } else if (baseMs > 0 || outputMs > 0) {
      totalMs = Math.round((baseMs + outputMs) * 10) / 10;
      samples = Math.max(32, Math.round((totalMs / 1000) * sr));
    } else {
      const safeGuard = safeMode ? Math.round(bs * 0.75) : 0;
      const estSamples = bs * 2 + 24 + safeGuard;
      totalMs = Math.round(((estSamples / sr) * 1000) * 10) / 10;
      samples = estSamples;
    }

    // Record alignment subtracts full measured round-trip + input/output + active playback PDC
    const activePdcMs = Math.max(pluginPdcMs, this.getActiveVstCompensationSec() * 1000);
    const recordCompMs = Math.round(
      (usesAsio || usesNativeExclusive ? totalMs : totalMs + activePdcMs) * 10
    ) / 10;
    const recordCompSamples = Math.max(0, Math.round((recordCompMs / 1000) * sr));
    return {
      ms: totalMs,
      samples,
      baseMs,
      outputMs,
      hardwareMs,
      vstMs,
      pluginPdcSamples,
      pluginPdcMs,
      recordCompMs,
      recordCompSamples,
    };
  }

  public setAudioPreferences(opts: {
    inputDeviceId?: string;
    outputDeviceId?: string;
    inputBus?: string;
    outputBus?: string;
    sampleRate?: number;
    bufferSize?: number;
    safeMode?: boolean;
    driverType?: string;
    nativeDevice?: string;
    clockSource?: string;
    inputChannels?: number;
    outputChannels?: number;
  }): void {
    const prevInput = this.selectedInputDeviceId;
    const prevOutput = this.selectedOutputDeviceId;
    if (opts.inputDeviceId !== undefined) this.selectedInputDeviceId = opts.inputDeviceId || 'default';
    if (opts.outputDeviceId !== undefined) this.selectedOutputDeviceId = opts.outputDeviceId || 'default';
    if (opts.inputBus !== undefined) this.selectedInputBus = opts.inputBus || 'in-1';
    if (opts.outputBus !== undefined) this.selectedOutputBus = opts.outputBus || 'out-1-2';
    if (opts.sampleRate !== undefined && opts.sampleRate >= 8000) {
      this.preferredSampleRate = opts.sampleRate;
    }
    if (opts.bufferSize !== undefined && opts.bufferSize >= 32) {
      this.preferredBufferSize = opts.bufferSize;
    }
    if (opts.safeMode !== undefined) {
      this.safeMode = Boolean(opts.safeMode);
    }
    if (opts.driverType !== undefined) {
      this.preferredDriverType = opts.driverType || 'auto';
    }
    if (opts.nativeDevice !== undefined) {
      this.selectedNativeDevice = opts.nativeDevice || 'auto';
    }
    if (opts.clockSource !== undefined) {
      this.clockSource = opts.clockSource || 'usb-internal';
    }
    if (opts.inputChannels !== undefined && opts.inputChannels >= 1) {
      this.preferredInputChannels = opts.inputChannels;
    }
    if (opts.outputChannels !== undefined && opts.outputChannels >= 1) {
      this.preferredOutputChannels = opts.outputChannels;
    }

    this.channels.forEach((ch) => {
      ch.vstInsert.setStreamingProfile(this.preferredBufferSize, this.safeMode);
    });

    if (prevInput !== this.selectedInputDeviceId && this.micStream) {
      this.releaseMicStream();
      void this.ensureMicAccess();
    }
    if (prevOutput !== this.selectedOutputDeviceId && this.ctx) {
      void this.applyOutputDevice(this.selectedOutputDeviceId);
    }
    if (this.ctx?.destination && opts.outputBus) {
      const targetCh = opts.outputBus.startsWith('mono') ? 1 : Math.max(2, this.preferredOutputChannels);
      try {
        const clamped = Math.min(this.ctx.destination.maxChannelCount || 2, Math.max(1, targetCh));
        this.ctx.destination.channelCount = clamped;
      } catch {
        // ignore if hardware rejects channel count change
      }
    }
  }

  public async applyStreamingSettings(opts: {
    sampleRate?: number;
    bufferSize?: number;
    safeMode?: boolean;
    driverType?: string;
    nativeDevice?: string;
    inputDeviceId?: string;
    outputDeviceId?: string;
    clockSource?: string;
    inputChannels?: number;
    outputChannels?: number;
  }): Promise<{
    ok: boolean;
    synced: boolean;
    sampleRate: number;
    bufferSize: number;
    roundTripLatencyMs: number;
    roundTripLatencySamples: number;
    message?: string;
  }> {
    this.setAudioPreferences(opts);

    let message: string | undefined;

    if (window.hexaVst?.setAudioDevice) {
      try {
        const explicitNative =
          this.selectedNativeDevice && this.selectedNativeDevice !== 'auto'
            ? this.selectedNativeDevice
            : undefined;
        const res = await window.hexaVst.setAudioDevice({
          deviceType: this.preferredDriverType !== 'auto' ? this.preferredDriverType : undefined,
          inputDevice: explicitNative,
          outputDevice: explicitNative,
          preferredDeviceHint: this.lastBoundOutputLabel || undefined,
          sampleRate: this.preferredSampleRate,
          bufferSize: this.preferredBufferSize,
          inputChannels: this.preferredInputChannels,
          outputChannels: this.preferredOutputChannels,
        });
        if (res) {
          if (res.currentType) this.activeDriverName = res.currentType;
          if (Array.isArray(res.deviceTypes)) this.nativeDriverTypes = res.deviceTypes;
          if (Array.isArray(res.installedAsioDrivers)) this.nativeInstalledAsioDrivers = res.installedAsioDrivers;
          if (Array.isArray(res.sampleRates)) this.nativeSupportedSampleRates = res.sampleRates;
          if (Array.isArray(res.bufferSizes)) this.nativeSupportedBufferSizes = res.bufferSizes;
          if (typeof res.hasControlPanel === 'boolean') this.nativeHasControlPanel = res.hasControlPanel;
          if (Number.isFinite(res.inputLatencySamples)) this.nativeInputLatencySamples = Number(res.inputLatencySamples);
          if (Number.isFinite(res.outputLatencySamples)) this.nativeOutputLatencySamples = Number(res.outputLatencySamples);
          if (Number.isFinite(res.pluginPdcSamples)) this.nativePluginPdcSamples = Number(res.pluginPdcSamples);
          if (Number.isFinite(res.roundTripLatencyMs)) this.nativeRoundTripLatencyMs = Number(res.roundTripLatencyMs);
          if (Number.isFinite(res.actualSampleRate)) this.nativeActualSampleRate = Number(res.actualSampleRate);
          else if (Number.isFinite(res.sampleRate)) this.nativeActualSampleRate = Number(res.sampleRate);
          if (Number.isFinite(res.actualBufferSize)) this.nativeActualBufferSize = Number(res.actualBufferSize);
          else if (Number.isFinite(res.bufferSize)) this.nativeActualBufferSize = Number(res.bufferSize);
          if (Number.isFinite(res.actualInputChannels)) this.nativeActualInputChannels = Number(res.actualInputChannels);
          if (Number.isFinite(res.actualOutputChannels)) this.nativeActualOutputChannels = Number(res.actualOutputChannels);
          if (typeof res.deviceOpen === 'boolean') this.nativeDeviceOpen = res.deviceOpen;
          if (typeof res.currentInput === 'string') this.nativeInputDeviceName = res.currentInput;
          if (typeof res.currentOutput === 'string') this.nativeOutputDeviceName = res.currentOutput;
          this.nativeIsExclusive = Boolean(res.isExclusive);
          this.nativeIsSharedMode = Boolean(res.isSharedMode);
          this.nativeCallbackAttached = Boolean(res.callbackAttached);
          if (res.ok) {
            this.pushDiagnostic(
              'audio',
              `RE-SYNC: driver="${this.activeDriverName || this.preferredDriverType}" dev="${this.nativeOutputDeviceName || 'auto'}" requested=${this.preferredSampleRate}Hz/${this.preferredBufferSize}smp actual=${this.nativeActualSampleRate || 0}Hz/${this.nativeActualBufferSize || 0}smp open=${this.nativeDeviceOpen}`
            );
          } else if (res.error) {
            message = res.error;
            this.pushDiagnostic('fault', `RE-SYNC error: ${res.error}`);
          }
        }
      } catch {
        // ignore native device error when running without native host
      }
    }

    const effectiveHardwareRate =
      this.nativeCallbackAttached && this.nativeActualSampleRate > 0
        ? this.nativeActualSampleRate
        : this.preferredSampleRate;
    const effectiveHardwareBuffer =
      this.nativeCallbackAttached && this.nativeActualBufferSize > 0
        ? this.nativeActualBufferSize
        : this.preferredBufferSize;

    const rateChanged = Boolean(this.ctx && Math.round(this.ctx.sampleRate) !== Math.round(effectiveHardwareRate));
    const bufferChanged = Boolean(this.ctx && this.lastAppliedBufferSize !== effectiveHardwareBuffer);
    const safeModeChanged = Boolean(this.ctx && this.lastAppliedSafeMode !== this.safeMode);
    const driverChanged = Boolean(this.ctx && this.lastAppliedDriverType !== this.preferredDriverType);
    const hadActiveMic = Boolean(this.micStream);

    if (rateChanged || bufferChanged || safeModeChanged || driverChanged) {
      if (this.isPlaying || this.isRecording) {
        this.audioClockSynced = false;
        message = 'Stop playback to apply new audio engine latency settings.';
      } else {
        await this.recreateAudioContextAtPreferredRate();
        if (hadActiveMic) {
          void this.ensureMicAccess();
        }
      }
    } else if (hadActiveMic) {
      this.releaseMicStream();
      void this.ensureMicAccess();
    }

    const srMismatch = Boolean(
      this.nativeActualSampleRate > 0 &&
        Math.round(this.nativeActualSampleRate) !== Math.round(this.preferredSampleRate)
    );
    const bsMismatch = Boolean(
      this.nativeActualBufferSize > 0 &&
        Math.round(this.nativeActualBufferSize) !== Math.round(this.preferredBufferSize)
    );
    this.audioClockSynced = !srMismatch && !bsMismatch && this.nativeDeviceOpen;

    const activeRate =
      this.nativeCallbackAttached && this.nativeActualSampleRate > 0
        ? this.nativeActualSampleRate
        : this.ctx?.sampleRate || this.preferredSampleRate;
    const activeBuffer =
      this.nativeCallbackAttached && this.nativeActualBufferSize > 0
        ? this.nativeActualBufferSize
        : this.preferredBufferSize;
    const latency = this.computeRoundTripLatency(activeRate, activeBuffer, this.safeMode);
    void this.notifyHardwareSubscribers();
    return {
      ok: true,
      synced: this.audioClockSynced,
      sampleRate: activeRate,
      bufferSize: activeBuffer,
      roundTripLatencyMs: latency.ms,
      roundTripLatencySamples: latency.samples,
      message,
    };
  }

  private async recreateAudioContextAtPreferredRate(): Promise<void> {
    // Capture every loaded VST's binary state chunk BEFORE tearing down the Web Audio context
    // or unloading plugin instances so tweaks made inside native VST GUIs survive RE-SYNC cleanly.
    await this.snapshotAllVstStates(this.project).catch(() => 0);

    this.channels.forEach((ch) => disconnectTrackChannel(ch));
    this.channels.clear();

    const oldVstSessions = Array.from(this.vstSessions.values());
    this.vstSessions.clear();
    if (window.hexaVst) {
      await Promise.all(
        oldVstSessions
          .filter((s) => s.instanceId)
          .map((s) => window.hexaVst!.unloadPlugin(s.instanceId).catch(() => {}))
      );
    }

    if (this.micStream) {
      this.releaseMicStream();
    }

    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore close failure
      }
      this.ctx = null;
    }

    this.masterGain = null;
    this.masterLimiter = null;
    this.masterEqLow = null;
    this.masterEqMid = null;
    this.masterEqHigh = null;
    this.masterEqExtras = [];
    this.masterEqAnalyser = null;
    this.masterReverbPreDelay = null;
    this.masterReverb = null;
    this.masterReverbLowCut = null;
    this.masterReverbDamp = null;
    this.masterReverbWet = null;
    this.masterReverbWetAnalyser = null;
    this.masterAnalyser = null;
    this.masterSplitter = null;
    this.masterAnalyserL = null;
    this.masterAnalyserR = null;
    this.sendReverbInput = null;
    this.sendReverbConvolver = null;
    this.sendReverbReturn = null;
    this.sendReverbSplitter = null;
    this.sendReverbAnalyserL = null;
    this.sendReverbAnalyserR = null;
    this.sendDelayInput = null;
    this.sendDelayNode = null;
    this.sendDelayFilter = null;
    this.sendDelayFeedback = null;
    this.sendDelayReturn = null;
    this.sendDelayAnalyser = null;

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    await Promise.all([ensureReverseWorklet(ctx), ensureVstBridgeWorklet(ctx)]);
    if (this.selectedOutputDeviceId && this.selectedOutputDeviceId !== 'default') {
      await this.applyOutputDevice(this.selectedOutputDeviceId);
    }
    if (this.project) {
      this.syncProject(this.project);
    }
  }

  public async applyOutputDevice(deviceId: string): Promise<{ ok: boolean; reason?: string }> {
    this.selectedOutputDeviceId = deviceId || 'default';
    if (!this.ctx) return { ok: true };
    const sinkCtx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof sinkCtx.setSinkId !== 'function') {
      return { ok: false, reason: 'This browser does not support switching audio output devices.' };
    }
    try {
      await sinkCtx.setSinkId(this.selectedOutputDeviceId === 'default' ? '' : this.selectedOutputDeviceId);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'Could not switch to that output device.' };
    }
  }

  private releaseMicStream(): void {
    if (this.micMonitorDisconnectTimer !== null) {
      window.clearTimeout(this.micMonitorDisconnectTimer);
      this.micMonitorDisconnectTimer = null;
    }
    if (this.micStream) {
      try {
        this.micStream.getTracks().forEach((t) => t.stop());
      } catch {
        // ignore
      }
    }
    try {
      this.micSource?.disconnect();
    } catch {
      // ignore
    }
    if (this.micMonitorConnected) {
      try {
        this.micMonitorGain?.disconnect();
      } catch {
        // ignore
      }
      this.micMonitorConnected = false;
    }
    this.micSource = null;
    this.micStream = null;
  }

  // Microphone input + multi-track recording
  public async ensureMicAccess(): Promise<boolean> {
    if (this.micStream) {
      const hasLiveTrack = this.micStream.getAudioTracks().some((t) => t.readyState === 'live');
      if (hasLiveTrack) return true;
      this.releaseMicStream();
    }
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const ctx = this.ensureContext();
      const targetLatencySec = Math.max(
        0.001,
        Math.min(0.02, this.preferredBufferSize / Math.max(8000, this.preferredSampleRate))
      );
      const baseAudio = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        googEchoCancellation: false,
        googAutoGainControl: false,
        googNoiseSuppression: false,
        googHighpassFilter: false,
        googTypingNoiseDetection: false,
        googAudioMirroring: false,
        latency: { ideal: targetLatencySec },
        sampleRate: { ideal: this.preferredSampleRate },
        channelCount: { ideal: Math.max(1, Math.min(8, this.preferredInputChannels)) },
      } as MediaTrackConstraints;
      const constraints: MediaTrackConstraints =
        this.selectedInputDeviceId && this.selectedInputDeviceId !== 'default'
          ? { ...baseAudio, deviceId: { exact: this.selectedInputDeviceId } }
          : baseAudio;

      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
      } catch {
        // Fallback to system default input if previously saved device is unplugged or rejects ideal hints
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      }

      const track = this.micStream.getAudioTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.channelCount && settings.channelCount > 0) {
        this.detectedInputChannels = settings.channelCount;
      }

      this.micSource = ctx.createMediaStreamSource(this.micStream);
      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 1024;
      this.micAnalyser.smoothingTimeConstant = 0;
      this.micMonitorGain = ctx.createGain();
      this.micMonitorGain.gain.value = 0;
      this.micMonitorConnected = false;

      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micMonitorGain);
      if (this.micMonitorEnabled) {
        this.setMonitor(true);
      }
      return true;
    } catch {
      return false;
    }
  }

  public setMonitor(enabled: boolean): void {
    this.micMonitorEnabled = enabled;
    if (this.micMonitorDisconnectTimer !== null) {
      window.clearTimeout(this.micMonitorDisconnectTimer);
      this.micMonitorDisconnectTimer = null;
    }

    // When a native ASIO / Exclusive JUCE callback is active, route direct monitoring purely
    // inside the C++ real-time hardware callback and keep Web Audio monitoring disconnected.
    if (this.nativeIsExclusive && this.nativeCallbackAttached && window.hexaVst?.setNativeMonitor) {
      void window.hexaVst.setNativeMonitor(enabled).catch(() => {});
      if (this.micMonitorConnected) {
        try {
          this.micMonitorGain?.disconnect();
        } catch {
          // ignore
        }
        this.micMonitorConnected = false;
      }
      return;
    }

    if (!this.micMonitorGain || !this.ctx) return;

    if (enabled) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      if (!this.micMonitorConnected) {
        try {
          this.micMonitorGain.connect(this.ctx.destination);
          this.micMonitorConnected = true;
        } catch {
          // ignore
        }
      }
      this.micMonitorGain.gain.setTargetAtTime(0.65, this.ctx.currentTime, 0.004);
    } else {
      this.micMonitorGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.004);
      if (this.micMonitorConnected) {
        this.micMonitorDisconnectTimer = window.setTimeout(() => {
          this.micMonitorDisconnectTimer = null;
          if (!this.micMonitorEnabled && this.micMonitorConnected) {
            try {
              this.micMonitorGain?.disconnect();
            } catch {
              // ignore
            }
            this.micMonitorConnected = false;
          }
        }, 30);
      }
    }
  }

  public setRecordStartBeat(beat: number): void {
    this.recordStartBeat = Math.max(0, beat);
    this.liveRecordPeaks = [];
    this.lastPeakBucket = -1;
  }

  public getLiveRecordingState(): {
    trackId: string;
    startBeat: number;
    peaks: number[];
    stepBeats: number;
  } | null {
    if (!this.isRecording || !this.recordTrackId) return null;
    return {
      trackId: this.recordTrackId,
      startBeat: this.recordStartBeat,
      peaks: this.liveRecordPeaks,
      stepBeats: this.recordPeakStepBeats,
    };
  }

  private pickSupportedMimeType(): string {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const m of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(m)) {
        return m;
      }
    }
    return '';
  }

  private sessionChunksMap = new Map<number, Blob[]>();

  public async startAudioRecording(trackId: string, startBeat: number): Promise<boolean> {
    const ok = await this.ensureMicAccess();
    if (!ok || !this.micStream) return false;

    const sessionId = ++this.recordSessionId;
    const chunks: Blob[] = [];
    this.sessionChunksMap.set(sessionId, chunks);

    try {
      const mimeType = this.pickSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(this.micStream, { mimeType })
        : new MediaRecorder(this.micStream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      recorder.start(100);
      this.mediaRecorder = recorder;
      this.recordStartBeat = Math.max(0, startBeat);
      this.recordTrackId = trackId;
      this.recordStartPerf = performance.now();
      this.liveRecordPeaks = [];
      this.lastPeakBucket = -1;
      this.isRecording = true;
      return true;
    } catch {
      this.sessionChunksMap.delete(sessionId);
      this.isRecording = false;
      this.recordTrackId = null;
      this.mediaRecorder = null;
      return false;
    }
  }

  public async stopAudioRecording(): Promise<{
    trackId: string;
    startBeat: number;
    audioOffsetSec: number;
    audioId: string;
    durationSec: number;
    peaks: number[];
    latencyCompMs: number;
    latencyCompSamples: number;
  } | null> {
    const recorder = this.mediaRecorder;
    const trackId = this.recordTrackId;
    const startBeat = this.recordStartBeat;
    const sessionId = this.recordSessionId;
    const elapsedSec = Math.max(0.05, (performance.now() - this.recordStartPerf) / 1000);
    const livePeaksSnapshot = this.liveRecordPeaks.slice();

    this.mediaRecorder = null;
    this.recordTrackId = null;
    this.isRecording = false;
    this.liveRecordPeaks = [];
    this.lastPeakBucket = -1;

    if (!recorder || !trackId) {
      this.sessionChunksMap.delete(sessionId);
      return null;
    }

    const chunks = this.sessionChunksMap.get(sessionId) || [];
    const blob = await new Promise<Blob>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        window.clearTimeout(timer);
        resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
      };
      const timer = window.setTimeout(done, 1500);
      if (recorder.state === 'inactive') {
        done();
        return;
      }
      recorder.onstop = done;
      recorder.onerror = done;
      try {
        recorder.stop();
      } catch {
        done();
      }
    });
    this.sessionChunksMap.delete(sessionId);

    if (blob.size < 120) return null;
    try {
      const ctx = this.ensureContext();
      const arr = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      const rawDurationSec =
        Number.isFinite(decoded.duration) && decoded.duration > 0.02
          ? decoded.duration
          : elapsedSec;
      const audioId = `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      this.audioBuffers.set(audioId, decoded);
      await saveAudioBlob(audioId, blob);
      const peaks = computeWaveformPeaks(decoded, 420);

      // Auto-compensate recorded take by live measured round-trip + active playback PDC samples
      const sr = Math.max(8000, decoded.sampleRate || ctx.sampleRate || this.preferredSampleRate);
      const lat = this.computeRoundTripLatency(sr, this.preferredBufferSize, this.safeMode);
      const maxCompSec = Math.min(0.5, Math.max(0, rawDurationSec - 0.08));
      const compSec = Math.min(maxCompSec, Math.max(0, lat.recordCompSamples / sr));
      const bpm = this.project?.bpm || 120;
      const compBeats = compSec * (bpm / 60);

      let adjustedStartBeat = startBeat;
      let audioOffsetSec = 0;
      let durationSec = rawDurationSec;
      if (compSec > 0.002) {
        if (startBeat >= compBeats) {
          adjustedStartBeat = startBeat - compBeats;
        } else {
          const remainingBeats = compBeats - startBeat;
          adjustedStartBeat = 0;
          audioOffsetSec = Math.min(maxCompSec, remainingBeats * (60 / bpm));
          durationSec = Math.max(0.05, rawDurationSec - audioOffsetSec);
        }
      }

      return {
        trackId,
        startBeat: adjustedStartBeat,
        audioOffsetSec,
        audioId,
        durationSec,
        peaks: peaks.length > 0 ? peaks : livePeaksSnapshot,
        latencyCompMs: Math.round(compSec * 10000) / 10,
        latencyCompSamples: Math.round(compSec * sr),
      };
    } catch {
      return null;
    }
  }

  public resetPeakHold(): void {
    this.peakHoldL = 0;
    this.peakHoldR = 0;
  }

  private measurePeakRms(
    analyser: AnalyserNode | null,
    buf: Float32Array<ArrayBuffer>,
    gainScale = 1
  ): { peak: number; rms: number } {
    if (!analyser || !this.ctx || this.ctx.state !== 'running') return { peak: 0, rms: 0 };
    analyser.getFloatTimeDomainData(buf);
    const len = buf.length;
    if (len === 0) return { peak: 0, rms: 0 };

    // Remove any constant DC bias from dynamics/biquad/waveshaper chains
    let sum = 0;
    for (let i = 0; i < len; i++) {
      sum += buf[i];
    }
    const mean = sum / len;

    let max = 0;
    let sumSq = 0;
    for (let i = 0; i < len; i++) {
      const s = buf[i] - mean;
      const a = s < 0 ? -s : s;
      if (a > max) max = a;
      sumSq += s * s;
    }

    const peak = Math.min(1.4, max * gainScale);
    const rms = Math.min(1.4, Math.sqrt(sumSq / len) * gainScale);
    // Gate sub-audible compressor/reverb numerical noise floor (~ -56 dB)
    if (peak < 0.0016 && rms < 0.0012) {
      return { peak: 0, rms: 0 };
    }
    return { peak, rms };
  }

  private updateLiveMeterFrame(): LiveMeterFrame {
    const f = this.liveFrame;

    const mL = this.measurePeakRms(this.masterAnalyserL, this.masterMeterBufL);
    const mR = this.measurePeakRms(this.masterAnalyserR, this.masterMeterBufR);
    f.master.peakL = mL.peak;
    f.master.peakR = mR.peak;
    f.master.rmsL = mL.rms;
    f.master.rmsR = mR.rms;

    this.peakHoldL = Math.max(mL.peak, this.peakHoldL * 0.992);
    this.peakHoldR = Math.max(mR.peak, this.peakHoldR * 0.992);
    if (this.peakHoldL < 0.001) this.peakHoldL = 0;
    if (this.peakHoldR < 0.001) this.peakHoldR = 0;

    const rL = this.measurePeakRms(this.sendReverbAnalyserL, this.sendRevBufL);
    const rR = this.measurePeakRms(this.sendReverbAnalyserR, this.sendRevBufR);
    f.sendReverb.peakL = rL.peak;
    f.sendReverb.peakR = rR.peak;
    f.sendReverb.rmsL = rL.rms;
    f.sendReverb.rmsR = rR.rms;

    const dly = this.measurePeakRms(this.sendDelayAnalyser, this.sendDlyBuf);
    f.sendDelay.peak = dly.peak;
    f.sendDelay.rms = dly.rms;

    const mic = this.measurePeakRms(this.micAnalyser, this.micBuf, 1.4);
    f.input.peak = mic.peak;
    f.input.rms = mic.rms;

    // Update per-track L/R peak + RMS in place (reuse entry objects)
    this.channels.forEach((ch, id) => {
      let entry = f.tracks.get(id);
      if (!entry) {
        entry = { peakL: 0, peakR: 0, rmsL: 0, rmsR: 0 };
        f.tracks.set(id, entry);
      }
      const cL = this.measurePeakRms(ch.analyserL, ch.meterBufferL);
      const cR = this.measurePeakRms(ch.analyserR, ch.meterBufferR);
      entry.peakL = cL.peak;
      entry.peakR = cR.peak;
      entry.rmsL = cL.rms;
      entry.rmsR = cR.rms;
    });

    return f;
  }

  public subscribeMeters(cb: (frame: LiveMeterFrame, dt: number) => void): () => void {
    this.meterSubscribers.add(cb);
    if (this.meterRafId === null) {
      this.lastMeterTime = performance.now();
      const loop = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastMeterTime) / 1000));
        this.lastMeterTime = now;
        const frame = this.updateLiveMeterFrame();
        this.meterSubscribers.forEach((fn) => fn(frame, dt));
        if (this.meterSubscribers.size > 0) {
          this.meterRafId = requestAnimationFrame(loop);
        } else {
          this.meterRafId = null;
        }
      };
      this.meterRafId = requestAnimationFrame(loop);
    }
    return () => {
      this.meterSubscribers.delete(cb);
      if (this.meterSubscribers.size === 0 && this.meterRafId !== null) {
        cancelAnimationFrame(this.meterRafId);
        this.meterRafId = null;
      }
    };
  }

  public getMeterSnapshot(): MeterSnapshot {
    const f = this.updateLiveMeterFrame();
    const tracks: Record<string, number> = {};
    const trackLevelsStereo: Record<string, { l: number; r: number }> = {};
    const masterWaveform: number[] = [];

    if (this.masterAnalyser) {
      this.masterAnalyser.getFloatTimeDomainData(this.masterWaveBuf);
      const step = Math.max(1, Math.floor(this.masterWaveBuf.length / 48));
      for (let i = 0; i < this.masterWaveBuf.length; i += step) {
        masterWaveform.push(this.masterWaveBuf[i]);
      }
    }

    f.tracks.forEach((entry, id) => {
      trackLevelsStereo[id] = { l: entry.peakL, r: entry.peakR };
      tracks[id] = Math.max(entry.peakL, entry.peakR);
    });

    const masterPeakL = f.master.peakL;
    const masterPeakR = f.master.peakR;
    const masterPeak = Math.max(masterPeakL, masterPeakR);
    const sendReverbPeakL = f.sendReverb.peakL;
    const sendReverbPeakR = f.sendReverb.peakR;
    const sendReverbPeak = Math.max(sendReverbPeakL, sendReverbPeakR);

    return {
      masterPeak,
      masterPeakL,
      masterPeakR,
      peakHoldL: this.peakHoldL,
      peakHoldR: this.peakHoldR,
      sendReverbPeak,
      sendReverbPeakL,
      sendReverbPeakR,
      sendDelayPeak: f.sendDelay.peak,
      masterWaveform,
      tracks,
      trackLevelsStereo,
      inputLevel: f.input.peak,
    };
  }

  public getSpectrumData(
    target: 'track' | 'master',
    trackId: string | null,
    outBuf: Uint8Array<ArrayBuffer>
  ): { active: boolean; sampleRate: number } {
    const sr = this.ctx?.sampleRate ?? 48000;
    const analyser =
      target === 'master'
        ? this.masterEqAnalyser
        : trackId
        ? this.channels.get(trackId)?.spectrumAnalyser ?? null
        : null;
    if (!analyser) return { active: false, sampleRate: sr };
    analyser.getByteFrequencyData(outBuf);
    return { active: true, sampleRate: sr };
  }

  public getCompressorReduction(target: 'track' | 'master', trackId: string | null): number {
    if (target === 'master') {
      return this.masterLimiter ? this.masterLimiter.reduction : 0;
    }
    if (!trackId) return 0;
    const ch = this.channels.get(trackId);
    return ch ? ch.comp.reduction : 0;
  }

  public getReverbWetLevel(target: 'track' | 'master', trackId: string | null): number {
    if (target === 'master') {
      if (!this.masterReverbWetAnalyser) return 0;
      const m = this.measurePeakRms(this.masterReverbWetAnalyser, this.masterReverbMeterBuf, 1.8);
      return Math.min(1, m.rms * 1.4 + m.peak * 0.4);
    }
    if (!trackId) return 0;
    const ch = this.channels.get(trackId);
    if (!ch?.reverbWetAnalyser) return 0;
    const m = this.measurePeakRms(ch.reverbWetAnalyser, ch.reverbMeterBuf, 1.8);
    return Math.min(1, m.rms * 1.4 + m.peak * 0.4);
  }

  // Real offline mixdown export to stereo WAV
  public async exportProjectToWav(
    project: ProjectData,
    rangeStartBeat: number,
    rangeEndBeat: number
  ): Promise<Blob> {
    const sampleRate = 44100;
    const durationBeats = Math.max(1, rangeEndBeat - rangeStartBeat);
    const tailSec = 2.0; // Allow reverb/delay tails to fade cleanly
    const totalSec = beatsToSeconds(durationBeats, project.bpm) + tailSec;
    const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sampleRate), sampleRate);
    await ensureReverseWorklet(offline);

    const mEqOff = project.master.eq;
    const masterEqLow = offline.createBiquadFilter();
    masterEqLow.type = mEqOff.enabled ? (mEqOff.lowType ?? 'lowshelf') : 'lowshelf';
    masterEqLow.frequency.value = Math.max(30, Math.min(450, mEqOff.lowFreq ?? 110));
    masterEqLow.Q.value = masterEqLow.type === 'highpass' ? 0.707 : 0.7;
    masterEqLow.gain.value = mEqOff.enabled && masterEqLow.type === 'lowshelf' ? mEqOff.low : 0;

    const masterEqMid = offline.createBiquadFilter();
    masterEqMid.type = 'peaking';
    masterEqMid.frequency.value = Math.max(180, Math.min(7500, mEqOff.midFreq ?? 1000));
    masterEqMid.Q.value = Math.max(0.3, Math.min(8, mEqOff.midQ ?? 0.85));
    masterEqMid.gain.value = mEqOff.enabled ? mEqOff.mid : 0;

    const masterEqHigh = offline.createBiquadFilter();
    masterEqHigh.type = mEqOff.enabled ? (mEqOff.highType ?? 'highshelf') : 'highshelf';
    masterEqHigh.frequency.value = Math.max(1800, Math.min(16000, mEqOff.highFreq ?? 6500));
    masterEqHigh.Q.value = masterEqHigh.type === 'lowpass' ? 0.707 : 0.7;
    masterEqHigh.gain.value = mEqOff.enabled && masterEqHigh.type === 'highshelf' ? mEqOff.high : 0;

    const offlineExtras = createExtraEqPool(offline);
    const extraCfg = mEqOff.extraBands ?? [];
    for (let i = 0; i < offlineExtras.length; i++) {
      const node = offlineExtras[i];
      const band = extraCfg[i];
      if (mEqOff.enabled && band && band.enabled) {
        node.type = band.type;
        node.frequency.value = Math.max(25, Math.min(18000, band.freq));
        node.Q.value = Math.max(0.3, Math.min(10, band.q));
        const usesGain = band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf';
        node.gain.value = usesGain ? Math.max(-12, Math.min(12, band.gain)) : 0;
      }
    }

    const masterLim = offline.createDynamicsCompressor();
    masterLim.threshold.value = project.master.compressor.enabled
      ? project.master.compressor.threshold
      : 0;
    masterLim.ratio.value = project.master.compressor.enabled ? project.master.compressor.ratio : 1;

    const masterGain = offline.createGain();
    masterGain.gain.value = project.master.volume;

    masterEqLow.connect(masterEqMid);
    masterEqMid.connect(masterEqHigh);
    let lastOfflineEq: AudioNode = masterEqHigh;
    for (const extra of offlineExtras) {
      lastOfflineEq.connect(extra);
      lastOfflineEq = extra;
    }
    lastOfflineEq.connect(masterLim);
    if (project.master.reverb.enabled && project.master.reverb.mix > 0.01) {
      const mRevCfg = project.master.reverb;
      const mPre = offline.createDelay(0.25);
      mPre.delayTime.value = Math.max(0, Math.min(0.18, (mRevCfg.preDelay ?? 14) / 1000));
      const mRev = offline.createConvolver();
      mRev.buffer = createImpulseResponse(offline, Math.max(0.3, Math.min(6.0, mRevCfg.decay || 1.6)), 2.6, {
        size: mRevCfg.size ?? 0.5,
        earlyLevel: mRevCfg.earlyLevel ?? 0.35,
        width: mRevCfg.width ?? 0.9,
      });
      const mLowCut = offline.createBiquadFilter();
      mLowCut.type = 'highpass';
      mLowCut.frequency.value = Math.max(20, Math.min(600, mRevCfg.lowCut ?? 200));
      const mDamp = offline.createBiquadFilter();
      mDamp.type = 'lowpass';
      mDamp.frequency.value = Math.max(1200, Math.min(18000, mRevCfg.damping ?? 7200));
      const mRevWet = offline.createGain();
      mRevWet.gain.value = mRevCfg.mix;
      lastOfflineEq.connect(mPre);
      mPre.connect(mRev);
      mRev.connect(mLowCut);
      mLowCut.connect(mDamp);
      mDamp.connect(mRevWet);
      mRevWet.connect(masterLim);
    }
    masterLim.connect(masterGain);
    masterGain.connect(offline.destination);

    const sendRevCfg = project.sends?.reverb ?? { enabled: true, decay: 2.4, level: 0.72 };
    const sendDlyCfg = project.sends?.delay ?? { enabled: true, time: 0.375, feedback: 0.38, level: 0.65 };

    const offlineSendRevIn = offline.createGain();
    if (sendRevCfg.enabled && sendRevCfg.level > 0.001) {
      const conv = offline.createConvolver();
      conv.buffer = createImpulseResponse(offline, Math.max(0.6, Math.min(4.0, sendRevCfg.decay)));
      const ret = offline.createGain();
      ret.gain.value = sendRevCfg.level;
      offlineSendRevIn.connect(conv);
      conv.connect(ret);
      ret.connect(masterEqLow);
    }

    const offlineSendDlyIn = offline.createGain();
    if (sendDlyCfg.enabled && sendDlyCfg.level > 0.001) {
      const dly = offline.createDelay(1.5);
      dly.delayTime.value = Math.max(0.05, Math.min(1.0, sendDlyCfg.time));
      const lp = offline.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3400;
      const fb = offline.createGain();
      fb.gain.value = Math.max(0, Math.min(0.84, sendDlyCfg.feedback));
      const ret = offline.createGain();
      ret.gain.value = sendDlyCfg.level;
      offlineSendDlyIn.connect(dly);
      dly.connect(lp);
      lp.connect(fb);
      fb.connect(dly);
      lp.connect(ret);
      ret.connect(masterEqLow);
    }

    const anySolo = project.tracks.some((tr) => tr.solo);
    const offlineTrackMap = new Map<string, Track>();
    const offlineChannels = new Map<string, TrackChannelNodes>();
    project.tracks.forEach((tr) => offlineTrackMap.set(tr.id, tr));

    // Pass 1: Build all audible track/bus channels in offline context
    project.tracks.forEach((track) => {
      const targetId = getTrackPrimaryOutputTarget(track);
      const parentTrack =
        targetId !== 'master' && !wouldCreateRoutingCycle(project.tracks, track.id, targetId)
          ? offlineTrackMap.get(targetId)
          : undefined;
      const hasSoloedChild = project.tracks.some(
        (tr) => getTrackPrimaryOutputTarget(tr) === track.id && tr.solo
      );
      if (track.muted) return;
      if (parentTrack?.muted) return;
      if (anySolo && !track.solo && !parentTrack?.solo && !hasSoloedChild) return;

      const ch = buildTrackChannel(
        offline,
        masterEqLow,
        track.effects,
        false,
        offlineSendRevIn,
        offlineSendDlyIn,
        project.bpm
      );
      ch.fader.gain.value = track.volume;
      ch.panner.pan.value = track.pan;
      ch.autoFilter.frequency.value = 20000;
      ch.sendReverb.gain.value = track.sends?.reverb?.enabled ? track.sends.reverb.amount : 0;
      ch.sendDelay.gain.value = track.sends?.delay?.enabled ? track.sends.delay.amount : 0;
      offlineChannels.set(track.id, ch);
    });

    // Pass 2: Connect primary track outputs, track-to-track sends, offline automation & clips
    project.tracks.forEach((track) => {
      const ch = offlineChannels.get(track.id);
      if (!ch) return;

      const targetId = getTrackPrimaryOutputTarget(track);
      const validTarget =
        targetId !== 'master' && !wouldCreateRoutingCycle(project.tracks, track.id, targetId)
          ? offlineChannels.get(targetId)
          : undefined;
      rerouteTrackChannel(ch, validTarget ? validTarget.input : masterEqLow);

      syncTrackExtraSends(
        offline,
        ch,
        track.trackSendRoutes,
        (id) => offlineChannels.get(id),
        (id) => id !== track.id && offlineChannels.has(id) && !wouldCreateRoutingCycle(project.tracks, track.id, id)
      );

      // Schedule offline automation curves sample-accurately across the export range
      const scheduleOfflineParam = (
        lane: NonNullable<Track['automation']>[number] | undefined,
        param: AudioParam,
        toVal: (norm: number) => number
      ) => {
        if (!lane || !lane.enabled || lane.points.length === 0) return;
        const startNorm = evaluateAutomationLane(lane, rangeStartBeat);
        if (startNorm !== null) {
          param.setValueAtTime(toVal(startNorm), 0);
        }
        const sorted = [...lane.points].sort((a, b) => a.beat - b.beat);
        for (const pt of sorted) {
          if (pt.beat <= rangeStartBeat) continue;
          if (pt.beat > rangeEndBeat) break;
          const tSec = beatsToSeconds(pt.beat - rangeStartBeat, project.bpm);
          param.linearRampToValueAtTime(toVal(pt.value), Math.max(0.001, tSec));
        }
        const endNorm = evaluateAutomationLane(lane, rangeEndBeat);
        if (endNorm !== null) {
          param.linearRampToValueAtTime(
            toVal(endNorm),
            Math.max(0.002, beatsToSeconds(durationBeats, project.bpm))
          );
        }
      };

      const lanes = track.automation || [];
      scheduleOfflineParam(lanes.find((l) => l.param === 'volume'), ch.fader.gain, (n) => normToAutoValue('volume', n));
      scheduleOfflineParam(lanes.find((l) => l.param === 'pan'), ch.panner.pan, (n) => normToAutoValue('pan', n));
      scheduleOfflineParam(lanes.find((l) => l.param === 'cutoff'), ch.autoFilter.frequency, (n) =>
        Math.max(80, Math.min(20000, normToAutoValue('cutoff', n)))
      );
      scheduleOfflineParam(lanes.find((l) => l.param === 'reverbSend'), ch.sendReverb.gain, (n) =>
        normToAutoValue('reverbSend', n)
      );
      scheduleOfflineParam(lanes.find((l) => l.param === 'delaySend'), ch.sendDelay.gain, (n) =>
        normToAutoValue('delaySend', n)
      );
      if (track.effects.eq.enabled) {
        if ((track.effects.eq.lowType ?? 'lowshelf') === 'lowshelf') {
          scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.low'), ch.eqLow.gain, (n) => normToAutoValue('fx.eq.low', n));
        }
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.mid'), ch.eqMid.gain, (n) => normToAutoValue('fx.eq.mid', n));
        if ((track.effects.eq.highType ?? 'highshelf') === 'highshelf') {
          scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.high'), ch.eqHigh.gain, (n) => normToAutoValue('fx.eq.high', n));
        }
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.lowFreq'), ch.eqLow.frequency, (n) => normToAutoValue('fx.eq.lowFreq', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.midFreq'), ch.eqMid.frequency, (n) => normToAutoValue('fx.eq.midFreq', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.midQ'), ch.eqMid.Q, (n) => normToAutoValue('fx.eq.midQ', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.highFreq'), ch.eqHigh.frequency, (n) => normToAutoValue('fx.eq.highFreq', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.eq.outputGain'), ch.eqTrim.gain, (n) => Math.pow(10, normToAutoValue('fx.eq.outputGain', n) / 20));
      }
      if (track.effects.compressor.enabled) {
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.comp.threshold'), ch.comp.threshold, (n) => normToAutoValue('fx.comp.threshold', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.comp.ratio'), ch.comp.ratio, (n) => normToAutoValue('fx.comp.ratio', n));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.comp.makeup'), ch.compMakeup.gain, (n) => Math.pow(10, normToAutoValue('fx.comp.makeup', n) / 20));
      }
      if (track.effects.delay.enabled) {
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.delay.time'), ch.delayNode.delayTime, (n) => Math.max(0.03, Math.min(1.2, normToAutoValue('fx.delay.time', n))));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.delay.feedback'), ch.delayFeedback.gain, (n) => Math.max(0, Math.min(0.84, normToAutoValue('fx.delay.feedback', n))));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.delay.mix'), ch.delayWet.gain, (n) => Math.max(0, Math.min(1, normToAutoValue('fx.delay.mix', n))));
      }
      if (track.effects.reverb.enabled) {
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.reverb.mix'), ch.reverbWet.gain, (n) => Math.max(0, Math.min(1, normToAutoValue('fx.reverb.mix', n))));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.reverb.preDelay'), ch.reverbPreDelay.delayTime, (n) => Math.max(0, Math.min(0.18, normToAutoValue('fx.reverb.preDelay', n) / 1000)));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.reverb.damping'), ch.reverbDamp.frequency, (n) => Math.max(1200, Math.min(18000, normToAutoValue('fx.reverb.damping', n))));
        scheduleOfflineParam(lanes.find((l) => l.param === 'fx.reverb.lowCut'), ch.reverbLowCut.frequency, (n) => Math.max(20, Math.min(600, normToAutoValue('fx.reverb.lowCut', n))));
      }
    });

    const preRenderedVstTracks = new Map<string, AudioBuffer>();
    const totalOfflineSamples = Math.ceil(totalSec * sampleRate);

      for (const track of project.tracks) {
        if (!track.vstPlugin?.enabled) continue;
        const vstSession = this.vstSessions.get(track.id);
        if (!vstSession?.instanceId || !window.hexaVst) continue;

        let sourceAudio: AudioBuffer | null = null;
        if (!track.vstPlugin.isInstrument) {
          const preCtx = new OfflineAudioContext(2, totalOfflineSamples, sampleRate);
          let hasSource = false;
          for (const clip of track.clips) {
            const clipEnd = clip.startBeat + clip.durationBeats;
            if (clipEnd <= rangeStartBeat || clip.startBeat >= rangeEndBeat) continue;
            if (clip.type === 'audio' && clip.audioId) {
              const buf = this.audioBuffers.get(clip.audioId);
              if (!buf) continue;
              const overlapStart = Math.max(clip.startBeat, rangeStartBeat);
              const overlapEnd = Math.min(clipEnd, rangeEndBeat);
              const whenSec = beatsToSeconds(overlapStart - rangeStartBeat, project.bpm);
              const offsetSec = (clip.audioOffsetSec || 0) + beatsToSeconds(overlapStart - clip.startBeat, project.bpm);
              const durSec = Math.min(buf.duration - offsetSec, beatsToSeconds(overlapEnd - overlapStart, project.bpm));
              if (durSec <= 0.01) continue;
              const src = preCtx.createBufferSource();
              src.buffer = buf;
              const g = preCtx.createGain();
              g.gain.value = clip.gain ?? 1;
              src.connect(g);
              g.connect(preCtx.destination);
              src.start(whenSec, offsetSec, durSec);
              hasSource = true;
            } else if (clip.notes) {
              for (const note of clip.notes) {
                const absStart = clip.startBeat + note.startBeat;
                if (absStart < rangeStartBeat || absStart >= Math.min(clipEnd, rangeEndBeat)) continue;
                const whenSec = beatsToSeconds(absStart - rangeStartBeat, project.bpm);
                const maxDur = Math.min(note.durationBeats, clipEnd - absStart, rangeEndBeat - absStart);
                scheduleInstrumentNote(
                  preCtx,
                  preCtx.destination,
                  this.getEffectiveInstrumentAtBeat(track, absStart),
                  note.pitch,
                  note.velocity,
                  whenSec,
                  beatsToSeconds(Math.max(0.05, maxDur), project.bpm)
                );
                hasSource = true;
              }
            }
          }
          if (hasSource) {
            sourceAudio = await preCtx.startRendering();
          }
        }

        const renderedVst = await renderExternalVstOfflineBuffer({
          track,
          instanceId: vstSession.instanceId,
          bpm: project.bpm,
          sampleRate,
          rangeStartBeat,
          rangeEndBeat,
          totalSamples: totalOfflineSamples,
          sourceAudio,
        });
        if (renderedVst) {
          preRenderedVstTracks.set(track.id, renderedVst);
        }
      }

      // Schedule track clips (using pre-rendered C++ VST audio when active)
      project.tracks.forEach((track) => {
        const ch = offlineChannels.get(track.id);
        if (!ch) return;

        const preVstBuf = preRenderedVstTracks.get(track.id);
        if (preVstBuf) {
          const vstSrc = offline.createBufferSource();
          vstSrc.buffer = preVstBuf;
          vstSrc.connect(ch.input);
          vstSrc.start(0);
          return;
        }

        track.clips.forEach((clip) => {
          const clipEnd = clip.startBeat + clip.durationBeats;
          if (clipEnd <= rangeStartBeat || clip.startBeat >= rangeEndBeat) return;

          if (clip.type === 'audio' && clip.audioId) {
            const buf = this.audioBuffers.get(clip.audioId);
            if (!buf) return;
            const overlapStart = Math.max(clip.startBeat, rangeStartBeat);
            const overlapEnd = Math.min(clipEnd, rangeEndBeat);
            const whenSec = beatsToSeconds(overlapStart - rangeStartBeat, project.bpm);
            const offsetSec =
              (clip.audioOffsetSec || 0) + beatsToSeconds(overlapStart - clip.startBeat, project.bpm);
            const durSec = Math.min(
              buf.duration - offsetSec,
              beatsToSeconds(overlapEnd - overlapStart, project.bpm)
            );
            if (durSec <= 0.01) return;

            const src = offline.createBufferSource();
            src.buffer = buf;
            const g = offline.createGain();
            g.gain.value = clip.gain ?? 1;
            src.connect(g);
            g.connect(ch.input);
            src.start(whenSec, offsetSec, durSec);
            return;
          }

          if (!clip.notes) return;
          clip.notes.forEach((note) => {
            const absStart = clip.startBeat + note.startBeat;
            if (absStart < rangeStartBeat || absStart >= Math.min(clipEnd, rangeEndBeat)) return;
            const whenSec = beatsToSeconds(absStart - rangeStartBeat, project.bpm);
            const maxDur = Math.min(note.durationBeats, clipEnd - absStart, rangeEndBeat - absStart);
            scheduleInstrumentNote(
              offline,
              ch.input,
              this.getEffectiveInstrumentAtBeat(track, absStart),
              note.pitch,
              note.velocity,
              whenSec,
              beatsToSeconds(Math.max(0.05, maxDur), project.bpm),
              this.buildNoteExpressionModulation(clip, note.startBeat, Math.max(0.05, maxDur), project.bpm)
            );
          });
        });
      });

    const rendered = await offline.startRendering();
    return encodeWavFromAudioBuffer(rendered);
  }
}

export const audioEngine = new DawAudioEngine();
