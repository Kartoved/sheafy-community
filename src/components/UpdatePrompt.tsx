import React from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

/**
 * Non-intrusive toast shown when a new service worker version is available.
 * User clicks "Обновить" → SW activates + page reloads. No surprise reloads.
 */
export const UpdatePrompt = ({ backupBeforeUpdate }: { backupBeforeUpdate: () => Promise<void> }) => {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(swUrl, r) {
      // Periodically check the server for a new SW (every 60 min).
      // VitePWA also checks on tab focus by default.
      if (r) {
        setInterval(() => { r.update().catch(() => {}); }, 60 * 60 * 1000);
      }
    },
  });

  if (!needRefresh) return null;

  return (
    <div
      className="sn-portal-update-prompt"
      style={{
        position: 'fixed',
        bottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)',
        right: 'calc(env(safe-area-inset-right, 0px) + 20px)',
        zIndex: 9998,
        display: 'flex',
        alignItems: 'center',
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text)' }}>
          Доступна новая версия
        </span>
        <span style={{ fontSize: '0.7rem', color: 'var(--text-sub)' }}>
          {error || (busy ? 'Сохраняем копию…' : 'Перед обновлением сохраним копию шифов и потоков на устройстве.')}
        </span>
      </div>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await backupBeforeUpdate();
          } catch (err) {
            const quota = err instanceof DOMException && err.name === 'QuotaExceededError';
            setError(quota
              ? 'Не хватает места для резервной копии. Освободите место и попробуйте ещё раз.'
              : 'Не удалось сохранить резервную копию. Шифы остались на устройстве. Попробуйте ещё раз.');
            setBusy(false);
            return;
          }
          try {
            await updateServiceWorker(true);
          } catch {
            setError('Копия сохранена. Не удалось применить обновление. Попробуйте ещё раз.');
          } finally {
            setBusy(false);
          }
        }}
        style={{
          background: 'var(--accent)',
          border: 'none',
          color: '#fff',
          padding: '7px 14px',
          borderRadius: 'var(--radius)',
          cursor: 'pointer',
          fontSize: '0.78rem',
          fontWeight: 600,
          fontFamily: 'var(--font-body)',
          flexShrink: 0,
        }}
      >
        Обновить
      </button>
      <button
        onClick={() => setNeedRefresh(false)}
        disabled={busy}
        title="Скрыть"
        style={{
          background: 'transparent',
          border: 'none',
          color: 'var(--text-faint)',
          cursor: 'pointer',
          padding: '4px',
          display: 'flex',
          alignItems: 'center',
          fontSize: '1rem',
          lineHeight: 1,
        }}
        aria-label="Скрыть"
      >
        ×
      </button>
    </div>
  );
};
