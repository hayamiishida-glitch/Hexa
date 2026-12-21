import { MidiNote, ProjectData, WorkspacePreferences } from '../types/daw';
import {
  createDefaultMasterEffects,
  createDefaultEffects,
  createDefaultSendBuses,
  createDefaultTrackSends,
  getDefaultInstrument,
} from './presets';
import { uid } from '../utils/music';

function makeDrumPatternA(): MidiNote[] {
  const notes: MidiNote[] = [];
  // 4-beat (16-step) subtle electronic/lo-fi groove
  const kicks = [0, 1.5, 2, 3.25];
  const snares = [1, 3];
  const claps = [3];
  const hats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
  const openHats = [2.75];

  kicks.forEach((b) =>
    notes.push({ id: uid('n'), pitch: 36, startBeat: b, durationBeats: 0.25, velocity: b === 0 || b === 2 ? 0.95 : 0.72 })
  );
  snares.forEach((b) =>
    notes.push({ id: uid('n'), pitch: 38, startBeat: b, durationBeats: 0.25, velocity: 0.88 })
  );
  claps.forEach((b) =>
    notes.push({ id: uid('n'), pitch: 39, startBeat: b, durationBeats: 0.2, velocity: 0.45 })
  );
  hats.forEach((b, idx) =>
    notes.push({ id: uid('n'), pitch: 42, startBeat: b, durationBeats: 0.2, velocity: idx % 2 === 0 ? 0.65 : 0.38 })
  );
  openHats.forEach((b) =>
    notes.push({ id: uid('n'), pitch: 46, startBeat: b, durationBeats: 0.25, velocity: 0.55 })
  );
  return notes;
}

function makeDrumPatternFill(): MidiNote[] {
  const notes = makeDrumPatternA().filter((n) => n.startBeat < 3);
  notes.push({ id: uid('n'), pitch: 38, startBeat: 3, durationBeats: 0.2, velocity: 0.85 });
  notes.push({ id: uid('n'), pitch: 48, startBeat: 3.25, durationBeats: 0.2, velocity: 0.72 });
  notes.push({ id: uid('n'), pitch: 45, startBeat: 3.5, durationBeats: 0.2, velocity: 0.78 });
  notes.push({ id: uid('n'), pitch: 36, startBeat: 3.75, durationBeats: 0.2, velocity: 0.75 });
  notes.push({ id: uid('n'), pitch: 51, startBeat: 0, durationBeats: 0.5, velocity: 0.55 });
  return notes;
}

function makeBassNotes(): MidiNote[] {
  // 8-beat progression: Fm7 -> DbMaj7
  return [
    { id: uid('n'), pitch: 41, startBeat: 0, durationBeats: 0.75, velocity: 0.86 },
    { id: uid('n'), pitch: 41, startBeat: 1.5, durationBeats: 0.45, velocity: 0.7 },
    { id: uid('n'), pitch: 44, startBeat: 2, durationBeats: 0.5, velocity: 0.76 },
    { id: uid('n'), pitch: 48, startBeat: 3, durationBeats: 0.75, velocity: 0.8 },
    { id: uid('n'), pitch: 37, startBeat: 4, durationBeats: 0.75, velocity: 0.86 },
    { id: uid('n'), pitch: 37, startBeat: 5.5, durationBeats: 0.45, velocity: 0.72 },
    { id: uid('n'), pitch: 41, startBeat: 6, durationBeats: 0.5, velocity: 0.78 },
    { id: uid('n'), pitch: 44, startBeat: 7, durationBeats: 0.75, velocity: 0.75 },
  ];
}

function makeEpChords(): MidiNote[] {
  // Warm 4-bar chord loop (16 beats): Fm9 -> DbMaj9 -> Eb6 -> Cm7
  const chords = [
    { beat: 0, dur: 3.5, notes: [53, 56, 60, 63, 67] }, // Fm9
    { beat: 4, dur: 3.5, notes: [49, 53, 56, 60, 63] }, // DbMaj9
    { beat: 8, dur: 3.5, notes: [51, 55, 58, 60, 63] }, // Eb6
    { beat: 12, dur: 3.5, notes: [48, 51, 55, 58, 62] }, // Cm9
  ];
  const out: MidiNote[] = [];
  chords.forEach((c) => {
    c.notes.forEach((pitch, i) => {
      out.push({
        id: uid('n'),
        pitch,
        startBeat: c.beat + i * 0.03,
        durationBeats: c.dur,
        velocity: i === 0 ? 0.62 : 0.46 + (i === c.notes.length - 1 ? 0.08 : 0),
      });
    });
  });
  return out;
}

