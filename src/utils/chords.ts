import { ProjectData, ScaleId, TimelineClip, Track } from '../types/daw';
import { getKeyAtBeat, getScaleDefinition, isPitchInScale } from './theory';

const PERCUSSION_NAME_RE =
  /\b(drums?|drumkit|drum\s*kit|perc|percussion|kicks?|snares?|hats?|hi[\s-]?hats?|hh|oh|ch|claps?|rims?|rimshot|toms?|cymbals?|crash|rides?|shakers?|tamb|tambourine|congas?|bongos?|timbales?|cowbell|woodblock|tabla|djembe|cabasa|maracas?|guiro|triangle|clap|snap|beatbox|808\s*kit|909\s*kit|kit|foley|sfx|fx|riser|impact|sweep|noise)\b/i;

export function isPercussionName(name: string): boolean {
  return PERCUSSION_NAME_RE.test(name.trim());
}

export function isPercussionTrack(track: Pick<Track, 'type' | 'name' | 'instrument'>): boolean {
  if (track.type === 'drum') return true;
  if (track.instrument?.kind === 'drum-kit') return true;
  return isPercussionName(track.name);
}

export function isPercussionClip(clip: Pick<TimelineClip, 'type' | 'name'>): boolean {
  if (clip.type === 'drum') return true;
  return isPercussionName(clip.name);
}

export interface DetectedChord {
  id: string;
  startBeat: number;
  endBeat: number;
  root: number; // 0..11
  bass: number; // 0..11
  symbol: string; // e.g. "Fm9", "Dbmaj9", "Eb6", "C/E"
  qualityShort: string;
  qualityLabel: string;
  romanNumeral: string;
  pitchClasses: number[]; // sorted 0..11
  voicing: number[]; // MIDI pitches for auditioning
  confidence: number; // 0..1
  source: 'midi' | 'audio';
  inKey: boolean;
}

export type ChordSourceMode = 'all' | 'midi' | 'audio' | string; // string = specific trackId

interface ChordTemplate {
  short: string;
  label: string;
  intervals: number[];
  essential: number[]; // intervals strongly defining this chord quality
  specificity: number; // slight tie-breaker preferring natural voicings
  isMinor?: boolean;
  isDim?: boolean;
  isAug?: boolean;
}

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

// Keys that conventionally use flat accidentals
const FLAT_MAJOR_ROOTS = new Set([5, 10, 3, 8, 1, 6]); // F, Bb, Eb, Ab, Db, Gb
const FLAT_MINOR_ROOTS = new Set([2, 7, 0, 5, 10, 3, 8]); // Dm, Gm, Cm, Fm, Bbm, Ebm, Abm

export function prefersFlats(keyRoot: number, scale: ScaleId): boolean {
  const r = ((keyRoot % 12) + 12) % 12;
  if (scale === 'minor' || scale === 'harmonic-minor' || scale === 'dorian' || scale === 'pentatonic-minor') {
    return FLAT_MINOR_ROOTS.has(r);
  }
  return FLAT_MAJOR_ROOTS.has(r);
}

export function formatPitchClass(pc: number, useFlats: boolean): string {
  const idx = ((pc % 12) + 12) % 12;
  return useFlats ? FLAT_NAMES[idx] : SHARP_NAMES[idx];
}

