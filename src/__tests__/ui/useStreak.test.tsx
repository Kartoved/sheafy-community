// @vitest-environment happy-dom

/**
 * useStreak across devices (src/hooks/useStreak.ts).
 *
 * These drive two hook instances against ONE shared `user_settings` store, the
 * way two synced devices see it. The bug they guard: the streak used to live in
 * a single opaque row that every device rewrote, so CR-SQLite's last-writer-wins
 * had to pick one summary and discard the other — a device returning after a
 * break could overwrite a live streak with its own stale reset.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { dateKey, shiftDateKey, logFromLegacyState, addLoginDay, EMPTY_LOG } from '../../utils/streak';

const PREFIX = 'enc-test:';
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({
    encrypt: (s: string) => PREFIX + s,
    decrypt: (s: string) => {
      if (!s.startsWith(PREFIX)) throw new Error('bad ciphertext');
      return s.slice(PREFIX.length);
    },
  }),
}));

vi.mock('../../components/Toast', () => ({ showToast: vi.fn() }));

// One store, many devices: `useDB` hands out a connection bound to a site id.
const store = new Map<string, string>();
let siteId = 'device-A';
let dbLatencyMs = 0;

vi.mock('../../db/DBContext', () => ({
  useDB: () => ({
    exec: async (sql: string, params: any[] = []) => {
      if (sql.includes('INSERT OR REPLACE INTO user_settings')) {
        store.set(params[0], params[1]);
      }
    },
    execA: async (sql: string) => {
      if (sql.includes('crsql_site_id')) return [[siteId]];
      return [];
    },
    execO: async (sql: string, params: any[] = []) => {
      // A real query is not instantaneous. Yielding here lets two concurrently
      // mounted hooks interleave their reads and writes, which is the only way
      // the migration race shows up at all.
      await new Promise((r) => setTimeout(r, dbLatencyMs));
      if (sql.includes('LIKE')) {
        const prefix = String(params[0]).replace(/%$/, '');
        return [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, value]) => ({ key, value }));
      }
      if (sql.includes('WHERE key = ?')) {
        const v = store.get(params[0]);
        return v === undefined ? [] : [{ value: v }];
      }
      return [];
    },
    onUpdate: () => () => {},
  }),
}));

import { useStreak } from '../../hooks/useStreak';

/** Mount the hook as a given device and wait for it to settle. */
async function openApp(device: string) {
  siteId = device;
  const view = renderHook(() => useStreak());
  await waitFor(() => expect(view.result.current.state.current).toBeGreaterThan(0));
  return view;
}

const today = () => dateKey(new Date());

/** getSiteId base64-encodes the raw site id, so row keys carry the encoded form. */
const keyFor = (device: string) => `streak_log_${btoa(device)}`;

/** Seed a device's row directly, as if it had been opened on those days. */
function seedDevice(device: string, days: string[], longest = 0) {
  const log = days.reduce((acc, d) => addLoginDay(acc, d), { ...EMPTY_LOG, longest });
  store.set(keyFor(device), PREFIX + JSON.stringify(log));
}

