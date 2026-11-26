// @vitest-environment happy-dom
//
// E2E-style test for backup → wipe → restore. The actual CR-SQLite WASM is
// out of scope here (too heavy, too OPFS-bound), but the roundtrip *logic*
// (build payload, snapshot to storage, wipe DB, hydrate from snapshot, verify
// plaintext recovers byte-for-byte) is exactly the load-bearing path from
// THREAT_MODEL §S7.
//
// We use a tiny in-memory fake DB that implements just the SQL patterns
// useBackupActions issues. Real crypto runs end-to-end — so we catch:
//   • forgetting to re-encrypt on restore
//   • wrong column order in INSERT bindings
//   • resurrect vs replace logic mixing up
//   • FEK regeneration breaking later decrypt
//   • plaintext leaking into the snapshot itself

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { encrypt as cipherEncrypt, decrypt as cipherDecrypt } from '../../crypto/cipher';

// ── In-memory IDB shim for autoBackup.ts ──────────────────────────────────
// We don't ship fake-indexeddb. autoBackup uses a tiny IDB API surface;
// stub it with a Map. listBackups also tries OPFS — that throws and is caught.

const snapshotStore = new Map<string, string>();
let snapshotCounter = 0;

vi.mock('../../utils/autoBackup', async () => {
  return {
    // Mirrors the real module: it stores an opaque string and hands it back
    // untouched. Encrypting it is the caller's job.
    saveBackup: async (serialized: string) => {
      const name = `backup-test-${++snapshotCounter}.json`;
      snapshotStore.set(name, serialized);
      return name;
    },
    loadBackup: async (name: string) => {
      const blob = snapshotStore.get(name);
      if (blob === undefined) throw new Error(`backup ${name} not found`);
      return blob;
    },
    listBackups: async () => [...snapshotStore.keys()].map(name => ({
      name, date: new Date(), size: snapshotStore.get(name)!.length,
    })),
    deleteBackup: async (name: string) => { snapshotStore.delete(name); },
    shouldShowBackupReminder: () => false,
    markBackupDone: () => {},
    // Mirrors the real migration: rewrite in place whatever is still readable.
    encryptLegacyBackups: async (
      encryptBlob: (p: string) => string,
      isPlaintext: (b: string) => boolean,
    ) => {
      let converted = 0;
      for (const [name, blob] of [...snapshotStore.entries()]) {
        if (!isPlaintext(blob)) continue;
        snapshotStore.set(name, encryptBlob(blob));
        converted++;
      }
      return { converted, failed: 0 };
    },
  };
});

// ── Fake DB ───────────────────────────────────────────────────────────────
// Just enough SQL pattern matching to support useBackupActions.

interface NoteRow {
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
}
interface FeedRow {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
  encryption_key: string | null;
  key_index: number | null;
  is_shared: number;
  created_at: number;
}

