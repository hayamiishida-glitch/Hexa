export type TrackType = 'midi' | 'drum' | 'audio' | 'group';

export type InstrumentKind =
  | 'poly-synth'
  | 'electric-piano'
  | 'bass-synth'
  | 'warm-pad'
  | 'drum-kit';

export type SynthWaveform = 'sawtooth' | 'square' | 'triangle' | 'sine';

export interface InstrumentParams {
  kind: InstrumentKind;
  presetName: string;
  waveform: SynthWaveform;
  attack: number; // seconds 0.002..1.5
  decay: number; // seconds 0.01..2.0
  sustain: number; // 0..1
  release: number; // seconds 0.02..3.0
  cutoff: number; // Hz 120..12000
  resonance: number; // Q 0.5..12
  detune: number; // cents 0..35
  drive: number; // 0..1
  tone: number; // 0..1 (FM mod / drum pitch brightness)
}

export type EQExtraBandType = 'peaking' | 'lowshelf' | 'highshelf' | 'highpass' | 'lowpass';

export interface EQExtraBand {
  id: string;
  enabled: boolean;
  type: EQExtraBandType;
  freq: number; // Hz 25..18000
  gain: number; // dB -12..12
  q: number; // 0.3..10.0
}

export const MAX_EXTRA_EQ_BANDS = 5;

export interface EQEffect {
  enabled: boolean;
  low: number; // dB -12..12
  mid: number; // dB -12..12
  high: number; // dB -12..12
  lowFreq?: number; // Hz 30..450
  lowType?: 'lowshelf' | 'highpass';
  midFreq?: number; // Hz 180..7500
  midQ?: number; // 0.3..8.0
  highFreq?: number; // Hz 1800..16000
  highType?: 'highshelf' | 'lowpass';
  outputGain?: number; // dB -12..12 trim
  presetName?: string;
  extraBands?: EQExtraBand[];
}

export interface DriveEffect {
  enabled: boolean;
  amount: number; // 0..1
}

export interface CompressorEffect {
  enabled: boolean;
  threshold: number; // dB -48..0
  ratio: number; // 1..12
  makeup: number; // dB 0..12
}

export interface DelayEffect {
  enabled: boolean;
  time: number; // seconds 0.05..1.0
  feedback: number; // 0..0.85
  mix: number; // 0..1
}

export type EffectSlotId = 'eq' | 'drive' | 'compressor' | 'delay' | 'reverb' | 'reverse';
export type MasterEffectSlotId = 'eq' | 'compressor' | 'reverb';

export interface ReverbEffect {
  enabled: boolean;
  decay: number; // seconds 0.3..6.0
  mix: number; // 0..1
  preDelay?: number; // ms 0..120
  damping?: number; // Hz 1200..18000 (wet low-pass damping)
  lowCut?: number; // Hz 20..600 (wet high-pass mud cut)
  size?: number; // 0.2..1.0 (room size / early reflection spacing)
  width?: number; // 0..1.0 (stereo decorrelation width)
  earlyLevel?: number; // 0..1.0 (early reflection density)
  presetName?: string;
}

export type ReverseMode = 'reverse' | 'pingpong' | 'swell';
export type ReverseSyncDivision = 'free' | '1/16' | '1/8' | '1/4' | '1/2' | '1bar';

export interface ReverseEffect {
  enabled: boolean;
  mode: ReverseMode;
  windowMs: number; // 80..2000 ms (when syncDivision === 'free')
  syncDivision: ReverseSyncDivision;
  crossfade: number; // 0.02..0.5
  feedback: number; // 0..0.82
  tone: number; // Hz 600..18000
  mix: number; // 0..1
  presetName?: string;
}

export interface TrackEffects {
  eq: EQEffect;
  drive: DriveEffect;
  compressor: CompressorEffect;
  delay: DelayEffect;
  reverb: ReverbEffect;
  reverse?: ReverseEffect;
  chain?: EffectSlotId[]; // ordered list of inserted FX slots (empty = 0 FX)
}

export interface MidiNote {
  id: string;
  pitch: number; // MIDI note number (e.g. 60 = C4)
  startBeat: number; // relative to clip start
  durationBeats: number;
  velocity: number; // 0..1
}

export type MidiClipAutomationTarget =
  | 'pitchBend'
  | 'modWheel'
  | 'expression'
  | 'filterCutoff'
  | 'pan';

