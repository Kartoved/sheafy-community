import { useEffect, useState } from 'react';
import { useDB } from './DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { SyncEvents } from '../sync/events';
import { getOrDecrypt, peekDecryptCache, putDecryptCache } from './notesCache';
import { decryptBatchInWorker, isWorkerReady, whenWorkerReady, type DecryptResult } from '../crypto/decryptWorker';
import { whenFeedsReady, feedsReadySettled, markFeedsReady } from '../crypto/feedKeyReadiness';
import { getOptimisticFor, reconcileOptimistic, subscribeOptimistic } from './optimisticNotes';

export interface Note {
  id: string;
  parent_id: string | null;
  author_id: string;
  content: string;
  sort_key: string;
  properties: string;
  view_mode: string;
  feed_id: string | null;
  created_at: number;
  updated_at: number;
  is_deleted: number;
  is_pinned: number;
  depth: number;
}

export interface Feed {
  id: string;
  name: string;
  avatar: string | null;
  color: string;
  encryption_key: string | null;
  key_index: number | null;
  is_shared: number;
  is_archived: number;
  created_at: number;
}

export type FeedRole = 'owner' | 'admin' | 'participant' | 'reader';

export interface FeedMember {
  feed_id: string;
  pubkey: string;
  role: FeedRole;
  added_at: number;
}

// Защита целостности графа
export async function rescueOrphans(db: any) {
  const all = await db.execO(`SELECT id, parent_id FROM notes WHERE parent_id IS NOT NULL`);
  const parentMap = new Map<string, string | null>();
  all.forEach((n: any) => parentMap.set(n.id, n.parent_id));

  let cyclesFixed = 0;
  for (const node of all) {
    let curr = node.parent_id;
    const seen = new Set([node.id]);
    while (curr) {
      if (seen.has(curr)) {
        await db.exec(`UPDATE notes SET parent_id = NULL WHERE id = ?`, [node.id]);
        cyclesFixed++;
        break;
      }
      seen.add(curr);
      curr = parentMap.get(curr) || null;
    }
  }
  if (cyclesFixed > 0) {
    console.warn(`Внимание: разорвано ${cyclesFixed} циклических ссылок.`);
  }

  // Mark children of deleted notes as deleted too (cascade cleanup)
  await db.exec(`
    WITH RECURSIVE deleted_tree AS (
      SELECT id FROM notes WHERE is_deleted = 1
      UNION ALL
      SELECT n.id FROM notes n JOIN deleted_tree d ON n.parent_id = d.id
    )
    UPDATE notes SET is_deleted = 1
    WHERE id IN (SELECT id FROM deleted_tree) AND is_deleted = 0
  `);
}

/** Merge optimistic notes into the real fetch result.
 *  - Root inserts (parent_id == null) go above non-pinned roots.
 *  - Replies go directly under their parent in the existing list. */
function mergeOptimistic(real: Note[], optimistic: Note[]): Note[] {
  if (optimistic.length === 0) return real;
  const realIds = new Set(real.map(n => n.id));
  const fresh = optimistic.filter(n => !realIds.has(n.id));
  if (fresh.length === 0) return real;

  const out = [...real];
  for (const note of fresh) {
    if (note.parent_id == null) {
      // Find first non-pinned root and insert before it.
      const idx = out.findIndex(n => n.depth === 0 && !n.is_pinned);
      out.splice(idx === -1 ? out.length : idx, 0, note);
    } else {
      const parentIdx = out.findIndex(n => n.id === note.parent_id);
      if (parentIdx === -1) {
        out.push(note);
      } else {
        out.splice(parentIdx + 1, 0, note);
      }
    }
  }
  return out;
}

const FIRST_PAGE_SIZE = 32;
const HISTORY_BATCH_SIZE = 256;
const EMPTY_NOTES: Note[] = [];