function makeFakeDb() {
  const notes: NoteRow[] = [];
  const feeds: FeedRow[] = [];

  const exec = async (sql: string, params: any[] = []) => {
    if (/^\s*DELETE FROM notes\s*$/i.test(sql)) {
      notes.length = 0; return;
    }
    if (/^\s*DELETE FROM feeds\s*$/i.test(sql)) {
      feeds.length = 0; return;
    }
    if (/INSERT\s+OR\s+IGNORE\s+INTO feeds/i.test(sql)) {
      const [id, name, color, avatar, encryption_key, key_index, is_shared, created_at] = params;
      if (feeds.some(f => f.id === id)) return;
      feeds.push({ id, name, color, avatar, encryption_key, key_index, is_shared, created_at });
      return;
    }
    if (/INSERT\s+INTO notes/i.test(sql)) {
      const [id, parent_id, author_id, content, sort_key, properties, view_mode, feed_id, created_at, updated_at, is_deleted] = params;
      notes.push({ id, parent_id, author_id, content, sort_key, properties, view_mode, feed_id, created_at, updated_at, is_deleted });
      return;
    }
    if (/^\s*UPDATE notes SET content = \?, properties = \?, updated_at = \? WHERE id = \?/i.test(sql)) {
      const [content, properties, updated_at, id] = params;
      const n = notes.find(r => r.id === id);
      if (n) { n.content = content; n.properties = properties; n.updated_at = updated_at; }
      return;
    }
    if (/UPDATE notes SET is_deleted = 0, content = \?, properties = \?, updated_at = \? WHERE id = \?/i.test(sql)) {
      const [content, properties, updated_at, id] = params;
      const n = notes.find(r => r.id === id);
      if (n) { n.is_deleted = 0; n.content = content; n.properties = properties; n.updated_at = updated_at; }
      return;
    }
    throw new Error(`fake-db: unhandled exec SQL: ${sql}`);
  };

  const execO = async (sql: string, params: any[] = []) => {
    if (/SELECT is_deleted, content, properties, feed_id FROM notes WHERE id = \?/i.test(sql)) {
      const n = notes.find(r => r.id === params[0]);
      return n ? [{ is_deleted: n.is_deleted, content: n.content, properties: n.properties, feed_id: n.feed_id }] : [];
    }
    if (/SELECT \* FROM notes WHERE is_deleted = 0/i.test(sql)) {
      return notes.filter(n => n.is_deleted === 0).map(r => ({ ...r }));
    }
    if (/SELECT \* FROM feeds/i.test(sql)) {
      return feeds.map(r => ({ ...r }));
    }
    throw new Error(`fake-db: unhandled execO SQL: ${sql}`);
  };

  const execA = async (sql: string, params: any[] = []) => {
    if (/SELECT COALESCE\(MAX\(key_index\), -1\) \+ 1 FROM feeds/i.test(sql)) {
      const max = feeds.reduce((m, f) => Math.max(m, f.key_index ?? -1), -1);
      return [[max + 1]];
    }
    if (/SELECT 1 FROM feeds WHERE id = \?/i.test(sql)) {
      return feeds.some(f => f.id === params[0]) ? [[1]] : [];
    }
    throw new Error(`fake-db: unhandled execA SQL: ${sql}`);
  };

  const connection = { exec, execO, execA };
  const tx = async (callback: (db: typeof connection) => Promise<void>) => {
    const oldNotes = structuredClone(notes);
    const oldFeeds = structuredClone(feeds);
    try { await callback(connection); } catch (error) {
      notes.splice(0, notes.length, ...oldNotes);
      feeds.splice(0, feeds.length, ...oldFeeds);
      throw error;
    }
  };
  return { ...connection, tx, _state: { notes, feeds } };
}

// ── Mock the DB + Crypto contexts ─────────────────────────────────────────

let fakeDb: ReturnType<typeof makeFakeDb>;

// Master key + FEK used by the test (deterministic, never production).
const MASTER_KEY = new Uint8Array(32).fill(0x11);
const EXPORT_KEY = new Uint8Array(32).fill(0xBB);
const ORIGINAL_FEK = new Uint8Array(32).fill(0x22);

// Stateful FEK registry — simulates the real CryptoContext, which holds
// per-feed FEKs in memory and updates them when `registerFeedKey` is called.
// Restore derives a new FEK via deriveNewFeedKey AND stores it in
// feeds.encryption_key, but the *in-memory* registry only gets the new FEK
// once useFeeds refetches and re-registers. This mock approximates that
// behavior so the test reflects real intra-session state.
const fekRegistry = new Map<string, Uint8Array>();
let nextDerivedFek = new Uint8Array(32).fill(0x33);

function feedEncryptForId(s: string, feedId: string | null): string {
  if (!feedId) return cipherEncrypt(s, MASTER_KEY);
  const fek = fekRegistry.get(feedId);
  if (fek) return cipherEncrypt(s, fek);
  return cipherEncrypt(s, MASTER_KEY); // non-shared fallback
}
function feedDecryptForId(s: string, feedId: string | null): string {
  if (!feedId) return cipherDecrypt(s, MASTER_KEY);
  const fek = fekRegistry.get(feedId);
  if (fek) {
    try { return cipherDecrypt(s, fek); } catch { /* fall through */ }
  }
  return cipherDecrypt(s, MASTER_KEY);
}

vi.mock('../../db/DBContext', () => ({
  useDB: () => fakeDb,
}));

vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({
    encrypt: (s: string) => cipherEncrypt(s, MASTER_KEY),
    decrypt: (s: string) => cipherDecrypt(s, MASTER_KEY),
    encryptForFeed: feedEncryptForId,
    decryptForFeed: feedDecryptForId,
    deriveNewFeedKey: (_keyIndex: number) => {
      const hex = Array.from(nextDerivedFek).map(b => b.toString(16).padStart(2, '0')).join('');
      return hex;
    },
    decryptFeedKey: (wrapped: string) => cipherDecrypt(wrapped, MASTER_KEY),
    encryptFeedKey: (fekHex: string) => cipherEncrypt(fekHex, MASTER_KEY),
    registerFeedKey: (feedId: string, fekHex: string) => {
      const bytes = new Uint8Array(fekHex.length / 2);
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(fekHex.substr(i * 2, 2), 16);
      fekRegistry.set(feedId, bytes);
    },
    // Backups are encrypted at rest with a key distinct from the content key,
    // so a leaked backup does not hand over the live corpus.
    encryptBackup: (plain: string) => cipherEncrypt(plain, EXPORT_KEY),
    decryptBackup: (blob: string) => cipherDecrypt(blob, EXPORT_KEY),
    nostrPubKey: 'npub-test',
  }),
}));

// Toast is a side-effect — silence it, but keep the calls for assertions.
const toasts: Array<[string, string]> = [];
vi.mock('../../components/Toast', () => ({
  showToast: (msg: string, kind: string) => { toasts.push([msg, kind]); },
}));

// Capture the file a user would download.
let downloaded: { text: string; name: string } | null = null;
vi.mock('../../utils/download', () => ({
  triggerDownload: async (blob: Blob, name: string) => {
    downloaded = { text: await blob.text(), name };
  },
}));

/** What an <input type=file> change event looks like to importFile. */
function fileEvent(text: string): any {
  return { target: { files: [{ text: async () => text }], value: 'x' } };
}

// ── Helper: pre-populate fake DB with a known dataset ─────────────────────
function seedDB() {
  // Personal feed note
  fakeDb._state.notes.push({
    id: 'note-1', parent_id: null, author_id: 'npub-test',
    content: cipherEncrypt('hello personal', MASTER_KEY),
    sort_key: '001',
    properties: cipherEncrypt('{"status":"todo"}', MASTER_KEY),
    view_mode: 'list', feed_id: null,
    created_at: 1000, updated_at: 1000, is_deleted: 0,
  });
  // Shared feed note
  fakeDb._state.notes.push({
    id: 'note-2', parent_id: null, author_id: 'npub-test',
    content: cipherEncrypt('hello shared', ORIGINAL_FEK),
    sort_key: '002',
    properties: cipherEncrypt('{"status":"doing"}', ORIGINAL_FEK),
    view_mode: 'list', feed_id: 'work-feed',
    created_at: 2000, updated_at: 2000, is_deleted: 0,
  });
  // Personal feed
  fakeDb._state.feeds.push({
    id: 'personal', name: cipherEncrypt('Личное', MASTER_KEY), color: '#888',
    avatar: null, encryption_key: null, key_index: null, is_shared: 0, created_at: 100,
  });
  // Shared feed
  fakeDb._state.feeds.push({
    id: 'work-feed', name: cipherEncrypt('Work', MASTER_KEY), color: '#f97316',
    avatar: null,
    encryption_key: cipherEncrypt('22'.repeat(32), MASTER_KEY), // original FEK encrypted-w-master
    key_index: 0, is_shared: 1, created_at: 200,
  });
}

import { parseSnapshot } from '../../utils/backupFile';
import { useBackupActions } from '../../hooks/useBackupActions';

beforeEach(() => {
  snapshotStore.clear();
  snapshotCounter = 0;
  fakeDb = makeFakeDb();
  fekRegistry.clear();
  fekRegistry.set('work-feed', ORIGINAL_FEK);
  nextDerivedFek = new Uint8Array(32).fill(0x33);
  toasts.length = 0;
  downloaded = null;
});

it('updates with a missing feed key and restores the original ciphertext and wrapped key', async () => {
  seedDB();
  fekRegistry.clear();
  const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
  const original = { ...fakeDb._state.notes[1] };
  const wrapped = fakeDb._state.feeds[1].encryption_key;
  await act(async () => { await result.current.backupBeforeUpdate(); });
  expect(snapshotStore.size).toBe(1);
  const name = [...snapshotStore.keys()][0];
  expect(snapshotStore.get(name)).not.toContain(original.content);
  await act(async () => { await result.current.restoreBackup(name, 'replace'); });
  expect(fakeDb._state.feeds[1].encryption_key).toBe(wrapped);
  expect(fakeDb._state.notes[1]).toMatchObject(original);
  expect(feedDecryptForId(original.content, original.feed_id)).toBe('hello shared');
});

