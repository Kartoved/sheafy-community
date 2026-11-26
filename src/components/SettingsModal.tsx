import React, { useState } from 'react';
import { IconCheck, IconClipboard, IconChevronRight } from './icons';
import { useCrypto } from '../crypto/CryptoContext';
import { useRpgMode } from '../hooks/useRpgMode';
import { APP_VERSION } from '../data/changelog';
import { IS_TEST_BUILD, BUILD_ID, BUILD_SOURCE_URL } from '../buildInfo';
import { hasPasswordGuard } from '../crypto/seedStore';
import SeedPasswordSettings from './SeedPasswordSettings';
import { decryptSeedWithPassword } from '../crypto/CryptoContext';
import { validateMnemonic } from '../crypto';
import PasskeySettings from './PasskeySettings';
import { showToast } from './Toast';
import SyncRelaysPanel from './SyncRelaysPanel';
import HotkeysSettings from './HotkeysSettings';
import { THEMES, type ThemeId } from '../themes';
import { SnSelect } from './SnSelect';
import { setBgImage, clearBgImage, hasBgImage } from '../utils/bgImage';
import { useDefaultNoteStatus, setDefaultNoteStatus, type DefaultNoteStatus } from '../utils/defaultNoteStatus';
import { useDoneCelebration, setDoneCelebration, celebrateDone, type DoneCelebration } from '../utils/doneCelebration';
import type { BackupEntry } from '../utils/autoBackup';
import { AI_CHAT_ENABLED } from '../featureFlags';
import AiSettingsSection from '../ai/AiSettingsSection';

interface Props {
  onClose: () => void;
  onExport: () => void;
  onExportMD: () => void;
  onImport: (e: React.ChangeEvent<HTMLInputElement>) => void;
  font: string;
  setFont: (f: string) => void;
  fontOptions: string[];
  fontSize: number;
  setFontSize: (px: number) => void;
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  onSetNickname?: (name: string) => void;
  backups?: BackupEntry[];
  onCreateBackup?: () => void;
  onRestoreBackup?: (name: string, mode: 'resurrect' | 'replace') => void;
  onDeleteBackup?: (name: string) => void;
  onWhatsNew?: () => void;
  /** Section to open first (e.g. 'ai' when the chat panel sends the user here). */
  initialSection?: SectionId;
}

export type SectionId = 'appearance' | 'notes' | 'hotkeys' | 'ai' | 'account' | 'rpg' | 'security' | 'data' | 'sync';

interface SectionProps {
  id: SectionId;
  title: string;
  hint?: string;
  open: SectionId | null;
  setOpen: (id: SectionId | null) => void;
  children: React.ReactNode;
}

const Section: React.FC<SectionProps> = ({ id, title, hint, open, setOpen, children }) => {
  const isOpen = open === id;
  return (
    <div style={{ borderBottom: '1px solid var(--line)' }}>
      <button
        onClick={() => setOpen(isOpen ? null : id)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: '8px',
          background: 'transparent', border: 'none', cursor: 'pointer',
          padding: '14px 0', color: 'var(--text)', fontFamily: 'inherit',
          textAlign: 'left',
        }}
      >
        <span style={{
          display: 'inline-flex', transition: 'transform 0.25s ease',
          transform: isOpen ? 'rotate(90deg)' : 'rotate(0)',
          color: 'var(--text-faint)',
        }}>
          <IconChevronRight size={14} />
        </span>
        <span style={{
          fontSize: '0.78rem', fontWeight: 700,
          textTransform: 'uppercase', letterSpacing: '0.06em',
          flex: 1,
        }}>{title}</span>
        {hint && (
          <span style={{
            fontSize: '0.72rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)',
            opacity: isOpen ? 0 : 1,
            transition: 'opacity 0.2s ease',
            pointerEvents: isOpen ? 'none' : 'auto',
          }}>
            {hint}
          </span>
        )}
      </button>
      <div style={{
        display: 'grid',
        gridTemplateRows: isOpen ? '1fr' : '0fr',
        transition: 'grid-template-rows 0.28s ease',
      }}>
        <div style={{ overflow: 'hidden' }}>
          <div style={{
            paddingBottom: isOpen ? '18px' : 0,
            opacity: isOpen ? 1 : 0,
            transform: isOpen ? 'translateY(0)' : 'translateY(-4px)',
            transition: 'opacity 0.22s ease 0.05s, transform 0.22s ease 0.05s, padding-bottom 0.2s ease',
          }}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
};

