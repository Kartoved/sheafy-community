import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { CHIP_SELECT } from './chipStyle';

export interface SnOption {
  value: string;
  label: string;
  color?: string;
  bg?: string;
}

interface SnSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SnOption[];
  style?: React.CSSProperties;
  optionColor?: (opt: SnOption, selected: boolean) => React.CSSProperties;
  onMouseDown?: React.MouseEventHandler;
  onClick?: React.MouseEventHandler;
  minWidth?: number;
}

const CHEVRON = (
  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
    strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.6 }}>
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

export function SnSelect({
  value, onChange, options, style, optionColor, onMouseDown, onClick, minWidth = 120,
}: SnSelectProps) {
  const [open, setOpen] = useState(false);
  const [dropPos, setDropPos] = useState({ top: 0, left: 0, width: 0, openUp: false });
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedOpt = options.find(o => o.value === value);
  const label = selectedOpt?.label ?? value;

  const openDropdown = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (onMouseDown) onMouseDown(e as any);
    if (onClick) onClick(e as any);
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const dropH = options.length * 34 + 10;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < dropH + 8 && rect.top > dropH + 8;
    setDropPos({
      top: openUp ? rect.top - dropH - 4 : rect.bottom + 4,
      left: rect.left,
      width: Math.max(rect.width, minWidth),
      openUp,
    });
    setOpen(o => !o);
  }, [options.length, minWidth, onMouseDown, onClick]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (!triggerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open]);

  const triggerStyle: React.CSSProperties = {
    ...CHIP_SELECT,
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    paddingRight: '8px',
    ...(selectedOpt?.color ? { color: selectedOpt.color } : {}),
    ...(selectedOpt?.bg ? { background: selectedOpt.bg } : {}),
    ...style,
  };

  return (
    <>
      <button ref={triggerRef} type="button" className="sn-chip" data-chip-kind="select" data-chip-value={value} style={triggerStyle} onClick={openDropdown}>
        <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
        {CHEVRON}
      </button>

      {open && createPortal(
        <div
          className="sn-portal-select"
          style={{
            position: 'fixed',
            top: dropPos.top,
            left: dropPos.left,
            width: dropPos.width,
            zIndex: 9999,
            background: 'var(--bg)',
            border: '1px solid var(--line)',
            borderRadius: '8px',
            padding: '4px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
            display: 'flex',
            flexDirection: 'column',
            gap: '1px',
          }}
        >
          {options.map(opt => {
            const isSelected = opt.value === value;
            const customStyle = optionColor ? optionColor(opt, isSelected) : {};
            return (
              <button
                key={opt.value}
                type="button"
                onMouseDown={e => e.stopPropagation()}
                onClick={() => { onChange(opt.value); setOpen(false); }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 10px',
                  borderRadius: '5px',
                  border: 'none',
                  background: isSelected ? 'var(--bg-hover)' : 'transparent',
                  color: opt.color ?? 'var(--text)',
                  fontSize: '0.78rem',
                  fontFamily: 'var(--font-body)',
                  fontWeight: isSelected ? 600 : 400,
                  cursor: 'pointer',
                  textAlign: 'left',
                  width: '100%',
                  transition: 'background 0.1s',
                  ...customStyle,
                }}
                onMouseEnter={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'; }}
                onMouseLeave={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
              >
                {isSelected && (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.7 }}>
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
                {!isSelected && <span style={{ width: 10, flexShrink: 0 }} />}
                {opt.label}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