it('keeps a partly readable note, feed metadata and the rest of the corpus after replacement', async () => {
  seedDB();
  const unknownKey = new Uint8Array(32).fill(0x77);
  const lostContent = cipherEncrypt('recover me', unknownKey);
  const lostName = cipherEncrypt('lost feed', unknownKey);
  fakeDb._state.notes[1].content = lostContent;
  fakeDb._state.feeds[1].name = lostName;
  const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
  await act(async () => { await result.current.backupBeforeUpdate(); });
  const name = [...snapshotStore.keys()][0];
  const decrypted = cipherDecrypt(snapshotStore.get(name)!, EXPORT_KEY);
  expect(() => JSON.parse(decrypted)).toThrow(); // old replace stops before its first DELETE
  await act(async () => { await result.current.restoreBackup(name, 'replace'); });
  expect(fakeDb._state.feeds[1].name).toBe(lostName);
  expect(fakeDb._state.notes[1].content).toBe(lostContent);
  expect(feedDecryptForId(fakeDb._state.notes[1].properties, 'work-feed')).toBe('{"status":"doing"}');
  expect(feedDecryptForId(fakeDb._state.notes[0].content, null)).toBe('hello personal');
});

it('rolls back replacement when a recovery field is malformed', async () => {
  seedDB();
  const original = structuredClone(fakeDb._state);
  const broken = { version: 3, feeds: [], notes: [{ id: 'bad', content: { ciphertext: 'plain' } }] };
  snapshotStore.set('broken', cipherEncrypt(JSON.stringify(broken), EXPORT_KEY));
  const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
  await act(async () => { await result.current.restoreBackup('broken', 'replace'); });
  expect(toasts[toasts.length - 1]?.[1]).toBe('error');
  expect(fakeDb._state).toEqual(original);
});

// ── Tests ─────────────────────────────────────────────────────────────────

describe('Backup roundtrip — replace mode', () => {
  it('full snapshot survives wipe + restore', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));

    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));
    const name = result.current.backupList[0].name;

    // Verify the snapshot itself doesn't carry FEK or ciphertext-shaped notes.
    // The blob on disk is encrypted; read it the way the app does.
    const snapshot = JSON.parse(cipherDecrypt(snapshotStore.get(name)!, EXPORT_KEY));
    expect(snapshot.feeds.every((f: any) => f.encryption_key === null)).toBe(true);
    // Plaintext from notes IS in the snapshot (it's a decrypted backup).
    expect(snapshot.notes.find((n: any) => n.id === 'note-1').content).toBe('hello personal');
    expect(snapshot.notes.find((n: any) => n.id === 'note-2').content).toBe('hello shared');

    // Restore in replace mode wipes DB then re-creates. The new FEK is the
    // mocked deterministic 33-byte value.
    await act(async () => { await result.current.restoreBackup(name, 'replace'); });

    // DB now has 2 feeds + 2 notes, all re-encrypted.
    expect(fakeDb._state.feeds.length).toBe(2);
    expect(fakeDb._state.notes.length).toBe(2);

    // Crucial check: stored values must be ciphertext (enc1: prefix), never plaintext.
    for (const n of fakeDb._state.notes) {
      expect(n.content.startsWith('enc2:')).toBe(true);
      expect(n.content.includes('hello')).toBe(false);
      expect(n.properties.startsWith('enc2:')).toBe(true);
    }
    for (const f of fakeDb._state.feeds) {
      expect(f.name.startsWith('enc2:')).toBe(true);
      // After restore every feed has a fresh FEK (even the personal one — restore re-keys all).
      expect(f.encryption_key).not.toBeNull();
    }

    // Decrypt the restored notes. Personal note → master key. Shared note →
    // the NEW FEK (33-pattern) that was derived and registered during restore.
    // Before the FEK-rotation fix (registerFeedKey call inside restoreBackup),
    // this would have been encrypted with the stale ORIGINAL_FEK and would
    // have become undecryptable on the next page reload.
    const NEW_FEK = new Uint8Array(32).fill(0x33);
    const note2 = fakeDb._state.notes.find(n => n.id === 'note-2')!;
    expect(cipherDecrypt(note2.content, NEW_FEK)).toBe('hello shared');
    const note1 = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    expect(cipherDecrypt(note1.content, MASTER_KEY)).toBe('hello personal');
  });
});

