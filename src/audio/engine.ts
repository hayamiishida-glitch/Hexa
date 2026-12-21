import { ProjectData, Track } from '../types/daw';
import {
  applyTrackEffects,
  buildTrackChannel,
  createImpulseResponse,
  disconnectTrackChannel,
  TrackChannelNodes,
} from './effects';
import {
  LiveVoice,
  scheduleInstrumentNote,
  scheduleMetronomeClick,
  startLiveInstrumentVoice,
} from './instruments';
import { beatsToSeconds, computeWaveformPeaks, encodeWavFromAudioBuffer } from '../utils/music';
import { evaluateAutomationLane, normToAutoValue } from '../utils/theory';
import { loadAudioBlob, saveAudioBlob } from '../utils/storage';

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
  private masterReverb: ConvolverNode | null = null;
  private masterReverbWet: GainNode | null = null;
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
  private activeAudioSources: AudioBufferSourceNode[] = [];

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

  // Live Microphone recording state
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micMonitorGain: GainNode | null = null;
  private micBuf = new Float32Array(new ArrayBuffer(1024 * 4));
  private mediaRecorder: MediaRecorder | null = null;
  private recordSessionId = 0;
  private recordStartBeat = 0;
  private recordTrackId: string | null = null;
  private recordStartPerf = 0;
  private liveRecordPeaks: number[] = [];
  private lastPeakBucket = -1;
  private readonly recordPeakStepBeats = 0.125;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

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

      this.masterReverb = this.ctx.createConvolver();
      this.masterReverb.buffer = createImpulseResponse(this.ctx, 1.6);
      this.masterReverbWet = this.ctx.createGain();
      this.masterReverbWet.gain.value = 0;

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
      this.masterEqHigh.connect(this.masterLimiter);
      this.masterEqHigh.connect(this.masterReverb);
      this.masterReverb.connect(this.masterReverbWet);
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
    // Update Master Bus
    if (this.masterEqLow && this.masterEqMid && this.masterEqHigh) {
      this.masterEqLow.gain.setTargetAtTime(project.master.eq.enabled ? project.master.eq.low : 0, t, 0.03);
      this.masterEqMid.gain.setTargetAtTime(project.master.eq.enabled ? project.master.eq.mid : 0, t, 0.03);
      this.masterEqHigh.gain.setTargetAtTime(project.master.eq.enabled ? project.master.eq.high : 0, t, 0.03);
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
    if (this.masterReverbWet) {
      this.masterReverbWet.gain.setTargetAtTime(
        project.master.reverb.enabled ? project.master.reverb.mix : 0,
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
          this.sendDelayInput ?? undefined
        );
        this.channels.set(track.id, ch);
      } else {
        applyTrackEffects(this.ctx!, ch, track.effects);
      }

      this.applyTrackAutomationAtBeat(track, ch, anySolo, this.playheadBeat, t, 0.02);
    });

    // Clean up deleted tracks
    this.channels.forEach((ch, id) => {
      if (!activeIds.has(id)) {
        disconnectTrackChannel(ch);
        this.channels.delete(id);
      }
    });
  }

  private applyTrackAutomationAtBeat(
    track: Track,
    ch: TrackChannelNodes,
    anySolo: boolean,
    beat: number,
    audioTime: number,
    smooth = 0.018
  ): void {
    const audible = !track.muted && (!anySolo || track.solo);
    const lanes = track.automation || [];
    const volLane = lanes.find((l) => l.param === 'volume');
    const panLane = lanes.find((l) => l.param === 'pan');
    const cutLane = lanes.find((l) => l.param === 'cutoff');
    const revLane = lanes.find((l) => l.param === 'reverbSend');
    const dlyLane = lanes.find((l) => l.param === 'delaySend');

    const volNorm = evaluateAutomationLane(volLane, beat);
    const targetVol = volNorm !== null ? normToAutoValue('volume', volNorm) : track.volume;
    ch.fader.gain.setTargetAtTime(audible ? targetVol : 0, audioTime, smooth);

    const panNorm = evaluateAutomationLane(panLane, beat);
    const targetPan = panNorm !== null ? normToAutoValue('pan', panNorm) : track.pan;
    ch.panner.pan.setTargetAtTime(targetPan, audioTime, smooth);

    const cutNorm = evaluateAutomationLane(cutLane, beat);
    const targetCut = cutNorm !== null ? normToAutoValue('cutoff', cutNorm) : 20000;
    ch.autoFilter.frequency.setTargetAtTime(Math.max(80, Math.min(20000, targetCut)), audioTime, smooth);

    const revNorm = evaluateAutomationLane(revLane, beat);
    const targetRev =
      revNorm !== null
        ? normToAutoValue('reverbSend', revNorm)
        : track.sends?.reverb?.enabled
        ? Math.max(0, Math.min(1, track.sends.reverb.amount))
        : 0;
    ch.sendReverb.gain.setTargetAtTime(targetRev, audioTime, smooth);

    const dlyNorm = evaluateAutomationLane(dlyLane, beat);
    const targetDly =
      dlyNorm !== null
        ? normToAutoValue('delaySend', dlyNorm)
        : track.sends?.delay?.enabled
        ? Math.max(0, Math.min(1, track.sends.delay.amount))
        : 0;
    ch.sendDelay.gain.setTargetAtTime(targetDly, audioTime, smooth);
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
        if (ch) this.applyTrackAutomationAtBeat(tr, ch, anySolo, this.playheadBeat, t, 0.015);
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
    this.liveVoices.forEach((voice) => {
      try {
        voice.stop(0.02);
      } catch {
        // ignore
      }
    });
    this.liveVoices.clear();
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
      if (ch) this.applyTrackAutomationAtBeat(track, ch, anySoloLive, this.playheadBeat, nowTime, 0.02);
    });

    this.onBeatUpdate?.(this.playheadBeat);
  }

  private scheduleWindow(ctx: AudioContext, startBeat: number, endBeat: number): void {
    if (!this.project) return;
    const bpm = this.project.bpm;
    const beatsPerBar = this.project.timeSignature[0];
    const anySolo = this.project.tracks.some((tr) => tr.solo);
    const baseAudioTime = ctx.currentTime;

    // Metronome click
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
            baseAudioTime + delaySec,
            b % beatsPerBar === 0
          );
        }
      }
    }

    this.project.tracks.forEach((track) => {
      if (track.muted || (anySolo && !track.solo)) return;
      const ch = this.getOrCreateChannel(track);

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
            src.start(baseAudioTime + delaySec, offsetSec, durSec);
            this.activeAudioSources.push(src);
          }
          return;
        }

        if (!clip.notes || clip.notes.length === 0) return;
        const clipEnd = clip.startBeat + clip.durationBeats;

        clip.notes.forEach((note) => {
          const absStart = clip.startBeat + note.startBeat;
          if (absStart >= clipEnd) return;
          if (absStart > startBeat && absStart <= endBeat) {
            const delaySec = Math.max(0, beatsToSeconds(absStart - this.playheadBeat, bpm));
            const maxDurBeats = Math.max(0.05, Math.min(note.durationBeats, clipEnd - absStart));
            const durSec = beatsToSeconds(maxDurBeats, bpm);
            scheduleInstrumentNote(
              ctx,
              ch.input,
              track.instrument,
              note.pitch,
              note.velocity,
              baseAudioTime + delaySec,
              durSec
            );
          }
        });
      });
    });
  }

  // Real-time note audition / keyboard play
  public noteOn(track: Track, pitch: number, velocity = 0.82): void {
    const ctx = this.ensureContext();
    const ch = this.getOrCreateChannel(track);
    const key = `${track.id}_${pitch}`;
    if (this.liveVoices.has(key)) {
      this.liveVoices.get(key)?.stop(0.02);
      this.liveVoices.delete(key);
    }
    const voice = startLiveInstrumentVoice(ctx, ch.input, track.instrument, pitch, velocity);
    this.liveVoices.set(key, voice);
  }

  public noteOff(trackId: string, pitch: number): void {
    const key = `${trackId}_${pitch}`;
    const voice = this.liveVoices.get(key);
    if (voice) {
      voice.stop();
      this.liveVoices.delete(key);
    }
  }

  public previewNote(track: Track, pitch: number, velocity = 0.78, durationSec = 0.3): void {
    const ctx = this.ensureContext();
    const ch = this.getOrCreateChannel(track);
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

  public async restoreAudioBuffer(audioId: string): Promise<boolean> {
    if (this.audioBuffers.has(audioId)) return true;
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

  public getAudioBlobForExport(audioId: string): Blob | null {
    const buf = this.audioBuffers.get(audioId);
    if (!buf) return null;
    try {
      return encodeWavFromAudioBuffer(buf);
    } catch {
      return null;
    }
  }

  // Microphone input + multi-track recording
  public async ensureMicAccess(): Promise<boolean> {
    if (this.micStream) {
      const hasLiveTrack = this.micStream.getAudioTracks().some((t) => t.readyState === 'live');
      if (hasLiveTrack) return true;
      try {
        this.micSource?.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
      this.micStream = null;
    }
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const ctx = this.ensureContext();
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      this.micSource = ctx.createMediaStreamSource(this.micStream);
      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 1024;
      this.micAnalyser.smoothingTimeConstant = 0;
      this.micMonitorGain = ctx.createGain();
      this.micMonitorGain.gain.value = 0;

      this.micSource.connect(this.micAnalyser);
      this.micSource.connect(this.micMonitorGain);
      this.micMonitorGain.connect(ctx.destination);
      return true;
    } catch {
      return false;
    }
  }

  public setMonitor(enabled: boolean): void {
    if (this.micMonitorGain && this.ctx) {
      this.micMonitorGain.gain.setTargetAtTime(enabled ? 0.65 : 0, this.ctx.currentTime, 0.02);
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
    audioId: string;
    durationSec: number;
    peaks: number[];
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
      const durationSec =
        Number.isFinite(decoded.duration) && decoded.duration > 0.02
          ? decoded.duration
          : elapsedSec;
      const audioId = `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      this.audioBuffers.set(audioId, decoded);
      await saveAudioBlob(audioId, blob);
      const peaks = computeWaveformPeaks(decoded, 420);
      return {
        trackId,
        startBeat,
        audioId,
        durationSec,
        peaks: peaks.length > 0 ? peaks : livePeaksSnapshot,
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
    if (!analyser) return { peak: 0, rms: 0 };
    analyser.getFloatTimeDomainData(buf);
    let max = 0;
    let sumSq = 0;
    const len = buf.length;
    for (let i = 0; i < len; i++) {
      const s = buf[i];
      const a = s < 0 ? -s : s;
      if (a > max) max = a;
      sumSq += s * s;
    }
    const peak = Math.min(1.4, max * gainScale);
    const rms = Math.min(1.4, Math.sqrt(sumSq / Math.max(1, len)) * gainScale);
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

    const masterEqLow = offline.createBiquadFilter();
    masterEqLow.type = 'lowshelf';
    masterEqLow.frequency.value = 110;
    masterEqLow.gain.value = project.master.eq.enabled ? project.master.eq.low : 0;

    const masterEqMid = offline.createBiquadFilter();
    masterEqMid.type = 'peaking';
    masterEqMid.frequency.value = 1000;
    masterEqMid.Q.value = 0.85;
    masterEqMid.gain.value = project.master.eq.enabled ? project.master.eq.mid : 0;

    const masterEqHigh = offline.createBiquadFilter();
    masterEqHigh.type = 'highshelf';
    masterEqHigh.frequency.value = 6500;
    masterEqHigh.gain.value = project.master.eq.enabled ? project.master.eq.high : 0;

    const masterLim = offline.createDynamicsCompressor();
    masterLim.threshold.value = project.master.compressor.enabled
      ? project.master.compressor.threshold
      : 0;
    masterLim.ratio.value = project.master.compressor.enabled ? project.master.compressor.ratio : 1;

    const masterGain = offline.createGain();
    masterGain.gain.value = project.master.volume;

    masterEqLow.connect(masterEqMid);
    masterEqMid.connect(masterEqHigh);
    masterEqHigh.connect(masterLim);
    if (project.master.reverb.enabled && project.master.reverb.mix > 0.01) {
      const mRev = offline.createConvolver();
      mRev.buffer = createImpulseResponse(offline, project.master.reverb.decay || 1.6);
      const mRevWet = offline.createGain();
      mRevWet.gain.value = project.master.reverb.mix;
      masterEqHigh.connect(mRev);
      mRev.connect(mRevWet);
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

    project.tracks.forEach((track) => {
      if (track.muted || (anySolo && !track.solo)) return;
      const ch = buildTrackChannel(
        offline,
        masterEqLow,
        track.effects,
        false,
        offlineSendRevIn,
        offlineSendDlyIn
      );
      ch.fader.gain.value = track.volume;
      ch.panner.pan.value = track.pan;
      ch.autoFilter.frequency.value = 20000;
      ch.sendReverb.gain.value = track.sends?.reverb?.enabled ? track.sends.reverb.amount : 0;
      ch.sendDelay.gain.value = track.sends?.delay?.enabled ? track.sends.delay.amount : 0;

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
            track.instrument,
            note.pitch,
            note.velocity,
            whenSec,
            beatsToSeconds(Math.max(0.05, maxDur), project.bpm)
          );
        });
      });
    });

    const rendered = await offline.startRendering();
    return encodeWavFromAudioBuffer(rendered);
  }
}

export const audioEngine = new DawAudioEngine();
