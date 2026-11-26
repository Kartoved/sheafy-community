import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { validateMnemonic, mnemonicToSeed, deriveKeys, deriveFeedKey, generateRandomFeedKey, encrypt as rawEncrypt, decrypt as rawDecrypt } from './index';
import { makeFeedCipher } from './feedCipher';
import { recordPasswordUnlock } from '../utils/unlockTiming';
import { pbkdf2, pbkdf2Async } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes } from '@noble/ciphers/webcrypto';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { DerivedKeys } from './keys';
import SeedSetup from '../components/SeedSetup';
import { clearNotesCache } from '../db/notesCache';
import { prefetchDbWasm } from '../db/DBContext';
import { initDecryptWorker, pushFeedKey, pushSharedFeed, terminateDecryptWorker } from './decryptWorker';
import { resetFeedsReady } from './feedKeyReadiness';
import UnlockScreen from '../components/UnlockScreen';
import SeedRecover from '../components/SeedRecover';
import {
  isBiometricEnrolled,
  unlockWithBiometric,
  clearBiometric,
} from './biometric';
import { restorePlaintextSeed, isLastGuard, setPasswordGuard } from './seedStore';
import {
  hasPasskeyGuard, beginPasskeyEnrollment, confirmPasskeyEnrollment, checkRecoveryWords,
  unlockWithPasskey, clearPasskey, finishPasskeyMigration, type PasskeyEnrollment,
} from './passkey';

interface CryptoContextValue {
  /** Encrypt with the master content key (for personal/legacy data) */
  encrypt: (plaintext: string) => string;
  /** Decrypt with the master content key */
  decrypt: (ciphertext: string) => string;
  /** Encrypt with a specific feed's FEK */
  encryptForFeed: (plaintext: string, feedId: string) => string;
  /** Decrypt with a specific feed's FEK (falls back to master key) */
  decryptForFeed: (ciphertext: string, feedId: string) => string;
  /** Decrypt with a feed's FEK and nothing else — for data off the network. */
  decryptForFeedStrict: (ciphertext: string, feedId: string) => string;
  /** Register a feed's encryption key (called when feeds are loaded) */
  registerFeedKey: (feedId: string, fekHex: string) => void;
  /** Mark a feed as shared even before its FEK is loaded. Prevents silent master-key writes. */
  markFeedShared: (feedId: string) => void;
  /** Derive a new FEK for a given key index and return it as hex */
  deriveNewFeedKey: (keyIndex: number) => string;
  /** Generate a random FEK (for imported shared feeds) and return as hex */
  generateFeedKey: () => string;
  /** Encrypt a FEK with the master key for safe DB storage */
  encryptFeedKey: (fekHex: string) => string;
  /**
   * Encrypt/decrypt a local backup blob. Uses the dedicated export key so a
   * leaked backup never exposes the key that guards live note content.
   * decryptBackup passes non-encrypted input straight through, so backups
   * written before this existed still restore.
   */
  encryptBackup: (plaintext: string) => string;
  decryptBackup: (blob: string) => string;
  /** Decrypt a stored FEK from the DB */
  decryptFeedKey: (encryptedFek: string) => string;
  nostrPubKey: string;
  nostrPrivKey: Uint8Array;
  /** Log out and clear keys from memory/storage */
  logout: () => void;
  passkeyEnrolled: boolean;
  beginPasskeySetup: (words: string[]) => Promise<void>;
  confirmPasskeySetup: () => Promise<boolean>;
  cancelPasskeySetup: () => void;
  replacePasskeyWithPassword: (password: string) => Promise<void>;
  finishPasskeySetup: () => Promise<void>;
  revealProtectedSeed: () => Promise<string>;
  /** Disable biometric unlock and remove stored credential */
  disableBiometric: () => Promise<void>;
  /** Whether a biometric credential is currently enrolled on this device */
  biometricEnrolled: boolean;
  /**
   * Put this device's seed behind a password (or replace the password). Uses
   * the seed held by the unlocked session, so it works for users who skipped
   * the password at setup. Synchronous and slow (PBKDF2 600k) — let the UI
   * paint a busy state first. Throws if the session no longer holds the seed.
   */
  setSeedPassword: (password: string) => void;
  /** Replace the password after proving the current one. False if it is wrong. */
  changeSeedPassword: (current: string, next: string) => boolean;
  nickname: string;
  setNickname: (name: string) => void;
}

