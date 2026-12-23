import JSZip from 'jszip';
import {
  AutomationLane,
  AutomationParamId,
  KeyChangeMarker,
  MidiNote,
  ProjectData,
  ScaleId,
  TimelineClip,
  TRACK_COLORS,
  Track,
  TrackType,
} from '../types/daw';
import {
  createDefaultEffects,
  createDefaultMasterEffects,
  createDefaultSendBuses,
  createDefaultTrackSends,
  getDefaultInstrument,
} from '../data/presets';
import { NOTE_NAMES, uid } from './music';
import { formatKeyName, getSortedKeyChanges, normToAutoValue, autoValueToNorm, SCALE_DEFINITIONS } from './theory';
import { loadAudioBlob, saveAudioBlob } from './storage';
import { audioEngine } from '../audio/engine';

function escXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function mapAutoParamToDawProjectTarget(trackId: string, param: AutomationParamId): { parameter: string; unit: string } {
  switch (param) {
    case 'volume':
      return { parameter: `${trackId}_vol`, unit: 'linear' };
    case 'pan':
      return { parameter: `${trackId}_pan`, unit: 'normalized' };
    case 'cutoff':
      return { parameter: `${trackId}_filter_cutoff`, unit: 'hertz' };
    case 'reverbSend':
      return { parameter: `${trackId}_send_rev`, unit: 'linear' };
    case 'delaySend':
      return { parameter: `${trackId}_send_dly`, unit: 'linear' };
    default:
      return { parameter: `${trackId}_param_${param}`, unit: 'normalized' };
  }
}

function inferAutoParamFromTarget(paramAttr: string): AutomationParamId {
  const markerIdx = paramAttr.indexOf('_param_');
  if (markerIdx >= 0) {
    return paramAttr.slice(markerIdx + '_param_'.length) as AutomationParamId;
  }
  const low = paramAttr.toLowerCase();
  if (low.includes('pan')) return 'pan';
  if (low.includes('cutoff') || low.includes('filter')) return 'cutoff';
  if (low.includes('rev')) return 'reverbSend';
  if (low.includes('dly') || low.includes('delay')) return 'delaySend';
  return 'volume';
}