const CHORD_TEMPLATES: ChordTemplate[] = [
  // Core triads
  { short: '', label: 'Major', intervals: [0, 4, 7], essential: [0, 4], specificity: 1.0 },
  { short: 'm', label: 'Minor', intervals: [0, 3, 7], essential: [0, 3], specificity: 1.0, isMinor: true },
  { short: 'dim', label: 'Diminished', intervals: [0, 3, 6], essential: [0, 3, 6], specificity: 0.94, isDim: true },
  { short: 'aug', label: 'Augmented', intervals: [0, 4, 8], essential: [0, 4, 8], specificity: 0.92, isAug: true },
  { short: 'sus4', label: 'Suspended 4th', intervals: [0, 5, 7], essential: [0, 5, 7], specificity: 0.88 },
  { short: 'sus2', label: 'Suspended 2nd', intervals: [0, 2, 7], essential: [0, 2, 7], specificity: 0.86 },

  // 6ths & 7ths
  { short: '6', label: 'Major 6th', intervals: [0, 4, 7, 9], essential: [0, 4, 9], specificity: 0.98 },
  { short: 'm6', label: 'Minor 6th', intervals: [0, 3, 7, 9], essential: [0, 3, 9], specificity: 0.95, isMinor: true },
  { short: 'maj7', label: 'Major 7th', intervals: [0, 4, 7, 11], essential: [0, 4, 11], specificity: 1.03 },
  { short: '7', label: 'Dominant 7th', intervals: [0, 4, 7, 10], essential: [0, 4, 10], specificity: 1.02 },
  { short: 'm7', label: 'Minor 7th', intervals: [0, 3, 7, 10], essential: [0, 3, 10], specificity: 1.03, isMinor: true },
  { short: 'mMaj7', label: 'Minor Major 7th', intervals: [0, 3, 7, 11], essential: [0, 3, 11], specificity: 0.92, isMinor: true },
  { short: 'm7b5', label: 'Half-Diminished 7th', intervals: [0, 3, 6, 10], essential: [0, 3, 6, 10], specificity: 0.96, isDim: true },
  { short: 'dim7', label: 'Diminished 7th', intervals: [0, 3, 6, 9], essential: [0, 3, 6, 9], specificity: 0.94, isDim: true },
  { short: '7sus4', label: '7th Suspended 4th', intervals: [0, 5, 7, 10], essential: [0, 5, 10], specificity: 0.9 },
  { short: 'aug7', label: 'Augmented 7th', intervals: [0, 4, 8, 10], essential: [0, 4, 8, 10], specificity: 0.88, isAug: true },

  // Extended / Added tone chords
  { short: 'maj9', label: 'Major 9th', intervals: [0, 2, 4, 7, 11], essential: [0, 2, 4, 11], specificity: 1.06 },
  { short: '9', label: 'Dominant 9th', intervals: [0, 2, 4, 7, 10], essential: [0, 2, 4, 10], specificity: 1.04 },
  { short: 'm9', label: 'Minor 9th', intervals: [0, 2, 3, 7, 10], essential: [0, 2, 3, 10], specificity: 1.06, isMinor: true },
  { short: '6/9', label: 'Major 6/9', intervals: [0, 2, 4, 7, 9], essential: [0, 2, 4, 9], specificity: 0.96 },
  { short: 'add9', label: 'Major Add 9', intervals: [0, 2, 4, 7], essential: [0, 2, 4, 7], specificity: 0.96 },
  { short: 'm(add9)', label: 'Minor Add 9', intervals: [0, 2, 3, 7], essential: [0, 2, 3, 7], specificity: 0.94, isMinor: true },
  { short: '11', label: 'Dominant 11th', intervals: [0, 2, 4, 5, 7, 10], essential: [0, 4, 5, 10], specificity: 0.9 },
  { short: 'm11', label: 'Minor 11th', intervals: [0, 2, 3, 5, 7, 10], essential: [0, 3, 5, 10], specificity: 0.92, isMinor: true },
];

const ROMAN_DEGREES = ['I', 'bII', 'II', 'bIII', 'III', 'IV', 'bV', 'V', 'bVI', 'VI', 'bVII', 'VII'];

export function getRomanNumeral(
  chordRoot: number,
  tpl: Pick<ChordTemplate, 'short' | 'isMinor' | 'isDim' | 'isAug'>,
  keyRoot: number,
  keyScale: ScaleId
): string {
  const rel = (((chordRoot - keyRoot) % 12) + 12) % 12;
  const base = ROMAN_DEGREES[rel];
  const isMinorKey =
    keyScale === 'minor' || keyScale === 'harmonic-minor' || keyScale === 'dorian' || keyScale === 'pentatonic-minor';
  // For minor keys, natural degree labels (e.g., bVI for Ab/Db in F min -> wait: rel=8 is bVI in major, VI in minor)
  let deg = base;
  if (isMinorKey) {
    const minorLabels = ['I', 'bII', 'II', 'bIII', 'III', 'IV', 'bV', 'V', 'bVI', 'VI', 'bVII', 'VII'];
    deg = minorLabels[rel];
  }
  const cased = tpl.isMinor || tpl.isDim ? deg.toLowerCase() : deg;
  const q = tpl.short;
  if (q === '' || q === 'm') return cased;
  if (q === 'dim') return `${cased}°`;
  if (q === 'dim7') return `${cased}°7`;
  if (q === 'm7b5') return `${cased}ø7`;
  if (q === 'aug') return `${cased}+`;
  if (q === 'm9') return `${cased}9`;
  if (q === 'm7') return `${cased}7`;
  if (q === 'm6') return `${cased}6`;
  if (q === 'm11') return `${cased}11`;
  if (q === 'm(add9)') return `${cased}(add9)`;
  if (q === 'mMaj7') return `${cased}Maj7`;
  return `${cased}${q}`;
}