describe('Backup roundtrip — resurrect mode', () => {
  it('soft-deleted note is brought back to life with content intact', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));

    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));
    const name = result.current.backupList[0].name;

    // Tombstone note-1
    const n1 = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    n1.is_deleted = 1;

    await act(async () => { await result.current.restoreBackup(name, 'resurrect'); });

    // note-1 came back, is_deleted = 0, with valid ciphertext.
    const after = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    expect(after.is_deleted).toBe(0);
    expect(after.content.startsWith('enc2:')).toBe(true);
    // Decryptable with master key (personal feed).
    expect(cipherDecrypt(after.content, MASTER_KEY)).toBe('hello personal');

    // note-2 was live — must NOT be re-inserted or duplicated.
    expect(fakeDb._state.notes.filter(n => n.id === 'note-2').length).toBe(1);
  });

  it('completely missing note is inserted as new', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));
    const name = result.current.backupList[0].name;

    // Hard-remove note-1 from the live DB.
    const idx = fakeDb._state.notes.findIndex(n => n.id === 'note-1');
    fakeDb._state.notes.splice(idx, 1);

    await act(async () => { await result.current.restoreBackup(name, 'resurrect'); });

    expect(fakeDb._state.notes.length).toBe(2);
    const restored = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    expect(cipherDecrypt(restored.content, MASTER_KEY)).toBe('hello personal');
  });

  it('live note is not overwritten by restore (preserves user edits)', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));
    const name = result.current.backupList[0].name;

    // User has edited note-1 since the backup — content differs.
    const n1 = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    n1.content = cipherEncrypt('EDITED LATER', MASTER_KEY);

    await act(async () => { await result.current.restoreBackup(name, 'resurrect'); });

    const after = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    expect(cipherDecrypt(after.content, MASTER_KEY)).toBe('EDITED LATER');
  });
});

// ── REGRESSION: FEK rotation after restore ───────────────────────────────
// Before the fix, restoreBackup derived a new FEK + stored it in
// feeds.encryption_key BUT did not call registerFeedKey. Encryption of
// restored notes used whatever FEK was already in the in-memory registry
// (typically the OLD FEK from before the restore). The next page reload
// re-reads encryption_key, registers the NEW FEK, and now every restored
// note becomes undecryptable: decryptForFeed tries the NEW FEK (fails),
// falls back to master key (also fails) → silent data loss.
//
// The fix calls registerFeedKey(feedId, fekHex) inside restoreBackup,
// immediately after inserting the feed row, BEFORE any notes are encrypted.

describe('FEK rotation after restore (regression for silent data loss)', () => {
  it('notes encrypted during restore are still decryptable after a session reload', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));

    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));
    const name = result.current.backupList[0].name;

    // Sanity: registry currently holds the OLD FEK (set in beforeEach).
    expect(fekRegistry.get('work-feed')).toEqual(ORIGINAL_FEK);

    await act(async () => { await result.current.restoreBackup(name, 'replace'); });

    // After the fix, restoreBackup must have updated the in-memory registry
    // to the NEW FEK that was also written to feeds.encryption_key.
    expect(fekRegistry.get('work-feed')).toEqual(new Uint8Array(32).fill(0x33));

    // Now simulate "page reload": useFeeds would re-decrypt encryption_key
    // and re-register the FEK. We model that by clearing the registry and
    // re-deriving from the stored encryption_key.
    const workFeed = fakeDb._state.feeds.find(f => f.id === 'work-feed')!;
    expect(workFeed.encryption_key).not.toBeNull();
    const fekHexFromDb = cipherDecrypt(workFeed.encryption_key!, MASTER_KEY);
    const fekBytesFromDb = new Uint8Array(fekHexFromDb.length / 2);
    for (let i = 0; i < fekBytesFromDb.length; i++) {
      fekBytesFromDb[i] = parseInt(fekHexFromDb.substr(i * 2, 2), 16);
    }
    fekRegistry.clear();
    fekRegistry.set('work-feed', fekBytesFromDb);

    // The note encrypted during restore MUST decrypt with the post-reload FEK.
    // Before the fix, this expect would throw "invalid tag".
    const note2 = fakeDb._state.notes.find(n => n.id === 'note-2')!;
    expect(() => cipherDecrypt(note2.content, fekBytesFromDb)).not.toThrow();
    expect(cipherDecrypt(note2.content, fekBytesFromDb)).toBe('hello shared');
  });
});

