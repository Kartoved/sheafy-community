// AES/XChaCha20-Poly1305 batch decrypt worker.
//
// Holds the master content key + per-feed FEKs in worker memory. The
// CryptoContext mirrors every key registration here via postMessage so
// useNotes can offload bulk decrypt off the main thread.
//
// On cache miss for ~3000 rows the worker keeps the UI responsive
// during the ~600–1800 ms of crypto work.

import { decrypt } from '../crypto/cipher';

let masterKey: Uint8Array | null = null;
const feedKeys = new Map<string, Uint8Array>();

interface DecryptRow {
  id: string;
  encContent: string;
  encProperties: string;
  feedId: string | null;
}

/**
 * The same reader as `decryptForFeed` in feedCipher.ts, and it must stay that
 * way: FEK first, then the master key. A feed can hold rows written under both —
 * notes from before per-feed keys existed, `[[` stubs once written with the
 * master key, and a pre-FEK `feed-default` that a new device's auto-create
 * stamped with a key. The main-thread reader always fell back; this one didn't,
 * so the same rows decrypted on one path and showed "[Ошибка расшифровки]" on
 * the other. Falling back is safe: AEAD fails loudly on a wrong key, it never
 * yields garbage.
 */
function decryptRow(ciphertext: string, feedId: string | null): string {
  const fek = feedId ? feedKeys.get(feedId) : undefined;
  if (fek) {
    try { return decrypt(ciphertext, fek); } catch { /* legacy master-key row — fall through */ }
  }
  if (!masterKey) throw new Error('decrypt worker not initialised');
  return decrypt(ciphertext, masterKey);
}

self.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  const { type, reqId } = msg;

  if (type === 'init') {
    masterKey = msg.master as Uint8Array;
    feedKeys.clear();
    for (const [k, v] of msg.perFeed as Array<[string, Uint8Array]>) feedKeys.set(k, v);
    (self as any).postMessage({ reqId, type: 'ack' });
    return;
  }

  if (type === 'addFeedKey') {
    feedKeys.set(msg.feedId, msg.fek);
    (self as any).postMessage({ reqId, type: 'ack' });
    return;
  }

  // Reading needs no "is shared" knowledge (see decryptRow) — the refusal to
  // write a shared feed with the master key lives in feedCipher.encryptForFeed.
  // Still acked so the main thread's protocol stays unchanged.
  if (type === 'markShared') {
    (self as any).postMessage({ reqId, type: 'ack' });
    return;
  }

  if (type === 'decrypt') {
    const rows: DecryptRow[] = msg.rows;
    const out = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        out[i] = {
          id: row.id,
          content: decryptRow(row.encContent, row.feedId),
          properties: decryptRow(row.encProperties, row.feedId),
          ok: true,
        };
      } catch {
        out[i] = { id: row.id, content: '[Ошибка расшифровки]', properties: '{}', ok: false };
      }
    }
    (self as any).postMessage({ reqId, type: 'result', rows: out });
    return;
  }

  // Properties-only decrypt. The dashboard/inbox/skill aggregations need just
  // `properties` for the whole table; skipping `content` (the big TipTap blob)
  // roughly halves the per-row crypto cost on a cold full-table pass.
  if (type === 'decryptProps') {
    const rows: { id: string; encProperties: string; feedId: string | null }[] = msg.rows;
    const out = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        out[i] = { id: row.id, properties: decryptRow(row.encProperties, row.feedId), ok: true };
      } catch {
        out[i] = { id: row.id, properties: '{}', ok: false };
      }
    }
    (self as any).postMessage({ reqId, type: 'result', rows: out });
    return;
  }
};
