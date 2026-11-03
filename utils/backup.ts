// Backup helpers (Phase 2).
//
// Export: one .json file with every table (and, if the user wants, the progress photos),
// handed to the share sheet so it can go to Drive / WhatsApp / email.
//
// Restores: Android Auto Backup puts the database back when the app is reinstalled or set up
// on a new phone. A few things in it only make sense on the phone they came from, so on the
// first start after a restore we tidy them up.
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { getFirstInstallTime } from '../modules/step-counter';
import {
  getSetting, setSetting, getAllProgressPhotoRows, deleteProgressPhoto, exportAllTables,
  importAllTables, setProgressPhotoUri, SCHEMA_VERSION,
  todayStr, STEP_LAST_TOTAL_KEY, STEP_LAST_READ_AT_KEY, STEP_LAST_BOOT_COUNT_KEY,
} from '../db/database';
import { rescheduleReminders } from './reminders';
import { ensureStepJob } from './stepPermission';
import { logError } from './logError';

/** Marks a file as a GainQuest backup (checked on import). */
export const BACKUP_FORMAT = 'gainquest-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const LAST_BACKUP_KEY = 'last_backup_at';

export type BackupPhoto = { id: number; name: string; data: string /* base64 JPEG */ };
export type BackupFile = {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  schemaVersion: number;   // database version (PRAGMA user_version) it was made from
  exportedAt: string;      // ISO time
  includesPhotos: boolean;
  tables: Record<string, any[]>;
  photos: BackupPhoto[];
};

const fileName = (uri: string) => uri.split('/').pop() || uri;

/** Photos that still exist on the phone, and their total size in bytes. */
async function photoFiles(): Promise<{ rows: { id: number; uri: string }[]; bytes: number }> {
  const rows: { id: number; uri: string }[] = [];
  let bytes = 0;
  for (const p of getAllProgressPhotoRows()) {
    const info = await FileSystem.getInfoAsync(p.uri).catch(() => null);
    if (info?.exists) {
      rows.push(p);
      bytes += (info as any).size ?? 0;
    }
  }
  return { rows, bytes };
}

/** Rough backup file sizes (bytes) with and without photos, for the "Include photos?" question. */
export async function estimateBackupSize(): Promise<{ withoutPhotos: number; withPhotos: number; photoCount: number }> {
  const data = JSON.stringify(exportAllTables()).length;
  const { rows, bytes } = await photoFiles();
  return { withoutPhotos: data, withPhotos: data + Math.ceil(bytes * 4 / 3), photoCount: rows.length };
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0.1, n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/**
 * Builds the backup file and opens the share sheet. Returns false if sharing isn't
 * available on this phone. "Last backup" is recorded once the share sheet closes.
 */
export async function exportBackup(includePhotos: boolean): Promise<boolean> {
  if (!(await Sharing.isAvailableAsync())) return false;
  const { schemaVersion, tables } = exportAllTables();
  const photos: BackupPhoto[] = [];
  if (includePhotos) {
    const { rows } = await photoFiles();
    for (const p of rows) {
      const data = await FileSystem.readAsStringAsync(p.uri, { encoding: FileSystem.EncodingType.Base64 });
      photos.push({ id: p.id, name: fileName(p.uri), data });
    }
  }
  const backup: BackupFile = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion,
    exportedAt: new Date().toISOString(),
    includesPhotos: includePhotos,
    tables,
    photos,
  };
  // Old backup files are cleared here, not right after sharing: apps like Drive can keep
  // reading the file after the share sheet has closed.
  await clearOldBackupFiles();
  const uri = `${FileSystem.cacheDirectory}GainQuest-backup-${todayStr()}.json`;
  await FileSystem.writeAsStringAsync(uri, JSON.stringify(backup));
  await Sharing.shareAsync(uri, {
    mimeType: 'application/json',
    dialogTitle: 'Save your GainQuest backup',
  });
  setSetting(LAST_BACKUP_KEY, String(Date.now()));
  rescheduleReminders(); // backup reminder: next one is 30 days from now
  return true;
}

async function clearOldBackupFiles(): Promise<void> {
  try {
    const dir = FileSystem.cacheDirectory;
    if (!dir) return;
    const names = await FileSystem.readDirectoryAsync(dir);
    await Promise.all(names
      .filter(n => n.startsWith('GainQuest-backup-') && n.endsWith('.json'))
      .map(n => FileSystem.deleteAsync(dir + n, { idempotent: true })));
  } catch (e) {
    logError('clearOldBackupFiles', e);
  }
}

// ── Import ────────────────────────────────────────────────────────────────────

export type BackupSummary = {
  exportedAt: Date;
  workouts: number;
  daysLogged: number;
  photos: number;          // photos inside the file
};

export type PickResult =
  | { ok: true; backup: BackupFile; summary: BackupSummary }
  | { ok: false; reason: 'cancelled' | 'invalid' | 'newer' };

