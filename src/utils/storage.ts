import { ProjectData, WorkspacePreferences } from '../types/daw';

const PROJECT_KEY = 'hexa_daw_project_v1';
const LIBRARY_KEY = 'hexa_daw_library_v1';
const PRESETS_KEY = 'hexa_daw_custom_presets_v1';
const PREFS_KEY = 'hexa_daw_prefs_v1';
const DB_NAME = 'hexa_daw_audio_db';
const STORE_NAME = 'audio_blobs';

function openDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveAudioBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadAudioBlob(id: string): Promise<Blob | null> {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as Blob) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function clearAudioBlobs(): Promise<void> {
  const db = await openDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function normalizeProject(parsed: ProjectData): ProjectData | null {
  if (!parsed || !Array.isArray(parsed.tracks) || typeof parsed.bpm !== 'number') {
    return null;
  }
  return {
    ...parsed,
    keyRoot: typeof parsed.keyRoot === 'number' ? parsed.keyRoot : 0,
    scaleId: parsed.scaleId ?? 'major',
    keyChanges: Array.isArray(parsed.keyChanges) ? parsed.keyChanges : [],
    sends: {
      reverb: parsed.sends?.reverb ?? { enabled: true, decay: 2.4, level: 0.72 },
      delay: parsed.sends?.delay ?? { enabled: true, time: 0.375, feedback: 0.38, level: 0.65 },
    },
    tracks: parsed.tracks.map((tr) => ({
      ...tr,
      channelMode: tr.channelMode ?? (tr.type === 'audio' ? 'mono' : 'stereo'),
      sends: {
        reverb: tr.sends?.reverb ?? { enabled: false, amount: 0.35 },
        delay: tr.sends?.delay ?? { enabled: false, amount: 0.25 },
      },
      automation: Array.isArray(tr.automation) ? tr.automation : [],
    })),
  };
}

export function saveProjectToStorage(project: ProjectData): void {
  try {
    localStorage.setItem(PROJECT_KEY, JSON.stringify({ ...project, updatedAt: Date.now() }));
  } catch {
    // Quota exceeded or private mode — silently skip
  }
}

export function loadProjectFromStorage(): ProjectData | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProjectData;
    return normalizeProject(parsed);
  } catch {
    return null;
  }
}