function parseKeyLabel(label: string): { root: number; scale: ScaleId } | null {
  const m = label.match(/(?:Key:\s*)?([A-G][#b]?)\s+([A-Za-z ]+)/i);
  if (!m) return null;
  let noteToken = m[1].toUpperCase();
  const enharmonic: Record<string, string> = {
    DB: 'C#',
    EB: 'D#',
    GB: 'F#',
    AB: 'G#',
    BB: 'A#',
  };
  if (enharmonic[noteToken]) noteToken = enharmonic[noteToken];
  const root = NOTE_NAMES.indexOf(noteToken);
  if (root < 0) return null;
  const scaleRaw = m[2].trim().toLowerCase();
  const match =
    SCALE_DEFINITIONS.find(
      (s) =>
        s.id === scaleRaw ||
        s.label.toLowerCase() === scaleRaw ||
        s.short.toLowerCase() === scaleRaw ||
        (scaleRaw.startsWith('min') && s.id === 'minor') ||
        (scaleRaw.startsWith('maj') && s.id === 'major')
    ) || SCALE_DEFINITIONS[1];
  return { root, scale: match.id };
}

function buildMetadataXml(project: ProjectData): string {
  const baseKey = formatKeyName(project.keyRoot ?? 0, project.scaleId ?? 'major');
  const changes = getSortedKeyChanges(project).length;
  const comment = `Created in Hexa · Key: ${baseKey}${changes > 0 ? ` (${changes} key change${changes === 1 ? '' : 's'})` : ''}`;
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<MetaData>',
    `  <Title>${escXml(project.name)}</Title>`,
    `  <Comment>${escXml(comment)}</Comment>`,
    '</MetaData>',
    '',
  ].join('\n');
}

function buildProjectXml(
  project: ProjectData,
  audioPathMap: Map<string, string>
): string {
  const [tsNum, tsDen] = project.timeSignature;
  const baseKey = formatKeyName(project.keyRoot ?? 0, project.scaleId ?? 'major');
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Project version="1.0">',
    '  <Application name="Hexa" version="1.0"/>',
    '  <Transport>',
    `    <Tempo id="tempo_1" unit="bpm" value="${project.bpm.toFixed(2)}" name="Tempo"/>`,
    `    <TimeSignature id="ts_1" numerator="${tsNum}" denominator="${tsDen}" name="Time Signature"/>`,
    '  </Transport>',
    '  <Structure>',
  ];

  // Track structure & channels
  project.tracks.forEach((tr) => {
    const contentType = tr.type === 'audio' ? 'audio' : 'notes';
    const chCount = (tr.channelMode ?? (tr.type === 'audio' ? 'mono' : 'stereo')) === 'mono' ? 1 : 2;
    lines.push(
      `    <Track id="${escXml(tr.id)}" name="${escXml(tr.name)}" contentType="${contentType}" loaded="true" color="${escXml(tr.color)}">`
    );
    lines.push(
      `      <Channel id="ch_${escXml(tr.id)}" role="regular" audioChannels="${chCount}" destination="ch_master" solo="${tr.solo ? 'true' : 'false'}">`
    );
    lines.push(
      `        <Mute id="${escXml(tr.id)}_mute" value="${tr.muted ? 'true' : 'false'}" name="Mute"/>`
    );
    lines.push(
      `        <Pan id="${escXml(tr.id)}_pan" unit="normalized" value="${((tr.pan + 1) * 0.5).toFixed(4)}" min="0" max="1" name="Pan"/>`
    );
    lines.push(
      `        <Volume id="${escXml(tr.id)}_vol" unit="linear" value="${tr.volume.toFixed(4)}" min="0" max="1.25" name="Volume"/>`
    );
    if (tr.sends?.reverb) {
      lines.push('        <Sends>');
      lines.push(
        `          <Send id="${escXml(tr.id)}_send_rev" type="post" destination="ch_ret_reverb">`
      );
      lines.push(
        `            <Volume id="${escXml(tr.id)}_send_rev_vol" unit="linear" value="${(tr.sends.reverb.enabled ? tr.sends.reverb.amount : 0).toFixed(4)}" min="0" max="1"/>`
      );
      lines.push('          </Send>');
      if (tr.sends.delay) {
        lines.push(
          `          <Send id="${escXml(tr.id)}_send_dly" type="post" destination="ch_ret_delay">`
        );
        lines.push(
          `            <Volume id="${escXml(tr.id)}_send_dly_vol" unit="linear" value="${(tr.sends.delay.enabled ? tr.sends.delay.amount : 0).toFixed(4)}" min="0" max="1"/>`
        );
        lines.push('          </Send>');
      }
      lines.push('        </Sends>');
    }
    lines.push('      </Channel>');
    lines.push('    </Track>');
  });

  // Return channels & master bus
  const sends = project.sends ?? createDefaultSendBuses();
  lines.push(
    `    <Channel id="ch_ret_reverb" role="effect" audioChannels="2" destination="ch_master" name="Reverb Return">`
  );
  lines.push(
    `      <Volume id="ret_rev_vol" unit="linear" value="${(sends.reverb.enabled ? sends.reverb.level : 0).toFixed(4)}" min="0" max="1.25"/>`
  );
  lines.push('    </Channel>');
  lines.push(
    `    <Channel id="ch_ret_delay" role="effect" audioChannels="1" destination="ch_master" name="Delay Return">`
  );
  lines.push(
    `      <Volume id="ret_dly_vol" unit="linear" value="${(sends.delay.enabled ? sends.delay.level : 0).toFixed(4)}" min="0" max="1.25"/>`
  );
  lines.push('    </Channel>');
  lines.push(`    <Channel id="ch_master" role="master" audioChannels="2" name="Master">`);
  lines.push(
    `      <Volume id="master_vol" unit="linear" value="${project.master.volume.toFixed(4)}" min="0" max="1.25"/>`
  );
  lines.push('    </Channel>');
  lines.push('  </Structure>');

  // Arrangement with markers, clips, notes, audio, and automation points
  lines.push('  <Arrangement id="arr_1">');
  lines.push(`    <TimeSignatureAutomation id="tsa_1" parameter="ts_1">`);
  lines.push(`      <TimeSignaturePoint time="0" numerator="${tsNum}" denominator="${tsDen}"/>`);
  lines.push('    </TimeSignatureAutomation>');
  lines.push(`    <TempoAutomation id="ta_1" parameter="tempo_1">`);
  lines.push(`      <RealPoint time="0" value="${project.bpm.toFixed(2)}" interpolation="hold"/>`);
  lines.push('    </TempoAutomation>');

  // Base key + mid-song key change markers
  lines.push('    <Markers id="markers_1">');
  lines.push(`      <Marker time="0" name="Key: ${escXml(baseKey)}" color="#32a8c2"/>`);
  getSortedKeyChanges(project).forEach((kc) => {
    const label = `Key: ${formatKeyName(kc.root, kc.scale)}`;
    lines.push(
      `      <Marker time="${kc.beat.toFixed(4)}" name="${escXml(label)}" color="#8b7be8"/>`
    );
  });
  lines.push('    </Markers>');

  lines.push('    <Lanes id="lanes_1" timeUnit="beats">');
  project.tracks.forEach((tr) => {
    lines.push(`      <Lanes id="lanes_${escXml(tr.id)}" track="${escXml(tr.id)}" timeUnit="beats">`);
    lines.push('        <Clips>');
    tr.clips.forEach((clip) => {
      lines.push(
        `          <Clip id="${escXml(clip.id)}" time="${clip.startBeat.toFixed(4)}" duration="${clip.durationBeats.toFixed(4)}" name="${escXml(clip.name)}" contentTimeUnit="beats">`
      );
      if (clip.type === 'audio' && clip.audioId) {
        const relPath = audioPathMap.get(clip.audioId);
        if (relPath) {
          lines.push(
            `            <Audio algorithm="raw" channels="${tr.channelMode === 'mono' ? 1 : 2}" sampleRate="44100" duration="${(clip.audioDurationSec || 0).toFixed(4)}">`
          );
          lines.push(`              <File path="${escXml(relPath)}" external="false"/>`);
          lines.push('            </Audio>');
        }
      } else if (clip.notes && clip.notes.length > 0) {
        lines.push('            <Notes>');
        clip.notes.forEach((n) => {
          lines.push(
            `              <Note time="${n.startBeat.toFixed(4)}" duration="${n.durationBeats.toFixed(4)}" key="${Math.round(n.pitch)}" vel="${Math.max(0, Math.min(1, n.velocity)).toFixed(4)}"/>`
          );
        });
        lines.push('            </Notes>');
      }
      lines.push('          </Clip>');
    });
    lines.push('        </Clips>');

    // Track automation lanes (<Points>)
    (tr.automation || []).forEach((lane) => {
      if (!lane.points || lane.points.length === 0) return;
      const target = mapAutoParamToDawProjectTarget(tr.id, lane.param);
      lines.push(
        `        <Points id="${escXml(lane.id)}" unit="${target.unit}" timeUnit="beats">`
      );
      lines.push(`          <Target parameter="${escXml(target.parameter)}"/>`);
      [...lane.points]
        .sort((a, b) => a.beat - b.beat)
        .forEach((pt) => {
          const val = normToAutoValue(lane.param, pt.value);
          lines.push(
            `          <RealPoint time="${pt.beat.toFixed(4)}" value="${val.toFixed(5)}" interpolation="linear"/>`
          );
        });
      lines.push('        </Points>');
    });

    lines.push('      </Lanes>');
  });
  lines.push('    </Lanes>');
  lines.push('  </Arrangement>');
  lines.push('</Project>');
  lines.push('');

  return lines.join('\n');
}

export async function exportDawProjectBlob(project: ProjectData): Promise<Blob> {
  const zip = new JSZip();
  const audioPathMap = new Map<string, string>();
  const audioMeta: Record<string, string> = {};

  // Gather referenced audio assets into audio/*.wav (or original blob)
  const uniqueAudioIds = new Set<string>();
  project.tracks.forEach((tr) => {
    tr.clips.forEach((c) => {
      if (c.type === 'audio' && c.audioId) uniqueAudioIds.add(c.audioId);
    });
  });

  for (const audioId of uniqueAudioIds) {
    const safeId = audioId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const wavBlob = audioEngine.getAudioBlobForExport(audioId);
    if (wavBlob) {
      const path = `audio/${safeId}.wav`;
      zip.file(path, wavBlob);
      audioPathMap.set(audioId, path);
      audioMeta[audioId] = path;
      continue;
    }
    const stored = await loadAudioBlob(audioId);
    if (stored) {
      const ext = stored.type.includes('webm')
        ? 'webm'
        : stored.type.includes('mp4')
        ? 'm4a'
        : stored.type.includes('ogg')
        ? 'ogg'
        : 'wav';
      const path = `audio/${safeId}.${ext}`;
      zip.file(path, stored);
      audioPathMap.set(audioId, path);
      audioMeta[audioId] = path;
    }
  }

  zip.file('metadata.xml', buildMetadataXml(project));
  zip.file('project.xml', buildProjectXml(project, audioPathMap));

  // Lossless Hexa companion state inside the container for exact preset/FX/automation round-tripping
  zip.file(
    'hexa/session.json',
    JSON.stringify({ format: 'hexa-dawproject-companion', version: 1, project, audioMeta }, null, 2)
  );

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

function normalizeProject(parsed: ProjectData): ProjectData {
  return {
    ...parsed,
    keyRoot: typeof parsed.keyRoot === 'number' ? parsed.keyRoot : 0,
    scaleId: parsed.scaleId ?? 'major',
    keyChanges: Array.isArray(parsed.keyChanges) ? parsed.keyChanges : [],
    sends: {
      reverb: parsed.sends?.reverb ?? createDefaultSendBuses().reverb,
      delay: parsed.sends?.delay ?? createDefaultSendBuses().delay,
    },
    tracks: (parsed.tracks || []).map((tr) => ({
      ...tr,
      channelMode: tr.channelMode ?? (tr.type === 'audio' ? 'mono' : 'stereo'),
      sends: {
        reverb: tr.sends?.reverb ?? createDefaultTrackSends().reverb,
        delay: tr.sends?.delay ?? createDefaultTrackSends().delay,
      },
      automation: Array.isArray(tr.automation) ? tr.automation : [],
    })),
  };
}

function parseProjectXmlToHexa(
  xmlText: string,
  metadataTitle: string | null,
  audioIdByPath: Map<string, { audioId: string; durationSec: number; peaks: number[] }>
): ProjectData {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');

  const tempoEl = doc.querySelector('Transport > Tempo');
  const bpm = Math.max(40, Math.min(240, Number(tempoEl?.getAttribute('value')) || 120));

  const tsEl = doc.querySelector('Transport > TimeSignature');
  const tsNum = Number(tsEl?.getAttribute('numerator')) || 4;
  const tsDen = Number(tsEl?.getAttribute('denominator')) || 4;

  const masterVolEl = doc.querySelector('Structure > Channel[role="master"] > Volume');
  const masterVol = masterVolEl ? Number(masterVolEl.getAttribute('value')) : 0.88;

  // Parse key signature & mid-song key changes from <Markers>
  let keyRoot = 0;
  let scaleId: ScaleId = 'major';
  const keyChanges: KeyChangeMarker[] = [];
  doc.querySelectorAll('Arrangement > Markers > Marker').forEach((m) => {
    const time = Math.max(0, Number(m.getAttribute('time')) || 0);
    const name = m.getAttribute('name') || '';
    const parsedKey = parseKeyLabel(name);
    if (!parsedKey) return;
    if (time <= 0.01) {
      keyRoot = parsedKey.root;
      scaleId = parsedKey.scale;
    } else {
      keyChanges.push({
        id: uid('kc'),
        beat: time,
        root: parsedKey.root,
        scale: parsedKey.scale,
      });
    }
  });

  // Parse tracks from <Structure>
  const tracks: Track[] = [];
  const trackMap = new Map<string, Track>();
  doc.querySelectorAll('Structure > Track').forEach((tEl, idx) => {
    const id = tEl.getAttribute('id') || uid('trk');
    const name = tEl.getAttribute('name') || `Track ${idx + 1}`;
    const contentType = (tEl.getAttribute('contentType') || 'notes').toLowerCase();
    const type: TrackType =
      contentType.includes('audio') ? 'audio' : name.toLowerCase().includes('drum') ? 'drum' : 'midi';
    const color = tEl.getAttribute('color') || TRACK_COLORS[idx % TRACK_COLORS.length];

    const chEl = tEl.querySelector('Channel');
    const volEl = chEl?.querySelector('Volume');
    const panEl = chEl?.querySelector('Pan');
    const muteEl = chEl?.querySelector('Mute');
    const volume = volEl ? Math.max(0, Math.min(1.25, Number(volEl.getAttribute('value')) || 0.8)) : 0.8;
    const panRaw = panEl ? Number(panEl.getAttribute('value')) : 0.5;
    const pan = Number.isFinite(panRaw) ? Math.max(-1, Math.min(1, panRaw * 2 - 1)) : 0;
    const muted = muteEl?.getAttribute('value') === 'true';
    const solo = chEl?.getAttribute('solo') === 'true';

    const tr: Track = {
      id,
      name,
      type,
      channelMode: type === 'audio' ? 'mono' : 'stereo',
      color,
      volume,
      pan,
      muted,
      solo,
      armed: false,
      monitor: false,
      instrument: getDefaultInstrument(type === 'drum' ? 'drum-kit' : 'poly-synth'),
      effects: createDefaultEffects(),
      sends: createDefaultTrackSends(),
      automation: [],
      clips: [],
    };
    tracks.push(tr);
    trackMap.set(id, tr);
  });

  // Parse clips & automation <Points> from <Arrangement>
  let furthestEnd = 16;
  doc.querySelectorAll('Arrangement > Lanes > Lanes').forEach((laneGroup) => {
    const tid = laneGroup.getAttribute('track') || '';
    const tr = trackMap.get(tid);
    if (!tr) return;

    laneGroup.querySelectorAll(':scope > Clips > Clip').forEach((cEl) => {
      const startBeat = Math.max(0, Number(cEl.getAttribute('time')) || 0);
      const durationBeats = Math.max(0.25, Number(cEl.getAttribute('duration')) || tsNum);
      furthestEnd = Math.max(furthestEnd, startBeat + durationBeats);
      const name = cEl.getAttribute('name') || 'Clip';
      const audioFileEl = cEl.querySelector('Audio > File');

      if (audioFileEl) {
        const path = audioFileEl.getAttribute('path') || '';
        const info = audioIdByPath.get(path);
        const clip: TimelineClip = {
          id: cEl.getAttribute('id') || uid('clip'),
          trackId: tr.id,
          name,
          type: 'audio',
          startBeat,
          durationBeats,
          audioId: info?.audioId,
          audioOffsetSec: 0,
          audioDurationSec: info?.durationSec ?? (durationBeats * 60) / bpm,
          peaks: info?.peaks ?? [],
          gain: 1,
        };
        tr.clips.push(clip);
        return;
      }

      const notes: MidiNote[] = [];
      cEl.querySelectorAll('Notes > Note').forEach((nEl) => {
        notes.push({
          id: uid('n'),
          pitch: Math.max(24, Math.min(108, Math.round(Number(nEl.getAttribute('key')) || 60))),
          startBeat: Math.max(0, Number(nEl.getAttribute('time')) || 0),
          durationBeats: Math.max(0.05, Number(nEl.getAttribute('duration')) || 0.25),
          velocity: Math.max(0.05, Math.min(1, Number(nEl.getAttribute('vel')) || 0.8)),
        });
      });

      tr.clips.push({
        id: cEl.getAttribute('id') || uid('clip'),
        trackId: tr.id,
        name,
        type: tr.type === 'drum' ? 'drum' : 'midi',
        startBeat,
        durationBeats,
        notes,
      });
    });

    laneGroup.querySelectorAll(':scope > Points').forEach((ptsEl) => {
      const targetParam = ptsEl.querySelector('Target')?.getAttribute('parameter') || 'volume';
      const param = inferAutoParamFromTarget(targetParam);
      const points = Array.from(ptsEl.querySelectorAll('RealPoint'))
        .map((pEl) => {
          const beat = Math.max(0, Number(pEl.getAttribute('time')) || 0);
          const rawVal = Number(pEl.getAttribute('value'));
          return {
            id: uid('ap'),
            beat,
            value: Number.isFinite(rawVal) ? autoValueToNorm(param, rawVal) : 0.5,
          };
        })
        .sort((a, b) => a.beat - b.beat);

      if (points.length > 0) {
        const lane: AutomationLane = {
          id: ptsEl.getAttribute('id') || uid('auto'),
          param,
          enabled: true,
          points,
        };
        tr.automation = [...(tr.automation || []), lane];
      }
    });
  });

  if (tracks.length === 0) {
    tracks.push({
      id: uid('trk'),
      name: 'Track 1',
      type: 'midi',
      channelMode: 'stereo',
      color: TRACK_COLORS[0],
      volume: 0.82,
      pan: 0,
      muted: false,
      solo: false,
      armed: false,
      monitor: false,
      instrument: getDefaultInstrument('poly-synth'),
      effects: createDefaultEffects(),
      sends: createDefaultTrackSends(),
      automation: [],
      clips: [],
    });
  }

  return {
    id: uid('proj'),
    name: metadataTitle || 'Imported Project',
    bpm,
    timeSignature: [tsNum, tsDen],
    keyRoot,
    scaleId,
    keyChanges,
    totalBars: Math.max(16, Math.ceil(furthestEnd / tsNum) + 4),
    loopEnabled: false,
    loopStartBeat: 0,
    loopEndBeat: tsNum * 4,
    tracks,
    master: { ...createDefaultMasterEffects(), volume: Number.isFinite(masterVol) ? masterVol : 0.88 },
    sends: createDefaultSendBuses(),
    updatedAt: Date.now(),
  };
}

export async function importDawProjectFile(file: File): Promise<ProjectData> {
  const nameLower = file.name.toLowerCase();
  if (nameLower.endsWith('.json')) {
    const text = await file.text();
    const parsed = JSON.parse(text) as ProjectData;
    if (!parsed || !Array.isArray(parsed.tracks)) {
      throw new Error('Invalid JSON project file');
    }
    return normalizeProject(parsed);
  }

  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  // Restore embedded audio files into IndexedDB & engine memory
  const audioIdByPath = new Map<string, { audioId: string; durationSec: number; peaks: number[] }>();
  const companionEntry = zip.file('hexa/session.json');

  if (companionEntry) {
    const raw = await companionEntry.async('string');
    const companion = JSON.parse(raw) as { project?: ProjectData; audioMeta?: Record<string, string> };
    if (companion?.project && Array.isArray(companion.project.tracks)) {
      const audioMeta = companion.audioMeta || {};
      for (const [audioId, path] of Object.entries(audioMeta)) {
        const entry = zip.file(path);
        if (!entry) continue;
        try {
          const blob = await entry.async('blob');
          await saveAudioBlob(audioId, blob);
          await audioEngine.restoreAudioBuffer(audioId);
        } catch {
          // Skip undecodable audio gracefully
        }
      }
      return normalizeProject(companion.project);
    }
  }

  // Generic .dawproject XML fallback (opens projects from Bitwig, Studio One, Cubase, etc.)
  const projectXmlFile = zip.file('project.xml');
  if (!projectXmlFile) {
    throw new Error('Missing project.xml inside .dawproject archive');
  }

  for (const relPath of Object.keys(zip.files)) {
    if (!relPath.startsWith('audio/') || zip.files[relPath].dir) continue;
    try {
      const blob = await zip.files[relPath].async('blob');
      const mime = relPath.endsWith('.wav')
        ? 'audio/wav'
        : relPath.endsWith('.mp3')
        ? 'audio/mpeg'
        : relPath.endsWith('.ogg')
        ? 'audio/ogg'
        : 'audio/wav';
      const audioFile = new File([blob], relPath.split('/').pop() || 'sample.wav', { type: mime });
      const loaded = await audioEngine.loadAudioFile(audioFile);
      audioIdByPath.set(relPath, loaded);
    } catch {
      // ignore unsupported embedded audio format
    }
  }

  let title: string | null = file.name.replace(/\.(dawproject|zip)$/i, '') || null;
  const metaFile = zip.file('metadata.xml');
  if (metaFile) {
    try {
      const metaXml = await metaFile.async('string');
      const metaDoc = new DOMParser().parseFromString(metaXml, 'application/xml');
      const t = metaDoc.querySelector('Title')?.textContent?.trim();
      if (t) title = t;
    } catch {
      // ignore
    }
  }

  const projectXml = await projectXmlFile.async('string');
  return parseProjectXmlToHexa(projectXml, title, audioIdByPath);
}