describe('Snapshot hygiene', () => {
  it('is encrypted at rest — a stored backup reveals nothing on its own', async () => {
    // Auto-backups used to write the decrypted corpus to IndexedDB as plain
    // JSON: every note readable by anyone with the browser profile, no seed and
    // no password needed. That defeated encryption at rest entirely.
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));

    const stored = snapshotStore.get(result.current.backupList[0].name)!;
    expect(stored.startsWith('enc2:')).toBe(true);
    expect(stored.includes('hello personal')).toBe(false);
    expect(stored.includes('note-1')).toBe(false);
  });

  it('carries no FEK once decrypted, so a leaked backup cannot unlock a feed', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(1));

    const json = cipherDecrypt(snapshotStore.get(result.current.backupList[0].name)!, EXPORT_KEY);
    expect(json.includes('22'.repeat(32))).toBe(false);
    expect(json.includes('enc2:')).toBe(false); // contents decrypted, keys stripped
  });

  it('multiple consecutive backups produce distinct entries', async () => {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.createBackup(); });
    await act(async () => { await result.current.createBackup(); });
    await waitFor(() => expect(result.current.backupList.length).toBe(2));
  });
});

describe('Legacy backups left in the clear', () => {
  it('are re-encrypted on startup, not merely ignored', async () => {
    // Fixing the write path does nothing for the copies an older build already
    // wrote: those sit on disk readable by anyone with the browser profile.
    seedDB();
    const plaintext = JSON.stringify({ version: 1, notes: [{ id: 'old-note', content: 'секрет из старого бэкапа' }], feeds: [] });
    snapshotStore.set('backup-legacy.json', plaintext);

    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await waitFor(() => expect(snapshotStore.get('backup-legacy.json')).not.toBe(plaintext));

    const stored = snapshotStore.get('backup-legacy.json')!;
    expect(stored.startsWith('enc2:')).toBe(true);
    expect(stored.includes('секрет из старого бэкапа')).toBe(false);
    // ...and it still restores.
    expect(JSON.parse(cipherDecrypt(stored, EXPORT_KEY)).notes[0].id).toBe('old-note');
    expect(result.current).toBeTruthy();
  });

  it('leaves already-encrypted backups untouched', async () => {
    seedDB();
    const sealed = cipherEncrypt(JSON.stringify({ version: 1, notes: [], feeds: [] }), EXPORT_KEY);
    snapshotStore.set('backup-sealed.json', sealed);

    renderHook(() => useBackupActions({ activeFeedId: null }));
    await waitFor(() => expect(snapshotStore.has('backup-sealed.json')).toBe(true));

    // Re-encrypting an already-sealed blob would make it undecryptable.
    expect(snapshotStore.get('backup-sealed.json')).toBe(sealed);
  });
});

// ── Backup file: export → import on another device ───────────────────────

