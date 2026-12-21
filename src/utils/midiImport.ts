import { MidiNote } from '../types/daw';
import { uid } from './music';

export type DroppedFileKind = 'audio' | 'midi' | 'unsupported';
export type DragItemKind = 'audio' | 'midi' | 'unknown' | 'none';

const AUDIO_EXT_RE = /\.(wav|wave|mp3|ogg|oga|flac|m4a|aac|aiff|aif|webm|opus)$/i;
const MIDI_EXT_RE = /\.(mid|midi)$/i;

function isMidiMime(type: string): boolean {
  const t = type.toLowerCase();
  return (
    t === 'audio/midi' ||
    t === 'audio/x-midi' ||
    t === 'audio/mid' ||
    t === 'audio/sp-midi' ||
    t === 'application/x-midi' ||
    t === 'application/midi'
  );
}

/**
 * Classifies a file during `dragover` using DataTransfer.items MIME types.
 * Returns `'none'` when the drag is not a file drag (e.g., internal timeline clip moves).
 */
export function classifyDragTransfer(dt: DataTransfer | null): DragItemKind {
  if (!dt) return 'none';
  const types = Array.from(dt.types || []);
  const hasFiles = types.includes('Files') || Array.from(dt.items || []).some((i) => i.kind === 'file');
  if (!hasFiles) return 'none';

  const fileItems = Array.from(dt.items || []).filter((i) => i.kind === 'file');
  if (fileItems.length === 0) return 'unknown';

  let sawAudio = false;
  let sawMidi = false;
  let sawUnknown = false;

  for (const item of fileItems) {
    const t = (item.type || '').toLowerCase();
    if (!t) {
      sawUnknown = true;
    } else if (isMidiMime(t)) {
      sawMidi = true;
    } else if (t.startsWith('audio/')) {
      sawAudio = true;
    } else {
      sawUnknown = true;
    }
  }

  if (sawMidi && !sawAudio) return 'midi';
  if (sawAudio && !sawMidi) return 'audio';
  if (sawUnknown) return 'unknown';
  return 'unknown';
}

/**
 * Classifies an actual dropped File using extension + MIME type.
 */
export function classifyDroppedFile(file: File): DroppedFileKind {
  const name = file.name || '';
  const mime = (file.type || '').toLowerCase();
  if (MIDI_EXT_RE.test(name) || isMidiMime(mime)) return 'midi';
  if (AUDIO_EXT_RE.test(name) || mime.startsWith('audio/')) return 'audio';
  return 'unsupported';
}

export interface ParsedMidiFile {
  name: string;
  notes: MidiNote[];
  durationBeats: number;
  bpm?: number;
  hasChannel10: boolean;
}

/**
 * Minimal, zero-dependency Standard MIDI File (SMF Format 0 & 1) parser.
 * Handles variable-length quantities, running status, Note On/Off pairing,
 * tempo meta events, track names, and SysEx skipping.
 */