export interface ChordMatch {
  root: number;
  bass: number;
  symbol: string;
  qualityShort: string;
  qualityLabel: string;
  romanNumeral: string;
  pitchClasses: number[];
  confidence: number;
  inKey: boolean;
}

/**
 * Identify the best chord symbol from a weighted 12-bin pitch class vector.
 */
export function identifyChordFromWeights(
  weights: number[],
  bassPc: number,
  keyRoot: number,
  keyScale: ScaleId,
  minActivePcs = 3
): ChordMatch | null {
  const maxW = Math.max(...weights);
  if (maxW <= 0.0001) return null;

  const totalW = weights.reduce((s, v) => s + v, 0);
  if (totalW <= 0.0001) return null;

  const activePcs: number[] = [];
  for (let pc = 0; pc < 12; pc++) {
    if (weights[pc] >= maxW * 0.26) {
      activePcs.push(pc);
    }
  }
  // Only identify full chords (at least 3 distinct pitch classes sounding together)
  if (activePcs.length < Math.max(3, minActivePcs)) {
    return null;
  }

  const useFlats = prefersFlats(keyRoot, keyScale);
  const scaleIntervals = new Set(getScaleDefinition(keyScale).intervals);
  let bestScore = -Infinity;
  let bestRoot = activePcs[0];
  let bestTpl: ChordTemplate = CHORD_TEMPLATES[0];
  let bestMatchedWeight = 0;

  for (let root = 0; root < 12; root++) {
    if (weights[root] < maxW * 0.14) continue;
    const isRootBass = root === bassPc;
    const rootIsDiatonic =
      keyScale === 'chromatic' || scaleIntervals.has(((root - keyRoot) % 12 + 12) % 12);

    for (const tpl of CHORD_TEMPLATES) {
      const tplSet = new Set(tpl.intervals);
      let matchedWeight = 0;
      let matchedCount = 0;
      let missingEssential = 0;
      let missingNonEssential = 0;

      for (const iv of tpl.intervals) {
        const pc = (root + iv) % 12;
        if (weights[pc] >= maxW * 0.22) {
          matchedWeight += weights[pc];
          matchedCount += 1;
        } else if (tpl.essential.includes(iv)) {
          missingEssential += 1;
        } else {
          missingNonEssential += 1;
        }
      }

      // Require all essential tones AND at least 3 distinct sounding chord tones
      if (missingEssential > 0 || matchedCount < 3) continue;

      const extraWeight = totalW - matchedWeight;
      const coverage = matchedWeight / totalW;

      // Balance chord tone coverage, bass root certainty, diatonic key context, and simplicity
      let score =
        coverage * 2.35 -
        (extraWeight / totalW) * 0.65 -
        missingNonEssential * 0.24 +
        tpl.specificity * 0.16;

      if (isRootBass) score += 0.34;
      if (rootIsDiatonic) score += 0.1;

      // Small preference for chords matching all active pitch classes exactly (e.g., Fm9 over Fm7)
      const activeInTpl = activePcs.filter((pc) => tplSet.has((pc - root + 12) % 12)).length;
      score += (activeInTpl / activePcs.length) * 0.42;
      if (activeInTpl === tpl.intervals.length && activeInTpl === activePcs.length) {
        score += 0.28;
      }

      // Diatonic chord tone bonus
      const diatonicBonus = tpl.intervals.every((iv) =>
        isPitchInScale((root + iv) % 12, keyRoot, keyScale)
      )
        ? 0.1
        : 0;
      score += diatonicBonus;

      if (score > bestScore) {
        bestScore = score;
        bestRoot = root;
        bestTpl = tpl;
        bestMatchedWeight = matchedWeight;
      }
    }
  }

  if (bestScore === -Infinity) return null;

  const confidence = Math.max(0.25, Math.min(1, bestMatchedWeight / totalW));
  const rootName = formatPitchClass(bestRoot, useFlats);
  const bassPresent = weights[bassPc] >= maxW * 0.25;
  const tplPcs = new Set(bestTpl.intervals.map((iv) => (bestRoot + iv) % 12));
  const showSlash = bassPresent && bassPc !== bestRoot && !tplPcs.has(bassPc);
  const symbol = showSlash
    ? `${rootName}${bestTpl.short}/${formatPitchClass(bassPc, useFlats)}`
    : bestRoot !== bassPc && bassPresent && bestTpl.intervals.length <= 3
    ? `${rootName}${bestTpl.short}/${formatPitchClass(bassPc, useFlats)}`
    : `${rootName}${bestTpl.short}`;

  const pitchClasses = [...new Set([...bestTpl.intervals.map((iv) => (bestRoot + iv) % 12)])].sort(
    (a, b) => a - b
  );
  const inKey = pitchClasses.every((pc) => isPitchInScale(pc, keyRoot, keyScale));

  return {
    root: bestRoot,
    bass: bassPc,
    symbol,
    qualityShort: bestTpl.short,
    qualityLabel: bestTpl.label,
    romanNumeral: getRomanNumeral(bestRoot, bestTpl, keyRoot, keyScale),
    pitchClasses,
    confidence,
    inKey,
  };
}

