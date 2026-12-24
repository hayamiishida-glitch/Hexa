import { ProjectData } from '../types/daw';

const RECOVERY_SNAPSHOT_KEY = 'hexa.recovery.snapshot.v1';
const SESSION_ACTIVE_KEY = 'hexa.session.active.v1';
const CRASH_LOG_KEY = 'hexa.crash.log.v1';
const MAX_CRASH_LOGS = 20;

export type RecoveryReason = 'auto' | 'change' | 'unload' | 'crash' | 'manual';

export interface RecoverySnapshot {
  version: 1;
  savedAt: number;
  reason: RecoveryReason;
  errorSummary?: string;
  projectName: string;
  trackCount: number;
  clipCount: number;
  project: ProjectData;
}

export interface CrashLogEntry {
  id: string;
  timestamp: number;
  source: 'react' | 'window' | 'promise' | 'manual';
  message: string;
  stack?: string;
}

function countClips(project: ProjectData): number {
  let total = 0;
  for (const t of project.tracks || []) {
    total += Array.isArray(t.clips) ? t.clips.length : 0;
  }
  return total;
}

export function markSessionActive(): void {
  try {
    localStorage.setItem(SESSION_ACTIVE_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

export function markSessionCleanExit(): void {
  try {
    localStorage.removeItem(SESSION_ACTIVE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function wasLastSessionUnclean(): boolean {
  try {
    return localStorage.getItem(SESSION_ACTIVE_KEY) !== null;
  } catch {
    return false;
  }
}

export function saveRecoverySnapshot(
  project: ProjectData,
  reason: RecoveryReason,
  errorSummary?: string
): boolean {
  try {
    const snap: RecoverySnapshot = {
      version: 1,
      savedAt: Date.now(),
      reason,
      errorSummary: errorSummary ? errorSummary.slice(0, 300) : undefined,
      projectName: project.name || 'Untitled Project',
      trackCount: Array.isArray(project.tracks) ? project.tracks.length : 0,
      clipCount: countClips(project),
      project,
    };
    localStorage.setItem(RECOVERY_SNAPSHOT_KEY, JSON.stringify(snap));
    return true;
  } catch {
    return false;
  }
}

export function loadRecoverySnapshot(): RecoverySnapshot | null {
  try {
    const raw = localStorage.getItem(RECOVERY_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoverySnapshot>;
    if (!parsed || !parsed.project || !Array.isArray(parsed.project.tracks)) {
      return null;
    }
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      reason: parsed.reason || 'auto',
      errorSummary: parsed.errorSummary,
      projectName: parsed.projectName || parsed.project.name || 'Untitled Project',
      trackCount: typeof parsed.trackCount === 'number' ? parsed.trackCount : parsed.project.tracks.length,
      clipCount: typeof parsed.clipCount === 'number' ? parsed.clipCount : countClips(parsed.project),
      project: parsed.project,
    };
  } catch {
    return null;
  }
}

export function clearRecoverySnapshot(): void {
  try {
    localStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}

export function getCrashLog(): CrashLogEntry[] {
  try {
    const raw = localStorage.getItem(CRASH_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendCrashLog(
  source: CrashLogEntry['source'],
  message: string,
  stack?: string
): void {
  try {
    const existing = getCrashLog();
    const entry: CrashLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      source,
      message: (message || 'Unexpected error').slice(0, 400),
      stack: stack ? stack.slice(0, 1200) : undefined,
    };
    const next = [entry, ...existing].slice(0, MAX_CRASH_LOGS);
    localStorage.setItem(CRASH_LOG_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function clearCrashLog(): void {
  try {
    localStorage.removeItem(CRASH_LOG_KEY);
  } catch {
    // ignore storage errors
  }
}

export function downloadProjectBackupJson(project: ProjectData, suffix = 'recovery'): void {
  try {
    const safeName = (project.name || 'hexa-project')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'hexa-project';
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}-${suffix}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // ignore download errors
  }
}

let activeSnapshotGetter: (() => ProjectData | null) | null = null;

export function registerEmergencySnapshotGetter(getter: () => ProjectData | null): () => void {
  activeSnapshotGetter = getter;
  return () => {
    if (activeSnapshotGetter === getter) {
      activeSnapshotGetter = null;
    }
  };
}

export function getRegisteredEmergencyProject(): ProjectData | null {
  try {
    return activeSnapshotGetter ? activeSnapshotGetter() : null;
  } catch {
    return null;
  }
}
