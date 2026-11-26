import React, { useState } from 'react';
import { CHIP_BASE, CHIP_ACTIVE } from './chipStyle';
import { IconTimer } from './icons';
import { MAX_ESTIMATE, parseEstimate, formatFocusTime } from '../utils/pomodoroEstimate';

// «Оценка» chip: sessions done / sessions estimated (GLOSSARY.md).
// Tap to edit the estimate; an empty field clears it. Sessions are read-only —
// they're counted from the pomodoro log, not typed in.

const tint = (token: string, fallback: string) => CHIP_ACTIVE(
  `var(${token}, ${fallback})`,
  `color-mix(in srgb, var(${token}, ${fallback}) 12%, transparent)`,
  `color-mix(in srgb, var(${token}, ${fallback}) 30%, transparent)`,
);

export function EstimateChip({
  estimate, sessions = 0, onChange,
}: {
  estimate: number | null;
  sessions?: number;
  onChange: (v: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <input
        type="number"
        min="1"
        max={MAX_ESTIMATE}
        autoFocus
        className="sn-chip"
        data-chip-kind="estimate-input"
        defaultValue={estimate ?? ''}
        placeholder="сессий"
        onBlur={e => { onChange(parseEstimate(e.target.value)); setEditing(false); }}
        onKeyDown={e => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); }
        }}
        onClick={e => e.stopPropagation()}
        style={{ ...CHIP_BASE, width: '64px', background: 'var(--bg)', borderColor: 'var(--line-strong)', color: 'var(--text)' }}
      />
    );
  }

  const label = estimate ? `${sessions}/${estimate}` : sessions > 0 ? String(sessions) : 'оценка';
  // Base carries borderColor too: switching between it and a tint must not
  // drop a longhand under the `border` shorthand (React warns, styles can stick).
  const style = !estimate
    ? (sessions > 0 ? tint('--sn-orange', '#f97316') : { ...CHIP_BASE, borderColor: 'var(--line)' })
    : sessions > estimate ? tint('--sn-warn', '#f59e0b')
    : sessions === estimate ? tint('--sn-success', '#60b888')
    : tint('--sn-orange', '#f97316');
  const title = estimate
    ? `Оценка: ${estimate} ${sessions > estimate ? '— уже перебор' : `≈ ${formatFocusTime(estimate)}`}. Сделано сессий: ${sessions}`
    : 'Сколько сессий помодоро займёт задача';

  return (
    <button
      type="button"
      className="sn-chip"
      data-chip-kind="estimate"
      data-chip-value={estimate ?? ''}
      onClick={e => { e.stopPropagation(); setEditing(true); }}
      style={style}
      title={title}
    ><IconTimer size={11} /><span>{label}</span></button>
  );
}
