import { useCallback, useRef } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { isEncrypted, assertValidFekHex, canDecryptWith } from '../crypto/cipher';
import { hexToBytes } from '@noble/hashes/utils';
import { verifyInvitePayload, type InvitePayload } from '../sharing/inviteLink';
import { showToast } from '../components/Toast';
import type { Feed } from '../db/hooks';
import { newFeedId } from '../utils/ids';
import { sanitizeImportedNotes, sanitizeImportedLinks } from '../sharing/importSanitize';



export interface UseFeedActionsArgs {
  feeds: Feed[];
  activeFeedId: string | null;
  setActiveFeedId: (id: string | null) => void;
}

export interface FeedActions {
  createFeed: (name: string, color: string, avatar: string | null) => Promise<void>;
  updateFeed: (id: string, name: string, color: string, avatar: string | null) => Promise<void>;
  archiveFeed: (id: string, archived: boolean) => Promise<void>;
  deleteFeed: (id: string, isShared: boolean) => Promise<void>;
  shareFeed: (id: string) => Promise<{ notes: any[]; links: any[] } | null>;
  importSharedFeed: (payload: {
    flow_id: string; fek: string; name: string;
    relay?: string; role?: string; author_npub?: string;
    notes?: any[]; links?: any[];
  }) => Promise<void>;
}