function makeLeadMelody(): MidiNote[] {
  // Sparse airy melody over bars 3-4
  return [
    { id: uid('n'), pitch: 72, startBeat: 0, durationBeats: 0.75, velocity: 0.68 },
    { id: uid('n'), pitch: 70, startBeat: 1, durationBeats: 0.5, velocity: 0.6 },
    { id: uid('n'), pitch: 67, startBeat: 1.5, durationBeats: 1.25, velocity: 0.72 },
    { id: uid('n'), pitch: 68, startBeat: 3, durationBeats: 0.75, velocity: 0.58 },
    { id: uid('n'), pitch: 65, startBeat: 4, durationBeats: 1.5, velocity: 0.74 },
    { id: uid('n'), pitch: 67, startBeat: 6, durationBeats: 0.5, velocity: 0.62 },
    { id: uid('n'), pitch: 70, startBeat: 6.5, durationBeats: 1.25, velocity: 0.66 },
  ];
}

export function createStarterProject(): ProjectData {
  const drumEffects = createDefaultEffects();
  drumEffects.compressor = { enabled: true, threshold: -16, ratio: 3.5, makeup: 2 };
  drumEffects.eq = { enabled: true, low: 1.5, mid: -1, high: 1.5 };

  const bassEffects = createDefaultEffects();
  bassEffects.eq = { enabled: true, low: 2.5, mid: -0.5, high: -3 };
  bassEffects.drive = { enabled: true, amount: 0.14 };

  const epEffects = createDefaultEffects();
  epEffects.reverb = { enabled: true, decay: 2.1, mix: 0.24 };
  epEffects.delay = { enabled: true, time: 0.375, feedback: 0.28, mix: 0.14 };

  const leadEffects = createDefaultEffects();
  leadEffects.delay = { enabled: true, time: 0.375, feedback: 0.42, mix: 0.28 };
  leadEffects.reverb = { enabled: true, decay: 2.4, mix: 0.3 };

  const drumsTrackId = 'trk_drums';
  const bassTrackId = 'trk_bass';
  const epTrackId = 'trk_ep';
  const leadTrackId = 'trk_lead';
  const audioTrackId = 'trk_audio';

  return {
    id: 'proj_starter',
    name: 'Late Night Sketch',
    bpm: 102,
    timeSignature: [4, 4],
    keyRoot: 5, // F
    scaleId: 'minor',
    keyChanges: [],
    totalBars: 16,
    loopEnabled: true,
    loopStartBeat: 0,
    loopEndBeat: 16,
    master: createDefaultMasterEffects(),
    sends: createDefaultSendBuses(),
    updatedAt: Date.now(),
    tracks: [
      {
        id: drumsTrackId,
        name: 'Drums',
        type: 'drum',
        color: '#e09f3e',
        volume: 0.86,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('drum-kit'),
        effects: drumEffects,
        sends: { reverb: { enabled: false, amount: 0.14 }, delay: { enabled: false, amount: 0.0 } },
        clips: [
          {
            id: 'clip_drum_1',
            trackId: drumsTrackId,
            name: 'Groove A',
            type: 'drum',
            startBeat: 0,
            durationBeats: 4,
            notes: makeDrumPatternA(),
          },
          {
            id: 'clip_drum_2',
            trackId: drumsTrackId,
            name: 'Groove A',
            type: 'drum',
            startBeat: 4,
            durationBeats: 4,
            notes: makeDrumPatternA(),
          },
          {
            id: 'clip_drum_3',
            trackId: drumsTrackId,
            name: 'Groove A',
            type: 'drum',
            startBeat: 8,
            durationBeats: 4,
            notes: makeDrumPatternA(),
          },
          {
            id: 'clip_drum_4',
            trackId: drumsTrackId,
            name: 'Fill Bar 4',
            type: 'drum',
            startBeat: 12,
            durationBeats: 4,
            notes: makeDrumPatternFill(),
          },
        ],
      },
      {
        id: bassTrackId,
        name: 'Bass Synth',
        type: 'midi',
        color: '#34b37e',
        volume: 0.78,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('bass-synth'),
        effects: bassEffects,
        sends: createDefaultTrackSends(),
        clips: [
          {
            id: 'clip_bass_1',
            trackId: bassTrackId,
            name: 'Fm7 Line',
            type: 'midi',
            startBeat: 0,
            durationBeats: 8,
            notes: makeBassNotes(),
          },
          {
            id: 'clip_bass_2',
            trackId: bassTrackId,
            name: 'Fm7 Line',
            type: 'midi',
            startBeat: 8,
            durationBeats: 8,
            notes: makeBassNotes(),
          },
        ],
      },
      {
        id: epTrackId,
        name: 'Electric Piano',
        type: 'midi',
        color: '#32a8c2',
        volume: 0.72,
        pan: -0.14,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('electric-piano'),
        effects: epEffects,
        sends: { reverb: { enabled: true, amount: 0.34 }, delay: { enabled: false, amount: 0.18 } },
        clips: [
          {
            id: 'clip_ep_1',
            trackId: epTrackId,
            name: 'Warm Chords',
            type: 'midi',
            startBeat: 0,
            durationBeats: 16,
            notes: makeEpChords(),
          },
        ],
      },
      {
        id: leadTrackId,
        name: 'Poly Lead',
        type: 'midi',
        color: '#8b7be8',
        volume: 0.58,
        pan: 0.16,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('poly-synth'),
        effects: leadEffects,
        sends: { reverb: { enabled: true, amount: 0.28 }, delay: { enabled: true, amount: 0.42 } },
        clips: [
          {
            id: 'clip_lead_1',
            trackId: leadTrackId,
            name: 'Top Motif',
            type: 'midi',
            startBeat: 8,
            durationBeats: 8,
            notes: makeLeadMelody(),
          },
        ],
      },
      {
        id: audioTrackId,
        name: 'Audio / Vocals',
        type: 'audio',
        color: '#e06a5a',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('poly-synth'),
        effects: createDefaultEffects(),
        sends: createDefaultTrackSends(),
        clips: [],
      },
    ],
  };
}

