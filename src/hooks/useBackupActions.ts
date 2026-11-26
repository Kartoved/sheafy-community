import { useCallback, useEffect, useRef, useState } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { hexToBytes } from '@noble/hashes/utils';
import { encrypt as rawEncrypt, assertValidFekHex, isEncrypted } from '../crypto/cipher';
import {
  saveBackup, listBackups, loadBackup, deleteBackup,
  shouldShowBackupReminder, encryptLegacyBackups, type BackupEntry,
} from '../utils/autoBackup';
import { showToast } from '../components/Toast';
import { triggerDownload } from '../utils/download';
import { pluralRu } from '../utils/pluralRu';
import { sealBackupFile, openBackupFile, serializeSnapshot, parseSnapshot, type Snapshot } from '../utils/backupFile';

const AUTO_BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UseBackupActionsArgs {
  activeFeedId: string | null;
}

export interface BackupActions {
  backupList: BackupEntry[];
  createBackup: () => Promise<void>;
  backupBeforeUpdate: () => Promise<void>;
  restoreBackup: (name: string, mode: 'resurrect' | 'replace') => Promise<void>;
  deleteBackup: (name: string) => Promise<void>;
  /** Download the corpus as a sealed backup file (see utils/backupFile). */
  exportFile: () => Promise<void>;
  /** Load a backup file: add what's missing, repair what no key here opens. */
  importFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
}

function isOpaque(value: unknown): value is { ciphertext: string } {
  return !!value && typeof value === 'object' && 'ciphertext' in value
    && typeof value.ciphertext === 'string' && isEncrypted(value.ciphertext);
}

type ApplyMode = 'replace' | 'resurrect' | 'merge';

interface ApplyStats {
  inserted: number;
  resurrected: number;
  repaired: number;
  kept: number;
  failed: number;
}