describe('Backup file', () => {
  async function exportedFile() {
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.exportFile(); });
    await waitFor(() => expect(downloaded).not.toBeNull());
    return { result, file: downloaded!.text };
  }

  it('is sealed — the downloaded file reveals no note', async () => {
    const { file } = await exportedFile();
    const parsed = JSON.parse(file);
    expect(parsed.format).toBe('sheafy-backup');
    expect(parsed.data.startsWith('enc2:')).toBe(true);
    expect(file.includes('hello personal')).toBe(false);
    expect(file.includes('note-1')).toBe(false);
  });

  it('a note no key opens does not abort the export — its ciphertext survives export and import', async () => {
    seedDB();
    const stranger = new Uint8Array(32).fill(0x99);
    fakeDb._state.notes.push({
      id: 'note-x', parent_id: null, author_id: 'npub-test',
      content: cipherEncrypt('lost', stranger),
      sort_key: '003', properties: cipherEncrypt('{}', stranger),
      view_mode: 'list', feed_id: null, created_at: 3000, updated_at: 3000, is_deleted: 0,
    });
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.exportFile(); });
    await waitFor(() => expect(downloaded).not.toBeNull());
    const snapshot = parseSnapshot(cipherDecrypt(JSON.parse(downloaded!.text).data, EXPORT_KEY));
    expect(snapshot.notes.map((n: any) => n.id).sort()).toEqual(['note-1', 'note-2', 'note-x']);
    expect(toasts[toasts.length - 1]![0]).toMatch(/1 сохранено/);
    const original = { ...fakeDb._state.notes[2] };
    fakeDb._state.notes.pop();
    await act(async () => { await result.current.importFile(fileEvent(downloaded!.text)); });
    expect(fakeDb._state.notes[2]).toMatchObject(original);
  });

  it('imports into an empty device', async () => {
    const { file } = await exportedFile();
    fakeDb = makeFakeDb();
    fekRegistry.clear();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.importFile(fileEvent(file)); });

    expect(fakeDb._state.notes.length).toBe(2);
    const n1 = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    expect(cipherDecrypt(n1.content, MASTER_KEY)).toBe('hello personal');
    expect(toasts[toasts.length - 1]).toEqual(['Импорт: добавлено 2, без изменений 0', 'success']);
  });

  it('repairs a note that exists here but no key opens, and leaves readable ones alone', async () => {
    const { result, file } = await exportedFile();
    // note-1 arrived from somewhere under a key this device never had.
    const n1 = fakeDb._state.notes.find(n => n.id === 'note-1')!;
    n1.content = cipherEncrypt('garbage', new Uint8Array(32).fill(0x77));
    // note-2 was edited after the export — must survive.
    const n2 = fakeDb._state.notes.find(n => n.id === 'note-2')!;
    n2.content = cipherEncrypt('EDITED LATER', ORIGINAL_FEK);

    await act(async () => { await result.current.importFile(fileEvent(file)); });

    expect(cipherDecrypt(fakeDb._state.notes.find(n => n.id === 'note-1')!.content, MASTER_KEY)).toBe('hello personal');
    expect(cipherDecrypt(fakeDb._state.notes.find(n => n.id === 'note-2')!.content, ORIGINAL_FEK)).toBe('EDITED LATER');
    expect(toasts[toasts.length - 1]![0]).toBe('Импорт: добавлено 0, починено 1, без изменений 1');
  });

  it('does not undo a deletion made after the export', async () => {
    const { result, file } = await exportedFile();
    fakeDb._state.notes.find(n => n.id === 'note-1')!.is_deleted = 1;
    await act(async () => { await result.current.importFile(fileEvent(file)); });
    expect(fakeDb._state.notes.find(n => n.id === 'note-1')!.is_deleted).toBe(1);
  });

  it('keeps the key of a feed that already exists', async () => {
    // Regression: restore derived and REGISTERED a new key for every feed in the
    // snapshot, while INSERT OR IGNORE kept the old key in the DB. Notes it then
    // wrote into that feed were sealed under a key that was never stored.
    const { result, file } = await exportedFile();
    fakeDb._state.notes.splice(fakeDb._state.notes.findIndex(n => n.id === 'note-2'), 1);
    await act(async () => { await result.current.importFile(fileEvent(file)); });

    expect(fekRegistry.get('work-feed')).toEqual(ORIGINAL_FEK);
    const restored = fakeDb._state.notes.find(n => n.id === 'note-2')!;
    expect(cipherDecrypt(restored.content, ORIGINAL_FEK)).toBe('hello shared');
  });

  it('refuses a file sealed by another seed, and says so', async () => {
    const foreign = JSON.stringify({
      format: 'sheafy-backup', version: 2,
      data: cipherEncrypt('{"notes":[],"feeds":[]}', new Uint8Array(32).fill(0x55)),
    });
    seedDB();
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.importFile(fileEvent(foreign)); });
    expect(toasts[toasts.length - 1]).toEqual(['Ошибка импорта: Файл зашифрован другой сид-фразой', 'error']);
    expect(fakeDb._state.notes.length).toBe(2);
  });

  it('still imports a plain JSON file from an older build', async () => {
    const legacy = JSON.stringify({ version: 1, notes: [{
      id: 'old-1', parent_id: null, content: 'from old export', properties: '{}',
      sort_key: '1', feed_id: null, created_at: 1, updated_at: 1,
    }], feeds: [] });
    const { result } = renderHook(() => useBackupActions({ activeFeedId: null }));
    await act(async () => { await result.current.importFile(fileEvent(legacy)); });
    const n = fakeDb._state.notes.find(r => r.id === 'old-1')!;
    expect(cipherDecrypt(n.content, MASTER_KEY)).toBe('from old export');
  });
});
