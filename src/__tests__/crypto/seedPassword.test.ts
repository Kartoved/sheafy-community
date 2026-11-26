// The password wrap is what a user relies on to keep the seed off a stolen
// browser profile, and putting it on deletes the plaintext copy — so the blob
// must be proven to open before that happens. One PBKDF2 per test: 600k
// iterations is the point, and it is slow on purpose.
import { describe, it, expect } from 'vitest';
import { sealSeedWithPassword, decryptSeedWithPassword } from '../../crypto/CryptoContext';

const SEED = 'ocean brisk lantern echo velvet orbit maple quartz harbor tiger canvas drift';

describe('sealSeedWithPassword', () => {
  it('produces a v2 blob that opens with the same password', () => {
    const blob = sealSeedWithPassword(SEED, 'correct horse battery');
    expect(blob.startsWith('v2:')).toBe(true);
    expect(decryptSeedWithPassword(blob, 'correct horse battery')).toBe(SEED);
  });

  it('does not open with a wrong password', () => {
    const blob = sealSeedWithPassword(SEED, 'correct horse battery');
    expect(decryptSeedWithPassword(blob, 'correct horse batterY')).toBeNull();
  });

  it('refuses an empty password or seed instead of sealing nothing', () => {
    expect(() => sealSeedWithPassword(SEED, '')).toThrow();
    expect(() => sealSeedWithPassword('', 'pw')).toThrow();
  });
}, 60_000);
