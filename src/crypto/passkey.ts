// Local seed wrapping with WebAuthn PRF. There is no server authentication:
// possession of the PRF secret is proven by opening the AEAD ciphertext.
// https://www.w3.org/TR/webauthn-3/#prf-extension
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes } from '@noble/ciphers/webcrypto';
import { validateMnemonic } from './bip39';
import { clearBiometric } from './biometric';
import { normalizeSeedWord } from './seedInput';

export const PASSKEY_STORAGE_KEY = 'sn_seed_prf_v1';
export const RECOVERY_WORD_POSITIONS = [3, 7, 11] as const;
const DOMAIN = 'Sheafy/seed-wrap/WebAuthn-PRF/v1';
const encoder = new TextEncoder();

export interface PasskeyEnrollment {
  version: 1;
  rpId: string;
  credentialId: string;
  salt: string;
  // Null until an authenticator has actually returned a PRF result. This
  // pending object lives only in memory; incomplete records never reach disk.
  sealedSeed: string | null;
}

export function hasPasskeyGuard(): boolean {
  // Fail closed even for a corrupt record; never auto-open a stale bare seed.
  return localStorage.getItem(PASSKEY_STORAGE_KEY) !== null;
}

export function passkeyMigrationPending(): boolean {
  return ['sn_seed_plain', 'sn_seed_encrypted', 'sn_has_password', 'sn_bio_cred_id', 'sn_bio_seed_enc']
    .some(key => localStorage.getItem(key) !== null);
}

export function passkeyUnsupportedReason(): string | null {
  if (!window.isSecureContext) return 'Ключ доступа работает только через HTTPS или на localhost.';
  if (!window.PublicKeyCredential || !navigator.credentials?.create || !navigator.credentials?.get) {
    return 'Этот браузер не поддерживает ключи доступа. Можно пользоваться паролем.';
  }
  // Do not gate on UVPA or user-agent: a phone via QR / a security key may
  // provide PRF even when this computer has no platform authenticator.
  return null;
}

export function checkRecoveryWords(mnemonic: string, words: string[]): boolean {
  const expected = mnemonic.split(' ');
  return words.length === 3 && RECOVERY_WORD_POSITIONS.every((position, i) =>
    normalizeSeedWord(words[i]) === expected[position - 1]);
}

function encode(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

function metadata(record: PasskeyEnrollment): Uint8Array {
  return encoder.encode(JSON.stringify([DOMAIN, record.rpId, record.credentialId, record.salt]));
}

function wrap(mnemonic: string, secret: Uint8Array, record: PasskeyEnrollment): string {
  const key = hkdf(sha256, secret, decode(record.salt), DOMAIN, 32);
  const plain = encoder.encode(mnemonic);
  try {
    const nonce = randomBytes(24);
    const ciphertext = xchacha20poly1305(key, nonce, metadata(record)).encrypt(plain);
    const packed = new Uint8Array(nonce.length + ciphertext.length);
    packed.set(nonce);
    packed.set(ciphertext, nonce.length);
    return encode(packed);
  } finally { key.fill(0); plain.fill(0); }
}

function unwrap(record: PasskeyEnrollment, secret: Uint8Array): string {
  const key = hkdf(sha256, secret, decode(record.salt), DOMAIN, 32);
  let plain: Uint8Array | undefined;
  try {
    const packed = decode(record.sealedSeed!);
    plain = xchacha20poly1305(key, packed.slice(0, 24), metadata(record)).decrypt(packed.slice(24));
    const mnemonic = new TextDecoder().decode(plain);
    if (!validateMnemonic(mnemonic)) throw new Error('Invalid mnemonic');
    return mnemonic;
  } finally { key.fill(0); plain?.fill(0); }
}

function readRecord(): PasskeyEnrollment {
  try {
    const record = JSON.parse(localStorage.getItem(PASSKEY_STORAGE_KEY)!);
    if (record?.version !== 1 || record.rpId !== location.hostname ||
        typeof record.credentialId !== 'string' || !decode(record.credentialId).length ||
        typeof record.salt !== 'string' || decode(record.salt).length !== 32 ||
        typeof record.sealedSeed !== 'string' || decode(record.sealedSeed).length <= 40) throw new Error();
    return record;
  } catch {
    throw new Error('Данные ключа доступа повреждены или относятся к другому сайту. Войдите по сид-фразе.');
  }
}

function resultSecret(credential: PublicKeyCredential): Uint8Array | null {
  const output = credential.getClientExtensionResults().prf?.results?.first;
  if (!output) return null;
  const secret = ArrayBuffer.isView(output)
    ? new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
    : new Uint8Array(output);
  if (secret.byteLength !== 32) {
    secret.fill(0);
    throw new Error('Ключ доступа вернул некорректный секрет. Выберите другой ключ или пароль.');
  }
  return secret;
}

export function passkeyError(error: unknown): string {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'Подтверждение отменено или время ожидания истекло. Можно попробовать ещё раз.';
  }
  if (name === 'NotSupportedError') return 'Этот ключ не поддерживает нужную защиту. Выберите другой ключ или пароль.';
  if (name === 'QuotaExceededError') return 'На устройстве не хватает места для сохранения ключа. Освободите место и попробуйте ещё раз.';
  return error instanceof Error ? error.message : 'Не получилось использовать ключ доступа. Попробуйте ещё раз.';
}