function buildDefaultVoicing(root: number, pitchClasses: number[], bassPc: number): number[] {
  const bassMidi = 48 + (((bassPc - 0) % 12) + 12) % 12; // C3..B3
  const notes = new Set<number>([bassMidi]);
  for (const pc of pitchClasses) {
    let m = 60 + (((pc - 0) % 12) + 12) % 12;
    if (m - bassMidi > 19) m -= 12;
    if (m <= bassMidi && pc !== bassPc) m += 12;
    if (pc === root && m < 60) m += 12;
    notes.add(m);
  }
  return [...notes].sort((a, b) => a - b);
}

interface AbsNote {
  pitch: number;
  startBeat: number;
  endBeat: number;
  velocity: number;
  isBassTrack: boolean;
}

/**
 * Analyze all unmuted MIDI tracks (or a single specified track) and return clean,
 * Pro Tools-style chord blocks spanning the arrangement.
 */
export function detectChordsFromProjectMidi(
  project: ProjectData,
  specificTrackId?: string
): DetectedChord[] {
  const notes: AbsNote[] = [];
  let maxEnd = 0;

  for (const tr of project.tracks) {
    if (tr.type !== 'midi' || isPercussionTrack(tr)) continue;
    if (specificTrackId ? tr.id !== specificTrackId : tr.muted) continue;
    const isBassTrack = tr.instrument.kind === 'bass-synth';
    for (const clip of tr.clips) {
      if (isPercussionClip(clip) || !clip.notes || clip.notes.length === 0) continue;
      // Heuristic: skip unlabeled MIDI clips made purely of ultra-short percussive trigger hits
      const avgDur =
        clip.notes.reduce((sum, n) => sum + (n.durationBeats || 0), 0) / clip.notes.length;
      const maxDur = clip.notes.reduce((m, n) => Math.max(m, n.durationBeats || 0), 0);
      if (clip.notes.length >= 6 && avgDur <= 0.24 && maxDur <= 0.32) continue;
      for (const n of clip.notes) {
        const s = clip.startBeat + n.startBeat;
        const e = Math.min(clip.startBeat + clip.durationBeats, s + n.durationBeats);
        if (e <= s + 0.02) continue;
        notes.push({
          pitch: n.pitch,
          startBeat: s,
          endBeat: e,
          velocity: Math.max(0.15, n.velocity || 0.7),
          isBassTrack,
        });
        if (e > maxEnd) maxEnd = e;
      }
    }
  }

  if (notes.length === 0 || maxEnd <= 0) return [];

  // Sort notes chronologically to find exact real chord attack onsets
  const sortedNotes = [...notes].sort((a, b) => a.startBeat - b.startBeat);

  // Cluster note-on events that occur together (strummed/rolled chords within 0.18 beats)
  interface OnsetCluster {
    startBeat: number; // exact earliest note onset in the cluster
    notes: AbsNote[];
    distinctPcs: Set<number>;
  }
  const clusters: OnsetCluster[] = [];
  const rollTolerance = 0.18;

  for (const n of sortedNotes) {
    const last = clusters[clusters.length - 1];
    if (last && n.startBeat - last.startBeat <= rollTolerance) {
      last.notes.push(n);
      last.distinctPcs.add(((n.pitch % 12) + 12) % 12);
    } else {
      const pcs = new Set<number>([((n.pitch % 12) + 12) % 12]);
      clusters.push({ startBeat: n.startBeat, notes: [n], distinctPcs: pcs });
    }
  }

  // Helper: count distinct active pitch classes overlapping [t, t + 0.08]
  const activeNotesAt = (t: number): AbsNote[] =>
    sortedNotes.filter((n) => n.startBeat <= t + 0.18 && n.endBeat > t + 0.04);

  // Keep only true harmonic chord-change onsets (never single melody notes or walk-up bass notes)
  const chordOnsets: OnsetCluster[] = [];
  for (const cl of clusters) {
    if (cl.distinctPcs.size >= 3) {
      // Clear full chord strike (3+ distinct pitch classes struck together/rolled)
      chordOnsets.push(cl);
    } else if (cl.distinctPcs.size >= 2) {
      // Re-voiced chord strike while another chord/bass tone is actively sustaining
      const active = activeNotesAt(cl.startBeat);
      const totalPcs = new Set(active.map((a) => ((a.pitch % 12) + 12) % 12));
      const nonBassHits = cl.notes.filter((n) => !n.isBassTrack).length;
      if (totalPcs.size >= 3 && nonBassHits >= 2) {
        chordOnsets.push(cl);
      }
    }
  }

  const rawSegments: DetectedChord[] = [];

  if (chordOnsets.length > 0) {
    // Primary path: exact onset-anchored segmentation (zero early switching, immune to passing melody/bass)
    for (let i = 0; i < chordOnsets.length; i++) {
      const onset = chordOnsets[i];
      const segStart = onset.startBeat;
      const nextStart = i + 1 < chordOnsets.length ? chordOnsets[i + 1].startBeat : maxEnd;
      const clusterMaxEnd = onset.notes.reduce((m, n) => Math.max(m, n.endBeat), segStart);
      const segEnd = Math.min(nextStart, Math.max(clusterMaxEnd, segStart + 0.25));
      if (segEnd <= segStart + 0.08) continue;

      const weights = new Array<number>(12).fill(0);
      const attackSet = new Set(onset.notes);
      const voicingSet = new Set<number>();
      let lowestPitch = 127;
      let lowestBassScore = -1;
      let bassPc = 0;

      for (const n of sortedNotes) {
        // Ignore tiny lingering release tails from a previous chord when a fresh chord strikes
        const ov = Math.min(segEnd, n.endBeat) - Math.max(segStart, n.startBeat);
        if (ov <= 0.04) continue;
        const isAttackNote = attackSet.has(n);
        if (!isAttackNote && n.startBeat < segStart - 0.15 && ov < 0.28) continue;

        const pc = ((n.pitch % 12) + 12) % 12;
        const registerWeight = n.pitch <= 55 ? 1.3 : n.pitch <= 70 ? 1.1 : 0.72;
        // Strongly prioritize notes attacked WITH this chord over later passing melody notes
        const startsInAttack = n.startBeat >= segStart - 0.04 && n.startBeat <= segStart + rollTolerance;
        const alignmentWeight = isAttackNote ? 1.65 : startsInAttack ? 1.35 : n.startBeat < segStart ? 0.9 : 0.35;
        const w = ov * n.velocity * registerWeight * alignmentWeight * (n.isBassTrack ? 1.15 : 1.0);
        weights[pc] += w;
        if (isAttackNote || startsInAttack) {
          voicingSet.add(n.pitch);
        }

        // Determine bass note specifically near the chord attack (ignore walk-up bass notes late in bar)
        if (isAttackNote || startsInAttack || (n.startBeat < segStart && ov >= 0.4)) {
          const bassScore = (128 - n.pitch) * 0.05 + (startsInAttack ? 1.0 : 0) + (n.isBassTrack ? 0.8 : 0);
          if (n.pitch < lowestPitch - 2 || (Math.abs(n.pitch - lowestPitch) <= 2 && bassScore > lowestBassScore)) {
            lowestPitch = n.pitch;
            lowestBassScore = bassScore;
            bassPc = pc;
          }
        }
      }

      // Snap chord boundary tightly to a clean beat only if within human roll tolerance (< 0.08 beat)
      const nearestBeat = Math.round(segStart);
      const displayStart = Math.abs(segStart - nearestBeat) <= 0.08 ? nearestBeat : segStart;
      const nearestEnd = Math.round(segEnd);
      const displayEnd =
        Math.abs(segEnd - nearestEnd) <= 0.08 && i + 1 < chordOnsets.length ? nearestEnd : segEnd;

      const key = getKeyAtBeat(project, displayStart + 0.05);
      const match = identifyChordFromWeights(weights, bassPc, key.root, key.scale, 3);
      if (!match) continue;

      const voicing = [...voicingSet].sort((a, b) => a - b).slice(0, 7);
      rawSegments.push({
        id: `chd_m_${i}`,
        startBeat: displayStart,
        endBeat: Math.max(displayStart + 0.25, displayEnd),
        root: match.root,
        bass: match.bass,
        symbol: match.symbol,
        qualityShort: match.qualityShort,
        qualityLabel: match.qualityLabel,
        romanNumeral: match.romanNumeral,
        pitchClasses: match.pitchClasses,
        voicing: voicing.length >= 3 ? voicing : buildDefaultVoicing(match.root, match.pitchClasses, match.bass),
        confidence: match.confidence,
        source: 'midi',
        inKey: match.inKey,
      });
    }

    return mergeAdjacentChords(rawSegments, 0.22);
  }

  // Fallback path for arpeggiated / running broken chords with no simultaneous 3-note onset cluster
  const step = 0.5;
  const totalSteps = Math.ceil(maxEnd / step);

  for (let i = 0; i < totalSteps; i++) {
    const winStart = i * step;
    const winEnd = winStart + step;
    const weights = new Array<number>(12).fill(0);
    let lowestPitch = 127;
    let lowestBassScore = -1;
    let bassPc = 0;
    const activeMidiSet = new Set<number>();
    let earliestNoteBeat = winEnd;
    let totalOverlap = 0;

    for (const n of sortedNotes) {
      const ov = Math.min(winEnd, n.endBeat) - Math.max(winStart, n.startBeat);
      if (ov <= 0.04) continue;
      if (n.startBeat >= winStart && n.startBeat < earliestNoteBeat) {
        earliestNoteBeat = n.startBeat;
      }
      const pc = ((n.pitch % 12) + 12) % 12;
      const registerWeight = n.pitch <= 55 ? 1.3 : n.pitch <= 70 ? 1.1 : 0.78;
      const w = ov * n.velocity * registerWeight * (n.isBassTrack ? 1.25 : 1.0);
      weights[pc] += w;
      totalOverlap += ov;
      activeMidiSet.add(n.pitch);

      const bassScore = (128 - n.pitch) * 0.04 + ov * 0.6 + (n.isBassTrack ? 1.2 : 0);
      if (n.pitch < lowestPitch - 2 || (Math.abs(n.pitch - lowestPitch) <= 2 && bassScore > lowestBassScore)) {
        lowestPitch = n.pitch;
        lowestBassScore = bassScore;
        bassPc = pc;
      }
    }

    const activePcSet = new Set<number>();
    activeMidiSet.forEach((p) => activePcSet.add(((p % 12) + 12) % 12));
    if (totalOverlap < 0.14 || activePcSet.size < 3) continue;

    // Anchor start precisely to the earliest note onset inside the window instead of shifting early
    const segStart = earliestNoteBeat < winEnd ? Math.max(winStart, earliestNoteBeat) : winStart;
    const key = getKeyAtBeat(project, segStart + 0.05);
    const match = identifyChordFromWeights(weights, bassPc, key.root, key.scale, 3);
    if (!match) continue;

    const voicing = [...activeMidiSet].sort((a, b) => a - b).slice(0, 7);
    rawSegments.push({
      id: `chd_m_${i}`,
      startBeat: segStart,
      endBeat: winEnd,
      root: match.root,
      bass: match.bass,
      symbol: match.symbol,
      qualityShort: match.qualityShort,
      qualityLabel: match.qualityLabel,
      romanNumeral: match.romanNumeral,
      pitchClasses: match.pitchClasses,
      voicing: voicing.length >= 3 ? voicing : buildDefaultVoicing(match.root, match.pitchClasses, match.bass),
      confidence: match.confidence,
      source: 'midi',
      inKey: match.inKey,
    });
  }

  return mergeAdjacentChords(rawSegments, 0.25);
}

