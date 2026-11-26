import { describe, it, expect, beforeEach, vi } from 'vitest';
import { encrypt } from '../../crypto/cipher';
import { randomBytes } from '@noble/ciphers/webcrypto';

// The worker and feedCipher.decryptForFeed must read rows the same way: FEK
// first, master key as the fallback. The worker used to refuse that fallback,
// so a feed holding master-key rows (pre-FEK notes, a `feed-default` that a new
// device stamped with a key) decrypted on the main thread and showed
// "[Ошибка расшифровки]" through the worker — which is the path the feed uses.

type Reply = { reqId: number; type: string; rows?: any[] };

async function loadWorker() {
  const replies: Reply[] = [];
  const self: any = { postMessage: (m: Reply) => replies.push(m) };
  vi.stubGlobal('self', self);
  vi.resetModules();
  await import('../../workers/decrypt.worker');
  const send = (msg: any): Reply => {
    self.onmessage({ data: msg } as MessageEvent);
    return replies[replies.length - 1];
  };
  return send;
}

const master = randomBytes(32);
const fek = randomBytes(32);

describe('decrypt worker key fallback', () => {
  let send: Awaited<ReturnType<typeof loadWorker>>;
  beforeEach(async () => {
    send = await loadWorker();
    send({ type: 'init', reqId: 1, master, perFeed: [['feed-a', fek]], shared: [] });
  });

  it('reads FEK rows of a keyed feed', () => {
    const out = send({ type: 'decrypt', reqId: 2, rows: [
      { id: 'n1', encContent: encrypt('hello', fek), encProperties: encrypt('{}', fek), feedId: 'feed-a' },
    ] });
    expect(out.rows![0]).toMatchObject({ ok: true, content: 'hello' });
  });

  it('falls back to the master key for legacy rows in a keyed feed', () => {
    const out = send({ type: 'decrypt', reqId: 3, rows: [
      { id: 'n2', encContent: encrypt('legacy', master), encProperties: encrypt('{"status":"todo"}', master), feedId: 'feed-a' },
    ] });
    expect(out.rows![0]).toMatchObject({ ok: true, content: 'legacy', properties: '{"status":"todo"}' });
  });

  it('falls back for a shared feed whose FEK is not loaded yet', () => {
    send({ type: 'markShared', reqId: 4, feedId: 'feed-b' });
    const out = send({ type: 'decryptProps', reqId: 5, rows: [
      { id: 'n3', encProperties: encrypt('{}', master), feedId: 'feed-b' },
    ] });
    expect(out.rows![0]).toMatchObject({ ok: true });
  });

  it('still reports a row no key opens as a failure', () => {
    const stranger = randomBytes(32);
    const out = send({ type: 'decrypt', reqId: 6, rows: [
      { id: 'n4', encContent: encrypt('x', stranger), encProperties: encrypt('{}', stranger), feedId: 'feed-a' },
    ] });
    expect(out.rows![0]).toMatchObject({ ok: false, content: '[Ошибка расшифровки]' });
  });
});