// All feed CRUD + sharing logic in one place. Pulled out of App.tsx (which had
// grown past 2k lines). Hook reads its own db/crypto dependencies; only the
// feeds list + active-feed selection have to be threaded in because they're
// app-level state.
export function useFeedActions({ feeds, activeFeedId, setActiveFeedId }: UseFeedActionsArgs): FeedActions {
  const db = useDB();
  const crypto = useCrypto();
  const { encrypt, encryptFeedKey, deriveNewFeedKey, nostrPubKey } = crypto;
  // Stable ref so importSharedFeed can call registerFeedKey without rebinding
  // every crypto context change.
  const cryptoRef = useRef(crypto);
  cryptoRef.current = crypto;

  const createFeed = useCallback(async (name: string, color: string, avatar: string | null) => {
    const id = newFeedId();
    const countRes = await db.execA(`SELECT COALESCE(MAX(key_index), -1) + 1 FROM feeds`);
    const keyIndex = (countRes[0]?.[0] as number) ?? 0;
    const fekHex = deriveNewFeedKey(keyIndex);
    const encryptedFek = encryptFeedKey(fekHex);
    await db.exec(
      `INSERT INTO feeds (id, name, color, avatar, encryption_key, key_index, is_shared, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      [id, encrypt(name), color, avatar ? encrypt(avatar) : null, encryptedFek, keyIndex, 0, Date.now()]
    );
    setActiveFeedId(id);
    showToast('Поток создан', 'success');
  }, [db, encrypt, deriveNewFeedKey, encryptFeedKey, setActiveFeedId]);

  const updateFeed = useCallback(async (id: string, name: string, color: string, avatar: string | null) => {
    await db.exec(
      `UPDATE feeds SET name = ?, color = ?, avatar = ? WHERE id = ?`,
      [encrypt(name), color, avatar ? encrypt(avatar) : null, id]
    );
    showToast('Поток обновлён', 'success');
  }, [db, encrypt]);

  const archiveFeed = useCallback(async (id: string, archived: boolean) => {
    try {
      await db.exec(`UPDATE feeds SET is_archived = ? WHERE id = ?`, [archived ? 1 : 0, id]);
      if (archived && activeFeedId === id) {
        setActiveFeedId(feeds.find(f => f.id !== id && !f.is_archived)?.id ?? null);
      }
      showToast(archived ? 'Поток архивирован' : 'Поток восстановлен из архива', 'success');
    } catch (err) {
      console.error('[archive] failed', err);
      showToast('Не удалось архивировать поток: ' + String(err), 'error');
    }
  }, [db, activeFeedId, feeds, setActiveFeedId]);

  const deleteFeed = useCallback(async (id: string, isShared: boolean) => {
    if (!isShared) {
      // Author deleting their feed: soft-delete notes first so the deletion
      // syncs over Nostr. We MUST wait for flushNow() before hard delete,
      // otherwise the soft-delete changeset can be erased from crsql_changes
      // by the physical DELETE before the engine reads it, leaving "ghost"
      // notes on other devices forever.
      await db.exec(`UPDATE notes SET is_deleted = 1 WHERE feed_id = ?`, [id]);
      const engine = (window as any).__syncEngine;
      if (engine) {
        try {
          await engine.flushNow();
        } catch (err) {
          console.error('[delete-feed] flushNow failed, aborting hard delete to preserve sync state', err);
          showToast('Не удалось отправить удаление на relay. Попробуйте при стабильном соединении.', 'error');
          return;
        }
      }
      await db.exec(`DELETE FROM feeds WHERE id = ?`, [id]);
      await db.exec(`DELETE FROM notes WHERE feed_id = ?`, [id]);
    } else {
      // Reader leaving shared feed: hard delete immediately. SyncEngine won't
      // push hard deletes to the shared channel (can't map __crsql_del to feed_id).
      await db.exec(`DELETE FROM feeds WHERE id = ?`, [id]);
      await db.exec(`DELETE FROM notes WHERE feed_id = ?`, [id]);
      if ((window as any).__syncEngine) {
        setTimeout(() => (window as any).__syncEngine.refreshRelays(), 100);
      }
    }

    if (activeFeedId === id) {
      setActiveFeedId(feeds.find(f => f.id !== id)?.id ?? null);
    }
    showToast('Поток удалён', 'success');
  }, [db, activeFeedId, feeds, setActiveFeedId]);

  const shareFeed = useCallback(async (id: string): Promise<{ notes: any[]; links: any[] } | null> => {
    await db.exec(`UPDATE feeds SET is_shared = 1 WHERE id = ?`, [id]);
    const doSync = async () => {
      const engine = (window as any).__syncEngine;
      if (!engine) return;
      await engine.refreshRelays();
      await engine.resyncFeed(id);
    };
    doSync().catch(e => console.warn('[sync] initial resync failed:', e));
    setTimeout(() => doSync().catch(e => console.warn('[sync] retry resync failed:', e)), 3000);

    const notes = await db.execO(
      `SELECT id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at
       FROM notes WHERE feed_id = ? AND (is_deleted IS NULL OR is_deleted = 0)`,
      [id]
    );
    const links = await db.execO(
      `SELECT l.source_id, l.target_id
         FROM links l
         JOIN notes s ON s.id = l.source_id
         JOIN notes t ON t.id = l.target_id
        WHERE s.feed_id = ? AND t.feed_id = ?
          AND (s.is_deleted IS NULL OR s.is_deleted = 0)
          AND (t.is_deleted IS NULL OR t.is_deleted = 0)`,
      [id, id]
    );
    console.log('[share] snapshot:', (notes as any[]).length, 'notes,', (links as any[]).length, 'links');
    return { notes: notes as any[], links: links as any[] };
  }, [db]);

  const importSharedFeed = useCallback(async (payload: {
    flow_id: string; fek: string; name: string;
    relay?: string; role?: string; author_npub?: string;
    sig?: string;
    notes?: any[]; links?: any[];
  }) => {
    const { flow_id, fek, name, role = 'participant', author_npub } = payload;

    try { assertValidFekHex(fek); }
    catch {
      showToast('Приглашение повреждено: неверный формат ключа.', 'error');
      return;
    }

    // Sender authentication (THREAT_MODEL §S5). If the invite carries a
    // signature, it MUST verify against the embedded author_npub. A bad
    // signature means someone tampered with the FEK / flow_id / name /
    // role in transit — reject outright.
    //
    // Unsigned invites are still accepted (legacy / textarea-pasted invites
    // without sender private key), but we surface this in the UI so the
    // user knows they're trusting an unverified link.
    const verdict = verifyInvitePayload(payload as InvitePayload);
    if (verdict === 'signed-invalid') {
      showToast('Приглашение подделано: подпись не совпадает с автором.', 'error');
      return;
    }
    if (verdict === 'unsigned') {
      // A signature only defends anything if its ABSENCE is visible. Every
      // invite this app produces is signed (FeedsSidebar), so "unsigned" means
      // legacy or forged — and a forger simply omits `sig` to get here. Silent
      // acceptance made §S5 a downgrade away from useless: swap in your own FEK,
      // drop the signature, and the recipient encrypts their notes to you.
      showToast(
        'Приглашение без подписи — отправитель не подтверждён. Принимайте, только если доверяете источнику.',
        'error',
      );
      if (payload.sig || payload.author_npub) {
        // One of the two present but not both — looks half-baked.
        console.warn('[invite] unsigned invite carrying author_npub or sig — sender auth not verified');
      }
    }

    const existing = await db.execO(`SELECT id FROM feeds WHERE id = ?`, [flow_id]) as any[];
    const isNewFeed = existing.length === 0;
    const now = Date.now();
    let notesInserted = 0;

    // Validate FEK against snapshot for NEW feeds (anti-tamper). Without this,
    // an attacker could send a fake invite with random FEK; receiver would
    // write notes encrypted with the attacker's FEK, leaking plaintext to them.
    if (isNewFeed && payload.notes?.length) {
      const fekBytes = hexToBytes(fek);
      const sample = payload.notes.find(n => typeof n.content === 'string' && isEncrypted(n.content));
      if (sample && !canDecryptWith(sample.content, fekBytes)) {
        showToast('Приглашение повреждено или подделано: ключ не расшифровывает вложенные шифы.', 'error');
        return;
      }
    }

    if (isNewFeed) {
      const encryptedFek = encryptFeedKey(fek);
      cryptoRef.current.registerFeedKey(flow_id, fek);

      await db.exec(
        `INSERT INTO feeds (id, name, color, encryption_key, key_index, is_shared, created_at) VALUES (?,?,?,?,?,?,?)`,
        [flow_id, encrypt(name || 'Shared Flow'), '#6095ed', encryptedFek, null, 1, now]
      );
      await db.exec(
        `INSERT OR REPLACE INTO feed_members (feed_id, pubkey, role, added_at) VALUES (?,?,?,?)`,
        [flow_id, nostrPubKey, role, now]
      );
      if (author_npub && author_npub !== nostrPubKey) {
        await db.exec(
          `INSERT OR IGNORE INTO feed_members (feed_id, pubkey, role, added_at) VALUES (?,?,?,?)`,
          [flow_id, author_npub, 'admin', now]
        );
      }
    }
    // For existing feeds: NEVER touch the FEK. Re-importing only merges new
    // rows. Replacing the FEK could brick access to existing notes if a
    // tampered invite slipped through.

    // The snapshot is untrusted input — see sharing/importSanitize.ts.
    const safeNotes = sanitizeImportedNotes(payload.notes ?? [], flow_id);
    for (const n of safeNotes) {
      try {
        await db.exec(
          `INSERT OR IGNORE INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
          [n.id, n.parent_id, n.author_id, n.content, n.sort_key, n.properties, n.feed_id, n.created_at, n.updated_at]
        );
        notesInserted++;
      } catch (err) { console.warn('[invite] note insert failed', err); }
    }

    const safeLinks = sanitizeImportedLinks(payload.links ?? [], new Set(safeNotes.map(n => n.id)));
    for (const l of safeLinks) {
      try {
        await db.exec(
          `INSERT OR IGNORE INTO links (source_id, target_id) VALUES (?,?)`,
          [l.source_id, l.target_id]
        );
      } catch (err) { console.warn('[invite] link insert failed', err); }
    }

    if (isNewFeed) {
      showToast(notesInserted > 0 ? `Поток импортирован. Шифов: ${notesInserted}.` : 'Поток импортирован.', 'success');
    } else {
      showToast(notesInserted > 0 ? `Синхронизировано новых шифов: ${notesInserted}.` : 'Поток уже актуален.', 'info');
    }

    setActiveFeedId(flow_id);

    // Tell SyncEngine to subscribe to the new shared feed immediately. Retry
    // after 3s in case relay connection wasn't ready on first subscribe.
    if ((window as any).__syncEngine) {
      await (window as any).__syncEngine.refreshRelays();
      setTimeout(async () => {
        try { await (window as any).__syncEngine?.refreshRelays(); } catch { /* ignore */ }
      }, 3000);
    }
  }, [db, encrypt, encryptFeedKey, nostrPubKey, setActiveFeedId]);

  return { createFeed, updateFeed, archiveFeed, deleteFeed, shareFeed, importSharedFeed };
}