const CryptoContext = createContext<CryptoContextValue | null>(null);

export function useCrypto(): CryptoContextValue {
  const ctx = useContext(CryptoContext);
  if (!ctx) throw new Error('useCrypto must be used within CryptoProvider');
  return ctx;
}

// PBKDF2 work factor. v2 blobs carry a 'v2:' prefix and use the higher count;
// legacy blobs (no prefix) decrypt with the original 100k so existing users
// aren't locked out. New/changed passwords always write v2.
const PBKDF2_ITER_V2 = 600_000;  // OWASP 2023 floor for PBKDF2-HMAC-SHA256
const PBKDF2_ITER_V1 = 100_000;  // legacy
const SEED_V2_PREFIX = 'v2:';

function deriveSeedKey(password: string, salt: Uint8Array, iterations: number): Uint8Array {
  return pbkdf2(sha256, new TextEncoder().encode(password), salt, { c: iterations, dkLen: 32 });
}

async function deriveUnlockKey(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(password);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return pbkdf2Async(sha256, bytes, salt, { c: iterations, dkLen: 32 });
  const material = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations }, material, 256);
  return new Uint8Array(bits);
}

/** salt(16) ‖ nonce(24) ‖ xchacha20poly1305(seed), base64, v2-prefixed. */
function packSeed(seed: string, key: Uint8Array, salt: Uint8Array): string {
  const nonce = randomBytes(24);
  const cipher = xchacha20poly1305(key, nonce);
  const ct = cipher.encrypt(new TextEncoder().encode(seed));
  const combined = new Uint8Array(16 + 24 + ct.length);
  combined.set(salt, 0);
  combined.set(nonce, 16);
  combined.set(ct, 40);
  let binary = '';
  for (let i = 0; i < combined.length; i++) binary += String.fromCharCode(combined[i]);
  return SEED_V2_PREFIX + btoa(binary);
}

function unpackSeed(encoded: string): { salt: Uint8Array; nonce: Uint8Array; ct: Uint8Array; iterations: number } {
  const isV2 = encoded.startsWith(SEED_V2_PREFIX);
  const body = isV2 ? encoded.slice(SEED_V2_PREFIX.length) : encoded;
  const binary = atob(body);
  const raw = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i);
  return { salt: raw.slice(0, 16), nonce: raw.slice(16, 40), ct: raw.slice(40), iterations: isV2 ? PBKDF2_ITER_V2 : PBKDF2_ITER_V1 };
}

function openSeed(parts: ReturnType<typeof unpackSeed>, key: Uint8Array): string {
  return new TextDecoder().decode(xchacha20poly1305(key, parts.nonce).decrypt(parts.ct));
}

function encryptSeedWithPassword(seed: string, password: string): string {
  const salt = randomBytes(16);
  return packSeed(seed, deriveSeedKey(password, salt, PBKDF2_ITER_V2), salt);
}

/**
 * Encrypt the seed under a password and prove the result reads back to the same
 * seed — callers delete another copy on the strength of it. The read-back reuses
 * the derived key: PBKDF2 at 600k runs on the main thread and costs seconds on a
 * phone, so it is paid once, not twice.
 */
export function sealSeedWithPassword(seed: string, password: string): string {
  if (!seed) throw new Error('sealSeedWithPassword called without a seed');
  if (!password) throw new Error('Пароль пустой');
  const salt = randomBytes(16);
  const key = deriveSeedKey(password, salt, PBKDF2_ITER_V2);
  const blob = packSeed(seed, key, salt);
  if (openSeed(unpackSeed(blob), key) !== seed) {
    throw new Error('Не удалось проверить зашифрованную фразу — пароль не поставлен');
  }
  return blob;
}

