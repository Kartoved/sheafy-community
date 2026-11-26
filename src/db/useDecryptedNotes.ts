import { useEffect, useState } from 'react';
import { useDB } from './DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import {
  peekPropsCache, putPropsCache, getOrParseProps,
  peekDecryptCache, putDecryptCache,
} from './notesCache';
import {
  decryptPropsBatchInWorker, decryptBatchInWorker,
  isWorkerReady, whenWorkerReady,
} from '../crypto/decryptWorker';
import { whenFeedsReady, feedsReadySettled } from '../crypto/feedKeyReadiness';
import { SyncEvents } from '../sync/events';

export interface DecryptedNote {
  id: string;
  updatedAt: number;
  content: string;       // decrypted TipTap JSON — only populated for task notes (todo/doing)
  properties: string;    // decrypted plain JSON string
  props: any;            // parsed properties JSON
  text: string;          // retained for back-compat; no longer populated (no consumer reads it)
  feedId: string | null;
  authorId: string | null;
  parentId: string | null;
  createdAt: number;
}

interface Deps {
  db: any;
  decrypt: (s: string) => string;
  decryptForFeed: (s: string, feedId: string) => string;
}

interface Row {
  id: string;
  updated_at: number;
  properties: string;
  feed_id: string | null;
  author_id: string | null;
  parent_id: string | null;
  created_at: number;
}

// ── Shared singleton store ────────────────────────────────────────────────
//
// Both useInbox and useSkillStats (and useDashboardStats) consume the same
// decrypted-note stream. Previously each `useDecryptedNotes()` call was an
// independent hook instance running its own full-table query + *synchronous*
// main-thread decrypt — so a cold load froze the UI, and did so twice.
//
// This module hoists the work into one shared store:
//   • a single full-table query + decrypt pass, fanned out to all subscribers;
//   • decryption runs in the Web Worker (off the main thread);
//   • only `properties` is decrypted for the whole table — `content` (the big
//     TipTap blob) is decrypted lazily and only for task notes (todo/doing),
//     which is all the inbox needs for its first-line preview.

let deps: Deps | null = null;
let boundDb: any = null;
let dbUnsub: (() => void) | null = null;
let notes: DecryptedNote[] = [];
let loadSeq = 0;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function isTaskStatus(status: unknown): boolean {
  return status === 'todo' || status === 'doing';
}

