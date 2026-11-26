import React, { useEffect, useState } from 'react';
import { useRpgMode } from '../hooks/useRpgMode';

const DONE_KEY = 'sn_total_done_count';
const DISMISS_KEY = 'sn_rpg_banner_dismissed';
const THRESHOLD = 5;

// Tracks lifetime done count. Increment from NoteCard at done-transition.
export function bumpDoneCount(): void {
  const prev = parseInt(localStorage.getItem(DONE_KEY) || '0', 10);
  localStorage.setItem(DONE_KEY, String(prev + 1));
  window.dispatchEvent(new CustomEvent('sn_done_count_change'));
}

function readDoneCount(): number {
  return parseInt(localStorage.getItem(DONE_KEY) || '0', 10);
}

function readDismissed(): boolean {
  return localStorage.getItem(DISMISS_KEY) === '1';
}

// Suggests turning on RPG mode after the user has completed enough tasks to
// understand the basic workflow. Appears only when RPG is off, user has >= 5
// done tasks lifetime, and hasn't dismissed it yet.
export const RpgBanner: React.FC = () => {
  const [rpgEnabled, setRpgEnabled] = useRpgMode();
  const [doneCount, setDoneCount] = useState(readDoneCount);
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    const onChange = () => setDoneCount(readDoneCount());
    window.addEventListener('sn_done_count_change', onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener('sn_done_count_change', onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
  };

  const enable = () => {
    setRpgEnabled(true);
    dismiss();
  };

  if (rpgEnabled || dismissed || doneCount < THRESHOLD) return null;

  return (
    <div
      className="sn-portal-rpg-banner"
      style={{
        position: 'fixed',
        bottom: 'calc(env(safe-area-inset-bottom, 0px) + 76px)', // above mobile tab bar
        right: 'calc(env(safe-area-inset-right, 0px) + 20px)',
        zIndex: 9997,
        display: 'flex',
        alignItems: 'flex-start',
        gap: '12px',
        padding: '12px 14px 12px 16px',
        background: 'var(--bg)',
        border: '1px solid var(--line-strong)',
        borderLeft: '3px solid var(--accent)',
        borderRadius: 'var(--radius)',
        boxShadow: '0 6px 24px rgba(0,0,0,0.35)',
        maxWidth: '320px',
        fontFamily: 'var(--font-body)',
        animation: 'update-prompt-in 0.3s ease-out',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text)' }}>
          Включить RPG режим?
        </span>
        <span style={{ fontSize: '0.7rem', color: 'var(--text-sub)', lineHeight: 1.4 }}>
          Уровни, скиллы, стрики и XP за выполнение задач. Можно выключить в любой момент.
        </span>
        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
          <button
            onClick={enable}
            style={{
              background: 'var(--accent)', border: 'none', color: '#fff',
              padding: '5px 12px', borderRadius: 'var(--radius)',
              cursor: 'pointer', fontSize: '0.74rem', fontWeight: 600,
              fontFamily: 'var(--font-body)',
            }}
          >
            Включить
          </button>
          <button
            onClick={dismiss}
            style={{
              background: 'transparent', border: '1px solid var(--line)',
              color: 'var(--text-sub)', padding: '5px 12px',
              borderRadius: 'var(--radius)', cursor: 'pointer',
              fontSize: '0.74rem', fontFamily: 'var(--font-body)',
            }}
          >
            Не сейчас
          </button>
        </div>
      </div>
      <button
        onClick={dismiss}
        title="Скрыть"
        aria-label="Скрыть"
        style={{
          background: 'transparent', border: 'none',
          color: 'var(--text-faint)', cursor: 'pointer',
          padding: '2px 4px', display: 'flex', alignItems: 'center',
          fontSize: '1rem', lineHeight: 1,
        }}
      >
        ×
      </button>
    </div>
  );
};
