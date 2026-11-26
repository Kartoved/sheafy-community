// AI chat settings: the user's OpenRouter key, the chosen model, and which
// feeds the chat is connected to.
//
// All of it lives in `user_settings`, which is a CRR synced over the PERSONAL
// channel only (`changeset.ts` → PERSONAL_TABLES; a shared-feed member can never
// write it). So a key entered on the phone shows up on the desktop, and nobody
// but the owner can swap it or connect a feed. Values are master-key encrypted
// like everything else — the relay sees ciphertext, the disk sees ciphertext.
//
// Feeds are opt-in, one row per feed (`ai_feed:<feedId>`), NOT one list: with a
// single list, connecting feed A on the phone and feed B on the desktop would be
// two writes to one cell, and last-writer-wins would silently drop one of them.
//
// Removing anything overwrites the value with an encrypted empty string rather
// than deleting the row: a last-writer-wins overwrite is guaranteed to reach
// every device, a delete has to win a tombstone race.

import { useCallback, useEffect, useState } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { SyncEvents } from '../sync/events';

export const AI_KEY_SETTING = 'ai_openrouter_key';
export const AI_MODEL_SETTING = 'ai_model';
export const AI_FEED_PREFIX = 'ai_feed:';
// No default model: slugs churn, and a guessed one fails on first send. The
// settings picker offers OpenRouter's live list instead.
export const DEFAULT_AI_MODEL = '';

export interface AiSettings {
  apiKey: string;
  model: string;
  /** Feeds the user explicitly connected the chat to. Everything else is off. */
  enabledFeeds: ReadonlySet<string>;
  loaded: boolean;
  setApiKey: (key: string) => Promise<void>;
  setModel: (model: string) => Promise<void>;
  setFeedEnabled: (feedId: string, enabled: boolean) => Promise<void>;
}

export function useAiSettings(): AiSettings {
  const db = useDB();
  const { encrypt, decrypt } = useCrypto();
  const [apiKey, setKeyState] = useState('');
  const [model, setModelState] = useState(DEFAULT_AI_MODEL);
  const [enabledFeeds, setEnabledFeeds] = useState<ReadonlySet<string>>(new Set());
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const rows = await db.execO(
          `SELECT key, value FROM user_settings WHERE key IN (?, ?) OR key LIKE ?`,
          [AI_KEY_SETTING, AI_MODEL_SETTING, AI_FEED_PREFIX + '%'],
        ) as Array<{ key: string; value: string }>;
        if (cancelled) return;
        let key = '';
        let mdl = '';
        const feeds = new Set<string>();
        for (const r of rows) {
          let v = '';
          try { v = r.value ? decrypt(r.value) : ''; } catch { /* undecryptable → treat as unset */ }
          if (r.key === AI_KEY_SETTING) key = v;
          else if (r.key === AI_MODEL_SETTING) mdl = v;
          else if (r.key.startsWith(AI_FEED_PREFIX) && v === '1') feeds.add(r.key.slice(AI_FEED_PREFIX.length));
        }
        setKeyState(key);
        setModelState(mdl || DEFAULT_AI_MODEL);
        // Keep the old Set when nothing changed — a fresh one per load would
        // re-render every consumer on every unrelated user_settings write.
        setEnabledFeeds(prev =>
          prev.size === feeds.size && [...feeds].every(f => prev.has(f)) ? prev : feeds);
      } catch (err) {
        console.warn('[ai] failed to load settings', err);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };
    void load();
    const offUpdate = db.onUpdate((_: unknown, __: unknown, tblName: string) => {
      if (tblName === 'user_settings') void load();
    });
    const onSync = () => { void load(); };
    SyncEvents.addEventListener('sync', onSync);
    return () => {
      cancelled = true;
      offUpdate();
      SyncEvents.removeEventListener('sync', onSync);
    };
  }, [db, decrypt]);

  const write = useCallback(async (key: string, value: string) => {
    const encValue = encrypt(value);
    await db.exec(
      `INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)`,
      [key, encValue],
    );
  }, [db, encrypt]);

  const setApiKey = useCallback(async (key: string) => {
    setKeyState(key.trim());
    await write(AI_KEY_SETTING, key.trim());
  }, [write]);

  const setModel = useCallback(async (mdl: string) => {
    setModelState(mdl || DEFAULT_AI_MODEL);
    await write(AI_MODEL_SETTING, mdl);
  }, [write]);

  const setFeedEnabled = useCallback(async (feedId: string, enabled: boolean) => {
    setEnabledFeeds(prev => {
      const next = new Set(prev);
      if (enabled) next.add(feedId); else next.delete(feedId);
      return next;
    });
    await write(AI_FEED_PREFIX + feedId, enabled ? '1' : '');
  }, [write]);

  return { apiKey, model, enabledFeeds, loaded, setApiKey, setModel, setFeedEnabled };
}