async function load(): Promise<void> {
  if (!deps) return;
  const seq = ++loadSeq;
  const { db, decrypt, decryptForFeed } = deps;

  // Note: `content` (the heavy TipTap blob) is intentionally NOT selected here —
  // aggregations need only `properties`. Task content is fetched lazily below,
  // by id, just for the few todo/doing rows the inbox actually previews.
  // Timed because this scan is the aggregator's known cost centre, and the
  // number that matters is the FIRST one after a reload — measuring it from
  // the console only ever catches a cache this very query has already warmed.
  const scanStart = performance.now();
  const rows = await db.execO(
    `SELECT id, updated_at, created_at, properties, feed_id, author_id, parent_id
     FROM notes
     WHERE is_deleted = 0 AND properties IS NOT NULL`,
  ) as Row[];
  console.debug(`[aggregate] scan ${(performance.now() - scanStart).toFixed(1)}ms, ${rows.length} rows`);
  if (seq !== loadSeq) return;

  // ── Phase 1: properties for every row (worker; cache-first) ──────────────
  const propsById = new Map<string, string>();
  const propMiss: { id: string; encProperties: string; feedId: string | null }[] = [];
  for (const row of rows) {
    const cached = peekPropsCache(row.id, row.updated_at, row.properties);
    if (cached != null) propsById.set(row.id, cached);
    else propMiss.push({ id: row.id, encProperties: row.properties, feedId: row.feed_id });
  }

  if (propMiss.length > 0) {
    // Cold-load gate: wait for useFeeds to register FEKs before the first
    // decrypt (see feedKeyReadiness). Warm refetches skip this.
    if (!feedsReadySettled()) {
      await Promise.race([whenFeedsReady(), new Promise<void>(r => setTimeout(r, 3000))]);
      if (seq !== loadSeq) return;
    }
    if (!isWorkerReady()) await whenWorkerReady().catch(() => {});
    const result = isWorkerReady() ? await decryptPropsBatchInWorker(propMiss).catch(() => null) : null;
    if (seq !== loadSeq) return;
    const byId = new Map(rows.map(r => [r.id, r]));
    if (result) {
      for (const r of result) {
        if (!r.ok) continue;
        const src = byId.get(r.id)!;
        putPropsCache(r.id, src.updated_at, r.properties, src.properties);
        propsById.set(r.id, r.properties);
      }
    } else {
      // Fallback: synchronous main-thread props decrypt (worker disabled / tests).
      for (const m of propMiss) {
        const row = byId.get(m.id)!;
        const dec = m.feedId ? (s: string) => decryptForFeed(s, m.feedId!) : decrypt;
        try {
          const p = dec(m.encProperties);
          putPropsCache(m.id, row.updated_at, p, m.encProperties);
          propsById.set(m.id, p);
        } catch { /* skip — leave out of propsById, filtered below */ }
      }
    }
  }

  // ── Build notes + collect task rows that still need content ──────────────
  const out: (DecryptedNote | null)[] = new Array(rows.length);
  const contentMiss: { i: number; id: string; encProperties: string; feedId: string | null }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const properties = propsById.get(row.id);
    if (properties == null) { out[i] = null; continue; } // decrypt failed — skip
    const props = getOrParseProps(row.id, row.updated_at, properties);
    const note: DecryptedNote = {
      id: row.id,
      updatedAt: row.updated_at,
      content: '',
      properties,
      props,
      text: '',
      feedId: row.feed_id,
      authorId: row.author_id,
      parentId: row.parent_id,
      createdAt: Number(row.created_at) || 0,
    };
    out[i] = note;
    if (isTaskStatus(props.status)) {
      const full = peekDecryptCache(row.id, row.updated_at, undefined, row.properties);
      if (full) note.content = full.content;
      else contentMiss.push({ i, id: row.id, encProperties: row.properties, feedId: row.feed_id });
    }
  }

  // ── Phase 2: content for task notes only — fetch the heavy blob by id just
  //    for cache-missed tasks, then decrypt in the worker (cache-first) ──────
  if (contentMiss.length > 0) {
    // Fetch encrypted content for exactly these ids (batched under SQLite's
    // variable limit). Most refetches hit the cache here and skip the query.
    const encContentById = new Map<string, string>();
    for (let off = 0; off < contentMiss.length; off += 400) {
      const chunk = contentMiss.slice(off, off + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const cRows = await db.execO(
        `SELECT id, content FROM notes WHERE id IN (${placeholders})`,
        chunk.map(m => m.id),
      ) as { id: string; content: string | null }[];
      if (seq !== loadSeq) return;
      for (const r of cRows) encContentById.set(r.id, r.content || '');
    }

    const decRows = contentMiss.map(m => ({
      id: m.id, encContent: encContentById.get(m.id) || '', encProperties: m.encProperties, feedId: m.feedId,
    }));
    const result = isWorkerReady() ? await decryptBatchInWorker(decRows).catch(() => null) : null;
    if (seq !== loadSeq) return;
    if (result) {
      for (let k = 0; k < result.length; k++) {
        const r = result[k];
        const m = contentMiss[k];
        const note = out[m.i];
        if (!note) continue;
        if (r.ok) {
          putDecryptCache(r.id, note.updatedAt, r.content, r.properties, encContentById.get(m.id), m.encProperties);
          note.content = r.content;
        }
      }
    } else {
      for (const m of contentMiss) {
        const note = out[m.i];
        if (!note) continue;
        const dec = m.feedId ? (s: string) => decryptForFeed(s, m.feedId!) : decrypt;
        try { note.content = dec(encContentById.get(m.id) || ''); } catch { /* leave empty */ }
      }
    }
  }

  if (seq !== loadSeq) return;
  notes = out.filter((n): n is DecryptedNote => n !== null);
  emit();
}

function scheduleLoad(): void {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    load();
  }, 150);
}

/** Bind the store to the current db + crypto fns. Idempotent per render. Only
 *  triggers a (re)load when the db instance changes or on the first bind. */
function setDeps(next: Deps): void {
  const first = deps === null;
  const dbChanged = boundDb !== next.db;
  deps = next; // always adopt the latest crypto closures for the sync fallback
  if (dbChanged) {
    dbUnsub?.();
    boundDb = next.db;
    notes = [];
    const unsubDb = next.db.onUpdate((_: any, __: any, tblName: string) => {
      if (tblName === 'notes' || tblName === 'crsql_changes') scheduleLoad();
    });
    // Rows applied from the relay go in through the crsql_changes virtual table,
    // which doesn't reliably fire onUpdate for `notes` — useNotes listens for the
    // engine's own event for the same reason. Without it, a status changed on
    // another device stayed stale on the dashboard/inbox until a local edit.
    SyncEvents.addEventListener('sync', scheduleLoad);
    dbUnsub = () => { unsubDb(); SyncEvents.removeEventListener('sync', scheduleLoad); };
  }
  if (first || dbChanged) load();
}

// Central decrypted-note stream. See store notes above.
export function useDecryptedNotes(enabled = true): DecryptedNote[] {
  const db = useDB();
  const { decrypt, decryptForFeed } = useCrypto();
  const [snapshot, setSnapshot] = useState<DecryptedNote[]>(notes);

  useEffect(() => {
    if (!enabled) return;
    setDeps({ db, decrypt, decryptForFeed });
    const listener = () => setSnapshot(notes);
    listeners.add(listener);
    listener(); // sync up in case a load already completed before we subscribed
    return () => { listeners.delete(listener); };
  }, [enabled, db, decrypt, decryptForFeed]);

  return snapshot;
}
