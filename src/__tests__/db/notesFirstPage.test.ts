// @vitest-environment happy-dom
import { DatabaseSync } from 'node:sqlite';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useNotes } from '../../db/hooks';
import { schema } from '../../db/schema';
import { markFeedsReady } from '../../crypto/feedKeyReadiness';
import { clearNotesCache } from '../../db/notesCache';

const db = vi.hoisted(() => ({ execO: vi.fn(), onUpdate: () => () => {} }));
vi.mock('../../db/DBContext', () => ({ useDB: () => db }));
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({ decryptForFeed: (value: string) => value, decrypt: (value: string) => value }),
}));
vi.mock('../../crypto/decryptWorker', () => ({
  isWorkerReady: () => false, whenWorkerReady: async () => {},
}));

afterEach(() => { db.execO.mockReset(); clearNotesCache(); });

it('opens the ordered first page before history and discards late history on feed switch', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema.find(q => q.includes('CREATE TABLE IF NOT EXISTS notes'))!);
  const add = sqlite.prepare('INSERT INTO notes(id, parent_id, feed_id, sort_key, is_pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 50; i++) add.run('root' + i, null, 'a', '0', 0, i);
  add.run('pinned', null, 'a', '0', 1, 1);
  add.run('reply', 'pinned', 'a', '0', 0, 1);
  add.run('other', null, 'b', '0', 0, 1);
  markFeedsReady();

  let finishHistory!: () => void;
  let historyIds: unknown[] = [];
  db.execO.mockImplementation(async (query: string, params: (string | number)[]) => {
    const rows = sqlite.prepare(query).all(...params);
    if (params.length === 1 && params[0] === 'a') {
      historyIds = rows.map(row => row.id);
      await new Promise<void>(resolve => { finishHistory = resolve; });
    }
    return rows;
  });
  const { result, rerender, unmount } = renderHook(({ feed, enabled }) => useNotes(null, feed, enabled), {
    initialProps: { feed: 'a', enabled: false },
  });
  try {
    expect(db.execO).not.toHaveBeenCalled();
    rerender({ feed: 'a', enabled: true });
    await waitFor(() => expect(historyIds).toHaveLength(52));
    expect(result.current.loading).toBe(true);
    const prefix = result.current.notes.map(note => note.id);
    expect(prefix.slice(0, 2)).toEqual(['pinned', 'reply']);
    expect(prefix).toEqual(historyIds.slice(0, 32));
    rerender({ feed: 'b', enabled: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => finishHistory());
    expect(result.current.notes.map(note => note.id)).toEqual(['other']);
    expect(db.execO).toHaveBeenCalledTimes(3);
    rerender({ feed: 'a', enabled: true });
    const previousFinish = finishHistory;
    await waitFor(() => expect(finishHistory).not.toBe(previousFinish));
    await act(async () => finishHistory());
    expect(result.current.loading).toBe(false);
    expect(result.current.notes.map(note => note.id)).toEqual(historyIds);
  } finally { unmount(); sqlite.close(); }
});