export interface MidiClipAutomationPoint {
  id: string;
  beat: number; // relative to clip start (0..durationBeats)
  value: number; // normalized 0..1 (pitchBend/pan center = 0.5)
}

export interface MidiClipAutomationLane {
  id: string;
  target: MidiClipAutomationTarget;
  enabled: boolean;
  rangeSemitones?: number; // used for pitchBend (default 2)
  points: MidiClipAutomationPoint[];
}

export interface TimelineClip {
  id: string;
  trackId: string;
  name: string;
  type: 'midi' | 'drum' | 'audio';
  startBeat: number; // absolute beat position on timeline
  durationBeats: number; // clip length in beats
  notes?: MidiNote[]; // for midi & drum clips
  automationLanes?: MidiClipAutomationLane[]; // in-clip MIDI expression lanes (Pitch Bend, CC1, CC11, CC74, CC10)
  // For audio clips
  audioId?: string; // key into in-memory / IndexedDB AudioBuffer store
  audioOffsetSec?: number; // trim offset into source AudioBuffer
  audioDurationSec?: number; // total source duration in seconds
  peaks?: number[]; // normalized waveform peaks 0..1 for fast rendering
  gain?: number; // clip gain multiplier
  color?: string;
}

export interface TrackSend {
  enabled: boolean;
  amount: number; // 0..1
}

export interface TrackSends {
  reverb: TrackSend;
  delay: TrackSend;
}

export type ScaleId =
  | 'major'
  | 'minor'
  | 'harmonic-minor'
  | 'dorian'
  | 'mixolydian'
  | 'pentatonic-major'
  | 'pentatonic-minor'
  | 'chromatic';

export interface KeyChangeMarker {
  id: string;
  beat: number;
  root: number; // 0 = C .. 11 = B
  scale: ScaleId;
}

export type AutomationParamId =
  | 'volume'
  | 'pan'
  | 'cutoff'
  | 'reverbSend'
  | 'delaySend'
  | 'inst.cutoff'
  | 'inst.resonance'
  | 'inst.drive'
  | 'inst.attack'
  | 'inst.decay'
  | 'inst.sustain'
  | 'inst.release'
  | 'inst.tone'
  | 'fx.eq.low'
  | 'fx.eq.mid'
  | 'fx.eq.high'
  | 'fx.eq.lowFreq'
  | 'fx.eq.midFreq'
  | 'fx.eq.midQ'
  | 'fx.eq.highFreq'
  | 'fx.eq.outputGain'
  | 'fx.drive.amount'
  | 'fx.comp.threshold'
  | 'fx.comp.ratio'
  | 'fx.comp.makeup'
  | 'fx.delay.time'
  | 'fx.delay.feedback'
  | 'fx.delay.mix'
  | 'fx.reverb.mix'
  | 'fx.reverb.preDelay'
  | 'fx.reverb.damping'
  | 'fx.reverb.lowCut'
  | 'fx.reverse.mix'
  | 'fx.reverse.windowMs'
  | 'fx.reverse.feedback'
  | 'fx.reverse.tone'
  | 'fx.reverse.crossfade';

export interface AutomationPoint {
  id: string;
  beat: number;
  value: number; // normalized 0..1
}

export interface AutomationLane {
  id: string;
  param: AutomationParamId;
  enabled: boolean;
  points: AutomationPoint[];
}

export interface TrackRouteSend {
  targetTrackId: string;
  amount: number; // 0..1
  enabled: boolean;
}

export interface ExternalVstParam {
  id: number;
  name: string;
  label?: string;
  value: number; // normalized 0..1
  defaultValue?: number;
  stepCount?: number;
}

export interface TrackExternalVstConfig {
  pluginId: string;
  name: string;
  format: 'VST2' | 'VST3' | 'AU' | 'AAX';
  vendor: string;
  filePath: string;
  enabled: boolean;
  isInstrument: boolean;
  hasEditor?: boolean;
  params?: ExternalVstParam[];
  stateBase64?: string;
  instanceId?: number | null;
  bridgeStatus?: 'idle' | 'loading' | 'active' | 'error' | 'unavailable';
  bridgeError?: string;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  channelMode?: 'mono' | 'stereo';
  color: string;
  volume: number; // 0..1.25 (1.0 = 0dB)
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  armed: boolean;
  monitor: boolean;
  instrument: InstrumentParams;
  vstPlugin?: TrackExternalVstConfig;
  effects: TrackEffects;
  sends?: TrackSends;
  trackSendRoutes?: TrackRouteSend[]; // arbitrary track-to-track signal sends
  inputBus?: string; // 'default' | 'in-1' | 'in-2' | 'in-1-2' | 'midi-all'
  outputTarget?: string; // 'master' or any track id (synced with groupId when routing to a group)
  automation?: AutomationLane[];
  clips: TimelineClip[];
  groupId?: string | null; // parent group track id for bus routing & FX
  collapsed?: boolean; // when type === 'group', hides member tracks in arrangement
}

