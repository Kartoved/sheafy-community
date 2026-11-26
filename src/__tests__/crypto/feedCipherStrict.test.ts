import { describe, it, expect } from 'vitest';
import { makeFeedCipher, FekMissingError } from '../../crypto/feedCipher';
import { encrypt as rawEncrypt } from '../../crypto/cipher';

/**
 * Channel confusion.
 *
 * A personal-channel sync event's ciphertext is public: it sits on the relay
 * for anyone to copy. Nostr tags are not covered by any secret, so a copy can
 * be republished carrying feed tags instead. If the feed-channel reader falls
 * back to the master key when a FEK is missing, the recipient decrypts their
 * own personal payload and hands it to the feed-scoped apply path — data that
 * was never authorized for that feed, accepted under a feed's authority.
 *
 * Stored rows keep the permissive reader (old data really was master-key
 * encrypted). Anything off the network must not.
 */

const MASTER = new Uint8Array(32).fill(0x11);
const FEK = new Uint8Array(32).fill(0x22);
const FEED = 'feed-shared';

function cipher(opts: { withFek: boolean; shared: boolean }) {
  return makeFeedCipher({
    masterKey: MASTER,
    getFek: () => (opts.withFek ? FEK : null),
    isShared: () => opts.shared,
  });
}

describe('decryptForFeedStrict', () => {
  it('reads a payload encrypted with the feed key', () => {
    const c = cipher({ withFek: true, shared: true });
    const blob = rawEncrypt('feed content', FEK);
    expect(c.decryptForFeedStrict(blob, FEED)).toBe('feed content');
  });

  it('refuses a master-key payload re-tagged as a feed payload', () => {
    // THE attack: personal ciphertext lifted off the relay, republished with
    // feed tags. The permissive reader accepts it; the strict one must not.
    const c = cipher({ withFek: true, shared: true });
    const personal = rawEncrypt('my private changeset', MASTER);
    expect(() => c.decryptForFeedStrict(personal, FEED)).toThrow();
  });

  it('refuses outright when no key for the feed is loaded', () => {
    const c = cipher({ withFek: false, shared: true });
    expect(() => c.decryptForFeedStrict(rawEncrypt('x', FEK), FEED)).toThrow(FekMissingError);
  });

  it('does not silently reach for the master key even for a non-shared feed', () => {
    // A personal feed has no FEK; the permissive reader uses the master key
    // there legitimately. Transport still has no business doing that.
    const c = cipher({ withFek: false, shared: false });
    const personal = rawEncrypt('x', MASTER);
    expect(() => c.decryptForFeedStrict(personal, FEED)).toThrow(FekMissingError);
  });
});

describe('decryptForFeed (permissive, for stored rows)', () => {
  it('still reads legacy master-key rows, which is why it exists', () => {
    const c = cipher({ withFek: true, shared: true });
    const legacy = rawEncrypt('written before per-feed keys', MASTER);
    expect(c.decryptForFeed(legacy, FEED)).toBe('written before per-feed keys');
  });

  it('prefers the feed key when the row is encrypted with it', () => {
    const c = cipher({ withFek: true, shared: true });
    expect(c.decryptForFeed(rawEncrypt('current', FEK), FEED)).toBe('current');
  });
});

describe('encryptForFeed', () => {
  it('refuses to write shared-feed data under the master key', () => {
    // Doing so would produce rows no other member could read — silent loss.
    const c = cipher({ withFek: false, shared: true });
    expect(() => c.encryptForFeed('x', FEED)).toThrow(FekMissingError);
  });

  it('uses the master key for a personal feed, which has no FEK', () => {
    const c = cipher({ withFek: false, shared: false });
    const blob = c.encryptForFeed('personal', FEED);
    expect(blob.startsWith('enc2:')).toBe(true);
  });
});
