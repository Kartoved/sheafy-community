import { useState, useRef } from 'react';
import { validateMnemonic } from '../crypto';
import { normalizeSeedWord, parseSeedPhrase, isSeedWord, isSeedWordPrefix, completeSeedWord, suggestSeedWords } from '../crypto/seedInput';
import { newPasswordError, shortPasswordNote, REMEMBER_HINT } from '../crypto/passwordPolicy';
import PasswordManagerUsername from './PasswordManagerUsername';

interface Props {
  onComplete: (mnemonic: string, password: string | null) => void | Promise<void>;
  onBack: () => void;
  replacingPasskey?: boolean;
}

export default function SeedRecover({ onComplete, onBack, replacingPasskey = false }: Props) {
  const [words, setWords] = useState<string[]>(Array(12).fill(''));
  const [error, setError] = useState('');
  const [step, setStep] = useState<'input' | 'password'>('input');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [mnemonic, setMnemonic] = useState('');
  const [busy, setBusy] = useState(false);
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const [focused, setFocused] = useState<number | null>(null);

  const filled = words.filter(w => w.length > 0).length;

  const handleValidate = () => {
    if (filled < 12) {
      setError(`Заполнено ${filled} из 12 слов.`);
      return;
    }
    // Name the wrong word instead of rejecting the whole phrase — a seed fails
    // as a unit, so a blanket error reads as "your data is gone".
    const unknown = words.map((w, i) => (isSeedWord(w) ? 0 : i + 1)).filter(n => n > 0);
    if (unknown.length > 0) {
      setError(unknown.length === 1
        ? `Слово №${unknown[0]} не из словаря BIP-39 — проверь написание.`
        : `Слова №${unknown.join(', ')} не из словаря BIP-39 — проверь написание.`);
      return;
    }
    const m = words.map(normalizeSeedWord).join(' ');
    if (!validateMnemonic(m)) {
      setError('Все слова из словаря, но фраза не сходится по контрольной сумме — возможно, перепутан порядок.');
      return;
    }
    setMnemonic(m);
    setError('');
    setStep('password');
  };

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = password ? newPasswordError(password, passwordConfirm) : null;
    if (problem) {
      setPasswordError(problem);
      return;
    }
    setBusy(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      await onComplete(mnemonic, password || null);
    } catch (error) {
      setPasswordError(error instanceof Error ? error.message : 'Не удалось сохранить вход. Попробуйте ещё раз.');
    } finally { setBusy(false); }
  };

  const handlePaste = (e: React.ClipboardEvent, index: number) => {
    const pastedWords = parseSeedPhrase(e.clipboardData.getData('text'));
    if (pastedWords.length <= 1) return; // single word — let the field handle it
    e.preventDefault();
    // A full phrase belongs at the start whatever box is focused; a shorter
    // fragment goes where the cursor already is.
    const start = pastedWords.length >= 12 ? 0 : index;
    const newWords = [...words];
    for (let i = 0; i < pastedWords.length && start + i < 12; i++) {
      newWords[start + i] = pastedWords[i];
    }
    setWords(newWords);
    setError('');
    focusWord(Math.min(start + pastedWords.length, 11));
  };

  const setWord = (i: number, value: string) => {
    const next = [...words];
    next[i] = value;
    setWords(next);
    if (error) setError('');
  };

  /** Accept a suggestion into box `i` and step forward. */
  const acceptWord = (i: number, value: string) => {
    setWord(i, value);
    if (i < 11) focusWord(i + 1);
  };

  const focusWord = (i: number) => {
    inputsRef.current[i]?.focus();
    inputsRef.current[i]?.select();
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

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '8px',
    padding: '0.7rem 0.6rem', color: 'var(--text)', fontFamily: 'var(--font-mono)',
    // 16px is the threshold below which iOS zooms the page on focus — at 13px
    // every tap into a word box jerked the layout around.
    fontSize: '16px', width: '100%', outline: 'none', minWidth: 0,
  };

  const btnStyle: React.CSSProperties = {
    background: 'var(--accent)', color: 'var(--bg)', border: 'none', borderRadius: '8px',
    padding: '0.9rem 1.5rem', fontSize: '14px', cursor: 'pointer',
    fontFamily: 'inherit', width: '100%', marginTop: '1rem', fontWeight: 600,
  };

  const btnSecondary: React.CSSProperties = {
    ...btnStyle, background: 'transparent', border: '1px solid var(--line)',
    color: 'var(--text-sub)', marginTop: '0.75rem',
  };

  if (step === 'input') {
    return (
      <div className="auth-screen" style={containerStyle}>
        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.25rem', fontWeight: 700 }}>Восстановление</h2>
          <p style={{ color: 'var(--text-sub)', fontSize: '14px', marginBottom: '1.5rem' }}>
            Введи сид-фразу из 12 слов. Можно вставить её целиком в любое поле —
            пробелы, переносы и нумерация разберутся сами.
          </p>
          <p style={{ color: filled === 12 ? 'var(--sn-success, #5c9e6e)' : 'var(--text-faint)', fontSize: '12px', marginBottom: '0.75rem', fontFamily: 'var(--font-mono)' }}>
            {filled} / 12
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.6rem', marginBottom: '1.5rem' }}>
            {words.map((word, i) => (
              <div key={i}>
                <label style={{ fontSize: '10px', color: 'var(--text-faint)', fontWeight: 600, display: 'block', marginBottom: '4px' }}>{i + 1}</label>
                <input
                  ref={el => { inputsRef.current[i] = el; }}
                  style={{
                    ...inputStyle,
                    borderColor: word && !isSeedWordPrefix(word) ? 'var(--sn-danger, #f87171)' : 'var(--line)',
                  }}
                  value={word}
                  // A phone fights seed entry by default: it capitalises the
                  // first letter of every box and autocorrects BIP-39 words
                  // into ordinary English. All of it has to be off.
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="text"
                  enterKeyHint={i === 11 ? 'done' : 'next'}
                  onChange={e => {
                    // Normalise as it is typed, not on submit, so what you see
                    // is what gets checked.
                    const v = normalizeSeedWord(e.target.value);
                    const newWords = [...words];
                    newWords[i] = v;
                    setWords(newWords);
                    if (error) setError('');
                  }}
                  onKeyDown={e => {
                    // Space and Enter walk forward, so the whole phrase can be
                    // typed without tapping twelve separate boxes.
                    if (e.key === ' ' || e.key === 'Enter' || e.key === 'Tab') {
                      // BIP-39 words are unique by their first four letters, so
                      // once the prefix can only be one word, finish it.
                      const done = completeSeedWord(word);
                      if (done && done !== word) { e.preventDefault(); acceptWord(i, done); return; }
                      if (e.key === 'Tab') return; // let Tab do its normal thing
                      if (i < 11) { e.preventDefault(); focusWord(i + 1); }
                      else if (e.key === 'Enter') handleValidate();
                    } else if (e.key === 'Backspace' && !word && i > 0) {
                      e.preventDefault(); focusWord(i - 1);
                    }
                  }}
                  onFocus={() => setFocused(i)}
                  onBlur={() => setFocused(f => (f === i ? null : f))}
                  onPaste={e => handlePaste(e, i)}
                  autoFocus={i === 0}
                />
              </div>
            ))}
          </div>
          {/* Suggestions for the focused box. One shared row rather than a hint
              under each of twelve fields — on a phone there is no room for the
              latter, and only one box is ever being typed into. */}
          <div style={{ minHeight: '34px', display: 'flex', gap: '6px', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
            {focused !== null && suggestSeedWords(words[focused], 3).map(w => (
              <button
                key={w}
                type="button"
                // onMouseDown, not onClick: the input blurs before a click
                // lands, which would close this row out from under the tap.
                onMouseDown={e => { e.preventDefault(); acceptWord(focused, w); }}
                style={{
                  background: 'var(--bg-hover)', border: '1px solid var(--line)',
                  borderRadius: '999px', padding: '5px 12px', cursor: 'pointer',
                  color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: '13px',
                }}
              >
                {w}
              </button>
            ))}
          </div>
          {error && <p style={{ color: '#f87171', fontSize: '13px', marginTop: '0.5rem' }}>{error}</p>}
          <button style={btnStyle} onClick={handleValidate}>Восстановить</button>
          <button style={btnSecondary} onClick={onBack}>Назад</button>
        </div>
      </div>
    );
  }

  // step === 'password'
  return (
    <div className="auth-screen" style={containerStyle}>
      <div style={cardStyle}>
        <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.25rem', fontWeight: 700 }}>Установка пароля</h2>
        <p style={{ color: 'var(--text-sub)', fontSize: '14px', marginBottom: '1.5rem' }}>
          Поставь пароль для быстрого входа на этом устройстве.
          {replacingPasskey && ' Он заменит ключ доступа на этом устройстве. Без пароля фраза будет храниться открытым текстом. Ключ можно настроить заново после входа.'}
        </p>
        <form onSubmit={handleFinish}>
          <PasswordManagerUsername />
          {/* Both fields always: a password the browser generates is filled into
              the repeat field only if that field exists when it is generated. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1rem' }}>
            <input
              style={inputStyle}
              type="password"
              placeholder="Новый пароль"
              autoComplete="new-password"
              disabled={busy}
              value={password}
              onChange={e => { setPassword(e.target.value); setPasswordError(''); }}
            />
            <input
              style={inputStyle}
              type="password"
              placeholder="Повтори пароль"
              autoComplete="new-password"
              disabled={busy}
              value={passwordConfirm}
              onChange={e => { setPasswordConfirm(e.target.value); setPasswordError(''); }}
            />
          </div>
          <p style={{ color: 'var(--text-sub)', fontSize: '12px', lineHeight: 1.5, margin: '0 0 0.5rem' }}>
            {shortPasswordNote(password) ?? REMEMBER_HINT}
          </p>
          {passwordError && <p style={{ color: '#f87171', fontSize: '13px' }}>{passwordError}</p>}
          <button type="submit" style={btnStyle} disabled={busy}>
            {busy ? 'Сохраняем…' : password ? 'Завершить настройку' : 'Войти без пароля'}
          </button>
        </form>
      </div>
    </div>
  );
}
