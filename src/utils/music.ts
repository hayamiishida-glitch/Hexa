export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

export function isBlackKey(midi: number): boolean {
  const semitone = ((midi % 12) + 12) % 12;
  return semitone === 1 || semitone === 3 || semitone === 6 || semitone === 8 || semitone === 10;
}

export function beatsToSeconds(beats: number, bpm: number): number {
  return (beats * 60) / Math.max(20, bpm);
}

export function secondsToBeats(seconds: number, bpm: number): number {
  return (seconds * bpm) / 60;
}

export function formatBarBeatTick(beat: number, beatsPerBar: number): string {
  const clamped = Math.max(0, beat);
  const bar = Math.floor(clamped / beatsPerBar) + 1;
  const beatInBar = Math.floor(clamped % beatsPerBar) + 1;
  const ticks = Math.floor((clamped % 1) * 4) + 1;
  return `${String(bar).padStart(2, '0')}.${beatInBar}.${ticks}`;
}

export function formatTimeMMSS(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function gainToDb(gain: number): string {
  if (gain <= 0.0005) return '-inf';
  const db = 20 * Math.log10(gain);
  if (db > 0) return `+${db.toFixed(1)}`;
  return db.toFixed(1);
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`;
}

export function snapValue(value: number, snap: number): number {
  if (!snap || snap <= 0) return Math.max(0, value);
  return Math.max(0, Math.round(value / snap) * snap);
}

export function computeWaveformPeaks(buffer: AudioBuffer, bucketCount = 420): number[] {
  const channelCount = buffer.numberOfChannels;
  const length = buffer.length;
  if (length === 0) return [];
  const count = Math.min(bucketCount, Math.max(40, Math.ceil(length / 256)));
  const blockSize = Math.floor(length / count);
  const peaks: number[] = new Array(count).fill(0);

  for (let i = 0; i < count; i++) {
    const start = i * blockSize;
    const end = Math.min(length, start + blockSize);
    let maxVal = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let ch = 0; ch < channelCount; ch++) {
      const data = buffer.getChannelData(ch);
      for (let j = start; j < end; j += step) {
        const abs = Math.abs(data[j]);
        if (abs > maxVal) maxVal = abs;
      }
    }
    peaks[i] = maxVal;
  }

  // Softly normalize so quiet recordings stay legible
  const globalMax = peaks.reduce((m, v) => (v > m ? v : m), 0);
  if (globalMax > 0.01 && globalMax < 0.85) {
    const scale = 0.9 / globalMax;
    return peaks.map((p) => Math.min(1, p * scale));
  }
  return peaks;
}

// Computer QWERTY keyboard -> semitone offset from base octave (default C4 = 60)
export const QWERTY_KEY_MAP: Record<string, number> = {
  z: -12,
  s: -11,
  x: -10,
  d: -9,
  c: -8,
  v: -7,
  g: -6,
  b: -5,
  h: -4,
  n: -3,
  j: -2,
  m: -1,
  a: 0,
  w: 1,
  q: 12,
  '2': 13,
  e: 14,
  '3': 15,
  r: 16,
  t: 17,
  '5': 18,
  y: 19,
  '6': 20,
  u: 21,
  '7': 22,
  i: 23,
  o: 24,
  '9': 25,
  p: 26,
  // Home row upper octave alternative
  k: 0,
  l: 2,
  ';': 4,
};

// Clean Ableton-style lower-row + upper-row keyboard mapping
export const PIANO_KEY_BINDINGS: Record<string, number> = {
  a: 0, // C
  w: 1, // C#
  s: 2, // D
  e: 3, // D#
  d: 4, // E
  f: 5, // F
  t: 6, // F#
  g: 7, // G
  y: 8, // G#
  h: 9, // A
  u: 10, // A#
  j: 11, // B
  k: 12, // C+1
  o: 13, // C#+1
  l: 14, // D+1
  p: 15, // D#+1
  ';': 16, // E+1
};

export const NOTE_KEY_LABELS: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_BINDINGS).map(([k, offset]) => [offset, k.toUpperCase()])
);

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function encodeWavFromAudioBuffer(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const format = 1; // PCM
  const bitDepth = 16;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataLength = buffer.length * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLength, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