export function decryptSeedWithPassword(encoded: string, password: string): string | null {
  try {
    const parts = unpackSeed(encoded);
    return openSeed(parts, deriveSeedKey(password, parts.salt, parts.iterations));
  } catch {
    return null;
  }
}

/** True for legacy (pre-v2) password blobs that should be re-encrypted at higher cost. */
function isLegacySeedBlob(encoded: string): boolean {
  return !encoded.startsWith(SEED_V2_PREFIX);
}

type Screen = 'loading' | 'setup' | 'unlock' | 'recover' | 'ready';

export function CryptoProvider({ children }: { children: ReactNode }) {
  const [screen, setScreen] = useState<Screen>(() => {
    if (localStorage.getItem('sn_initialized') === '1') return 'unlock';
    return 'setup';
  });
  const [keys, setKeys] = useState<DerivedKeys | null>(null);
  const [nickname, setNicknameState] = useState(() => localStorage.getItem('sn_nickname') || 'you');
  const [biometricEnrolled, setBiometricEnrolled] = useState(() => isBiometricEnrolled());
  const [passkeyEnrolled, setPasskeyEnrolled] = useState(hasPasskeyGuard);
  const passkeyOperationRef = useRef<AbortController | null>(null);
  const pendingPasskeyRef = useRef<PasskeyEnrollment | null>(null);
  const cancelPasskeySetup = useCallback(() => {
    passkeyOperationRef.current?.abort();
    passkeyOperationRef.current = null;
    pendingPasskeyRef.current = null;
  }, []);
  const startPasskeyOperation = useCallback(() => {
    cancelPasskeySetup();
    const controller = new AbortController();
    passkeyOperationRef.current = controller;
    return controller;
  }, [cancelPasskeySetup]);
  useEffect(() => cancelPasskeySetup, [cancelPasskeySetup]);

  const setNickname = useCallback((name: string) => {
    const cleanName = name.trim() || 'you';
    setNicknameState(cleanName);
    localStorage.setItem('sn_nickname', cleanName);
  }, []);

  // In-memory cache: feedId -> FEK (Uint8Array)
  const feedKeysRef = useRef<Map<string, Uint8Array>>(new Map());
  // Set of feed ids known to be shared. Populated by useFeeds before attempting
  // FEK decryption, so we never silently write master-key data to a shared feed
  // whose key happens to be unavailable right now.
  const sharedFeedIdsRef = useRef<Set<string>>(new Set());
  // Keep mnemonic in memory while unlocked so biometric can be enabled without re-entering password
  const mnemonicRef = useRef<string | null>(null);

  // 'ready' without keys is an impossible state — but if we ever land in it the
  // render below has nothing to show, and the user gets a blank page with no way
  // out except a manual reload. Fall back to the unlock screen instead.
  useEffect(() => {
    if (screen === 'ready' && !keys) {
      console.error('[crypto] reached "ready" without keys — falling back to unlock');
      setScreen(localStorage.getItem('sn_initialized') === '1' ? 'unlock' : 'setup');
    }
  }, [screen, keys]);

  const initializeKeys = useCallback((mnemonic: string) => {
    // Warm the SQLite WASM download now (covers every unlock path: password,
    // biometric, auto-unlock, setup, recover) so it overlaps key derivation
    // and the App chunk load instead of starting cold in AppDBProvider.
    prefetchDbWasm();
    mnemonicRef.current = mnemonic;
    const seed = mnemonicToSeed(mnemonic);
    const derived = deriveKeys(seed);
    setKeys(derived);
    localStorage.setItem('sn_npub', derived.nostrPubKey);
    localStorage.setItem('sn_initialized', '1');
    // Spin up the decrypt worker with the master key. Per-feed FEKs are
    // mirrored as they're registered by useFeeds.
    initDecryptWorker(derived.contentKey, feedKeysRef.current, sharedFeedIdsRef.current)
      .catch(() => { /* worker disabled — useNotes falls back to sync decrypt */ });
    setScreen('ready');
  }, []);

  const handleSetupComplete = useCallback((mnemonic: string, password: string | null) => {
    if (password) {
      localStorage.setItem('sn_seed_encrypted', encryptSeedWithPassword(mnemonic, password));
      localStorage.setItem('sn_has_password', '1');
    } else {
      localStorage.setItem('sn_seed_plain', mnemonic);
      localStorage.removeItem('sn_has_password');
    }
    initializeKeys(mnemonic);
  }, [initializeKeys]);

  const handleUnlock = useCallback(async (password: string) => {
    const started = performance.now();
    if (hasPasskeyGuard()) return false;
    const hasPassword = localStorage.getItem('sn_has_password') === '1';
    if (hasPassword) {
      const encrypted = localStorage.getItem('sn_seed_encrypted');
      if (!encrypted) return false;
      let parts: ReturnType<typeof unpackSeed>;
      try { parts = unpackSeed(encrypted); } catch { return false; }
      const key = await deriveUnlockKey(password, parts.salt, parts.iterations);
      let mnemonic: string;
      try { mnemonic = openSeed(parts, key); } catch { return false; }
      let currentBlob = encrypted;
      // Upgrade legacy (100k) blobs to the stronger v2 KDF now that we have
      // the password in hand. One-time, transparent to the user.
      if (isLegacySeedBlob(encrypted)) {
        try {
          const salt = randomBytes(16);
          const upgradedKey = await deriveUnlockKey(password, salt, PBKDF2_ITER_V2);
          const upgraded = packSeed(mnemonic, upgradedKey, salt);
          if (localStorage.getItem('sn_seed_encrypted') !== encrypted || hasPasskeyGuard()) return false;
          localStorage.setItem('sn_seed_encrypted', upgraded);
          currentBlob = upgraded;
        }
        catch { /* non-fatal — unlock still succeeds */ }
      }
      if (localStorage.getItem('sn_seed_encrypted') !== currentBlob || hasPasskeyGuard()) return false;
      initializeKeys(mnemonic);
      recordPasswordUnlock(started);
      return true;
    }
    return false;
  }, [initializeKeys]);

  const handleAutoUnlock = useCallback(() => {
    if (hasPasskeyGuard()) return false;
    const plain = localStorage.getItem('sn_seed_plain');
    if (plain && validateMnemonic(plain)) {
      initializeKeys(plain);
      return true;
    }
    return false;
  }, [initializeKeys]);

  const handleBiometricUnlock = useCallback(async (): Promise<boolean> => {
    if (hasPasskeyGuard()) return false;
    const mnemonic = await unlockWithBiometric();
    if (!mnemonic) return false;
    initializeKeys(mnemonic);
    return true;
  }, [initializeKeys]);

  const handlePasskeyUnlock = useCallback(async (): Promise<boolean> => {
    const controller = startPasskeyOperation();
    const mnemonic = await unlockWithPasskey(controller.signal);
    await finishPasskeyMigration(controller.signal);
    controller.signal.throwIfAborted();
    setPasskeyEnrolled(true);
    setBiometricEnrolled(false);
    initializeKeys(mnemonic);
    return true;
  }, [initializeKeys, startPasskeyOperation]);

  const handleRecover = useCallback(async (mnemonic: string, password: string | null) => {
    cancelPasskeySetup();
    // Recovery explicitly replaces local unlock methods. Store and read back
    // the replacement before removing any old guard, even for another identity.
    if (password) {
      const encrypted = sealSeedWithPassword(mnemonic, password);
      setPasswordGuard(encrypted, true);
    } else {
      restorePlaintextSeed(mnemonic);
      if (localStorage.getItem('sn_seed_plain') !== mnemonic) throw new Error('Не удалось сохранить сид-фразу');
      clearPasskey();
      localStorage.removeItem('sn_has_password');
      localStorage.removeItem('sn_seed_encrypted');
    }
    await clearBiometric();
    setPasskeyEnrolled(false);
    setBiometricEnrolled(false);
    initializeKeys(mnemonic);
  }, [initializeKeys, cancelPasskeySetup]);

  if (screen === 'setup') {
    return <SeedSetup onComplete={handleSetupComplete} onRecover={() => setScreen('recover')} />;
  }

  if (screen === 'unlock') {
    const hasPassword = localStorage.getItem('sn_has_password') === '1';
    if (!hasPassword) {
      if (handleAutoUnlock()) {
        // will transition to 'ready'
      }
    }
    if (screen === 'unlock') {
      return (
        <UnlockScreen
          onUnlock={handleUnlock}
          onBiometricUnlock={handleBiometricUnlock}
          onPasskeyUnlock={handlePasskeyUnlock}
          onRecover={() => setScreen('recover')}
        />
      );
    }
  }

  if (screen === 'recover') {
    return <SeedRecover replacingPasskey={hasPasskeyGuard()} onComplete={handleRecover} onBack={() => setScreen(localStorage.getItem('sn_initialized') === '1' ? 'unlock' : 'setup')} />;
  }

  if (screen === 'ready' && keys) {
    const feedCipher = makeFeedCipher({
      masterKey: keys.contentKey,
      getFek: (id) => feedKeysRef.current.get(id) ?? null,
      isShared: (id) => sharedFeedIdsRef.current.has(id),
    });

    const value: CryptoContextValue = {
      encrypt: (plaintext: string) => rawEncrypt(plaintext, keys.contentKey),
      decrypt: (ciphertext: string) => rawDecrypt(ciphertext, keys.contentKey),

      encryptForFeed: feedCipher.encryptForFeed,
      decryptForFeed: feedCipher.decryptForFeed,
      decryptForFeedStrict: feedCipher.decryptForFeedStrict,

      registerFeedKey: (feedId: string, fekHex: string) => {
        const fek = hexToBytes(fekHex);
        feedKeysRef.current.set(feedId, fek);
        sharedFeedIdsRef.current.add(feedId);
        pushFeedKey(feedId, fek);
      },

      markFeedShared: (feedId: string) => {
        sharedFeedIdsRef.current.add(feedId);
        pushSharedFeed(feedId);
      },

      deriveNewFeedKey: (keyIndex: number) => {
        const fek = deriveFeedKey(keys.masterHD, keyIndex);
        return bytesToHex(fek);
      },

      generateFeedKey: () => {
        const fek = generateRandomFeedKey();
        return bytesToHex(fek);
      },

      encryptBackup: (plaintext: string) => rawEncrypt(plaintext, keys.exportKey),
      decryptBackup: (blob: string) => rawDecrypt(blob, keys.exportKey),

      encryptFeedKey: (fekHex: string) => {
        return rawEncrypt(fekHex, keys.contentKey);
      },

      decryptFeedKey: (encryptedFek: string) => {
        return rawDecrypt(encryptedFek, keys.contentKey);
      },

      nostrPubKey: keys.nostrPubKey,
      nostrPrivKey: keys.nostrPrivKey,
      logout: () => {
        cancelPasskeySetup();
        clearPasskey();
        setPasskeyEnrolled(false);
        localStorage.removeItem('sn_seed_plain');
        localStorage.removeItem('sn_seed_encrypted');
        localStorage.removeItem('sn_has_password');
        localStorage.removeItem('sn_initialized');
        localStorage.removeItem('sn_npub');
        // We don't delete the database (OPFS) by default to avoid accidental data loss,
        // but without the keys, the data is unreadable.
        clearBiometric().catch(() => {});
        mnemonicRef.current = null;
        setKeys(null);
        setBiometricEnrolled(false);
        setScreen('setup');
        feedKeysRef.current.clear();
        sharedFeedIdsRef.current.clear();
        clearNotesCache();
        terminateDecryptWorker();
        resetFeedsReady();
      },
      passkeyEnrolled,
      cancelPasskeySetup,
      beginPasskeySetup: async (words) => {
        const mnemonic = mnemonicRef.current;
        if (!mnemonic) throw new Error('Сессия истекла. Войдите заново.');
        if (!checkRecoveryWords(mnemonic, words)) throw new Error('Слова не совпадают. Проверьте сохранённую сид-фразу.');
        if (hasPasskeyGuard()) throw new Error('Ключ доступа уже настроен.');
        const controller = startPasskeyOperation();
        const pending = await beginPasskeyEnrollment(mnemonic, controller.signal);
        controller.signal.throwIfAborted();
        pendingPasskeyRef.current = pending;
      },
      confirmPasskeySetup: async () => {
        const pending = pendingPasskeyRef.current;
        const mnemonic = mnemonicRef.current;
        const controller = passkeyOperationRef.current;
        if (!pending || !mnemonic || !controller) throw new Error('Начните настройку ключа заново.');
        try {
          const next = await confirmPasskeyEnrollment(pending, mnemonic, controller.signal);
          pendingPasskeyRef.current = next;
          return next === null;
        } finally {
          setPasskeyEnrolled(hasPasskeyGuard());
          setBiometricEnrolled(isBiometricEnrolled());
        }
      },
      finishPasskeySetup: async () => {
        const controller = startPasskeyOperation();
        const mnemonic = await unlockWithPasskey(controller.signal);
        if (mnemonic !== mnemonicRef.current) throw new Error('Ключ относится к другой сид-фразе.');
        await finishPasskeyMigration(controller.signal);
        controller.signal.throwIfAborted();
        setBiometricEnrolled(false);
        setPasskeyEnrolled(true);
      },
      replacePasskeyWithPassword: async (password) => {
        const controller = startPasskeyOperation();
        const mnemonic = await unlockWithPasskey(controller.signal);
        if (mnemonic !== mnemonicRef.current) throw new Error('Сессия изменилась. Войдите заново.');
        controller.signal.throwIfAborted();
        const encrypted = sealSeedWithPassword(mnemonic, password);
        await finishPasskeyMigration(controller.signal);
        controller.signal.throwIfAborted();
        if (mnemonic !== mnemonicRef.current) throw new Error('Сессия изменилась. Войдите заново.');
        setPasswordGuard(encrypted, true);
        setPasskeyEnrolled(false);
        setBiometricEnrolled(false);
      },
      revealProtectedSeed: async () => {
        const controller = startPasskeyOperation();
        const mnemonic = hasPasskeyGuard() ? await unlockWithPasskey(controller.signal) : await unlockWithBiometric();
        controller.signal.throwIfAborted();
        if (!mnemonic || mnemonic !== mnemonicRef.current) throw new Error('Не удалось подтвердить вход. Попробуйте ещё раз.');
        return mnemonic;
      },
      disableBiometric: async () => {
        // If biometric is the only thing holding the seed, removing it would
        // wipe the last copy on this device. Put the bare one back first —
        // that is the state the user was in before enrolling.
        if (isLastGuard('biometric')) {
          if (!mnemonicRef.current) {
            throw new Error('Сессия истекла — войдите заново, прежде чем отключать биометрию');
          }
          restorePlaintextSeed(mnemonicRef.current);
        }
        await clearBiometric();
        setBiometricEnrolled(false);
      },
      biometricEnrolled,
      setSeedPassword: (password: string) => {
        const mnemonic = mnemonicRef.current;
        if (!mnemonic) throw new Error('Сессия истекла — войди заново, чтобы поставить пароль');
        setPasswordGuard(sealSeedWithPassword(mnemonic, password));
      },
      changeSeedPassword: (current: string, next: string) => {
        const mnemonic = mnemonicRef.current;
        if (!mnemonic) throw new Error('Сессия истекла — войди заново, чтобы сменить пароль');
        const stored = localStorage.getItem('sn_seed_encrypted');
        // Proving the old password, not just holding the session: someone at an
        // unlocked device must not be able to lock its owner out.
        if (!stored || decryptSeedWithPassword(stored, current) !== mnemonic) return false;
        setPasswordGuard(sealSeedWithPassword(mnemonic, next));
        return true;
      },
      nickname,
      setNickname,
    };
    return (
      <CryptoContext.Provider value={value}>
        {children}
      </CryptoContext.Provider>
    );
  }

  // Only reachable for a frame while the effect above re-routes us. Render a
  // message rather than nothing, so a blank page is never the end state.
  return (
    <div style={{ padding: '2rem', color: 'var(--text)', textAlign: 'center' }}>
      ⏳ Восстанавливаем сессию…
    </div>
  );
}
