import { useEffect, useRef, type MutableRefObject } from 'react';
import { useDB } from '../db/DBContext';
import type { SyncEngine } from '../sync/syncEngine';
import type { RelayClient } from '../sync/relayClient';
import { revokeAllUrls } from '../utils/opfsFiles';

// Crypto bundle that SyncEngine actually needs. Passed as a ref so the hook
// captures the latest values without re-running its idle-boot effect.
export interface SyncCryptoRef {
  encrypt: (s: string) => string;
  decrypt: (s: string) => string;
  encryptForFeed: (s: string, feedId: string) => string;
  /** MUST be the FEK-only reader — see decryptForFeedStrict. */
  decryptForFeed: (s: string, feedId: string) => string;
  decryptForFeedStrict: (s: string, feedId: string) => string;
  nostrPubKey: string;
  nostrPrivKey: Uint8Array;
}

// Owns SyncEngine + RelayClient lifecycle. Boots on the first idle frame
// (so first paint isn't blocked), exposes the engine on `window.__syncEngine`
// for code paths that can't easily receive props (deep virtualized children),
// and stops/restarts on visibility change so iOS Safari doesn't tab-kill us.
export function useSyncEngine(cryptoRef: MutableRefObject<SyncCryptoRef>): void {
  const db = useDB();
  const syncStarted = useRef(false);

  useEffect(() => {
    if (syncStarted.current) return;
    syncStarted.current = true;
    let engine: SyncEngine | null = null;
    let relay: RelayClient | null = null;
    let cancelled = false;

    const boot = async () => {
      try {
        const [{ SyncEngine, seedDefaultRelays }, { RelayClient }] = await Promise.all([
          import('../sync/syncEngine'),
          import('../sync/relayClient'),
        ]);
        if (cancelled) return;
        await seedDefaultRelays(db);
        relay = new RelayClient();
        engine = new SyncEngine({
          db,
          crypto: {
            encrypt: cryptoRef.current.encrypt,
            decrypt: cryptoRef.current.decrypt,
            encryptForFeed: cryptoRef.current.encryptForFeed,
            // Strict on purpose: a personal-channel event's ciphertext sits
            // in the open on the relay, so anyone could re-tag it as a feed
            // event. The permissive reader would decrypt it with the master key
            // and hand it to the feed-scoped apply.
            decryptForFeed: cryptoRef.current.decryptForFeedStrict,
            nostrPubKey: cryptoRef.current.nostrPubKey,
            nostrPrivKey: cryptoRef.current.nostrPrivKey,
          },
          relayClient: relay,
        });
        await engine.start();
        if (cancelled) { engine.stop(); relay.destroy(); return; }
        (window as any).__syncEngine = engine;
      } catch (err) {
        console.error('[sync] failed to start', err);
      }
    };

    const ric: any = (window as any).requestIdleCallback;
    const handle = ric ? ric(boot, { timeout: 2000 }) : setTimeout(boot, 200);

    return () => {
      cancelled = true;
      const cic: any = (window as any).cancelIdleCallback;
      if (ric && cic) cic(handle); else clearTimeout(handle);
      try { engine?.stop(); } catch { /* ignore */ }
      try { relay?.destroy(); } catch { /* ignore */ }
      delete (window as any).__syncEngine;
    };
  }, [db, cryptoRef]);

  // Visibility cleanup: free memory when backgrounded (prevents Safari tab
  // kill). iOS Safari fires visibilitychange multiple times in rapid
  // succession when foregrounded — debounce so we don't thrash start/stop.
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const onVisChange = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (document.visibilityState === 'hidden') {
          revokeAllUrls();
          try { (window as any).__syncEngine?.stop(); } catch (err) { console.warn('[sync] stop on hide failed', err); }
        } else {
          try { (window as any).__syncEngine?.start(); } catch (err) { console.warn('[sync] start on visible failed', err); }
        }
      }, 150);
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, []);
}