async function getSecret(record: PasskeyEnrollment, signal?: AbortSignal): Promise<Uint8Array> {
  const credential = await navigator.credentials.get({
    signal,
    publicKey: {
      rpId: record.rpId,
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: decode(record.credentialId) }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: decode(record.salt) } } },
      timeout: 120_000,
    },
  }) as PublicKeyCredential | null;
  const secret = credential ? resultSecret(credential) : null;
  if (signal?.aborted || !credential || encode(new Uint8Array(credential.rawId)) !== record.credentialId) {
    secret?.fill(0);
    throw new Error('Ключ доступа не подтверждён. Попробуйте ещё раз.');
  }
  if (!secret) throw new Error('Этот ключ не выдаёт секрет PRF. Выберите другой ключ или пользуйтесь паролем.');
  return secret;
}

/** First user gesture. No stored credentials or seeds change here. */
export async function beginPasskeyEnrollment(mnemonic: string, signal?: AbortSignal): Promise<PasskeyEnrollment> {
  const unsupported = passkeyUnsupportedReason();
  if (unsupported) throw new Error(unsupported);
  if (!validateMnemonic(mnemonic)) throw new Error('Сид-фраза недействительна');
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const credential = await navigator.credentials.create({
    signal,
    publicKey: {
      rp: { id: location.hostname, name: 'Sheafy' },
      user: { id: crypto.getRandomValues(new Uint8Array(32)), name: 'sheafy-' + encode(randomBytes(6)), displayName: 'Sheafy · вход на этом устройстве' },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      attestation: 'none',
      extensions: { prf: { eval: { first: salt } } },
      timeout: 120_000,
    },
  }) as PublicKeyCredential | null;
  if (!credential) throw new Error('Создание ключа отменено.');
  const secret = resultSecret(credential);
  try {
    signal?.throwIfAborted();
    const pending: PasskeyEnrollment = {
      version: 1, rpId: location.hostname, credentialId: encode(new Uint8Array(credential.rawId)),
      salt: encode(salt), sealedSeed: null,
    };
    if (!pending.credentialId) throw new Error('Ключ доступа не создан.');
    if (secret) pending.sealedSeed = wrap(mnemonic, secret, pending);
    else if (credential.getClientExtensionResults().prf?.enabled === false) {
      throw new Error('Созданный ключ не поддерживает PRF. Выберите другой ключ или пользуйтесь паролем.');
    }
    return pending;
  } finally { secret?.fill(0); }
}

/** Retire weaker copies only after the PRF copy has been verified and stored.
 * A crash during cleanup leaves PRF authoritative; retry on the next PRF unlock.
 */
export async function finishPasskeyMigration(signal?: AbortSignal): Promise<void> {
  if (!hasPasskeyGuard()) throw new Error('Ключ доступа не сохранён');
  if (!passkeyMigrationPending()) return;
  try { await clearBiometric(true); }
  catch { throw new Error('Ключ доступа сохранён, но старую копию фразы удалить не удалось. Завершите переход в настройках.'); }
  signal?.throwIfAborted();
  localStorage.removeItem('sn_seed_plain');
  localStorage.removeItem('sn_seed_encrypted');
  localStorage.removeItem('sn_has_password');
}

/** A separate user gesture each time, so Safari can display its prompt.
 * When create() supplied no secret, the first get() seals only in memory;
 * another get() must open that ciphertext before we change any stored guard.
 */
export async function confirmPasskeyEnrollment(
  pending: PasskeyEnrollment, mnemonic: string, signal?: AbortSignal,
): Promise<PasskeyEnrollment | null> {
  const secret = await getSecret(pending, signal);
  try {
    if (!pending.sealedSeed) return { ...pending, sealedSeed: wrap(mnemonic, secret, pending) };
    let verified = false;
    try { verified = unwrap(pending, secret) === mnemonic; } catch { /* mismatched secret / damaged ciphertext */ }
    if (!verified) throw new Error('Повторный вход не расшифровал фразу. Прежний способ входа сохранён. Попробуйте другой ключ.');
    signal?.throwIfAborted();
    if (hasPasskeyGuard()) throw new Error('Ключ доступа уже настроен. Откройте настройки заново.');
    const serialized = JSON.stringify(pending);
    localStorage.setItem(PASSKEY_STORAGE_KEY, serialized);
    try {
      if (localStorage.getItem(PASSKEY_STORAGE_KEY) !== serialized || unwrap(readRecord(), secret) !== mnemonic) throw new Error();
    } catch {
      localStorage.removeItem(PASSKEY_STORAGE_KEY);
      throw new Error('Не удалось проверить сохранение ключа. Прежний способ входа сохранён.');
    }
  } finally { secret.fill(0); }
  // Do not roll back the verified PRF copy on a cleanup failure: it may now
  // be the only recoverable copy. The UI exposes "finish transition" instead.
  await finishPasskeyMigration(signal);
  return null;
}

export async function unlockWithPasskey(signal?: AbortSignal): Promise<string> {
  const record = readRecord();
  const secret = await getSecret(record, signal);
  try {
    return unwrap(record, secret);
  } catch {
    throw new Error('Не удалось расшифровать сид-фразу этим ключом. Попробуйте ещё раз или войдите по сид-фразе.');
  } finally { secret.fill(0); }
}

export function clearPasskey(): void {
  localStorage.removeItem(PASSKEY_STORAGE_KEY);
}