export function useNotes(parentId: string | null = null, feedId: string | null = null, enabled = true) {
  const db = useDB();
  const { decryptForFeed, decrypt } = useCrypto();
  const [page, setPage] = useState<{
    parentId: string | null; feedId: string | null; notes: Note[]; loading: boolean;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let isMounted = true;
    let lastReal: Note[] = [];
    let complete = false;

    const publish = () => {
      setPage({ parentId, feedId, notes: mergeOptimistic(lastReal, getOptimisticFor(parentId, feedId)), loading: !complete });
    };

    const readTree = async (preview: boolean) => {
      const rootFilter = parentId ? 'id = ?' : feedId ? 'parent_id IS NULL AND feed_id = ?' : 'parent_id IS NULL';
      // Limit both the starting roots and the recursive traversal. SQLite's
      // priority queue visits the same pinned/date/path prefix as the full tree.
      const rootLimit = preview ? 'ORDER BY is_pinned DESC, created_at DESC, sort_key, id LIMIT ?' : '';
      const order = 'root_is_pinned DESC, root_created_at DESC, path_str ASC, id ASC';
      const scope = parentId ?? feedId;
      const params: (string | number)[] = scope ? [scope] : [];
      if (preview) params.push(FIRST_PAGE_SIZE + 1, FIRST_PAGE_SIZE + 1);
      return await db.execO(`WITH RECURSIVE roots AS (
          SELECT * FROM notes WHERE is_deleted = 0 AND ${rootFilter} ${rootLimit}
        ), thread_tree AS (
          SELECT roots.*, 0 AS depth, created_at AS root_created_at, sort_key AS path_str, is_pinned AS root_is_pinned FROM roots
          UNION ALL
          SELECT n.*, tt.depth + 1 AS depth, tt.root_created_at AS root_created_at,
            tt.path_str || '/' || n.sort_key AS path_str, tt.root_is_pinned AS root_is_pinned
          FROM notes n JOIN thread_tree tt ON n.parent_id = tt.id WHERE n.is_deleted = 0
          ${preview ? `ORDER BY ${order} LIMIT ?` : ''}
        ) SELECT * FROM thread_tree ORDER BY ${order}`, params) as Note[];
    };

    const decryptRows = async (res: Note[]) => {
      // Two-phase decrypt:
      //   1. Resolve cache hits synchronously — most refetches are warm
      //      (autosave, sync events) so this branch carries the bulk.
      //   2. Send the misses to the worker in one batch so the main
      //      thread stays interactive during cold loads of large feeds.
      const out: Note[] = new Array(res.length);
      const missIdx: number[] = [];
      const missRows: { id: string; encContent: string; encProperties: string; feedId: string | null }[] = [];

      for (let i = 0; i < res.length; i++) {
        const row = res[i];
        const fid = row.feed_id || feedId;
        const cached = peekDecryptCache(row.id, row.updated_at, row.content, row.properties);
        if (cached) {
          out[i] = { ...row, content: cached.content, properties: cached.properties };
        } else {
          missIdx.push(i);
          missRows.push({ id: row.id, encContent: row.content, encProperties: row.properties, feedId: fid });
        }
      }

      // On a cold load, hold the first decrypt until useFeeds has registered the
      // per-feed FEKs — otherwise rows from FEK-encrypted feeds would briefly
      // render as "[Ошибка расшифровки]" before the keys land. Warm refetches
      // skip this entirely (already settled). 3s ceiling so a feeds-load failure
      // never wedges the feed.
      if (missRows.length > 0 && !feedsReadySettled()) {
        await Promise.race([whenFeedsReady(), new Promise<void>(r => setTimeout(r, 3000))]);
        if (!isMounted) return;
      }

      // Prefer the off-thread worker. On a cold refresh it may still be spinning
      // up when the first fetch fires — wait for it rather than falling straight
      // to a synchronous main-thread decrypt, which freezes the UI for ~2s when
      // there are thousands of notes.
      let workerResult: DecryptResult[] | null = null;
      if (missRows.length > 0) {
        if (!isWorkerReady()) await whenWorkerReady().catch(() => {});
        if (!isMounted) return;
        if (isWorkerReady()) {
          workerResult = await decryptBatchInWorker(missRows).catch(() => null);
        }
      }

      if (!isMounted) return;
      if (workerResult) {
        for (let k = 0; k < workerResult.length; k++) {
          const r = workerResult[k];
          const i = missIdx[k];
          out[i] = { ...res[i], content: r.content, properties: r.properties };
          if (r.ok) putDecryptCache(r.id, res[i].updated_at, r.content, r.properties, res[i].content, res[i].properties);
        }
      } else {
        // Without a worker, yield during long decrypts so the first cards stay usable.
        for (let k = 0; k < missIdx.length; k++) {
          if (k > 0 && k % 64 === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (!isMounted) return;
          }
          const i = missIdx[k];
          const row = res[i];
          const fid = row.feed_id || feedId;
          const dec = fid ? (s: string) => decryptForFeed(s, fid) : decrypt;
          const { content, properties } = getOrDecrypt(
            row.id, row.updated_at, row.content, row.properties, dec,
          );
          out[i] = { ...row, content, properties };
        }
      }

      return out;
    };

    let running = false;
    let refreshPending = false;
    const fetchNotes = async () => {
      if (running) { refreshPending = true; return; }
      running = true;
      try {
        do {
          refreshPending = false;
          const preview = !complete && !parentId;
          let rows = await readTree(preview);
          if (!isMounted) return;
          let all: Note[] | undefined;
          if (preview && rows.length > FIRST_PAGE_SIZE) {
            const first = await decryptRows(rows.slice(0, FIRST_PAGE_SIZE));
            if (!isMounted || !first) return;
            lastReal = first;
            publish();
            // Let React commit the first cards before requesting the history.
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (!isMounted) return;
            rows = await readTree(false);
            all = [];
            // A thread opened from the first page can use the worker between batches.
            for (let offset = 0; offset < rows.length; offset += HISTORY_BATCH_SIZE) {
              if (!isMounted) return;
              const batch = await decryptRows(rows.slice(offset, offset + HISTORY_BATCH_SIZE));
              if (!batch) return;
              all.push(...batch);
            }
          } else {
            all = await decryptRows(rows);
          }
          if (!isMounted || !all) return;
          complete = true;
          lastReal = all;
          reconcileOptimistic(new Set(all.map(n => n.id)));
          publish();
        } while (refreshPending && isMounted);
      } finally {
        running = false;
      }
    };

    publish();
    void fetchNotes();
    const unsubOpt = subscribeOptimistic(publish);

    // Coalesce bursts of onUpdate / sync events into a single refetch.
    // Bursts happen during typing (autosave + crsql_changes), import,
    // and Nostr sync delivering many rows.
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleFetch = () => {
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (isMounted) fetchNotes();
      }, 150);
    };

    const cleanup = db.onUpdate((_: any, __: any, tblName: string) => {
      // sync_relays is updated after remote changes are applied via crsql_changes
      // (which doesn't trigger onUpdate for the actual tables written by the virtual table).
      if (tblName === 'notes' || tblName === 'sync_relays' || tblName === 'crsql_changes') scheduleFetch();
    });

    // Listen to our custom event for infallible sync refreshing
    const syncListener = () => scheduleFetch();
    SyncEvents.addEventListener('sync', syncListener);

    return () => {
      isMounted = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      cleanup();
      SyncEvents.removeEventListener('sync', syncListener);
      unsubOpt();
    };
  }, [db, parentId, feedId, enabled]);

  if (enabled && page && page.parentId === parentId && page.feedId === feedId) return page;
  return { notes: EMPTY_NOTES, loading: true };
}