export async function parseMidiFile(file: File): Promise<ParsedMidiFile> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  if (bytes.length < 14) {
    throw new Error('File is too small to be a valid MIDI file.');
  }

  const readAscii = (offset: number, len: number): string => {
    let s = '';
    for (let i = 0; i < len && offset + i < bytes.length; i++) {
      s += String.fromCharCode(bytes[offset + i]);
    }
    return s;
  };

  if (readAscii(0, 4) !== 'MThd') {
    throw new Error('Missing MThd header — not a Standard MIDI File.');
  }

  const headerLen = view.getUint32(4, false);
  const numTracks = view.getUint16(10, false);
  const division = view.getUint16(12, false);

  let ticksPerQuarter = 480;
  if ((division & 0x8000) === 0 && division > 0) {
    ticksPerQuarter = division;
  } else {
    // Basic SMPTE fallback (approximate ticks/beat at 120 BPM)
    const framesPerSec = 256 - ((division >> 8) & 0xff);
    const ticksPerFrame = division & 0xff;
    ticksPerQuarter = Math.max(1, Math.round(framesPerSec * ticksPerFrame * 0.5));
  }

  let offset = 8 + headerLen;
  const notes: MidiNote[] = [];
  let bpm: number | undefined;
  let firstTrackName: string | undefined;
  let sawCh10 = false;
  let sawMelodicCh = false;

  const readVarLen = (posRef: { pos: number }, end: number): number => {
    let value = 0;
    let count = 0;
    while (posRef.pos < end && count < 4) {
      const b = bytes[posRef.pos++];
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
      count++;
    }
    return value;
  };

  for (let t = 0; t < numTracks && offset + 8 <= bytes.length; t++) {
    const chunkId = readAscii(offset, 4);
    const chunkLen = view.getUint32(offset + 4, false);
    const chunkStart = offset + 8;
    const chunkEnd = Math.min(bytes.length, chunkStart + chunkLen);
    offset = chunkEnd;

    if (chunkId !== 'MTrk') continue;

    const posRef = { pos: chunkStart };
    let tick = 0;
    let runningStatus = 0;
    const active = new Map<string, Array<{ tick: number; velocity: number }>>();

    while (posRef.pos < chunkEnd) {
      const delta = readVarLen(posRef, chunkEnd);
      tick += delta;
      if (posRef.pos >= chunkEnd) break;

      let status = bytes[posRef.pos];
      if (status < 0x80) {
        if (runningStatus === 0) {
          posRef.pos++;
          continue;
        }
        status = runningStatus;
      } else {
        posRef.pos++;
        if (status < 0xf0) {
          runningStatus = status;
        }
      }

      if (status === 0xff) {
        // Meta event
        if (posRef.pos >= chunkEnd) break;
        const metaType = bytes[posRef.pos++];
        const metaLen = readVarLen(posRef, chunkEnd);
        const dataStart = posRef.pos;
        const dataEnd = Math.min(chunkEnd, dataStart + metaLen);

        if (metaType === 0x51 && dataEnd - dataStart >= 3 && bpm === undefined) {
          const mpqn =
            (bytes[dataStart] << 16) |
            (bytes[dataStart + 1] << 8) |
            bytes[dataStart + 2];
          if (mpqn > 0) {
            bpm = Math.max(40, Math.min(240, Math.round(60_000_000 / mpqn)));
          }
        } else if (metaType === 0x03 && !firstTrackName && dataEnd > dataStart) {
          const rawName = readAscii(dataStart, dataEnd - dataStart).trim();
          if (rawName) firstTrackName = rawName;
        } else if (metaType === 0x2f) {
          // End of track
          posRef.pos = chunkEnd;
          break;
        }

        posRef.pos = dataEnd;
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        // SysEx event
        const len = readVarLen(posRef, chunkEnd);
        posRef.pos = Math.min(chunkEnd, posRef.pos + len);
        runningStatus = 0;
        continue;
      }

      const cmd = status & 0xf0;
      const ch = status & 0x0f;

      if (cmd === 0xc0 || cmd === 0xd0) {
        // Program change / Channel aftertouch (1 data byte)
        posRef.pos = Math.min(chunkEnd, posRef.pos + 1);
        continue;
      }

      if (cmd === 0x80 || cmd === 0x90 || cmd === 0xa0 || cmd === 0xb0 || cmd === 0xe0) {
        if (posRef.pos + 1 >= chunkEnd) break;
        const data1 = bytes[posRef.pos++];
        const data2 = bytes[posRef.pos++];

        if (cmd === 0x90 && data2 > 0) {
          if (ch === 9) sawCh10 = true;
          else sawMelodicCh = true;
          const key = `${ch}:${data1}`;
          const stack = active.get(key) || [];
          stack.push({ tick, velocity: data2 });
          active.set(key, stack);
        } else if (cmd === 0x80 || (cmd === 0x90 && data2 === 0)) {
          const key = `${ch}:${data1}`;
          const stack = active.get(key);
          if (stack && stack.length > 0) {
            const started = stack.shift()!;
            const startBeat = started.tick / ticksPerQuarter;
            const durBeats = Math.max(0.0625, (tick - started.tick) / ticksPerQuarter);
            notes.push({
              id: uid('n'),
              pitch: Math.max(0, Math.min(127, data1)),
              startBeat,
              durationBeats: durBeats,
              velocity: Math.max(0.08, Math.min(1, started.velocity / 127)),
            });
          }
        }
        continue;
      }

      // Unknown system common/realtime byte — clear running status and continue
      if (status >= 0xf0 && status <= 0xf7) {
        runningStatus = 0;
      }
    }

    // Flush any hanging notes left open at end-of-track
    active.forEach((stack, key) => {
      const pitch = Number(key.split(':')[1]);
      for (const started of stack) {
        const startBeat = started.tick / ticksPerQuarter;
        const durBeats = Math.max(0.25, (tick - started.tick) / ticksPerQuarter);
        notes.push({
          id: uid('n'),
          pitch: Math.max(0, Math.min(127, pitch)),
          startBeat,
          durationBeats: durBeats,
          velocity: Math.max(0.08, Math.min(1, started.velocity / 127)),
        });
      }
    });
  }

  notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  const maxEnd = notes.reduce((acc, n) => Math.max(acc, n.startBeat + n.durationBeats), 0);
  const baseName = file.name.replace(/\.[^/.]+$/, '').trim() || firstTrackName || 'MIDI Clip';

  return {
    name: baseName,
    notes,
    durationBeats: Math.max(1, maxEnd),
    bpm,
    hasChannel10: sawCh10 && !sawMelodicCh,
  };
}
