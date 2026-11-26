import React from 'react';

// Shared search input — used by the feed-column search (desktop) and the mobile
// search overlay. Keeps the `.search-bar` class so theme styling and the global
// `/` hotkey (which focuses `.search-bar`) keep working.

interface Props {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

export function SearchBar({ value, onChange, placeholder = 'Поиск...', autoFocus }: Props) {
  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <svg
        width="15" height="15" viewBox="0 0 24 24" fill="none"
        stroke="var(--text-faint)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
        style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
      >
        <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
      <input
        type="text"
        className="search-bar"
        placeholder={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
        autoFocus={autoFocus}
        data-lpignore="true"
        style={{ paddingLeft: '32px', paddingRight: '32px', width: '100%', boxSizing: 'border-box' }}
      />
      {value && (
        <button
          onClick={() => onChange('')}
          title="Очистить поиск"
          style={{
            position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
            background: 'none', border: 'none', color: 'var(--text-faint)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px',
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      )}
    </div>
  );
}
