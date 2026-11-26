/**
 * The dev query timeline (src/db/dbTimeline.ts).
 *
 * It exists to answer one question — of a slow boot query, how much was the
 * query and how much was waiting for the single serialized connection — so the
 * split it reports has to be right. It is derived, not measured: the mutex is
 * FIFO and one-at-a-time, so a query starts at max(its own call, the previous
 * one's end). These pin that derivation down with a hand-built queue.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { instrumentDb, dbTimeline, __resetTimelineForTests } from '../../db/dbTimeline';

/** A connection whose queries settle exactly when the test says they do. */
function makeFakeDb() {
  const pending: Array<(rows: unknown[]) => void> = [];
  return {
    db: {
      execO: () => new Promise<unknown[]>(resolve => { pending.push(resolve); }),
    } as any,
    settle: (index: number, rows: unknown[] = []) => {
      pending[index](rows);
      // Let the .then() in the wrapper run before the clock moves on.
      return new Promise(r => setTimeout(r, 0));
    },
  };
}

let clock = 0;
let rows: any[] = [];

beforeEach(() => {
  __resetTimelineForTests();
  clock = 0;
  rows = [];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'table').mockImplementation((data: any) => { rows = data; });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('dbTimeline', () => {
  it('charges time spent behind another query to wait, not to run', async () => {
    const { db, settle } = makeFakeDb();
    instrumentDb(db);

    clock = 0;
    const first = db.execO('SELECT 1 FROM notes');
    clock = 10;
    const second = db.execO('SELECT 2 FROM feeds');

    // The connection serves them one at a time: the first holds it until 100.
    clock = 100;
    await settle(0, [{}, {}]);
    clock = 150;
    await settle(1);
    await Promise.all([first, second]);

    dbTimeline();

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ 'called@': 0, wait: 0, run: 100, rows: 2 });
    // Asked for at 10, but the connection was busy until 100 — 90ms of that
    // 140ms is queueing, and only 50ms is the query itself.
    expect(rows[1]).toMatchObject({ 'called@': 10, wait: 90, run: 50 });
  });

  it('does not double-wrap a connection', async () => {
    const { db, settle } = makeFakeDb();
    instrumentDb(db);
    const wrapped = db.execO;
    instrumentDb(db);
    expect(db.execO).toBe(wrapped);

    const p = db.execO('SELECT 1');
    clock = 5;
    await settle(0);
    await p;

    dbTimeline();
    expect(rows).toHaveLength(1);
  });

  it('marks a rejected query instead of losing it', async () => {
    const db = { execO: () => Promise.reject(new Error('nope')) } as any;
    instrumentDb(db);
    await expect(db.execO('SELECT bad')).rejects.toThrow('nope');

    dbTimeline();
    expect(rows[rows.length - 1].sql).toContain('FAILED');
  });
});