/** Returns the effective role for myPubKey in a given feed.
 *  Returns 'owner' if myPubKey matches the feed's author (is_shared=0 personal feed),
 *  otherwise looks up feed_members. Falls back to 'admin' for shared feeds with no member row (backwards compat). */
export function useFeedRole(feedId: string | null, myPubKey: string): FeedRole {
  const db = useDB();
  const [role, setRole] = useState<FeedRole>('owner');

  useEffect(() => {
    if (!feedId || !myPubKey) { setRole('owner'); return; }
    let isMounted = true;
    const fetchRole = async () => {
      const rows = await db.execO(
        `SELECT role FROM feed_members WHERE feed_id = ? AND pubkey = ?`,
        [feedId, myPubKey]
      ) as any[];
      if (!isMounted) return;
      if (rows.length > 0) {
        setRole(rows[0].role as FeedRole);
      } else {
        // No member row — treat as owner (personal feed or legacy shared feed)
        setRole('owner');
      }
    };
    fetchRole();
    const cleanup = db.onUpdate((_: any, __: any, tbl: string) => {
      if (tbl === 'feed_members') fetchRole();
    });
    return () => { isMounted = false; cleanup(); };
  }, [db, feedId, myPubKey]);

  return role;
}

export function useFeeds() {
  const db = useDB();
  const { decrypt, decryptFeedKey, registerFeedKey, markFeedShared } = useCrypto();
  const [feeds, setFeeds] = useState<Feed[] | null>(null);

  useEffect(() => {
    let isMounted = true;

    const fetchFeeds = async () => {
      const res = await db.execO(`SELECT * FROM feeds ORDER BY created_at ASC`);
      const decrypted = (res as Feed[]).map(row => {
        // Mark shared BEFORE attempting FEK decrypt, so a corrupt/missing key
        // still prevents writes from silently using the master key.
        if (row.encryption_key || row.is_shared === 1) {
          markFeedShared(row.id);
        }
        if (row.encryption_key) {
          try {
            const fekHex = decryptFeedKey(row.encryption_key);
            registerFeedKey(row.id, fekHex);
          } catch { /* corrupt key — encryptForFeed will throw FekMissingError */ }
        }
        return {
          ...row,
          name: decrypt(row.name),
          avatar: row.avatar ? decrypt(row.avatar) : null,
        };
      });
      // Every startup FEK is now registered (master map + worker) — unblock the
      // decrypt consumers that were holding their first pass. Idempotent.
      markFeedsReady();
      if (isMounted) setFeeds(decrypted);
    };

    fetchFeeds();

    const cleanup = db.onUpdate((_: any, __: any, tblName: string) => {
      if (tblName === 'feeds' || tblName === 'sync_relays' || tblName === 'crsql_changes') fetchFeeds();
    });

    const syncListener = () => fetchFeeds();
    SyncEvents.addEventListener('sync', syncListener);

    return () => {
      isMounted = false;
      cleanup();
      SyncEvents.removeEventListener('sync', syncListener);
    };
  }, [db]);

  return feeds;
}
