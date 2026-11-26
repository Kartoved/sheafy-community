import { useState, useEffect, useRef } from 'react';
import { isBiometricEnrolled, isBiometricSupported } from '../crypto/biometric';
import { prefetchApp } from '../lazyApp';
import { prefetchDbWasm } from '../db/DBContext';
import PasswordManagerUsername from './PasswordManagerUsername';
import { hasPasskeyGuard, passkeyError, passkeyUnsupportedReason } from '../crypto/passkey';
import { hasPasswordGuard } from '../crypto/seedStore';
import { APP_NAME } from '../buildInfo';

interface Props {
  onUnlock: (password: string) => Promise<boolean>;
  onBiometricUnlock?: () => Promise<boolean>;
  onPasskeyUnlock?: () => Promise<boolean>;
  onRecover: () => void;
}

export default function UnlockScreen({ onUnlock, onBiometricUnlock, onPasskeyUnlock, onRecover }: Props) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioLoading, setBioLoading] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const busy = bioLoading || passwordLoading;
  const inFlight = useRef(false);
  const autoTriggeredRef = useRef(false);

  const passkey = hasPasskeyGuard();
  const hasPassword = !passkey && hasPasswordGuard();
  const enrolled = !passkey && isBiometricEnrolled();
  const unsupported = passkey ? passkeyUnsupportedReason() : null;

  // Warm the heavy chunks in the background once the unlock screen has painted,
  // so unlocking doesn't stall: the App bundle (TipTap etc.) and the SQLite WASM
  // download in parallel with the user typing their password.
  useEffect(() => {
    prefetchApp().catch(() => {});
    prefetchDbWasm();
  }, []);

  // Check if the device actually supports biometric
  useEffect(() => {
    if (!enrolled || !onBiometricUnlock) return;
    isBiometricSupported().then(setBioAvailable);
  }, [enrolled, onBiometricUnlock]);

  // Auto-trigger fingerprint on mount if enrolled
  useEffect(() => {
    if (!bioAvailable || autoTriggeredRef.current || !onBiometricUnlock) return;
    const timer = setTimeout(() => { autoTriggeredRef.current = true; void triggerBiometric(); }, 400);
    return () => clearTimeout(timer);
  }, [bioAvailable]); // eslint-disable-line react-hooks/exhaustive-deps

  const triggerBiometric = async () => {
    if (!onBiometricUnlock || inFlight.current) return;
    inFlight.current = true;
    setBioLoading(true);
    setError('');
    try {
      const ok = await onBiometricUnlock();
      if (!ok) setError(hasPassword ? 'Отпечаток не сработал. Попробуй ещё раз или введи пароль.' : 'Отпечаток не сработал. Попробуй ещё раз или войди по сид-фразе.');
    } catch {
      setError('Не получилось подтвердить отпечаток. Попробуй ещё раз.');
    } finally {
      inFlight.current = false;
      setBioLoading(false);
    }
  };

  const triggerPasskey = async () => {
    if (!onPasskeyUnlock || inFlight.current) return;
    inFlight.current = true;
    setBioLoading(true);
    setError('');
    try { await onPasskeyUnlock(); }
    catch (e) { setError(passkeyError(e)); }
    finally { inFlight.current = false; setBioLoading(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setPasswordLoading(true);
    setError('');
    try {
      if (!await onUnlock(password)) {
        setError('Неверный пароль');
        setPassword('');
      }
    } catch {
      setError('Не удалось разблокировать. Попробуй ещё раз.');
    } finally {
      inFlight.current = false;
      setPasswordLoading(false);
    }
  };

  // Layout (height / centering / scroll) lives in `.auth-screen` (index.css) so
  // tall cards stay scrollable on mobile. Keep only visual props inline.
  const containerStyle: React.CSSProperties = {
    background: 'var(--bg)',
    fontFamily: 'var(--font-body)', color: 'var(--text)',
  };

  const cardStyle: React.CSSProperties = {
    background: 'var(--card-bg)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
    border: '1px solid var(--line)', borderRadius: '16px', padding: '2.5rem 2rem',
    maxWidth: '400px', width: '100%', boxShadow: '0 4px 30px rgba(0,0,0,0.1)',
    textAlign: 'center',
  };

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '8px',
    padding: '0.75rem', color: 'var(--text)', fontFamily: 'var(--font-mono)',
    fontSize: '14px', width: '100%', outline: 'none', textAlign: 'center',
  };

  const btnStyle: React.CSSProperties = {
    background: 'var(--accent)', color: 'var(--bg)', border: 'none', borderRadius: '8px',
    padding: '0.75rem 1.5rem', fontSize: '14px', cursor: 'pointer',
    fontFamily: 'var(--font-body)', width: '100%', marginTop: '1.5rem', fontWeight: 600,
  };

  const btnSecondary: React.CSSProperties = {
    background: 'transparent', border: 'none',
    color: 'var(--text-sub)', fontSize: '14px', cursor: 'pointer',
    fontFamily: 'var(--font-body)', marginTop: '1rem', padding: '0.5rem', minHeight: '44px',
  };

  const btnBio: React.CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
    background: 'transparent', border: '1px solid var(--line)',
    color: 'var(--text)', borderRadius: '8px',
    padding: '0.75rem 1.5rem', fontSize: '14px', cursor: bioLoading ? 'default' : 'pointer',
    fontFamily: 'var(--font-body)', width: '100%', marginTop: '1.5rem', fontWeight: 500,
    opacity: bioLoading ? 0.6 : 1,
    transition: 'opacity 0.15s',
  };

  return (
    <div className="auth-screen" style={containerStyle}>
      <div style={cardStyle}>
        <h2 style={{ margin: '0 0 0.75rem', fontSize: '1.2rem', fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }}>
          {APP_NAME}
        </h2>
        <p style={{ color: 'var(--text-sub)', fontSize: '13px', marginBottom: '2rem' }}>
          {passkey ? 'Подтверди ключ доступа, чтобы открыть шифы.' : hasPassword ? 'Введи пароль, чтобы войти' : enrolled ? 'Подтверди отпечаток, чтобы войти' : 'Войди по сид-фразе, чтобы открыть шифы.'}
        </p>

        {passkey && (
          <>
            <button style={btnBio} onClick={triggerPasskey} disabled={busy || !!unsupported}>
              <FingerprintIcon />
              {bioLoading ? 'Ожидаем подтверждение…' : 'Войти по ключу доступа'}
            </button>
            <p style={{ fontSize: '12px', color: 'var(--text-sub)', lineHeight: 1.5 }}>
              {unsupported || 'Отпечаток, лицо или код устройства. Если ключ недоступен, войди по сид-фразе.'}
            </p>
          </>
        )}

        {/* Biometric button — only shown if enrolled + supported */}
        {enrolled && bioAvailable && onBiometricUnlock && (
          <button style={btnBio} onClick={triggerBiometric} disabled={busy}>
            <FingerprintIcon />
            {bioLoading ? 'Ожидание...' : 'Войти по отпечатку'}
          </button>
        )}

        {hasPassword && <form onSubmit={handleSubmit} style={{ marginTop: enrolled && bioAvailable ? '1.5rem' : 0 }}>
          {enrolled && bioAvailable && (
            <div style={{ fontSize: '11px', color: 'var(--text-faint)', marginBottom: '12px' }}>
              или введи пароль
            </div>
          )}
          <PasswordManagerUsername />
          <div style={{ position: 'relative', width: '100%' }}>
            <input
              style={inputStyle}
              type="password"
              placeholder="Пароль"
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoFocus={!bioAvailable}
              id="unlock-password"
              name="unlock-password"
              aria-label="Пароль"
              disabled={busy}
            />
          </div>
          <button type="submit" disabled={busy} aria-busy={passwordLoading} style={btnStyle}>{passwordLoading ? 'Разблокируем…' : 'Разблокировать'}</button>
        </form>}

        {error && <p role="alert" style={{ color: 'var(--sn-error, #ef4444)', fontSize: '13px', margin: '0.75rem 0 0' }}>{error}</p>}

        <button style={btnSecondary} onClick={onRecover} disabled={busy}>
          Войти по сид-фразе
        </button>
      </div>
    </div>
  );
}

function FingerprintIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 3.5"/>
      <path d="M14 13.12c0 2.38 0 6.38-1 8.88"/>
      <path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/>
      <path d="M2 12a10 10 0 0 1 18-6"/>
      <path d="M2 17c1.24 1.64 2.97 2.83 5 3.31"/>
      <path d="M2 8c1.36-2.31 3.46-4.06 6-5"/>
      <path d="M5 11.5a7 7 0 0 1 14 0"/>
      <path d="M8.69 14a12.61 12.61 0 0 0 .6 6"/>
    </svg>
  );
}
