import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconTarget } from './icons';
import { CHIP_BASE, CHIP_ACTIVE } from './chipStyle';

export interface NoteSkill {
  name: string;
  xp: number;
}

export const DEFAULT_SKILL_XP = 10;

function normalizeName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

interface SkillChipProps {
  value?: NoteSkill;
  onChange: (next: NoteSkill | undefined) => void;
  existingNames: string[];
}

export function SkillChip({ value, onChange, existingNames }: SkillChipProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(value?.name || '');
  const [xp, setXp] = useState<number>(value?.xp ?? DEFAULT_SKILL_XP);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const xpInputRef = useRef<HTMLInputElement>(null);

  // React's controlled <input type="number"> compares values numerically:
  // if the DOM holds "01" but the state holds 1, React considers them equal
  // and skips syncing the attribute. The visual stays "01" until a remount.
  // We force the DOM string to match the canonical String(xp) ourselves.
  useEffect(() => {
    const el = xpInputRef.current;
    if (el && el.value !== String(xp)) el.value = String(xp);
  }, [xp]);

  // Sync local state when external value changes (other device, re-open card).
  useEffect(() => {
    setName(value?.name || '');
    setXp(value?.xp ?? DEFAULT_SKILL_XP);
  }, [value?.name, value?.xp]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current?.contains(e.target as Node)) return;
      if (buttonRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  // Position the portal-rendered popover via fixed coords. Reposition on
  // scroll / resize / keyboard so it doesn't drift or hide under the keyboard.
  useEffect(() => {
    if (!open) return;

    const reposition = () => {
      const btn = buttonRef.current;
      if (!btn) return;
      const btnRect = btn.getBoundingClientRect();
      const popRect = popoverRef.current?.getBoundingClientRect();
      const popW = popRect?.width  ?? 240;
      const popH = popRect?.height ?? 120;
      const vv = window.visualViewport;
      const vtop    = vv?.offsetTop  ?? 0;
      const vleft   = vv?.offsetLeft ?? 0;
      const vbottom = vtop  + (vv?.height ?? window.innerHeight);
      const vright  = vleft + (vv?.width  ?? window.innerWidth);

      const flipUp   = btnRect.bottom + popH + 8 > vbottom;
      const flipLeft = btnRect.left   + popW + 8 > vright;

      const top  = flipUp   ? btnRect.top    - popH - 4 : btnRect.bottom + 4;
      const left = flipLeft ? btnRect.right  - popW     : btnRect.left;
      setCoords({
        top:  Math.max(vtop  + 8, Math.min(top,  vbottom - popH - 8)),
        left: Math.max(vleft + 8, Math.min(left, vright  - popW - 8)),
      });
    };

    const id = requestAnimationFrame(reposition);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', reposition);
    vv?.addEventListener('scroll', reposition);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      cancelAnimationFrame(id);
      vv?.removeEventListener('resize', reposition);
      vv?.removeEventListener('scroll', reposition);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      setCoords(null);
    };
  }, [open]);

  const commit = () => {
    const norm = normalizeName(name);
    if (!norm) {
      onChange(undefined);
    } else {
      const safeXp = Number.isFinite(xp) && xp >= 0 ? Math.floor(xp) : DEFAULT_SKILL_XP;
      onChange({ name: norm, xp: safeXp });
    }
    setOpen(false);
  };

  const clear = () => {
    onChange(undefined);
    setName('');
    setXp(DEFAULT_SKILL_XP);
    setOpen(false);
  };

  const has = !!value?.name;
  const chipStyle = has
    ? CHIP_ACTIVE('var(--sn-skill, #bd93f9)', 'var(--sn-skill-bg, rgba(189, 147, 249, 0.12))', 'var(--sn-skill-line, rgba(189, 147, 249, 0.30))')
    : CHIP_BASE;

  // Suggestions: existing names filtered by current input, excluding exact match.
  const norm = normalizeName(name);
  const suggestions = existingNames
    .filter(n => n !== norm && (norm === '' || n.includes(norm)))
    .slice(0, 6);

  // Cold-start presets: shown only when the user has no skills yet, to lower
  // the "what do I type?" friction on first encounter with the picker.
  const PRESETS = ['программирование', 'чтение', 'спорт', 'дом', 'творчество', 'здоровье', 'изучение'];
  const showPresets = existingNames.length === 0 && suggestions.length === 0 && norm === '';

  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <button
        ref={buttonRef}
        type="button"
        className="sn-chip"
        data-chip-kind="skill"
        data-chip-active={has ? '1' : '0'}
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v); }}
        title={has ? `Скилл: ${value!.name} (+${value!.xp} XP при выполнении)` : 'Привязать скилл'}
        style={chipStyle}
      >
        <IconTarget size={11} />
        {has ? <span>{value!.name} · {value!.xp}xp</span> : <span>skill</span>}
      </button>

      {open && createPortal(
        <div
          ref={popoverRef}
          className="sn-portal-skill-popover"
          onClick={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          style={{
            position: 'fixed',
            top:  coords?.top  ?? -9999,
            left: coords?.left ?? -9999,
            visibility: coords ? 'visible' : 'hidden',
            // Must sit above the fullscreen (zenMode) editor, which is a fixed
            // overlay at z-index 3000 — on mobile every note is edited there, so
            // a lower z-index rendered the popover *behind* the editor (it
            // "flashed" then vanished). Match the editor's own dropdowns (10000).
            zIndex: 10000,
            background: 'var(--bg)',
            border: '1px solid var(--line-strong)',
            borderRadius: 'var(--radius)',
            padding: '8px',
            minWidth: 'min(220px, calc(100vw - 24px))',
            maxWidth: 'calc(100vw - 24px)',
            boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ display: 'flex', gap: '6px' }}>
            <input
              autoFocus
              type="text"
              placeholder="имя скилла"
              value={name}
              onChange={e => setName(e.target.value.toLowerCase())}
              onKeyDown={e => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') setOpen(false);
              }}
              style={{
                flex: 1,
                background: 'var(--bg-hover)',
                border: '1px solid var(--line)',
                borderRadius: '4px',
                padding: '4px 7px',
                fontSize: '0.78rem',
                color: 'var(--text)',
                fontFamily: 'var(--font-mono)',
                outline: 'none',
              }}
            />
            <input
              ref={xpInputRef}
              type="number"
              min={0}
              value={xp}
              onChange={e => setXp(parseInt(e.target.value) || 0)}
              onKeyDown={e => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') setOpen(false);
              }}
              style={{
                width: '64px',
                background: 'var(--bg-hover)',
                border: '1px solid var(--line)',
                borderRadius: '4px',
                padding: '4px 7px',
                fontSize: '0.78rem',
                color: 'var(--text)',
                fontFamily: 'var(--font-mono)',
                outline: 'none',
              }}
            />
          </div>

          {showPresets && (
            <>
              <div style={{ fontSize: '0.62rem', color: 'var(--text-faint)', marginTop: '2px' }}>
                Подсказки:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                {PRESETS.map(s => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setName(s)}
                    style={{
                      background: 'var(--bg-hover)',
                      border: '1px solid var(--line)',
                      borderRadius: '4px',
                      padding: '2px 7px',
                      fontSize: '0.7rem',
                      color: 'var(--text-sub)',
                      fontFamily: 'var(--font-mono)',
                      cursor: 'pointer',
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </>
          )}

          {suggestions.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
              {suggestions.map(s => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setName(s)}
                  style={{
                    background: 'var(--bg-hover)',
                    border: '1px solid var(--line)',
                    borderRadius: '4px',
                    padding: '2px 7px',
                    fontSize: '0.7rem',
                    color: 'var(--text-sub)',
                    fontFamily: 'var(--font-mono)',
                    cursor: 'pointer',
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '2px' }}>
            <button
              type="button"
              onClick={clear}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-faint)',
                fontSize: '0.7rem',
                cursor: 'pointer',
                fontFamily: 'var(--font-body)',
                padding: '2px 4px',
              }}
            >
              Убрать
            </button>
            <button
              type="button"
              onClick={commit}
              style={{
                background: 'var(--accent)',
                border: 'none',
                color: '#fff',
                fontSize: '0.72rem',
                padding: '3px 12px',
                borderRadius: '4px',
                cursor: 'pointer',
                fontFamily: 'var(--font-body)',
                fontWeight: 600,
              }}
            >
              OK
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
