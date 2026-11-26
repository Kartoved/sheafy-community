import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { useCrypto } from '../crypto/CryptoContext';
import { RECOVERY_WORD_POSITIONS, passkeyError, passkeyUnsupportedReason, passkeyMigrationPending } from '../crypto/passkey';
import { hasPasswordGuard } from '../crypto/seedStore';
import { newPasswordError, shortPasswordNote, REMEMBER_HINT } from '../crypto/passwordPolicy';
import PasswordManagerUsername from './PasswordManagerUsername';

interface Props {
  onChanged: () => void;
  styles: { btn: CSSProperties; btnAccent: CSSProperties; input: CSSProperties };
}

export default function PasskeySettings({ onChanged, styles }: Props) {
  const {
    passkeyEnrolled, biometricEnrolled, beginPasskeySetup, confirmPasskeySetup,
    cancelPasskeySetup, replacePasskeyWithPassword, finishPasskeySetup, disableBiometric,
  } = useCrypto();
  const [mode, setMode] = useState<'idle' | 'words' | 'confirm' | 'password'>('idle');
  const [words, setWords] = useState(['', '', '']);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const unsupported = passkeyUnsupportedReason();
  const unfinished = passkeyEnrolled && passkeyMigrationPending();
  const small: CSSProperties = { fontSize: '0.75rem', lineHeight: 1.5, color: 'var(--text-sub)', margin: '6px 0 10px' };
  const actions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' };

  useEffect(() => cancelPasskeySetup, [cancelPasskeySetup]);

  const reset = () => {
    cancelPasskeySetup();
    setMode('idle'); setWords(['', '', '']); setPassword(''); setRepeat(''); setError(''); setMessage('');
  };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await work(); }
    catch (e) { setError(passkeyError(e)); }
    finally { setBusy(false); onChanged(); }
  };
  const begin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await beginPasskeySetup(words);
      setWords(['', '', '']);
      setMode('confirm');
      setMessage('Ключ создан. Теперь проверим, что он открывает сид-фразу.');
    });
  };
  const confirm = () => void run(async () => {
    if (await confirmPasskeySetup()) {
      setMode('idle');
      setMessage('Ключ доступа включён. Запасной вход: ваша сид-фраза.');
    } else {
      setMessage('Секрет получен. Подтвердите ключ ещё раз, чтобы проверить повторный вход.');
    }
  });
  const replace = (e: FormEvent) => {
    e.preventDefault();
    const problem = newPasswordError(password, repeat);
    if (problem) { setError(problem); return; }
    void run(async () => {
      await replacePasskeyWithPassword(password);
      setPassword(''); setRepeat(''); setMode('idle');
      setMessage('Вход переключён на пароль. Запись ключа доступа можно удалить из менеджера паролей.');
    });
  };

  return (
    <div style={{ marginBottom: '18px' }}>
      <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontWeight: 500 }}>Ключ доступа</div>
      {passkeyEnrolled ? (
        <>
          <p style={small}>
            {unfinished
              ? 'Нужно завершить переход: на устройстве ещё остались прежние копии сид-фразы. Подтвердите ключ, чтобы удалить их.'
              : 'Включён. Сид-фразу открывает ключ доступа по отпечатку, лицу или коду устройства. Пароль для входа отключён.'}
          </p>
          {unfinished ? (
            <button type="button" style={styles.btnAccent} disabled={busy} onClick={() => void run(async () => {
              await finishPasskeySetup(); setMode('idle'); setMessage('Переход завершён. Прежние копии фразы удалены.');
            })}>Завершить переход</button>
          ) : mode === 'password' ? (
            <form onSubmit={replace}>
              <p style={small}>Новый пароль заменит ключ доступа на этом устройстве. Для переключения нужно подтвердить действующий ключ. {REMEMBER_HINT}</p>
              <PasswordManagerUsername />
              <label style={{ ...small, display: 'block' }}>Новый пароль
                <input type="password" autoComplete="new-password" style={{ ...styles.input, fontSize: '16px', marginTop: '4px' }} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} autoFocus />
              </label>
              <label style={{ ...small, display: 'block' }}>Повторите пароль
                <input type="password" autoComplete="new-password" style={{ ...styles.input, fontSize: '16px', marginTop: '4px' }} value={repeat} onChange={e => setRepeat(e.target.value)} disabled={busy} />
              </label>
              {shortPasswordNote(password) && <p style={small}>{shortPasswordNote(password)}</p>}
              <div style={actions}>
                <button type="submit" style={styles.btnAccent} disabled={busy}>Подтвердить ключ и сменить вход</button>
                <button type="button" style={styles.btn} onClick={reset} disabled={busy}>Отмена</button>
              </div>
            </form>
          ) : (
            <button type="button" style={styles.btn} disabled={busy} onClick={() => { setMode('password'); setError(''); setMessage(''); }}>Перейти на пароль</button>
          )}
        </>
      ) : (
        <>
          {mode === 'idle' && <p style={small}>Открывайте шифы по отпечатку, лицу или коду устройства. Секрет для расшифровки хранится в ключе доступа.</p>}
          {biometricEnrolled && mode === 'idle' && (
            <p style={{ ...small, color: 'var(--sn-warn, #b7791f)' }}>
              Старый вход по отпечатку включён. Он не защищает от копирования файлов браузера. Обновите его до ключа доступа или отключите и поставьте пароль.
            </p>
          )}
          {mode === 'words' ? (
            <form onSubmit={begin}>
              <p style={small}>
                Сохраните все 12 слов сид-фразы отдельно. Если ключ потеряется, только она вернёт доступ.
                При включении пароль и старый отпечаток будут заменены ключом доступа.
              </p>
              <p style={small}>Введите 3-е, 7-е и 11-е слово из сохранённой фразы.</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
                {RECOVERY_WORD_POSITIONS.map((position, i) => (
                  <label key={position} style={{ ...small, margin: 0 }}>Слово {position}
                    <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
                      style={{ ...styles.input, fontSize: '16px', minWidth: 0, marginTop: '4px' }}
                      value={words[i]} onChange={e => setWords(words.map((w, n) => n === i ? e.target.value : w))}
                      disabled={busy} required autoFocus={i === 0} />
                  </label>
                ))}
              </div>
              <p style={small}>Ключ может синхронизироваться через ваш менеджер паролей. На другом устройстве Sheafy настраивается отдельно. Иногда браузер попросит подтверждение несколько раз.</p>
              <div style={actions}>
                <button type="submit" style={styles.btnAccent} disabled={busy}>Создать ключ доступа</button>
                <button type="button" style={styles.btn} disabled={busy} onClick={reset}>Отмена</button>
              </div>
            </form>
          ) : mode === 'confirm' ? (
            <div style={actions}>
              <button type="button" style={styles.btnAccent} onClick={confirm} disabled={busy}>Проверить вход и включить</button>
              <button type="button" style={styles.btn} disabled={busy} onClick={() => {
                reset(); setMessage('Прежний вход сохранён. Неиспользуемый ключ можно удалить в менеджере паролей.');
              }}>Отмена</button>
            </div>
          ) : (
            <>
              {unsupported && <p style={small}>{unsupported}</p>}
              <div style={actions}>
                <button type="button" style={styles.btnAccent} disabled={busy || !!unsupported} onClick={() => { setMode('words'); setError(''); setMessage(''); }}>
                  {biometricEnrolled ? 'Обновить защиту' : 'Настроить ключ доступа'}
                </button>
                {biometricEnrolled && <button type="button" style={styles.btn} disabled={busy} onClick={() => void run(async () => {
                  await disableBiometric(); setMessage('Старый отпечаток отключён.');
                })}>Отключить старый отпечаток</button>}
              </div>
              {biometricEnrolled && !hasPasswordGuard() && <p style={small}>При отключении без пароля фраза будет храниться открытым текстом.</p>}
            </>
          )}
        </>
      )}
      {busy && <p role="status" style={small}>Ожидаем подтверждение устройства…</p>}
      {message && <p role="status" style={small}>{message}</p>}
      {error && <p role="alert" style={{ ...small, color: 'var(--sn-error, #dc2626)' }}>{error}</p>}
    </div>
  );
}