export default function SettingsModal({ onClose, onExport, onExportMD, onImport, font, setFont, fontOptions, fontSize, setFontSize, theme, setTheme, onSetNickname, backups = [], onCreateBackup, onRestoreBackup, onDeleteBackup, onWhatsNew, initialSection }: Props) {
  const { nostrPubKey, logout, nickname, setNickname: setNicknameCrypto, biometricEnrolled, passkeyEnrolled, revealProtectedSeed } = useCrypto();
  const setNickname = onSetNickname ?? setNicknameCrypto;
  const [rpgEnabled, setRpgEnabled] = useRpgMode();
  const defaultStatus = useDefaultNoteStatus();
  const doneFx = useDoneCelebration();
  const [openSection, setOpenSection] = useState<SectionId | null>(initialSection ?? 'appearance');
  const [bgSet, setBgSet] = useState(hasBgImage());
  const bgInputRef = React.useRef<HTMLInputElement>(null);
  const handlePickBg = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    try { await setBgImage(file); setBgSet(true); } catch { /* ignore */ }
  };
  const handleClearBg = async () => { await clearBgImage(); setBgSet(false); };
  const [showPasswordInput, setShowPasswordInput] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordHint, setPasswordHint] = useState('');
  const [seedRevealed, setSeedRevealed] = useState('');
  const [copied, setCopied] = useState(false);
  const [seedBusy, setSeedBusy] = useState(false);
  const [hasPassword, setHasPassword] = useState(() => hasPasswordGuard());
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [restoreConfirm, setRestoreConfirm] = useState<string | null>(null);

  const shortNpub = nostrPubKey
    ? nostrPubKey.slice(0, 8) + '...' + nostrPubKey.slice(-8)
    : '—';

  const handleCopyNpub = () => {
    navigator.clipboard.writeText(nostrPubKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleCopySeed = async () => {
    if (!seedRevealed) return;
    try {
      await navigator.clipboard.writeText(seedRevealed.trim().split(/\s+/).join(' '));
      showToast('Сид-фраза скопирована', 'success');
    } catch {
      showToast('Не удалось скопировать. Выделите слова и скопируйте вручную.', 'error');
    }
  };

  const handleRevealSeed = async () => {
    if (seedBusy) return;
    if (passkeyEnrolled || (biometricEnrolled && !hasPassword)) {
      setSeedBusy(true);
      setPasswordError('');
      try { setSeedRevealed(await revealProtectedSeed()); }
      catch (e) { setPasswordError(e instanceof Error ? e.message : 'Не удалось подтвердить вход.'); }
      finally { setSeedBusy(false); }
      return;
    }
    const plain = localStorage.getItem('sn_seed_plain');
    if (plain && validateMnemonic(plain)) {
      setSeedRevealed(plain);
      return;
    }
    setShowPasswordInput(true);
    setPasswordHint('Введите пароль, чтобы показать сид-фразу.');
    setPasswordError('');
  };

  const handleUnlockWithPassword = () => {
    const encrypted = localStorage.getItem('sn_seed_encrypted');
    if (!encrypted) { setPasswordError('Seed не найден.'); return; }
    const result = decryptSeedWithPassword(encrypted, passwordInput);
    if (!result) { setPasswordError('Неверный пароль.'); return; }
    setSeedRevealed(result);
    setShowPasswordInput(false);
    setPasswordError('');
    setPasswordHint('');
    setPasswordInput('');
  };

  const overlay: React.CSSProperties = {
    position: 'fixed', inset: 0, zIndex: 5000,
    background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(2px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    paddingTop: 'max(1rem, env(safe-area-inset-top, 0px))',
    paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
    paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
    paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
  };

  const card: React.CSSProperties = {
    background: 'var(--card-bg)', border: '1px solid var(--line)', borderRadius: '16px',
    padding: '1.5rem 1.75rem', maxWidth: '460px', width: '100%',
    boxShadow: 'var(--shadow-lg)',
    fontFamily: "var(--font-body)",
    color: 'var(--text)',
    // dvh (not vh): iOS Safari's vh is the *large* viewport and ignores the
    // browser toolbar, so 90vh pushed the card's bottom off-screen. Subtract
    // the overlay's safe-area padding so the card always fits the visible area
    // and its own overflow handles the rest.
    maxHeight: 'calc(100dvh - max(1rem, env(safe-area-inset-top, 0px)) - max(1rem, env(safe-area-inset-bottom, 0px)))',
    overflowY: 'auto',
    WebkitOverflowScrolling: 'touch',
  };

  const labelStyle: React.CSSProperties = {
    fontSize: '0.72rem', color: 'var(--text-faint)',
    textTransform: 'uppercase', letterSpacing: '0.06em',
    fontWeight: 700,
    marginBottom: '8px', display: 'block',
  };

  const btn: React.CSSProperties = {
    background: 'transparent', border: '1px solid var(--line)',
    color: 'var(--text)', borderRadius: '6px',
    padding: '6px 14px', fontSize: '0.8rem', cursor: 'pointer',
    fontFamily: 'inherit', fontWeight: 500,
  };

  const btnAccent: React.CSSProperties = {
    ...btn, background: 'var(--accent)', border: 'none', color: 'var(--bg)',
  };

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--line)',
    borderRadius: '6px', padding: '8px 10px',
    color: 'var(--text)', fontFamily: 'var(--font-mono)',
    fontSize: '0.8rem', width: '100%', outline: 'none',
  };

  const themeLabel = THEMES.find(t => t.id === theme)?.label ?? theme;

  return (
    <div style={overlay} onClick={onClose}>
      <div style={card} className="settings-card" data-sn-pop onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.5rem' }}>
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: '1.1rem', fontWeight: 700, letterSpacing: '-0.02em' }}>Настройки</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>
                v{APP_VERSION}{IS_TEST_BUILD ? ` · Тест · ${BUILD_ID}` : ''}
              </span>
              {/* Public beta — keep this visible so nobody mistakes the app for
                  finished while data formats and sync are still settling. */}
              <span
                title="Публичная бета — форматы данных и синхронизация ещё меняются"
                style={{
                  fontSize: '0.6rem', letterSpacing: '0.08em', textTransform: 'uppercase',
                  fontFamily: 'var(--font-mono)', color: 'var(--text-sub)',
                  border: '1px solid var(--line)', borderRadius: 'var(--radius)',
                  padding: '1px 5px', lineHeight: 1.5,
                }}
              >
                beta
              </span>
              {BUILD_SOURCE_URL && (
                <a href={BUILD_SOURCE_URL} target="_blank" rel="noreferrer"
                  style={{ fontSize: '0.72rem', color: 'var(--text-sub)' }}>
                  Исходный код этой сборки
                </a>
              )}
              {onWhatsNew && (
                <button
                  onClick={onWhatsNew}
                  style={{ ...btn, fontSize: '0.7rem', padding: '2px 8px', color: 'var(--accent)', borderColor: 'var(--accent)' }}
                >
                  Что нового
                </button>
              )}
            </div>
          </div>
          <button onClick={onClose} style={{ ...btn, padding: '2px 8px', fontSize: '1.2rem', border: 'none', color: 'var(--text-faint)' }}>×</button>
        </div>

        {/* Appearance */}
        <Section
          id="appearance"
          title="Внешний вид"
          hint={`${themeLabel} · ${fontSize}px`}
          open={openSection}
          setOpen={setOpenSection}
        >
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '10px',
            marginBottom: '14px',
          }}>
            {THEMES.map(t => {
              const p = t.preview;
              const active = theme === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setTheme(t.id)}
                  title={t.label}
                  style={{
                    padding: 0, cursor: 'pointer', background: 'none',
                    border: active ? '2px solid var(--text)' : '2px solid var(--line)',
                    borderRadius: '8px', overflow: 'hidden',
                    transition: 'border-color 0.15s',
                    display: 'flex', flexDirection: 'column', alignItems: 'stretch',
                  }}
                >
                  <div style={{ display: 'flex', width: '100%', height: '52px', background: p.bg }}>
                    <div style={{ width: '18px', background: p.sidebar, borderRight: `1px solid ${p.line}`, flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '6px', gap: '4px' }}>
                      {[0, 1, 2].map(i => (
                        <div key={i} style={{ width: '8px', height: '8px', borderRadius: '2px', background: p.textSub, opacity: i === 1 ? 0.6 : 0.25 }} />
                      ))}
                    </div>
                    <div style={{ flex: 1, padding: '5px 5px 5px 4px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <div style={{ height: '5px', borderRadius: '2px', background: p.textSub, opacity: 0.2, width: '60%' }} />
                      {[0, 1].map(i => (
                        <div key={i} style={{ background: p.card, border: `1px solid ${p.line}`, borderRadius: '3px', padding: '3px 4px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <div style={{ height: '3px', borderRadius: '1px', background: p.text, opacity: 0.7, width: i === 0 ? '70%' : '50%' }} />
                          <div style={{ height: '2px', borderRadius: '1px', background: p.textSub, opacity: 0.4, width: '85%' }} />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div style={{
                    fontSize: '0.65rem', fontWeight: 600, letterSpacing: '0.04em',
                    color: active ? 'var(--text)' : 'var(--text-faint)',
                    padding: '4px 0',
                    textAlign: 'center',
                    background: 'var(--bg)',
                    borderTop: '1px solid var(--line)',
                    transition: 'color 0.15s',
                  }}>
                    {t.label}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Font + size in one row */}
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <SnSelect
              value={font}
              onChange={setFont}
              options={fontOptions.map(f => ({ value: f, label: f }))}
              style={{ flex: 1, width: '100%' }}
              minWidth={150}
            />
            <input
              type="range"
              min={12}
              max={22}
              step={1}
              value={fontSize}
              onChange={e => setFontSize(Number(e.target.value))}
              style={{ flex: 1, accentColor: 'var(--text)', cursor: 'pointer' }}
              title={`${fontSize}px`}
            />
            <span style={{
              fontSize: '0.72rem',
              fontFamily: 'var(--font-mono)',
              color: 'var(--text)',
              fontWeight: 600,
              minWidth: '34px',
              textAlign: 'right',
            }}>
              {fontSize}px
            </span>
          </div>

          {/* Custom background image — device-local, applies to every theme */}
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '12px' }}>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-sub)', flex: 1 }}>
              Своё фоновое изображение
            </span>
            <input ref={bgInputRef} type="file" accept="image/*" onChange={handlePickBg} style={{ display: 'none' }} />
            <button
              onClick={() => bgInputRef.current?.click()}
              style={{ background: 'var(--bg-hover)', border: '1px solid var(--line)', borderRadius: 'var(--radius)', color: 'var(--text)', fontSize: '0.74rem', fontFamily: 'var(--font-body)', padding: '6px 12px', cursor: 'pointer' }}
            >
              {bgSet ? 'Заменить' : 'Выбрать'}
            </button>
            {bgSet && (
              <button
                onClick={handleClearBg}
                title="Убрать фон"
                style={{ background: 'transparent', border: '1px solid var(--line)', borderRadius: 'var(--radius)', color: 'var(--text-faint)', fontSize: '0.74rem', fontFamily: 'var(--font-body)', padding: '6px 12px', cursor: 'pointer' }}
              >
                Убрать
              </button>
            )}
          </div>
          <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)', marginTop: '6px', lineHeight: 1.4 }}>
            Хранится только на этом устройстве. Подбери изображение так, чтобы текст оставался читаемым.
          </div>

          {/* What «Готово» looks like — picking an option plays it right on the button */}
          <span style={{ ...labelStyle, display: 'block', marginTop: '16px' }}>Когда задача готова</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' }}>
            {([
              { id: 'confetti', label: 'Конфетти', desc: 'Праздничный разноцветный залп.' },
              { id: 'calm', label: 'Тихо', desc: 'Один блик по карточке и «+XP».' },
            ] as { id: DoneCelebration; label: string; desc: string }[]).map(opt => {
              const active = doneFx === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={e => { setDoneCelebration(opt.id); celebrateDone(e.currentTarget, 12, opt.id); }}
                  aria-pressed={active}
                  style={{
                    position: 'relative', overflow: 'hidden',
                    textAlign: 'left', cursor: 'pointer', padding: '10px 12px',
                    background: active ? 'var(--bg-hover)' : 'transparent',
                    border: active ? '1px solid var(--text)' : '1px solid var(--line)',
                    borderRadius: '8px',
                    fontFamily: 'var(--font-body)',
                    transition: 'border-color 0.15s, background 0.15s',
                  }}
                >
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: active ? 'var(--text)' : 'var(--text-sub)' }}>
                    {opt.label}
                  </div>
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)', marginTop: '3px', lineHeight: 1.4 }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </Section>

        {/* Notes — composer defaults */}
        <Section
          id="notes"
          title="Новые шифы"
          hint={defaultStatus === 'note' ? 'по умолчанию: заметка' : 'по умолчанию: задача'}
          open={openSection}
          setOpen={setOpenSection}
        >
          <span style={labelStyle}>Новая карточка создаётся как</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' }}>
            {([
              { id: 'todo', label: 'Задача', desc: 'Со статусом, датой и скиллом. Без даты попадает во «Входящие».', color: 'var(--chip-todo-text)' },
              { id: 'note', label: 'Заметка', desc: 'Просто текст, без статусных чипов.', color: 'var(--text-faint)' },
            ] as { id: DefaultNoteStatus; label: string; desc: string; color: string }[]).map(opt => {
              const active = defaultStatus === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => setDefaultNoteStatus(opt.id)}
                  aria-pressed={active}
                  style={{
                    textAlign: 'left', cursor: 'pointer', padding: '10px 12px',
                    background: active ? 'var(--bg-hover)' : 'transparent',
                    border: active ? '1px solid var(--text)' : '1px solid var(--line)',
                    borderRadius: '8px',
                    fontFamily: 'var(--font-body)',
                    transition: 'border-color 0.15s, background 0.15s',
                  }}
                >
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: active ? opt.color : 'var(--text-sub)' }}>
                    {opt.label}
                  </div>
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)', marginTop: '3px', lineHeight: 1.4 }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)', marginTop: '8px', lineHeight: 1.4 }}>
            Статус всегда можно поменять в самой карточке. Ответы наследуют тип родителя.
          </div>
        </Section>

        {/* Hotkeys */}
        <Section
          id="hotkeys"
          title="Горячие клавиши"
          hint=""
          open={openSection}
          setOpen={setOpenSection}
        >
          <HotkeysSettings />
        </Section>

        {/* AI chat */}
        {AI_CHAT_ENABLED && (
          <Section
            id="ai"
            title="AI-чат"
            hint="OpenRouter"
            open={openSection}
            setOpen={setOpenSection}
          >
            <AiSettingsSection />
          </Section>
        )}

        {/* Account */}
        <Section
          id="account"
          title="Аккаунт"
          hint={nickname || shortNpub}
          open={openSection}
          setOpen={setOpenSection}
        >
          <div style={{ marginBottom: '14px' }}>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-sub)', display: 'block', marginBottom: '6px' }}>Никнейм</label>
            <input
              style={{ ...inputStyle, fontFamily: 'var(--font-body)' }}
              placeholder="Ваш никнейм (локально)"
              value={nickname}
              onChange={e => setNickname(e.target.value)}
            />
          </div>
          <span style={labelStyle}>Nostr Identity (npub)</span>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '18px' }}>
            <code style={{
              flex: 1, fontSize: '0.72rem', color: 'var(--text-sub)',
              background: 'var(--bg-hover)', borderRadius: '6px',
              padding: '6px 10px', wordBreak: 'break-all', fontFamily: 'var(--font-mono)',
            }}>
              {shortNpub}
            </code>
            <button onClick={handleCopyNpub} style={{ ...btn, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '6px 8px' }}>
              {copied ? <IconCheck size={14} /> : <IconClipboard size={14} />}
            </button>
          </div>

          {/* Logout — destructive, but tucked inside Account, not screaming */}
          {!logoutConfirm ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontWeight: 500 }}>Выход из аккаунта</div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-faint)', marginTop: '2px', lineHeight: 1.5 }}>
                  Удалит seed-фразу из этого браузера
                </div>
              </div>
              <button
                onClick={() => setLogoutConfirm(true)}
                style={{ ...btn, flexShrink: 0, color: '#f87171', borderColor: '#f87171' }}
              >
                Выйти
              </button>
            </div>
          ) : (
            <div style={{
              border: '1px solid rgba(248, 113, 113, 0.35)',
              background: 'rgba(248, 113, 113, 0.06)',
              borderRadius: '8px',
              padding: '12px',
            }}>
              <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontWeight: 600, marginBottom: '4px' }}>
                Точно выйти?
              </div>
              <p style={{ fontSize: '0.72rem', color: 'var(--text-sub)', margin: '0 0 12px', lineHeight: 1.5 }}>
                Ключи будут удалены с этого устройства. Без сохранённой seed-фразы данные восстановить нельзя.
              </p>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => { logout(); onClose(); }}
                  style={{ ...btn, color: '#fff', background: '#f87171', borderColor: '#f87171' }}
                >
                  Да, выйти
                </button>
                <button onClick={() => setLogoutConfirm(false)} style={btn}>
                  Отмена
                </button>
              </div>
            </div>
          )}
        </Section>

        {/* RPG mode */}
        <Section
          id="rpg"
          title="RPG режим"
          hint={rpgEnabled ? 'вкл' : 'выкл'}
          open={openSection}
          setOpen={setOpenSection}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontWeight: 500 }}>
                Прокачка, скиллы и стрики
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-faint)', marginTop: '4px', lineHeight: 1.5 }}>
                Скиллы на карточках, XP за выполнение, стрик с заморозками и бонусом, уровни. Без режима — чистый трекер задач.
              </div>
            </div>
            <button
              role="switch"
              aria-checked={rpgEnabled}
              onClick={() => setRpgEnabled(!rpgEnabled)}
              style={{
                position: 'relative',
                width: '38px',
                height: '22px',
                borderRadius: '11px',
                border: 'none',
                background: rpgEnabled ? 'var(--accent)' : 'var(--line-strong)',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'background 0.2s',
                padding: 0,
              }}
            >
              <span style={{
                position: 'absolute',
                top: '2px',
                left: rpgEnabled ? '18px' : '2px',
                width: '18px',
                height: '18px',
                borderRadius: '50%',
                background: '#fff',
                transition: 'left 0.2s',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
              }} />
            </button>
          </div>
        </Section>

        {/* Security: seed + password + biometric */}
        <Section
          id="security"
          title="Безопасность"
          hint={[
            hasPassword ? 'пароль' : null,
            passkeyEnrolled ? 'ключ доступа' : biometricEnrolled ? 'старый отпечаток' : null,
          ].filter(Boolean).join(' · ') || 'без пароля'}
          open={openSection}
          setOpen={setOpenSection}
        >
          {passwordError && !showPasswordInput && <p role="alert" style={{ color: 'var(--sn-error, #dc2626)', fontSize: '0.75rem' }}>{passwordError}</p>}
          {/* Seed */}
          <div style={{ marginBottom: '18px' }}>
            <span style={labelStyle}>Сид-фраза</span>
            {seedRevealed ? (
              <div>
                <div style={{
                  background: 'var(--bg-hover)', border: '1px solid var(--line)',
                  borderRadius: '8px', padding: '12px',
                  display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px',
                  marginBottom: '10px',
                }}>
                  {seedRevealed.split(' ').map((word, i) => (
                    <div key={i} style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>
                      <span style={{ color: 'var(--text-faint)', fontSize: '0.65rem' }}>{i + 1}. </span>
                      {word}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button type="button" onClick={handleCopySeed} style={btn}>
                    <IconClipboard size={14} /> Скопировать
                  </button>
                  <button type="button" onClick={() => setSeedRevealed('')} style={btn}>Скрыть</button>
                </div>
              </div>
            ) : showPasswordInput ? (
              <div>
                <p style={{ fontSize: '0.75rem', color: passwordError ? '#f87171' : 'var(--text-sub)', margin: '0 0 10px' }}>
                  {passwordError || passwordHint}
                </p>
                <input
                  style={inputStyle}
                  type="password"
                  placeholder="Пароль"
                  value={passwordInput}
                  onChange={e => setPasswordInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleUnlockWithPassword()}
                  autoFocus
                />
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                  <button onClick={handleUnlockWithPassword} style={btnAccent}>Показать</button>
                  <button onClick={() => { setShowPasswordInput(false); setPasswordError(''); setPasswordHint(''); setPasswordInput(''); }} style={btn}>Отмена</button>
                </div>
              </div>
            ) : (
              <div>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-sub)', margin: '0 0 10px', lineHeight: 1.5 }}>
                  Единственный способ вернуть доступ. Никому её не показывайте.
                </p>
                <button
                  onClick={handleRevealSeed}
                  disabled={seedBusy}
                  style={{ ...btn, borderColor: '#f87171', color: '#f87171' }}
                >
                  {seedBusy ? 'Ожидаем подтверждение…' : 'Показать сид-фразу'}
                </button>
              </div>
            )}
          </div>

          <PasskeySettings
            onChanged={() => {
              setHasPassword(hasPasswordGuard());
              setSeedRevealed(''); setShowPasswordInput(false); setPasswordInput(''); setPasswordError('');
            }}
            styles={{ btn, btnAccent, input: inputStyle }}
          />
          {/* Password on the seed: set / change / remove */}
          {!passkeyEnrolled && <SeedPasswordSettings
            hasPassword={hasPassword}
            onChanged={setHasPassword}
            biometricEnrolled={biometricEnrolled}
            styles={{ btn, btnAccent, input: inputStyle }}
          />}
        </Section>

        {/* Data: backups + import/export */}
        <Section
          id="data"
          title="Данные"
          hint={`${backups.length} бэкап${backups.length === 1 ? '' : backups.length >= 2 && backups.length <= 4 ? 'а' : 'ов'}`}
          open={openSection}
          setOpen={setOpenSection}
        >
          {/* Auto backup */}
          <div style={{ marginBottom: '18px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={labelStyle}>Автобэкап (OPFS)</span>
              {onCreateBackup && (
                <button onClick={onCreateBackup} style={{ ...btn, fontSize: '0.72rem', padding: '4px 10px' }}>+ Создать</button>
              )}
            </div>
            <p style={{ fontSize: '0.7rem', color: 'var(--text-faint)', margin: '0 0 10px', lineHeight: 1.5 }}>
              Последние 5 снимков сохраняются автоматически каждые 6 часов.
            </p>
            {backups.length === 0 ? (
              <div style={{ fontSize: '0.75rem', color: 'var(--text-faint)' }}>Бэкапов пока нет</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {backups.map(b => {
                  const isConfirming = restoreConfirm === b.name;
                  return (
                    <div key={b.name} style={{
                      background: 'var(--bg)', border: '1px solid var(--line)',
                      borderRadius: '6px', padding: '6px 10px',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '0.78rem', color: 'var(--text)', fontWeight: 500 }}>
                            {b.date.toLocaleString('ru', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </div>
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)' }}>
                            {(b.size / 1024).toFixed(1)} KB
                          </div>
                        </div>
                        {onRestoreBackup && !isConfirming && (
                          <button onClick={() => setRestoreConfirm(b.name)} style={{ ...btn, fontSize: '0.72rem', padding: '4px 10px' }}>
                            Восстановить
                          </button>
                        )}
                        {onDeleteBackup && !isConfirming && (
                          <button onClick={() => onDeleteBackup(b.name)} style={{ ...btn, fontSize: '0.72rem', padding: '4px 8px', color: 'var(--text-faint)', borderColor: 'transparent' }}>
                            ×
                          </button>
                        )}
                      </div>

                      {isConfirming && onRestoreBackup && (
                        <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <button
                            onClick={() => { onRestoreBackup(b.name, 'resurrect'); setRestoreConfirm(null); }}
                            style={{
                              ...btnAccent,
                              textAlign: 'left',
                              padding: '8px 10px',
                              display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px',
                            }}
                          >
                            <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>Восстановить удалённые</span>
                            <span style={{ fontSize: '0.68rem', opacity: 0.85, fontWeight: 400 }}>
                              Вернёт пропавшие шифы. Существующие не трогает.
                            </span>
                          </button>
                          <button
                            onClick={() => { onRestoreBackup(b.name, 'replace'); setRestoreConfirm(null); }}
                            style={{
                              ...btn,
                              textAlign: 'left',
                              padding: '8px 10px',
                              color: '#f87171', borderColor: '#f87171',
                              display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px',
                            }}
                          >
                            <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>Полная замена</span>
                            <span style={{ fontSize: '0.68rem', opacity: 0.85, fontWeight: 400, color: 'var(--text-sub)' }}>
                              Удалит всё текущее и восстановит снимок. Изменения после бэкапа потеряются.
                            </span>
                          </button>
                          <button
                            onClick={() => setRestoreConfirm(null)}
                            style={{ ...btn, fontSize: '0.72rem', padding: '4px 10px', alignSelf: 'flex-end' }}
                          >
                            Отмена
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Import/export */}
          <div>
            <span style={labelStyle}>Импорт / экспорт</span>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button onClick={onExport} style={btn}>↑ Экспорт бэкапа</button>
              <label style={{ ...btn, display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                ↓ Импорт бэкапа
                <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={onImport} />
              </label>
              <button onClick={onExportMD} style={btn}>Markdown (.zip)</button>
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-faint)', marginTop: '6px', lineHeight: 1.4 }}>
              Файл бэкапа зашифрован: открыть его можно только с вашей сид-фразой, на любом устройстве. Импорт добавляет недостающее и чинит шифы, которые здесь не расшифровываются, — существующие не перезаписывает. Markdown — расшифрованная копия, чтобы забрать шифы из Sheafy.
            </div>
          </div>
        </Section>

        {/* Sync */}
        <Section
          id="sync"
          title="Sync"
          open={openSection}
          setOpen={setOpenSection}
        >
          <SyncRelaysPanel />
        </Section>

      </div>
    </div>
  );
}