function readBrowserLibrary(): Record<string, ProjectData> {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ProjectData>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeBrowserLibrary(map: Record<string, ProjectData>): void {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export async function listLibraryProjects(): Promise<HexaSavedProjectEntry[]> {
  if (window.hexaStorage) {
    try {
      const list = await window.hexaStorage.listProjects();
      return list.map((item) => ({ ...item, source: 'desktop' as const }));
    } catch {
      return [];
    }
  }
  const map = readBrowserLibrary();
  const entries: HexaSavedProjectEntry[] = [];
  for (const proj of Object.values(map)) {
    const normalized = normalizeProject(proj);
    if (!normalized) continue;
    const rawSize = JSON.stringify(normalized).length;
    const slug = normalized.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    entries.push({
      id: normalized.id,
      name: normalized.name,
      fileName: `${slug}.hexa.json`,
      bpm: normalized.bpm,
      timeSignature: normalized.timeSignature || [4, 4],
      trackCount: normalized.tracks.length,
      clipCount: normalized.tracks.reduce((sum, tr) => sum + (tr.clips?.length || 0), 0),
      updatedAt: normalized.updatedAt || Date.now(),
      sizeBytes: rawSize,
      source: 'browser',
    });
  }
  // Ensure the last active session shows up even before explicit save
  if (entries.length === 0) {
    const active = loadProjectFromStorage();
    if (active) {
      entries.push({
        id: active.id,
        name: active.name,
        fileName: `${active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'session'}.hexa.json`,
        bpm: active.bpm,
        timeSignature: active.timeSignature || [4, 4],
        trackCount: active.tracks.length,
        clipCount: active.tracks.reduce((sum, tr) => sum + (tr.clips?.length || 0), 0),
        updatedAt: active.updatedAt || Date.now(),
        sizeBytes: JSON.stringify(active).length,
        source: 'browser',
      });
    }
  }
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProjectToLibrary(
  project: ProjectData
): Promise<{ ok: boolean; location: string; fileName?: string; error?: string }> {
  const stamped: ProjectData = { ...project, updatedAt: Date.now() };
  saveProjectToStorage(stamped);

  if (window.hexaStorage) {
    const res = await window.hexaStorage.saveProject(stamped);
    if (!res.ok) {
      return { ok: false, location: 'Documents/Hexa Studio/Projects', error: res.error };
    }
    return {
      ok: true,
      location: res.filePath || 'Documents/Hexa Studio/Projects',
      fileName: res.fileName,
    };
  }

  const map = readBrowserLibrary();
  map[stamped.id] = stamped;
  writeBrowserLibrary(map);
  return {
    ok: true,
    location: 'Hexa Studio Library (Browser Storage)',
  };
}

export async function loadProjectFromLibrary(
  entry: HexaSavedProjectEntry
): Promise<{ ok: boolean; project?: ProjectData; error?: string }> {
  if (window.hexaStorage && entry.filePath) {
    const res = await window.hexaStorage.loadProject(entry.filePath);
    if (!res.ok || !res.project) {
      return { ok: false, error: res.error || 'Could not load project file.' };
    }
    const normalized = normalizeProject(res.project as ProjectData);
    if (!normalized) return { ok: false, error: 'Project file format is invalid.' };
    saveProjectToStorage(normalized);
    return { ok: true, project: normalized };
  }

  const map = readBrowserLibrary();
  const found = map[entry.id] || loadProjectFromStorage();
  if (!found) return { ok: false, error: 'Project not found.' };
  const normalized = normalizeProject(found);
  if (!normalized) return { ok: false, error: 'Stored project is invalid.' };
  saveProjectToStorage(normalized);
  return { ok: true, project: normalized };
}

export async function deleteProjectFromLibrary(
  entry: HexaSavedProjectEntry
): Promise<{ ok: boolean; error?: string }> {
  if (window.hexaStorage && entry.filePath) {
    return window.hexaStorage.deleteProject(entry.filePath);
  }
  const map = readBrowserLibrary();
  delete map[entry.id];
  writeBrowserLibrary(map);
  const current = loadProjectFromStorage();
  if (current?.id === entry.id) {
    try {
      localStorage.removeItem(PROJECT_KEY);
    } catch {
      // ignore
    }
  }
  return { ok: true };
}

function readBrowserPresets(): HexaCustomPresetEntry[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as HexaCustomPresetEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBrowserPresets(list: HexaCustomPresetEntry[]): void {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export async function listCustomPresets(
  scope?: 'instrument' | 'effect',
  category?: string
): Promise<HexaCustomPresetEntry[]> {
  let all: HexaCustomPresetEntry[] = [];
  if (window.hexaStorage) {
    try {
      all = await window.hexaStorage.listPresets();
    } catch {
      all = [];
    }
  } else {
    all = readBrowserPresets();
  }
  return all.filter(
    (p) => (!scope || p.scope === scope) && (!category || p.category === category)
  );
}

export async function saveCustomPreset(
  preset: HexaCustomPresetEntry
): Promise<{ ok: boolean; preset?: HexaCustomPresetEntry; error?: string }> {
  if (window.hexaStorage) {
    const res = await window.hexaStorage.savePreset(preset);
    return { ok: res.ok, preset: res.preset || preset, error: res.error };
  }
  const current = readBrowserPresets().filter(
    (p) => !(p.scope === preset.scope && p.category === preset.category && p.name.toLowerCase() === preset.name.toLowerCase())
  );
  const next = [preset, ...current];
  writeBrowserPresets(next);
  return { ok: true, preset };
}

export async function deleteCustomPreset(
  id: string,
  scope: 'instrument' | 'effect'
): Promise<{ ok: boolean; error?: string }> {
  if (window.hexaStorage) {
    return window.hexaStorage.deletePreset(id, scope);
  }
  const next = readBrowserPresets().filter((p) => p.id !== id);
  writeBrowserPresets(next);
  return { ok: true };
}

export function savePrefsToStorage(prefs: WorkspacePreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export function loadPrefsFromStorage(): Partial<WorkspacePreferences> | null {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<WorkspacePreferences>;
  } catch {
    return null;
  }
}