export type SampleCategory = 'Drums' | 'SFX' | 'Guitar' | 'Beats' | 'User';

export interface HexaSampleItem {
  id: string;
  name: string;
  category: SampleCategory;
  source: 'builtin' | 'user';
  audioId?: string;
  filePath?: string;
  durationSec: number;
  bpm?: number;
  missing?: boolean;
  addedAt?: number;
}

export interface MasterEffects {
  eq: EQEffect;
  compressor: CompressorEffect;
  reverb: ReverbEffect;
  volume: number; // 0..1.25
  chain?: MasterEffectSlotId[]; // ordered list of inserted master FX slots
}

export interface SendBuses {
  reverb: {
    enabled: boolean;
    decay: number; // seconds 0.6..4.0
    level: number; // return gain 0..1.25
  };
  delay: {
    enabled: boolean;
    time: number; // seconds 0.08..0.9
    feedback: number; // 0..0.82
    level: number; // return gain 0..1.25
  };
}

export interface ProjectData {
  id: string;
  name: string;
  bpm: number;
  timeSignature: [number, number]; // [4,4] | [3,4] | [6,8]
  keyRoot?: number; // 0..11 (0 = C, 5 = F)
  scaleId?: ScaleId;
  keyChanges?: KeyChangeMarker[];
  totalBars: number;
  loopEnabled: boolean;
  loopStartBeat: number;
  loopEndBeat: number;
  tracks: Track[];
  master: MasterEffects;
  sends?: SendBuses;
  updatedAt: number;
}

export type ThemeId = 'graphite' | 'light' | 'analog' | 'slate';
export type AccentId = 'cyan' | 'amber' | 'emerald' | 'coral' | 'violet';
export type DensityId = 'compact' | 'standard' | 'spacious';
export type DockTab = 'editor' | 'plugins' | 'mixer';

export interface WorkspacePreferences {
  theme: ThemeId;
  accent: AccentId;
  density: DensityId;
  showTrackHeaders: boolean;
  showBottomDock: boolean;
  showBrowser: boolean;
  bottomDockHeight: number;
  zoomX: number; // pixels per beat
  snapBeats: number; // 0 = off, 4, 2, 1, 0.5, 0.25, 0.125, 0.0625, 0.03125 (1/128)
  metronomeEnabled: boolean;
  countInBars: number;
  showWaveformGrid: boolean;
  gridLineOpacity: number; // 0..1 visibility for timeline grid lines
  highlightTrackToArm: boolean; // automatically arm a track when selected/highlighted
  audioInputDeviceId: string;
  audioOutputDeviceId: string;
  audioInputBus: string;
  audioOutputBus: string;
  audioSampleRate: number;
  audioBufferSize: number;
  audioDriverType: string;
  audioNativeDevice?: string;
  audioClockSource: string;
  audioSafeMode: boolean;
  audioInputChannels: number;
  audioOutputChannels: number;
  followPlayhead: boolean;
  autoSaveIntervalMinutes: number; // 0 = off, otherwise interval in minutes (1, 5, 10, 15, 30)
  crashRecoveryEnabled?: boolean;
}

export interface DrumLane {
  pitch: number;
  name: string;
  short: string;
}

export const DRUM_LANES: DrumLane[] = [
  { pitch: 36, name: 'Kick', short: 'KCK' },
  { pitch: 38, name: 'Snare', short: 'SNR' },
  { pitch: 39, name: 'Clap', short: 'CLP' },
  { pitch: 42, name: 'Closed Hat', short: 'CHH' },
  { pitch: 46, name: 'Open Hat', short: 'OHH' },
  { pitch: 45, name: 'Low Tom', short: 'LTM' },
  { pitch: 48, name: 'Mid Tom', short: 'MTM' },
  { pitch: 51, name: 'Ride', short: 'RDE' },
];

export const TRACK_COLORS = [
  '#32a8c2',
  '#34b37e',
  '#e09f3e',
  '#e06a5a',
  '#8b7be8',
  '#5b8af0',
  '#d475a2',
  '#7aa84d',
];
