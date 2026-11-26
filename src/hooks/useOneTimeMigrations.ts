import { useEffect, useRef } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { isEncrypted } from '../crypto/cipher';

// One-time, per-device data migrations. Each is gated by a localStorage flag.
// Migrations are idempotent: if the flag is set, they're a no-op.
//
// Migrations live here (not in CR-SQLite migrations) because they need
// app-level context (the in-memory master key + FEK registry) to re-encrypt
// existing rows. Schema migrations can't read or write plaintext.

export function useOneTimeMigrations(): void {
  const db = useDB();
  const { encrypt, decrypt, encryptForFeed, decryptForFeed } = useCrypto();

  // Refs gate re-entry in StrictMode and across re-renders before the
  // localStorage flag flips.
  const e2eDone = useRef(false);
  const colorDone = useRef(false);
  const statusDone = useRef(false);

  // ── E2E encryption migration: ciphertext-ify pre-encryption rows ────
  useEffect(() => {
    if (e2eDone.current) return;
    if (localStorage.getItem('sn_migration_done') === '1') { e2eDone.current = true; return; }
    e2eDone.current = true;
    (async () => {
      await db.exec('BEGIN');
      try {
        const notes = await db.execO(`SELECT id, content, properties FROM notes`) as any[];
        for (const n of notes) {
          if (n.content && !isEncrypted(n.content)) {
            await db.exec(
              `UPDATE notes SET content = ?, properties = ? WHERE id = ?`,
              [encrypt(n.content), encrypt(n.properties || '{}'), n.id]
            );
          }
        }
        const feedRows = await db.execO(`SELECT id, name, avatar FROM feeds`) as any[];
        for (const f of feedRows) {
          if (f.name && !isEncrypted(f.name)) {
            await db.exec(
              `UPDATE feeds SET name = ?, avatar = ? WHERE id = ?`,
              [encrypt(f.name), f.avatar ? encrypt(f.avatar) : null, f.id]
            );
          }
        }
        await db.exec('COMMIT');
        localStorage.setItem('sn_migration_done', '1');
      } catch (err) {
        await db.exec('ROLLBACK');
        console.error('[migration] E2E encryption migration failed, will retry on next load:', err);
      }
    })();
  }, [db, encrypt]);

  // ── Color migration: replace old neon defaults with neutral tones ────
  useEffect(() => {
    if (colorDone.current) return;
    if (localStorage.getItem('sn_color_migration_v1') === '1') { colorDone.current = true; return; }
    colorDone.current = true;
    (async () => {
      const oldBlues = ['#3b82f6', '#8b5cf6', '#ec4899', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#84cc16'];
      const neutral  = ['#787774', '#606a7b', '#969591', '#37352f', '#868e96', '#b1b1ae', '#a3a6ad', '#c9cbd0'];
      const feeds = await db.execO(`SELECT id, color FROM feeds`) as any[];
      for (const f of feeds) {
        const idx = oldBlues.indexOf(f.color);
        if (idx !== -1) {
          await db.exec(`UPDATE feeds SET color = ? WHERE id = ?`, [neutral[idx], f.id]);
        }
      }
      localStorage.setItem('sn_color_migration_v1', '1');
    })();
  }, [db]);

  // ── Status migration: kind='note' / status='none' → canonical status ─
  // Converts legacy entries to the new status='note' / status='todo' shape
  // and strips the legacy `kind` field.
  useEffect(() => {
    if (statusDone.current) return;
    if (localStorage.getItem('sn_status_migration_v1')) { statusDone.current = true; return; }
    statusDone.current = true;
    (async () => {
      try {
        const rows = await db.execO(
          `SELECT id, properties, feed_id FROM notes WHERE is_deleted = 0 AND properties IS NOT NULL`
        ) as any[];
        let count = 0;
        const now = Date.now();
        for (const row of rows) {
          try {
            const dec = row.feed_id ? (s: string) => decryptForFeed(s, row.feed_id) : decrypt;
            const enc = row.feed_id ? (s: string) => encryptForFeed(s, row.feed_id) : encrypt;
            const props: any = JSON.parse(dec(row.properties));
            let changed = false;

            if (props.kind === 'note' || (!props.status || props.status === 'none') && !props.skill && !props.recurrence && !props.date) {
              props.status = 'note';
              changed = true;
            } else if (!props.status || props.status === 'none') {
              props.status = 'todo';
              changed = true;
            }

            if (props.kind) { delete props.kind; changed = true; }

            if (changed) {
              const encProps = enc(JSON.stringify(props));
              await db.exec(
                `UPDATE notes SET properties = ?, updated_at = ? WHERE id = ?`,
                [encProps, now, row.id]
              );
              count++;
            }
          } catch { continue; }
        }
        localStorage.setItem('sn_status_migration_v1', '1');
        if (count > 0) console.log(`[migration] status_v1: updated ${count} notes`);
      } catch { /* non-fatal */ }
    })();
  }, [db, decrypt, decryptForFeed, encrypt, encryptForFeed]);
}