/**
 * Pure-TypeScript Goertzel chromagram analyzer for recorded/imported AudioBuffers.
 * Extracts harmonic pitch-class energy across C2..B5 and matches chord templates.
 */
export function detectChordsFromAudioBuffer(
  buffer: AudioBuffer,
  clipStartBeat: number,
  clipDurationBeats: number,
  audioOffsetSec: number,
  bpm: number,
  project: ProjectData,
  clipKey: string
): DetectedChord[] {
  const sr = buffer.sampleRate;
  const chCount = buffer.numberOfChannels;
  const ch0 = buffer.getChannelData(0);
  const ch1 = chCount > 1 ? buffer.getChannelData(1) : null;
  const secPerBeat = 60 / Math.max(30, bpm);

  // Adaptive window size with tighter onset tracking on standard-length recordings
  const rawBeatStep = clipDurationBeats > 192 ? 2 : clipDurationBeats > 96 ? 1 : 0.5;
  const winSec = Math.min(0.42, Math.max(0.16, rawBeatStep * secPerBeat * 0.8));
  // Downsample analysis rate by integer stride to ~5512 Hz (plenty for C2..B5)
  const stride = Math.max(1, Math.floor(sr / 5512));
  const effSr = sr / stride;
  const frameLen = Math.min(2048, Math.max(512, Math.floor(winSec * effSr)));

  // Precompute Hann window & Goertzel coefficients for MIDI 36..83 (C2..B5)
  const hann = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameLen - 1));
  }

  const bins: { pc: number; coeff: number; weight: number }[] = [];
  for (let midi = 36; midi <= 83; midi++) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    if (freq >= effSr * 0.45) continue;
    const omega = (2 * Math.PI * freq) / effSr;
    const coeff = 2 * Math.cos(omega);
    // Favor midrange fundamentals (C3..G5) where chords live
    const weight = midi < 48 ? 0.92 : midi <= 72 ? 1.0 : 0.72;
    bins.push({ pc: midi % 12, coeff, weight });
  }

  const results: DetectedChord[] = [];
  const totalSteps = Math.max(1, Math.floor(clipDurationBeats / rawBeatStep));
  const frame = new Float32Array(frameLen);
  let nonSilentFrames = 0;
  let tonalFrames = 0;
  let prevRms = 0;
  let activeSymbol: string | null = null;
  let pendingCandidate: { chord: DetectedChord; count: number } | null = null;

  for (let s = 0; s < totalSteps; s++) {
    const beatStart = clipStartBeat + s * rawBeatStep;
    const beatEnd = Math.min(clipStartBeat + clipDurationBeats, beatStart + rawBeatStep);
    const sampleStart = Math.floor((audioOffsetSec + s * rawBeatStep * secPerBeat) * sr);
    if (sampleStart >= buffer.length - frameLen) break;

    let energy = 0;
    let peakAbs = 0;
    let zeroCrossings = 0;
    let prevSample = 0;
    for (let i = 0; i < frameLen; i++) {
      const idx = sampleStart + i * stride;
      const sample = idx < buffer.length ? (ch1 ? (ch0[idx] + ch1[idx]) * 0.5 : ch0[idx]) : 0;
      const absS = Math.abs(sample);
      if (absS > peakAbs) peakAbs = absS;
      if (i > 0 && ((sample >= 0 && prevSample < 0) || (sample < 0 && prevSample >= 0))) {
        zeroCrossings += 1;
      }
      prevSample = sample;
      const w = sample * hann[i];
      frame[i] = w;
      energy += w * w;
    }
    const rms = Math.sqrt(energy / frameLen);
    if (rms < 0.014) {
      prevRms = rms;
      activeSymbol = null;
      pendingCandidate = null;
      continue; // skip silence / room floor
    }
    nonSilentFrames += 1;

    // Reject broadband noisy percussion (hi-hats, shakers, snares, claps) and sharp drum transients
    const zcr = zeroCrossings / frameLen;
    const crest = peakAbs / Math.max(0.0001, rms);
    if (zcr > 0.28 || crest > 6.5) {
      prevRms = rms;
      continue;
    }

    const chroma = new Array<number>(12).fill(0);
    let bassEnergyMax = 0;
    let bassPc = 0;

    for (let b = 0; b < bins.length; b++) {
      const { pc, coeff, weight } = bins[b];
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < frameLen; i++) {
        s0 = frame[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
      const mag = Math.sqrt(power) * weight;
      chroma[pc] += mag;
      // Track lowest strong octave energy for slash bass detection
      if (b < 24 && mag > bassEnergyMax) {
        bassEnergyMax = mag;
        bassPc = pc;
      }
    }

    // Spectral flatness across the 12 chroma bins: drums/noise smear flatly, chords peak sharply
    const meanChroma = chroma.reduce((sum, v) => sum + v, 0) / 12;
    if (meanChroma <= 0.0001) {
      prevRms = rms;
      continue;
    }
    const logMean =
      Math.exp(chroma.reduce((sum, v) => sum + Math.log(Math.max(1e-6, v)), 0) / 12);
    const flatness = logMean / meanChroma;
    if (flatness > 0.72) {
      prevRms = rms;
      continue;
    }
    tonalFrames += 1;

    const isEnergyOnset = prevRms > 0 && rms >= prevRms * 1.18;
    prevRms = rms;

    const key = getKeyAtBeat(project, beatStart + rawBeatStep * 0.25);
    const match = identifyChordFromWeights(chroma, bassPc, key.root, key.scale, 3);
    if (!match || match.confidence < 0.5) continue;

    const candidate: DetectedChord = {
      id: `chd_a_${clipKey}_${s}`,
      startBeat: beatStart,
      endBeat: beatEnd,
      root: match.root,
      bass: match.bass,
      symbol: match.symbol,
      qualityShort: match.qualityShort,
      qualityLabel: match.qualityLabel,
      romanNumeral: match.romanNumeral,
      pitchClasses: match.pitchClasses,
      voicing: buildDefaultVoicing(match.root, match.pitchClasses, match.bass),
      confidence: match.confidence,
      source: 'audio',
      inKey: match.inKey,
    };

    // Hysteresis: never switch early on a decay/reverb frame — confirm with an energy onset OR 2 steady frames
    if (!activeSymbol || candidate.symbol === activeSymbol || isEnergyOnset) {
      activeSymbol = candidate.symbol;
      pendingCandidate = null;
      results.push(candidate);
    } else if (pendingCandidate && pendingCandidate.chord.symbol === candidate.symbol) {
      // Confirmed across 2 consecutive frames: commit starting at the onset frame of the new chord
      activeSymbol = candidate.symbol;
      results.push({ ...pendingCandidate.chord, endBeat: candidate.endBeat });
      pendingCandidate = null;
    } else {
      pendingCandidate = { chord: candidate, count: 1 };
      // Hold previous chord smoothly until the change is confirmed
      if (results.length > 0) {
        results[results.length - 1].endBeat = beatEnd;
      }
    }
  }

  // If an unlabeled audio clip is overwhelmingly percussive/non-tonal, ignore stray resonant hits
  if (nonSilentFrames >= 4 && tonalFrames / nonSilentFrames < 0.25) {
    return [];
  }

  return mergeAdjacentChords(results, rawBeatStep);
}