/** Checks that parsed JSON really is a GainQuest backup this app can read. */
function asBackup(x: any): BackupFile | 'invalid' | 'newer' {
  if (!x || typeof x !== 'object' || x.format !== BACKUP_FORMAT) return 'invalid';
  if (typeof x.formatVersion !== 'number' || typeof x.schemaVersion !== 'number') return 'invalid';
  if (!x.tables || typeof x.tables !== 'object' || !Array.isArray(x.tables.settings)) return 'invalid';
  if (x.formatVersion > BACKUP_FORMAT_VERSION || x.schemaVersion > SCHEMA_VERSION) return 'newer';
  if (x.photos != null && !Array.isArray(x.photos)) return 'invalid';
  return { ...x, photos: x.photos ?? [] } as BackupFile;
}

/** Opens the file picker and reads + checks the chosen backup. Changes nothing yet. */
export async function pickBackupFile(): Promise<PickResult> {
  const res = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', 'application/octet-stream', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (res.canceled || !res.assets?.[0]) return { ok: false, reason: 'cancelled' };
  const uri = res.assets[0].uri;
  let parsed: any;
  try {
    parsed = JSON.parse(await FileSystem.readAsStringAsync(uri));
  } catch {
    return { ok: false, reason: 'invalid' };
  } finally {
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
  const backup = asBackup(parsed);
  if (backup === 'invalid' || backup === 'newer') return { ok: false, reason: backup };
  const t = backup.tables;
  return {
    ok: true,
    backup,
    summary: {
      exportedAt: new Date(backup.exportedAt),
      workouts: Array.isArray(t.workout_sessions) ? t.workout_sessions.length : 0,
      daysLogged: Array.isArray(t.daily_logs) ? t.daily_logs.length : 0,
      photos: backup.photos.length,
    },
  };
}

/**
 * Replaces all app data with the backup. The database part is all-or-nothing; photos are
 * written after it. Afterwards reminders are re-scheduled and step counting restarts fresh.
 */
export async function restoreBackup(backup: BackupFile): Promise<void> {
  const oldPhotoUris = getAllProgressPhotoRows().map(p => p.uri);

  importAllTables(backup.schemaVersion, backup.tables);

  // Photos that came inside the file: write them here and point their rows at them
  const dir = FileSystem.documentDirectory ?? '';
  for (const p of backup.photos) {
    if (!p || typeof p.data !== 'string' || typeof p.name !== 'string') continue;
    const safeName = p.name.replace(/[^A-Za-z0-9._-]/g, '_');
    const uri = dir + safeName;
    try {
      await FileSystem.writeAsStringAsync(uri, p.data, { encoding: FileSystem.EncodingType.Base64 });
      setProgressPhotoUri(p.id, uri);
    } catch (e) {
      logError('restorePhoto', e);
    }
  }

  // This phone's old photos are no longer part of the data: remove their files
  const nowUsed = new Set(getAllProgressPhotoRows().map(p => p.uri));
  await Promise.all(oldPhotoUris.filter(u => !nowUsed.has(u))
    .map(u => FileSystem.deleteAsync(u, { idempotent: true }).catch(() => {})));

  // Photo entries whose file isn't on this phone (backup made without photos): drop them
  for (const p of getAllProgressPhotoRows()) {
    const info = await FileSystem.getInfoAsync(p.uri).catch(() => null);
    if (!info?.exists) deleteProgressPhoto(p.id, p.uri);
  }

  await rescheduleReminders().catch(e => logError('restoreReminders', e));
  await ensureStepJob().catch(e => logError('restoreSteps', e));
}

/** When the last backup file was made (ms), or 0 if never. */
export function lastBackupAt(): number {
  return Number(getSetting(LAST_BACKUP_KEY, '')) || 0;
}

const INSTALL_TIME_KEY = 'install_time';

/** True if the database came from another install (backup restore, new phone, reinstall). */
function cameFromAnotherInstall(): boolean {
  const now = getFirstInstallTime();
  if (!now) return false; // unknown (not Android / old build): do nothing
  const saved = getSetting(INSTALL_TIME_KEY, '');
  if (saved !== String(now)) setSetting(INSTALL_TIME_KEY, String(now));
  // Empty = first start of this version on this install: just remember it
  return saved !== '' && saved !== String(now);
}

/**
 * Call once at app start, right after the database is set up.
 * After a restore:
 *  - step counting starts fresh (the old phone's step-sensor total means nothing here and
 *    would otherwise be compared with this phone's, adding made-up steps)
 *  - progress photo entries whose file didn't come along (Google Drive backups leave photos
 *    out because of the 25 MB limit) are removed, so no broken images show
 */
export async function handleRestoreIfNeeded(): Promise<void> {
  try {
    if (!cameFromAnotherInstall()) return;
    setSetting(STEP_LAST_TOTAL_KEY, '');
    setSetting(STEP_LAST_READ_AT_KEY, '');
    setSetting(STEP_LAST_BOOT_COUNT_KEY, '');
    for (const p of getAllProgressPhotoRows()) {
      const info = await FileSystem.getInfoAsync(p.uri).catch(() => ({ exists: false }));
      if (!info.exists) deleteProgressPhoto(p.id, p.uri);
    }
  } catch (e) {
    logError('handleRestoreIfNeeded', e);
  }
}
