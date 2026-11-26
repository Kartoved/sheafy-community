// @vitest-environment happy-dom

/**
 * The OpenRouter key in `user_settings` (src/ai/aiSettings.ts):
 *  - only ciphertext is ever bound into the write — the row syncs to every
 *    device and through the relay;
 *  - removing the key OVERWRITES the value (LWW reaches every device) rather
 *    than deleting the row.
 */

import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const PREFIX = 'enc-test:';
const store = new Map<string, string>();
const exec = vi.fn(async (sql: string, params: string[]) => {
  if (/INSERT OR REPLACE INTO user_settings/.test(sql)) store.set(params[0], params[1]);
});
// Honours `key IN (?, ?) OR key LIKE 'prefix%'`.
const execO = vi.fn(async (_sql: string, [k1, k2, like]: string[]) => {
  const prefix = like.replace(/%$/, '');
  return [...store].filter(([k]) => k === k1 || k === k2 || k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
});
const db = { exec, execO, onUpdate: () => () => {} };

vi.mock('../../db/DBContext', () => ({ useDB: () => db }));
// Stable identities, like the real context's — the hook's effect depends on them.
const crypto = {
  encrypt: (s: string) => PREFIX + s,
  decrypt: (s: string) => (s.startsWith(PREFIX) ? s.slice(PREFIX.length) : s),
};
vi.mock('../../crypto/CryptoContext', () => ({ useCrypto: () => crypto }));

import { useAiSettings, AI_KEY_SETTING, AI_FEED_PREFIX } from '../../ai/aiSettings';

describe('useAiSettings', () => {
  it('stores the key encrypted and reads it back decrypted', async () => {
    const { result } = renderHook(() => useAiSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.setApiKey('  sk-or-v1-secret  '); });

    const bound = exec.mock.calls[exec.mock.calls.length - 1][1];
    expect(bound[0]).toBe(AI_KEY_SETTING);
    expect(bound[1]).toBe(PREFIX + 'sk-or-v1-secret');
    expect(exec.mock.calls.flatMap(c => c[1]).some(v => v === 'sk-or-v1-secret')).toBe(false);

    const again = renderHook(() => useAiSettings());
    await waitFor(() => expect(again.result.current.apiKey).toBe('sk-or-v1-secret'));
  });

  it('connects feeds one row each, encrypted, and reads them back', async () => {
    const { result } = renderHook(() => useAiSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.setFeedEnabled('feed-a', true); });
    await act(async () => { await result.current.setFeedEnabled('feed-b', true); });
    await act(async () => { await result.current.setFeedEnabled('feed-a', false); });

    // Separate rows, so two devices connecting different feeds can't clobber each other.
    expect(store.get(AI_FEED_PREFIX + 'feed-a')).toBe(PREFIX);
    expect(store.get(AI_FEED_PREFIX + 'feed-b')).toBe(PREFIX + '1');

    const again = renderHook(() => useAiSettings());
    await waitFor(() => expect(again.result.current.loaded).toBe(true));
    expect([...again.result.current.enabledFeeds]).toEqual(['feed-b']);
  });

  it('removing the key overwrites the value instead of deleting the row', async () => {
    const { result } = renderHook(() => useAiSettings());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.setApiKey(''); });
    expect(exec.mock.calls.some(c => /DELETE/i.test(c[0]))).toBe(false);
    expect(store.get(AI_KEY_SETTING)).toBe(PREFIX);
    expect(result.current.apiKey).toBe('');
  });
});