// Owns the backup snapshot list and the auto-backup loop. Manual create /
// restore / delete are also exposed for SettingsModal to wire up.
export function useBackupActions({ activeFeedId }: UseBackupActionsArgs): BackupActions {
  const db = useDB();
  const { encrypt, decrypt, encryptForFeed, decryptForFeed, deriveNewFeedKey, encryptFeedKey, decryptFeedKey, registerFeedKey, nostrPubKey, encryptBackup, decryptBackup } = useCrypto();
  const [backupList, setBackupList] = useState<BackupEntry[]>([]);

  // An unreadable field stays in its original wire format. Tag fields separately:
  // content and properties can have different keys after a sync merge.
  const buildPayload = useCallback(async () => {
    let notesWithCiphertext = 0;
    const affectedFeeds = new Set<string>();
    const read = (value: string, open: (value: string) => string) => {
      try { return open(value); } catch (error) {
        if (!isEncrypted(value)) throw error;
        return { ciphertext: value };
      }
    };
    let rows: any[] = [];
    let feedRows: any[] = [];
    await db.tx(async tx => {
      rows = await tx.execO(`SELECT * FROM notes WHERE is_deleted = 0`);
      feedRows = await tx.execO(`SELECT * FROM feeds`);
    });
    const notes = rows.map(row => {
      const dec = row.feed_id ? (v: string) => decryptForFeed(v, row.feed_id) : decrypt;
      const content = read(row.content, dec);
      const properties = read(row.properties, dec);
      if (isOpaque(content) || isOpaque(properties)) {
        notesWithCiphertext++;
        if (row.feed_id) affectedFeeds.add(row.feed_id);
      }
      return { ...row, content, properties };
    });
    const unusableKeys = new Set<string>();
    for (const feed of feedRows) {
      if (!affectedFeeds.has(feed.id) || !isEncrypted(feed.encryption_key)) continue;
      try { assertValidFekHex(decryptFeedKey(feed.encryption_key)); }
      catch { unusableKeys.add(feed.id); }
    }
    for (let i = 0; i < rows.length; i++) {
      if (!unusableKeys.has(rows[i].feed_id)) continue;
      for (const field of ['content', 'properties'] as const) {
        if (isEncrypted(rows[i][field])) notes[i][field] = { ciphertext: rows[i][field] };
      }
    }
    let hasOpaqueFeed = false;
    const feeds = feedRows.map(row => {
      const name = read(row.name, decrypt);
      const avatar = row.avatar ? read(row.avatar, decrypt) : null;
      if (isOpaque(name) || isOpaque(avatar)) hasOpaqueFeed = true;
      const wrappedKey = affectedFeeds.has(row.id) && isEncrypted(row.encryption_key) ? row.encryption_key : null;
      return { ...row, name, avatar, encryption_key: wrappedKey };
    });
    const snapshot: Snapshot = { version: notesWithCiphertext || hasOpaqueFeed ? 3 : 1, notes, feeds };
    return { snapshot, notesWithCiphertext };
  }, [db, decrypt, decryptForFeed, decryptFeedKey]);

  /**
   * Serialize, encrypt, store. Auto-backups used to write the decrypted corpus
   * to IndexedDB as plain JSON — every note readable by anyone with access to
   * the browser profile, no seed or password required, which defeated
   * encryption at rest entirely. Nothing may reach storage unencrypted.
   */
  const persist = useCallback(async (payload: Snapshot) => {
    return saveBackup(encryptBackup(serializeSnapshot(payload)));
  }, [encryptBackup]);

  const backupBeforeUpdate = useCallback(async () => {
    const { snapshot } = await buildPayload();
    await persist(snapshot);
  }, [buildPayload, persist]);

  const runAuto = useCallback(async () => {
    try {
      const { snapshot } = await buildPayload();
      await persist(snapshot);
      const updated = await listBackups();
      setBackupList(updated);
    } catch (err) {
      console.error('[backup] auto-backup failed', err);
    }
  }, [buildPayload, persist]);

  // Initial load + auto-backup interval. Reminder shown once when last backup
  // is older than the configured threshold.
  const initDone = useRef(false);
  useEffect(() => {
    if (initDone.current) return;
    initDone.current = true;
    // Anything written by an older build is still readable on disk. Convert it
    // before doing anything else — a backup left in the clear is the whole
    // encryption-at-rest guarantee undone for whoever has the device.
    encryptLegacyBackups(encryptBackup, (blob) => !isEncrypted(blob))
      .then(({ converted, failed }) => {
        if (converted > 0) console.info(`[backup] re-encrypted ${converted} legacy backup(s)`);
        if (failed > 0) showToast('Часть старых бэкапов не удалось перешифровать — см. консоль.', 'error');
        return listBackups();
      })
      .catch((err) => { console.error('[backup] legacy re-encryption failed', err); return listBackups(); })
      .then(setBackupList);
    if (shouldShowBackupReminder()) {
      showToast('Нет бэкапа более 3 дней — создайте его в Настройках.', 'info');
    }
    const interval = setInterval(() => { runAuto(); }, AUTO_BACKUP_INTERVAL_MS);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const createBackup = useCallback(async () => {
    try {
      const { snapshot } = await buildPayload();
      await persist(snapshot);
      const updated = await listBackups();
      setBackupList(updated);
      showToast('Бэкап создан', 'success');
    } catch (err) {
      showToast('Ошибка создания бэкапа: ' + String(err), 'error');
    }
  }, [buildPayload, persist]);

  /** Does some key we hold open this stored row? */
  const isReadable = useCallback((row: { content: string; properties: string; feed_id: string | null }) => {
    const dec = row.feed_id ? (s: string) => decryptForFeed(s, row.feed_id!) : decrypt;
    try {
      dec(row.content);
      dec(row.properties);
      return true;
    } catch {
      return false;
    }
  }, [decrypt, decryptForFeed]);

  /**
   * Write a snapshot back into the DB.
   *  - replace:   rebuild atomically, preserving wrapped keys needed by opaque fields.
   *  - resurrect: add what's missing and bring back notes deleted since.
   *  - merge:     add what's missing, never undo a deletion. File import uses
   *               it: a file can be older than deletions made on other devices.
   * resurrect and merge also REPAIR. A note that exists here but that no key we
   * hold can open (written under a key this device never had) is overwritten
   * from the snapshot. A note that does decrypt is never touched — it may carry
   * edits newer than the snapshot.
   */
  const applySnapshot = useCallback(async (snapshot: Snapshot, mode: ApplyMode): Promise<ApplyStats> => {
    const { notes, feeds: importFeeds } = snapshot;
    const storedField = (value: unknown, enc: (value: string) => string) => {
      if (snapshot.version === 3 && isOpaque(value)) return value.ciphertext;
      if (typeof value !== 'string') throw new Error('Некорректное текстовое поле в копии');
      return enc(value);
    };
    const restoredKeys = new Map<string, string>();
    const lockedFeeds = new Set<string>();
    const stats: ApplyStats = { inserted: 0, resurrected: 0, repaired: 0, kept: 0, failed: 0 };
    const reservedKeyIndex = importFeeds.reduce((max, feed) =>
      snapshot.version === 3 && isEncrypted(feed.encryption_key) && Number.isSafeInteger(feed.key_index)
        ? Math.max(max, feed.key_index) : max, -1);
    await db.tx(async tx => {
      if (mode === 'replace') {
        await tx.exec(`DELETE FROM notes`);
        await tx.exec(`DELETE FROM feeds`);
      }

      for (const f of importFeeds) {
        // An existing feed keeps its key. Restore used to derive and register a
        // new key for it anyway while INSERT OR IGNORE kept the old one in the
        // DB, so every restored note of that feed was encrypted under a key that
        // was never stored: readable until the reload, "[Ошибка расшифровки]"
        // after it.
        if (mode !== 'replace') {
          const existing = await tx.execA(`SELECT 1 FROM feeds WHERE id = ?`, [f.id]);
          if (existing.length > 0) continue;
        }
        const wrapped = snapshot.version === 3 && isEncrypted(f.encryption_key) ? f.encryption_key : null;
        const countRes = await tx.execA(`SELECT COALESCE(MAX(key_index), -1) + 1 FROM feeds`);
        const keyIndex = wrapped ? f.key_index : Math.max(Number(countRes[0]?.[0] ?? 0), reservedKeyIndex + 1);
        let fekHex: string | undefined;
        if (wrapped) {
          try {
            const key = decryptFeedKey(wrapped);
            assertValidFekHex(key);
            fekHex = key;
          } catch { lockedFeeds.add(f.id); }
        } else {
          fekHex = deriveNewFeedKey(keyIndex);
        }
        const enc = (value: unknown) => storedField(value, encrypt);
        await tx.exec(
          `INSERT OR IGNORE INTO feeds (id, name, color, avatar, encryption_key, key_index, is_shared, created_at, is_archived) VALUES (?,?,?,?,?,?,?,?,?)`,
          [f.id, enc(f.name), f.color, f.avatar ? enc(f.avatar) : null, wrapped ?? encryptFeedKey(fekHex!), keyIndex, f.is_shared || 0, f.created_at, f.is_archived || 0]
        );
        if (fekHex) restoredKeys.set(f.id, fekHex);
      }

      const encryptField = (value: string, feedId: string | null) => {
        if (feedId && lockedFeeds.has(feedId)) throw new Error('Ключ потока недоступен для записи');
        const restored = feedId && restoredKeys.get(feedId);
        if (restored) return rawEncrypt(value, hexToBytes(restored));
        return feedId ? encryptForFeed(value, feedId) : encrypt(value);
      };
      for (const n of notes) {
        try {
          const existing = mode === 'replace'
            ? []
            : await tx.execO(`SELECT is_deleted, content, properties, feed_id FROM notes WHERE id = ?`, [n.id]) as any[];

          if (existing.length === 0) {
            const noteFeedId = snapshot.version === 3 ? n.feed_id : n.feed_id || activeFeedId;
            const enc = (field: unknown) => storedField(field, s => encryptField(s, noteFeedId));
            const encContent = enc(n.content);
            const encProps = enc(n.properties || '{}');
            await tx.exec(
              `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, view_mode, feed_id, created_at, updated_at, is_deleted, is_pinned) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
              [n.id, n.parent_id, n.author_id || nostrPubKey, encContent, n.sort_key, encProps, n.view_mode || 'list', noteFeedId, n.created_at, n.updated_at, mode === 'replace' ? (n.is_deleted || 0) : 0, n.is_pinned || 0]
            );
            stats.inserted++;
            continue;
          }

          // The note stays in the feed it lives in now.
          const row = existing[0];
          const rowFeedId: string | null = row.feed_id;
          const enc = (field: unknown) => storedField(field, s => encryptField(s, rowFeedId));

          if (row.is_deleted === 1) {
            if (mode !== 'resurrect') { stats.kept++; continue; }
            // UPDATE generates a fresh CRR col_version, so the tombstone on other
            // devices won't sync-resurrect a deletion.
            const encContent = enc(n.content);
            const encProps = enc(n.properties || '{}');
            await tx.exec(
              `UPDATE notes SET is_deleted = 0, content = ?, properties = ?, updated_at = ? WHERE id = ?`,
              [encContent, encProps, Date.now(), n.id]
            );
            stats.resurrected++;
            continue;
          }

          if (snapshot.version === 3 && (n.content?.ciphertext || n.properties?.ciphertext)) { stats.kept++; continue; }
          if (isReadable(row)) { stats.kept++; continue; }

          const encContent = enc(n.content);
          const encProps = enc(n.properties || '{}');
          await tx.exec(
            `UPDATE notes SET content = ?, properties = ?, updated_at = ? WHERE id = ?`,
            [encContent, encProps, Date.now(), n.id]
          );
          stats.repaired++;
        } catch (err) {
          // One bad entry (e.g. a shared feed whose key isn't loaded) must not
          // abort the rest of the import.
          console.warn('[backup] could not apply note', n?.id, err);
          if (mode === 'replace') throw err;
          stats.failed++;
        }
      }
    });
    for (const [id, key] of restoredKeys) registerFeedKey(id, key);
    return stats;
  }, [db, encrypt, encryptForFeed, deriveNewFeedKey, encryptFeedKey, decryptFeedKey, registerFeedKey, activeFeedId, nostrPubKey, isReadable]);

  const restoreBackup = useCallback(async (name: string, mode: 'resurrect' | 'replace') => {
    try {
      // Backups written before they were encrypted come back as bare JSON;
      // decryptBackup passes those through untouched.
      const data = parseSnapshot(decryptBackup(await loadBackup(name)));
      const stats = await applySnapshot(data, mode);
      if (mode === 'resurrect') {
        const repaired = stats.repaired ? `, починено ${stats.repaired}` : '';
        showToast(`Восстановлено: ${stats.resurrected} удалённых, добавлено ${stats.inserted} новых${repaired}`, 'success');
      } else {
        showToast(`Замена выполнена: ${stats.inserted} ${pluralRu(stats.inserted, ['шиф', 'шифа', 'шифов'])} из бэкапа`, 'success');
      }
    } catch (err) {
      showToast('Ошибка восстановления: ' + String(err), 'error');
    }
  }, [applySnapshot, decryptBackup]);

  const exportFile = useCallback(async () => {
    try {
      const { snapshot, notesWithCiphertext } = await buildPayload();
      const sealed = sealBackupFile(snapshot, encryptBackup);
      triggerDownload(
        new Blob([sealed], { type: 'application/json' }),
        `sheafy-backup-${new Date().toISOString().slice(0, 10)}.json`,
      );
      const n = snapshot.notes.length;
      const done = `Экспортировано ${n} ${pluralRu(n, ['шиф', 'шифа', 'шифов'])}`;
      if (notesWithCiphertext > 0) {
        showToast(`${done}. ${notesWithCiphertext} сохранено в исходном зашифрованном виде`, 'info');
      } else {
        showToast(done, 'success');
      }
    } catch (err) {
      showToast('Ошибка экспорта: ' + String(err), 'error');
    }
  }, [buildPayload, encryptBackup]);

  const importFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const snapshot = openBackupFile(await file.text(), decryptBackup);
      const s = await applySnapshot(snapshot, 'merge');
      const parts = [`добавлено ${s.inserted}`];
      if (s.repaired) parts.push(`починено ${s.repaired}`);
      parts.push(`без изменений ${s.kept}`);
      if (s.failed) parts.push(`не удалось ${s.failed}`);
      showToast(`Импорт: ${parts.join(', ')}`, s.failed ? 'info' : 'success');
    } catch (err) {
      showToast('Ошибка импорта: ' + (err instanceof Error ? err.message : String(err)), 'error');
    } finally {
      input.value = ''; // let the same file be picked again
    }
  }, [applySnapshot, decryptBackup]);

  const deleteOne = useCallback(async (name: string) => {
    try {
      await deleteBackup(name);
      setBackupList(prev => prev.filter(b => b.name !== name));
      showToast('Бэкап удалён', 'success');
    } catch (err) {
      showToast('Ошибка удаления бэкапа: ' + String(err), 'error');
    }
  }, []);

  return { backupList, createBackup, backupBeforeUpdate, restoreBackup, deleteBackup: deleteOne, exportFile, importFile };
}
