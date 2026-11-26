import { isEncrypted } from '../crypto/cipher';

// The file a user downloads from Settings → «Экспорт» and loads back with
// «Импорт».
//
// The snapshot inside is the whole decrypted corpus, so the file is sealed with
// the backup key (exportKey, derived from the seed): any device with the same
// seed opens it, anyone else holds noise. It used to be plain JSON — every note
// readable by whoever found it in Downloads. Markdown export remains the way to
// take notes out of Sheafy in the clear.
//
// Plain JSON files written by older builds (`{ version, notes, feeds }`, or a
// bare array of notes) still import.

export const BACKUP_FILE_FORMAT = 'sheafy-backup';
export const BACKUP_FILE_VERSION = 2;

export interface Snapshot {
  version?: number;
  notes: any[];
  feeds: any[];
}

/** Thrown when the file is a sealed backup this seed cannot open. */
export class ForeignBackupError extends Error {
  constructor() {
    super('Файл зашифрован другой сид-фразой');
    this.name = 'ForeignBackupError';
  }
}

// Older clients parse the decrypted body as JSON and may wipe the database
// before validating its rows in replace mode. Fail before that step if the
// snapshot needs a reader that understands opaque fields.
const RECOVERY_PREFIX = 'sheafy-recovery-v3\n';

export function serializeSnapshot(snapshot: Snapshot): string {
  return (snapshot.version === 3 ? RECOVERY_PREFIX : '') + JSON.stringify(snapshot);
}

export function parseSnapshot(text: string): Snapshot {
  return normalizeSnapshot(JSON.parse(text.startsWith(RECOVERY_PREFIX) ? text.slice(RECOVERY_PREFIX.length) : text));
}

export function sealBackupFile(snapshot: Snapshot, encryptBackup: (s: string) => string): string {
  return JSON.stringify({
    format: BACKUP_FILE_FORMAT,
    version: BACKUP_FILE_VERSION,
    createdAt: new Date().toISOString(),
    data: encryptBackup(serializeSnapshot(snapshot)),
  });
}

export function openBackupFile(text: string, decryptBackup: (s: string) => string): Snapshot {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Это не файл бэкапа Sheafy');
  }

  if (parsed && parsed.format === BACKUP_FILE_FORMAT) {
    if (!isEncrypted(parsed.data)) throw new Error('Файл бэкапа повреждён');
    let inner: string;
    try {
      inner = decryptBackup(parsed.data);
    } catch {
      throw new ForeignBackupError();
    }
    return parseSnapshot(inner);
  }
  if (parsed?.version === 3) throw new Error('Для этого формата требуется зашифрованный файл бэкапа');
  return normalizeSnapshot(parsed);
}

function normalizeSnapshot(data: any): Snapshot {
  if (Array.isArray(data)) return { notes: data, feeds: [] };
  if (data && Array.isArray(data.notes)) {
    return { version: data.version, notes: data.notes, feeds: Array.isArray(data.feeds) ? data.feeds : [] };
  }
  throw new Error('Это не файл бэкапа Sheafy');
}