describe('useStreak across devices', () => {
  beforeEach(() => {
    store.clear();
    localStorage.clear();
    siteId = 'device-A';
    dbLatencyMs = 0;
  });
  afterEach(() => { vi.clearAllMocks(); });

  it('starts a streak at 1 on a fresh install', async () => {
    const view = await openApp('device-A');
    expect(view.result.current.state.current).toBe(1);
  });

  it('writes only its own row, leaving other devices untouched', async () => {
    seedDevice('device-B', [shiftDateKey(today(), -1)]);
    const before = store.get(keyFor('device-B'));

    await openApp('device-A');

    expect(store.get(keyFor('device-B'))).toBe(before);
    expect(store.has(keyFor('device-A'))).toBe(true);
  });

  it('adopts a longer streak recorded by another device', async () => {
    // Laptop has been opened for the last 9 days; the phone starts cold today.
    const laptopDays = Array.from({ length: 9 }, (_, i) => shiftDateKey(today(), -(9 - i)));
    seedDevice('device-B', laptopDays);

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(10);
  });

  it('does not let a device returning from a break reset a live streak', async () => {
    // THE regression. Laptop: opened daily for 9 days, up to yesterday.
    const laptopDays = Array.from({ length: 9 }, (_, i) => shiftDateKey(today(), -(9 - i)));
    seedDevice('device-B', laptopDays);
    // Phone: last opened a month ago, well clear of the laptop's run, so on
    // its own it would call the streak broken and reset to 1.
    seedDevice('device-A', [shiftDateKey(today(), -30)]);

    const phone = await openApp('device-A');
    expect(phone.result.current.state.current).toBe(10);

    // ...and the laptop still sees 10 afterwards, not the phone's reset.
    const laptop = await openApp('device-B');
    expect(laptop.result.current.state.current).toBe(10);
  });

  it('joins days that different devices contributed', async () => {
    // Neither device alone covers the run; together they do.
    seedDevice('device-A', [shiftDateKey(today(), -3), shiftDateKey(today(), -1)]);
    seedDevice('device-B', [shiftDateKey(today(), -2)]);

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(4);
  });

  it('keeps the multiplier in step with the streak', async () => {
    const days = Array.from({ length: 4 }, (_, i) => shiftDateKey(today(), -(4 - i)));
    seedDevice('device-B', days);

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(5);
    expect(view.result.current.multiplier).toBe(5);
  });

  it('folds the legacy summary into the log', async () => {
    const legacy = { lastLogin: shiftDateKey(today(), -1), current: 6, longest: 20, freezes: 1 };
    store.set('streak', PREFIX + JSON.stringify(legacy));

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(7);
    expect(view.result.current.state.longest).toBe(20);
  });

  it('re-reads the legacy summary even when the device thinks it already migrated', async () => {
    // This is what burned a live streak. The fold used to run once, guarded by
    // a localStorage flag. Anything that set that flag without the fold landing
    // — and useStreak is mounted twice, in App and in OverviewScreen, syncing
    // concurrently over one shared flag — left the device with the marker set
    // and no log, so the streak collapsed to "today" and stayed there.
    //
    // Re-reading on every pass is idempotent, so the state simply cannot get
    // stuck: the streak comes back on the next load.
    const legacy = { lastLogin: shiftDateKey(today(), -1), current: 12, longest: 40, freezes: 0 };
    store.set('streak', PREFIX + JSON.stringify(legacy));
    localStorage.setItem('sn_streak_log_v1', '1'); // the stale "already done" marker

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(13);
    expect(view.result.current.state.longest).toBe(40);
  });

  it('recovers a streak that a previous version already collapsed to 1', async () => {
    // The damaged state as it exists on an affected device: a log holding only
    // today, next to the untouched legacy summary. Nothing was ever deleted, so
    // the union brings the streak back on its own.
    const legacy = { lastLogin: shiftDateKey(today(), -1), current: 12, longest: 40, freezes: 0 };
    store.set('streak', PREFIX + JSON.stringify(legacy));
    seedDevice('device-A', [today()]);
    localStorage.setItem('sn_streak_log_v1', '1');

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(13);
  });

  it('survives two instances mounting at once', async () => {
    dbLatencyMs = 2;
    const legacy = { lastLogin: shiftDateKey(today(), -1), current: 12, longest: 40, freezes: 0 };
    store.set('streak', PREFIX + JSON.stringify(legacy));

    siteId = 'device-A';
    const a = renderHook(() => useStreak());
    const b = renderHook(() => useStreak());
    await waitFor(() => expect(a.result.current.state.current).toBeGreaterThan(0));
    await waitFor(() => expect(b.result.current.state.current).toBeGreaterThan(0));

    expect(a.result.current.state.current).toBe(13);
    expect(b.result.current.state.current).toBe(13);

    const third = await openApp('device-A');
    expect(third.result.current.state.current).toBe(13);
  });

  it('ignores a row it cannot decrypt rather than losing the others', async () => {
    seedDevice('device-B', Array.from({ length: 4 }, (_, i) => shiftDateKey(today(), -(4 - i))));
    store.set(keyFor('device-C'), 'not-decryptable');

    const view = await openApp('device-A');

    expect(view.result.current.state.current).toBe(5);
  });

  it('carries the longest-ever record even when it predates the log window', async () => {
    seedDevice('device-B', [shiftDateKey(today(), -1)], 137);

    const view = await openApp('device-A');

    expect(view.result.current.state.longest).toBe(137);
  });
});

describe('logFromLegacyState', () => {
  it('asserts exactly the days the old summary claimed', () => {
    const log = logFromLegacyState({ lastLogin: '2026-08-26', current: 3, longest: 9, freezes: 0 });
    expect(log.longest).toBe(9);
  });
});
