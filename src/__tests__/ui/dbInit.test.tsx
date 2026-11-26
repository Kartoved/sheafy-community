// @vitest-environment happy-dom

/**
 * Database init resilience (src/db/DBContext.tsx).
 *
 * The bug these guard: any hiccup while opening the OPFS database landed the
 * app on a terminal red screen with no way out but a manual page reload —
 * "иногда ошибка БД, лечится обновлением". Both realistic causes are
 * transient (the OPFS file is held exclusively, and the wasm engine is
 * fetched over the network), so the open is retried, and a second concurrent
 * open is never started in the first place.
 */

import '@testing-library/jest-dom';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';

// Track how many times the module opens the OPFS file.
const opens = vi.hoisted(() => ({ count: 0, closes: 0, fail: 0, failWith: null as unknown }));

const makeDb = () => ({
  exec: vi.fn().mockResolvedValue(undefined),
  execO: vi.fn().mockResolvedValue([]),
  execA: vi.fn().mockResolvedValue([]),
  close: vi.fn().mockImplementation(() => { opens.closes++; return Promise.resolve(); }),
});

vi.mock('@vlcn.io/crsqlite-wasm', () => ({
  default: vi.fn().mockResolvedValue({
    open: vi.fn().mockImplementation(async () => {
      opens.count++;
      if (opens.fail > 0) {
        opens.fail--;
        throw opens.failWith ?? new Error('boom');
      }
      return makeDb();
    }),
  }),
}));

vi.mock('@vlcn.io/crsqlite-wasm/crsqlite.wasm?url', () => ({ default: 'crsqlite.wasm' }));

vi.mock('../../db/schema', () => ({ schema: [], migrations: [] }));

import { AppDBProvider, getDb, __resetDbForTests } from '../../db/DBContext';

beforeEach(() => {
  __resetDbForTests();
  opens.count = 0;
  opens.closes = 0;
  opens.fail = 0;
  opens.failWith = null;
  localStorage.setItem('sn_crr_v1', '1'); // skip the one-time CRR rebuild
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('database init — single connection', () => {
  it('opens the OPFS file once even when asked concurrently', async () => {
    // StrictMode double-invokes effects, and OPFS hands out the file
    // exclusively — a second open racing the first is the classic
    // "works after refresh" failure.
    const [a, b, c] = await Promise.all([getDb(), getDb(), getDb()]);

    expect(opens.count).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('does not open twice when React mounts the provider twice (StrictMode)', async () => {
    render(
      <React.StrictMode>
        <AppDBProvider><div>ready</div></AppDBProvider>
      </React.StrictMode>,
    );

    await screen.findByText('ready');
    expect(opens.count).toBe(1);
  });
});

describe('database init — retry', () => {
  it('recovers from a transient failure instead of dying', async () => {
    opens.fail = 1;

    const db = await getDb();

    expect(db).toBeTruthy();
    expect(opens.count).toBe(2);
  });

  it('retries up to three times before giving up', async () => {
    opens.fail = 99;

    await expect(getDb()).rejects.toBeTruthy();
    expect(opens.count).toBe(3);
  });

  it('does not cache a rejection — a later attempt starts clean', async () => {
    opens.fail = 99;
    await expect(getDb()).rejects.toBeTruthy();
    expect(opens.count).toBe(3);

    // The user closes the other tab and hits "Попробовать снова".
    opens.fail = 0;
    const db = await getDb();
    expect(db).toBeTruthy();
    expect(opens.count).toBe(4);
  });
});

describe('database init — error surface', () => {
  it('shows the real error name so the cause is diagnosable', async () => {
    opens.fail = 99;
    const err = new Error('Access Handles cannot be created');
    err.name = 'NoModificationAllowedError';
    opens.failWith = err;

    render(<AppDBProvider><div>ready</div></AppDBProvider>);

    // The three attempts back off ~1s in total, past findBy's default timeout.
    await screen.findByText(/Не удалось открыть базу данных/, {}, { timeout: 4000 });
    expect(screen.getByText(/NoModificationAllowedError/)).toBeInTheDocument();
    // The old screen was a dead end; there must be a way back without a reload.
    expect(screen.getByRole('button', { name: /Попробовать снова/ })).toBeInTheDocument();
  });

  it('recovers in place when the retry button succeeds', async () => {
    opens.fail = 99;
    render(<AppDBProvider><div>ready</div></AppDBProvider>);
    // The three attempts back off ~1s in total, past findBy's default timeout.
    await screen.findByText(/Не удалось открыть базу данных/, {}, { timeout: 4000 });

    opens.fail = 0;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Попробовать снова/ }));
    });

    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument(), { timeout: 4000 });
  });
});
