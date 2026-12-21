import { ProjectData, WorkspacePreferences } from '../types/daw';

const PROJECT_KEY = 'cadence_daw_project_v1';
const PREFS_KEY = 'cadence_daw_prefs_v1';
const DB_NAME = 'cadence_daw_audio_db';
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
  } catch {
    return null;
  }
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