/**
 * Merge consecutive identical chords and bridge short gaps so the chord track stays clean & readable.
 */
function mergeAdjacentChords(chords: DetectedChord[], maxGapBridge: number): DetectedChord[] {
  if (chords.length === 0) return [];
  const sorted = [...chords].sort((a, b) => a.startBeat - b.startBeat);
  const out: DetectedChord[] = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = out[out.length - 1];
    const gap = cur.startBeat - prev.endBeat;
    if (cur.symbol === prev.symbol && gap <= maxGapBridge + 0.01) {
      prev.endBeat = Math.max(prev.endBeat, cur.endBeat);
      prev.confidence = Math.max(prev.confidence, cur.confidence);
      if (cur.voicing.length > prev.voicing.length) {
        prev.voicing = cur.voicing;
      }
    } else {
      // Only snap minuscule gaps (< 0.12 beat); never stretch a chord across audible silence or shift starts
      if (gap > 0 && gap <= Math.min(0.12, maxGapBridge)) {
        prev.endBeat = cur.startBeat;
      }
      out.push({ ...cur });
    }
  }

  // Recompute clean IDs
  return out.map((c, idx) => ({ ...c, id: `${c.source}_${idx}_${Math.round(c.startBeat * 10)}` }));
}

/**
 * Combine MIDI chords (exact) with Audio chords (chromagram fallback where MIDI is silent).
 */
export function mergeMidiAndAudioChords(
  midiChords: DetectedChord[],
  audioChords: DetectedChord[]
): DetectedChord[] {
  if (audioChords.length === 0) return midiChords;
  if (midiChords.length === 0) return audioChords;
  const combined: DetectedChord[] = [...midiChords];
  for (const ac of audioChords) {
    const overlapsMidi = midiChords.some(
      (mc) => mc.startBeat < ac.endBeat - 0.15 && mc.endBeat > ac.startBeat + 0.15
    );
    if (!overlapsMidi) {
      combined.push(ac);
    }
  }
  return mergeAdjacentChords(combined, 0.5);
}

/**
 * Return the chord currently sounding at a given beat (or null).
 */
export function getChordAtBeat(chords: DetectedChord[], beat: number): DetectedChord | null {
  for (const c of chords) {
    if (beat >= c.startBeat - 0.001 && beat < c.endBeat - 0.001) {
      return c;
    }
  }
  return null;
}
