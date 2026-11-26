import React, { useState } from 'react';
import { useCrypto, decryptSeedWithPassword } from '../crypto/CryptoContext';
import { hasBiometricGuard, hasPlaintextSeed, restorePlaintextSeed } from '../crypto/seedStore';
import { newPasswordError, shortPasswordNote, REMEMBER_HINT } from '../crypto/passwordPolicy';
import PasswordManagerUsername from './PasswordManagerUsername';

// Password on the seed, in Settings: set it (for everyone who skipped it at
// setup — until this existed the only way was to log out and recover), change
// it, or remove it. The status line says plainly what the password does and
// does not guard, including that a biometric copy beside it is not protection
// against someone with the browser's files (THREAT_MODEL S13).
//
// A real <form> with a username and autocomplete hints, so the browser's
// password manager offers a generated password and fills it in later.

type Mode = 'idle' | 'set' | 'change' | 'remove';

interface Props {
  hasPassword: boolean;
  onChanged: (hasPassword: boolean) => void;
  biometricEnrolled: boolean;
  styles: { btn: React.CSSProperties; btnAccent: React.CSSProperties; input: React.CSSProperties };
}

export default function SeedPasswordSettings({ hasPassword, onChanged, biometricEnrolled, styles }: Props) {
  const { setSeedPassword, changeSeedPassword } = useCrypto();
  const [mode, setMode] = useState<Mode>('idle');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  const reset = (m: Mode = 'idle') => {
    setMode(m); setCurrent(''); setNext(''); setRepeat(''); setError('');
    if (m !== 'idle') setDone('');
  };

  // PBKDF2 at 600k is synchronous and takes seconds on a phone: show the busy
  // state, give the browser a frame to paint it, then do the work.
  const runSlow = (work: () => void) => {
    setBusy(true);
    setTimeout(() => {
      try { work(); }
      catch (e: any) { setError(e?.message || 'Не получилось'); }
      finally { setBusy(false); }
    }, 50);
  };

  const checkNew = (): boolean => {
    const problem = newPasswordError(next, repeat);
    if (problem) setError(problem);
    return !problem;
  };

  const handleSet = () => {
    if (!checkNew()) return;
    runSlow(() => {
      setSeedPassword(next);
      onChanged(true);
      reset();
      setDone('Пароль поставлен. При следующем открытии Sheafy спросит его.');
    });
  };

  const handleChange = () => {
    if (!current) { setError('Введите текущий пароль'); return; }
    if (!checkNew()) return;
    runSlow(() => {
      if (!changeSeedPassword(current, next)) { setError('Неверный текущий пароль'); return; }
      reset();
      setDone('Пароль сменён.');
    });
  };

  const handleRemove = () => {
    runSlow(() => {
      const encrypted = localStorage.getItem('sn_seed_encrypted');
      const mnemonic = encrypted ? decryptSeedWithPassword(encrypted, current) : null;
      if (!mnemonic) { setError('Неверный пароль'); return; }
      // Only fall back to the bare copy when nothing else guards the seed.
      // Writing it unconditionally would undo biometric enrolment: the wrapped
      // copy would stay, but the plaintext one beside it makes it pointless.
      if (!hasBiometricGuard()) restorePlaintextSeed(mnemonic);
      localStorage.removeItem('sn_seed_encrypted');
      localStorage.removeItem('sn_has_password');
      onChanged(false);
      reset();
      setDone(hasBiometricGuard()
        ? 'Пароль отключён. Вход — по отпечатку.'
        : 'Пароль отключён. Следующий вход будет автоматическим.');
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (mode === 'set') handleSet();
    else if (mode === 'change') handleChange();
    else if (mode === 'remove') handleRemove();
  };

  const status = hasPassword
    ? biometricEnrolled
      ? 'Включён. Но пока включён вход по отпечатку, рядом лежит копия фразы для него — от доступа к файлам браузера пароль не защищает. Для этого отпечаток нужно отключить.'
      : 'Включён — без пароля сид-фразу с этого устройства не достать.'
    : hasPlaintextSeed()
      ? 'Не задан — сид-фраза хранится на устройстве открытым текстом. Любой, у кого окажется копия файлов браузера, прочитает все шифы.'
      : 'Не задан — фразу держит только вход по отпечатку, а он защищает от случайного взгляда, не от доступа к файлам браузера.';

  const danger: React.CSSProperties = { color: '#f87171', borderColor: '#f87171' };
  const small: React.CSSProperties = { fontSize: '0.72rem', lineHeight: 1.5, margin: 0 };
  const field = (value: string, set: (v: string) => void, placeholder: string, autoComplete: 'current-password' | 'new-password', autoFocus = false) => (
    <input
      type="password"
      value={value}
      onChange={e => { set(e.target.value); setError(''); }}
      placeholder={placeholder}
      style={styles.input}
      autoFocus={autoFocus}
      disabled={busy}
      autoComplete={autoComplete}
    />
  );
  const shortNote = mode === 'set' || mode === 'change' ? shortPasswordNote(next) : null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
        <div>
          <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontWeight: 500 }}>Пароль при входе</div>
          <p style={{ ...small, color: hasPassword && !biometricEnrolled ? 'var(--text-faint)' : 'var(--sn-warn, #f59e0b)', marginTop: '2px' }}>
            {status}
          </p>
        </div>
        {mode === 'idle' ? (
          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
            {hasPassword ? (
              <>
                <button type="button" onClick={() => reset('change')} style={styles.btn}>Сменить</button>
                <button type="button" onClick={() => reset('remove')} style={{ ...styles.btn, ...danger }}>Отключить</button>
              </>
            ) : (
              <button type="button" onClick={() => reset('set')} style={styles.btnAccent}>Поставить</button>
            )}
          </div>
        ) : (
          <button type="button" onClick={() => reset()} disabled={busy} style={{ ...styles.btn, flexShrink: 0 }}>Отмена</button>
        )}
      </div>

      {mode !== 'idle' && (
        <form onSubmit={handleSubmit} style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <PasswordManagerUsername />
          {mode === 'set' && (
            <p style={{ ...small, color: 'var(--text-sub)' }}>
              Пароль запирает сид-фразу на этом устройстве. Он не синхронизируется: на другом устройстве — свой.
              Забудете — войдёте по сид-фразе и поставите новый. {REMEMBER_HINT}
            </p>
          )}
          {(mode === 'change' || mode === 'remove') && field(current, setCurrent, 'Текущий пароль', 'current-password', true)}
          {(mode === 'set' || mode === 'change') && (
            <>
              {field(next, setNext, 'Новый пароль', 'new-password', mode === 'set')}
              {field(repeat, setRepeat, 'Повторите пароль', 'new-password')}
            </>
          )}
          {shortNote && <p style={{ ...small, color: 'var(--sn-warn, #f59e0b)' }}>{shortNote}</p>}
          {mode === 'remove' && (
            <p style={{ ...small, color: 'var(--text-sub)' }}>
              {hasBiometricGuard()
                ? 'После отключения вход будет только по отпечатку.'
                : 'После отключения сид-фраза будет лежать на устройстве открытым текстом.'}
            </p>
          )}
          {error && <p style={{ ...small, color: '#f87171' }}>{error}</p>}
          <button
            type="submit"
            disabled={busy}
            style={{ ...(mode === 'remove' ? { ...styles.btn, ...danger } : styles.btnAccent), alignSelf: 'flex-start', opacity: busy ? 0.6 : 1 }}
          >
            {busy ? 'Шифруем…' : mode === 'set' ? 'Поставить пароль' : mode === 'change' ? 'Сменить пароль' : 'Отключить пароль'}
          </button>
        </form>
      )}

      {done && mode === 'idle' && <p style={{ ...small, color: 'var(--text-sub)', marginTop: '10px' }}>{done}</p>}
    </div>
  );
}