export function createBlankProject(): ProjectData {
  const drumId = uid('trk');
  return {
    id: uid('proj'),
    name: 'Untitled Session',
    bpm: 120,
    timeSignature: [4, 4],
    keyRoot: 0, // C
    scaleId: 'major',
    keyChanges: [],
    totalBars: 16,
    loopEnabled: false,
    loopStartBeat: 0,
    loopEndBeat: 16,
    master: createDefaultMasterEffects(),
    sends: createDefaultSendBuses(),
    updatedAt: Date.now(),
    tracks: [
      {
        id: drumId,
        name: 'Drums',
        type: 'drum',
        color: '#e09f3e',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('drum-kit'),
        effects: createDefaultEffects(),
        sends: createDefaultTrackSends(),
        clips: [
          {
            id: uid('clip'),
            trackId: drumId,
            name: 'Pattern 1',
            type: 'drum',
            startBeat: 0,
            durationBeats: 4,
            notes: [],
          },
        ],
      },
      {
        id: uid('trk'),
        name: 'Audio 1',
        type: 'audio',
        color: '#e06a5a',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        monitor: false,
        instrument: getDefaultInstrument('poly-synth'),
        effects: createDefaultEffects(),
        sends: createDefaultTrackSends(),
        clips: [],
      },
    ],
  };
}

export const DEFAULT_PREFERENCES: WorkspacePreferences = {
  theme: 'graphite',
  accent: 'cyan',
  density: 'standard',
  showTrackHeaders: true,
  showBottomDock: true,
  showBrowser: false,
  bottomDockHeight: 270,
  zoomX: 52,
  snapBeats: 0.5,
  metronomeEnabled: false,
  countInBars: 0,
  showWaveformGrid: true,
  followPlayhead: true,
};
