import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { COMMANDS, CATEGORY_ORDER } from '../hotkeys/commands';
import {
  getKeymap, subscribeKeymap, setBinding, resetBinding, resetAllBindings,
  prettyBinding, eventToBinding, isReserved, findConflict,
} from '../hotkeys/keymap';
import { useEnterToSend, setEnterToSend } from '../hotkeys/enterToSend';

// Settings panel for global hotkeys. Lives inside the Settings modal.
// Desktop-only by nature; on mobile it just documents the bindings.

export default function HotkeysSettings() {
  const keymap = useSyncExternalStore(subscribeKeymap, getKeymap, getKeymap);
  const enterToSend = useEnterToSend();
  const [capturingId, setCapturingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // While capturing, grab the next key chord in the capture phase and stop it
  // propagating — so it neither triggers the global dispatcher nor types.
  useEffect(() => {
    if (!capturingId) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setCapturingId(null); setError(null); return; }
      const binding = eventToBinding(e);
      if (!binding) return; // bare modifier — keep waiting
      if (isReserved(binding)) { setError(`${prettyBinding(binding)} — занято браузером`); return; }
      const conflict = findConflict(binding, capturingId);
      if (conflict) {
        const label = COMMANDS.find(c => c.id === conflict)?.label ?? conflict;
        setError(`${prettyBinding(binding)} уже назначено: «${label}»`);
        return;
      }
      setBinding(capturingId, binding);
      setCapturingId(null);
      setError(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturingId]);

  const label: React.CSSProperties = { fontSize: '0.78rem', color: 'var(--text)' };
  const keyCap: React.CSSProperties = {
    fontFamily: 'var(--font-mono)', fontSize: '0.72rem', fontWeight: 600,
    color: 'var(--text)', background: 'var(--bg-hover)',
    border: '1px solid var(--line)', borderRadius: '6px', padding: '3px 8px',
    minWidth: '56px', textAlign: 'center', cursor: 'pointer',
  };
  const resetBtn: React.CSSProperties = {
    background: 'transparent', border: 'none', color: 'var(--text-faint)',
    fontSize: '0.68rem', cursor: 'pointer', padding: '2px 4px', fontFamily: 'var(--font-body)',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Enter-to-send toggle — editor-level, not a global hotkey */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
        <div style={{ flex: 1 }}>
          <div style={label}>«Enter» отправляет шиф</div>
          <div style={{ fontSize: '0.68rem', color: 'var(--text-faint)', marginTop: '2px', lineHeight: 1.4 }}>
            {enterToSend
              ? 'Enter — отправка, Shift+Enter и Ctrl+Enter — перенос строки.'
              : 'Enter — перенос строки, Ctrl+Enter — отправка.'}
          </div>
        </div>
        <button
          onClick={() => setEnterToSend(!enterToSend)}
          aria-pressed={enterToSend}
          style={{
            flexShrink: 0, width: '40px', height: '22px', borderRadius: '11px',
            border: '1px solid var(--line)', cursor: 'pointer', position: 'relative',
            background: enterToSend ? 'var(--accent)' : 'var(--bg-hover)',
            transition: 'background 0.15s',
          }}
        >
          <span style={{
            position: 'absolute', top: '1px', left: enterToSend ? '19px' : '1px',
            width: '18px', height: '18px', borderRadius: '50%', background: '#fff',
            transition: 'left 0.15s',
          }} />
        </button>
      </div>

      <div style={{ height: '1px', background: 'var(--line)' }} />

      {error && (
        <div style={{ fontSize: '0.72rem', color: '#f87171', lineHeight: 1.4 }}>{error}</div>
      )}

      {/* Command list grouped by category */}
      {CATEGORY_ORDER.map(cat => {
        const cmds = COMMANDS.filter(c => c.category === cat);
        if (cmds.length === 0) return null;
        return (
          <div key={cat}>
            <div style={{ fontSize: '0.65rem', color: 'var(--accent)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '6px' }}>
              {cat}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {cmds.map(c => {
                const capturing = capturingId === c.id;
                const binding = keymap[c.id];
                const isDefault = binding === c.defaultBinding;
                return (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ ...label, flex: 1 }}>{c.label}</span>
                    {!isDefault && !capturing && (
                      <button style={resetBtn} title="Сбросить к стандартной" onClick={() => resetBinding(c.id)}>
                        сброс
                      </button>
                    )}
                    <button
                      style={{
                        ...keyCap,
                        ...(capturing ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : null),
                      }}
                      onClick={() => { setError(null); setCapturingId(capturing ? null : c.id); }}
                    >
                      {capturing ? 'нажмите…' : prettyBinding(binding)}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '4px' }}>
        <span style={{ fontSize: '0.68rem', color: 'var(--text-faint)', lineHeight: 1.4 }}>
          Работают на компьютере с клавиатурой. «Mod» — это {/mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl'}.
        </span>
        <button style={resetBtn} onClick={() => { resetAllBindings(); setError(null); }}>
          сбросить все
        </button>
      </div>
    </div>
  );
}
