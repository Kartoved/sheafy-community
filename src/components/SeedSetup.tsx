import React, { useEffect, useRef, useState } from 'react';
import { generateMnemonic } from '../crypto';
import { IconCheck, IconClipboard } from './icons';
import ScrambleText from './ScrambleText';
import { noiseOf, prefersReducedMotion, scrambleFrame } from '../utils/textNoise';
import { newPasswordError, shortPasswordNote, REMEMBER_HINT } from '../crypto/passwordPolicy';
import PasswordManagerUsername from './PasswordManagerUsername';
import { APP_NAME, IS_TEST_BUILD } from '../buildInfo';

interface Props {
  onComplete: (mnemonic: string, password: string | null) => void;
  onRecover: () => void;
}

type Step = 'welcome' | 'generate' | 'password';

// How long the "key derived" frame plays before onComplete. onComplete runs the
// seed KDF (600k PBKDF2 when a password is set) synchronously — it freezes the
// main thread, so the animation has to finish first; its last frame stays on
// screen through the freeze and reads as "working", which is what it is.
const FORGE_MS = 900;

export default function SeedSetup({ onComplete, onRecover }: Props) {
  const [step, setStep] = useState<Step>('welcome');
  const [mnemonicData, setMnemonicData] = useState<{ mnemonic: string; words: string[] } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [forging, setForging] = useState(false);

  const handleGenerate = () => {
    const m = generateMnemonic();
    const w = m.split(' ');
    setMnemonicData({ mnemonic: m, words: w });
    setAcknowledged(false);
    setRevealed(false);
    setStep('generate');
  };

  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [copied, setCopied] = useState(false);

  // Copies from state, never from the DOM — the words may be mid-scramble.
  const handleCopySeed = () => {
    if (!mnemonicData) return;
    navigator.clipboard.writeText(mnemonicData.mnemonic);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleFinish = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!mnemonicData || forging) return;
    const problem = password ? newPasswordError(password, passwordConfirm) : null;
    if (problem) {
      setPasswordError(problem);
      return;
    }
    // RPG mode is on out of the box (2026-10): growth is the product's core,
    // not an add-on to discover. No flag written — the hook's default is ON.
    if (prefersReducedMotion()) { onComplete(mnemonicData.mnemonic, password || null); return; }
    setForging(true);
  };

  // Layout (height / centering / scroll) lives in `.auth-screen` (index.css) so
  // tall cards stay scrollable on mobile. Keep only visual props inline.
  const containerStyle: React.CSSProperties = {
    background: 'var(--bg)',
    fontFamily: "var(--font-body)", color: 'var(--text)',
  };

  const cardStyle: React.CSSProperties = {
    background: 'var(--card-bg)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
    border: '1px solid var(--line)', borderRadius: '16px', padding: '2.5rem 2rem',
    maxWidth: '480px', width: '100%', boxShadow: 'var(--shadow-lg)',
  };

  const btnStyle: React.CSSProperties = {
    background: 'var(--accent)', color: 'var(--bg)', border: 'none', borderRadius: '8px',
    padding: '0.9rem 1.5rem', fontSize: '14px', cursor: 'pointer',
    fontFamily: 'inherit', width: '100%', marginTop: '1rem', fontWeight: 600,
    transition: 'opacity 0.15s, transform 0.1s',
  };

  const btnSecondary: React.CSSProperties = {
    ...btnStyle, background: 'transparent', border: '1px solid var(--line)',
    color: 'var(--text-sub)', marginTop: '0.75rem',
  };

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '8px',
    padding: '0.7rem 0.85rem', color: 'var(--text)', fontFamily: 'var(--font-mono)',
    fontSize: '14px', width: '100%', outline: 'none',
  };

  if (step === 'welcome') {
    return (
      <div className="auth-screen" style={containerStyle}>
        <div style={{ ...cardStyle, textAlign: 'center' }}>
          <div style={{ marginBottom: '1.5rem' }}>
            <h1 style={{ fontSize: '2.2rem', fontWeight: 800, letterSpacing: '-0.04em', margin: 0, color: 'var(--text)' }}>
              <ScrambleText text={APP_NAME} duration={900} seed={1} />
            </h1>
            <div style={{ height: '2px', width: '40px', background: 'var(--accent)', margin: '12px auto' }} />
            {IS_TEST_BUILD && <p style={{ color: 'var(--text-sub)', fontSize: '0.8rem', lineHeight: 1.5 }}>Тестовая версия. Создай отдельный профиль с новой сид-фразой.</p>}
          </div>

          <p style={{ color: 'var(--text-sub)', fontSize: '15px', lineHeight: 1.6, marginBottom: '2.5rem' }}>
            <ScrambleText
              mode="type" delay={500} duration={1100}
              text="Твой личный поток мыслей. Шифруется прямо на устройстве — прочитать его можешь только ты."
            />
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button style={btnStyle} onClick={handleGenerate}>
              Начать
            </button>
            <button style={btnSecondary} onClick={onRecover}>
              У меня есть сид-фраза
            </button>
          </div>

          <p style={{ marginTop: '2.5rem', fontSize: '11px', color: 'var(--text-faint)', letterSpacing: '0.08em', fontFamily: 'var(--font-mono)' }}>
            local-first · e2ee · без аккаунта
          </p>
        </div>
      </div>
    );
  }

  if (step === 'generate' && mnemonicData) {
    return (
      <div className="auth-screen" style={containerStyle}>
        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.25rem', fontWeight: 700, color: 'var(--text)' }}>
            Сид-фраза
          </h2>
          <p style={{ color: 'var(--text-sub)', fontSize: '14px', marginBottom: '1.5rem', lineHeight: 1.5 }}>
            Двенадцать слов, из которых выводятся все твои ключи. Ими входят на другом устройстве или после переустановки браузера. Сохрани их в надёжном месте — в менеджере паролей или на бумаге. Без них данные восстановить нельзя.
          </p>
          <div style={{ position: 'relative', marginBottom: '0.6rem' }}>
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.6rem',
              filter: revealed ? 'none' : 'blur(6px)',
              transition: 'filter 0.2s',
              userSelect: revealed ? 'text' : 'none',
              pointerEvents: revealed ? 'auto' : 'none',
            }}>
              {mnemonicData.words.map((word, i) => (
                <div key={i} style={{
                  background: 'var(--bg-hover)', borderRadius: '8px', padding: '0.6rem',
                  fontSize: '13px', textAlign: 'center', border: '1px solid var(--line)',
                  fontFamily: 'var(--font-mono)', color: 'var(--text)',
                }}>
                  <span style={{ color: 'var(--text-faint)', fontSize: '10px', display: 'block', marginBottom: '2px' }}>{i + 1}</span>
                  {/* Hidden words are noise, not blurred letters — blur can be undone from a screenshot. */}
                  <ScrambleText text={word} active={revealed} delay={i * 70} duration={480} seed={i + 2} />
                </div>
              ))}
            </div>
            {!revealed && (
              <button
                onClick={() => setRevealed(true)}
                style={{
                  position: 'absolute', inset: 0,
                  background: 'transparent', border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: 'var(--text)',
                  fontSize: '13px', fontWeight: 600, fontFamily: 'inherit',
                }}
              >
                Нажми, чтобы показать
              </button>
            )}
          </div>
          <p style={{ margin: '0 0 1rem', fontSize: '11px', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)', letterSpacing: '0.02em' }}>
            Сгенерирована здесь, в браузере, из криптографической случайности. Никуда не отправлялась.
          </p>

          <label style={{
            display: 'flex', alignItems: 'flex-start', gap: '0.6rem',
            padding: '0.75rem', marginBottom: '0.75rem',
            background: 'var(--bg-hover)', border: '1px solid var(--line)', borderRadius: '8px',
            cursor: 'pointer', fontSize: '13px', lineHeight: 1.4, color: 'var(--text-sub)',
          }}>
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={e => setAcknowledged(e.target.checked)}
              style={{ marginTop: '2px', accentColor: 'var(--accent)' }}
            />
            <span>Сид-фраза записана. Понимаю, что без неё данные не вернуть.</span>
          </label>

          <button
            style={{ ...btnStyle, marginTop: 0, opacity: acknowledged ? 1 : 0.5, cursor: acknowledged ? 'pointer' : 'not-allowed' }}
            disabled={!acknowledged}
            onClick={() => setStep('password')}
          >
            Продолжить
          </button>
          <button style={btnSecondary} onClick={handleCopySeed}>
            {copied ? <><IconCheck size={14} /> Скопировано</> : <><IconClipboard size={14} /> Скопировать фразу</>}
          </button>
          <button style={btnSecondary} onClick={() => setStep('welcome')}>
            Назад
          </button>
        </div>
      </div>
    );
  }

  if (forging && mnemonicData) {
    return (
      <div className="auth-screen" style={containerStyle}>
        <div style={cardStyle}>
          <KeyForge onDone={() => onComplete(mnemonicData.mnemonic, password || null)} />
        </div>
      </div>
    );
  }

  // step === 'password'
  return (
    <div className="auth-screen" style={containerStyle}>
      <div style={cardStyle}>
        <h2 style={{ margin: '0 0 0.5rem', fontSize: '20px' }}>Пароль (необязательно)</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: '13px', marginBottom: '1rem' }}>
          Поставь пароль для быстрого входа. Без пароля вход будет автоматическим.
        </p>
        {!password && (
          <div style={{
            background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.25)',
            borderRadius: '8px', padding: '0.75rem 1rem', marginBottom: '1rem',
            fontSize: '12px', lineHeight: 1.5, color: 'var(--text-sub)',
          }}>
            Без пароля сид-фраза хранится в браузере в открытом виде. Любое расширение браузера или физический доступ к устройству позволят её прочитать. Лучше поставить пароль.
          </div>
        )}
        <form onSubmit={handleFinish}>
          <PasswordManagerUsername />
          {/* Both fields always: a password the browser generates is filled into
              the repeat field only if that field exists when it is generated. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '1rem' }}>
            <input
              style={inputStyle}
              type="password"
              placeholder="Пароль"
              autoComplete="new-password"
              value={password}
              onChange={e => { setPassword(e.target.value); setPasswordError(''); }}
            />
            <input
              style={inputStyle}
              type="password"
              placeholder="Повтори пароль"
              autoComplete="new-password"
              value={passwordConfirm}
              onChange={e => { setPasswordConfirm(e.target.value); setPasswordError(''); }}
            />
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '0 0 0.5rem' }}>
            {shortPasswordNote(password) ?? REMEMBER_HINT}
          </p>
          {passwordError && <p style={{ color: '#ef4444', fontSize: '13px' }}>{passwordError}</p>}
          <button type="submit" style={btnStyle}>
            {password ? 'Поставить пароль и войти' : 'Войти без пароля'}
          </button>
        </form>
      </div>
    </div>
  );
}

// ── "Key derived" frame ─────────────────────────────────────────────────
// Twelve noise slots (never the words — the user already put them away)
// collapse into one key line. Then onDone, after the last frame has painted.
const KEY_LINE = 'ключ выведен · 256 бит';

function KeyForge({ onDone }: { onDone: () => void }) {
  const [frame, setFrame] = useState({ slots: Array.from({ length: 12 }, (_, i) => noiseOf('••••••', i)), key: '', p: 0 });
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    let raf = 0, start = 0, fired = false;
    const step = (now: number) => {
      if (!start) start = now;
      const p = Math.min(1, (now - start) / FORGE_MS);
      const tick = Math.floor(now / 60);
      // first half: slots churn and fade; second half: the key line resolves
      const q = Math.min(1, p / 0.5);
      const slots = Array.from({ length: 12 }, (_, i) => {
        const keep = Math.max(0, 6 - Math.floor(q * 6 + (i % 3)));
        return noiseOf('••••••'.slice(0, keep), i, tick);
      });
      const kp = Math.max(0, (p - 0.4) / 0.6);
      setFrame({ slots, key: kp > 0 ? scrambleFrame(KEY_LINE, kp, 5, tick) : '', p });
      if (p < 1) { raf = requestAnimationFrame(step); return; }
      // Two frames so the final state is on screen before the sync KDF blocks.
      if (!fired) { fired = true; requestAnimationFrame(() => requestAnimationFrame(() => done.current())); }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div role="status" aria-label="Выводим ключ" style={{ fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
      <div aria-hidden="true" style={{
        display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.6rem', marginBottom: '1.4rem',
        opacity: 1 - Math.max(0, (frame.p - 0.45) * 2), transition: 'opacity 0.1s linear',
      }}>
        {frame.slots.map((s, i) => (
          <div key={i} style={{
            background: 'var(--bg-hover)', borderRadius: '8px', padding: '0.6rem', minHeight: '2.6em',
            fontSize: '13px', border: '1px solid var(--line)', color: 'var(--text-faint)',
          }}>{s}</div>
        ))}
      </div>
      <div aria-hidden="true" style={{ fontSize: '15px', color: 'var(--accent)', minHeight: '1.5em', letterSpacing: '0.02em' }}>
        {frame.key}
      </div>
      <div style={{ fontSize: '11px', color: 'var(--text-faint)', marginTop: '0.4rem', minHeight: '1.4em' }}>
        {frame.p >= 1 ? 'открываю поток…' : ''}
      </div>
    </div>
  );
}
